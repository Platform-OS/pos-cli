import { apiRequest } from './apiRequest.js';
import logger from './logger.js';
import Portal from './portal.js';
import { wireCursor } from './logRowId.js';
import { pauseActiveSpinners } from './ora.js';
import { isSessionLive, portalUrlFor, readSession, sessionInterruptedMessage, startSession } from './twoFactorSession.js';
import { dropBoundToken, isBoundThisRun, isPersonalToken } from './personalBinding.js';
import { isPartnerPortalUnavailable, partnerPortalReason, retryAfterSeconds } from './utils/partnerPortal.js';
import { isTwoFactorRequired, TwoFactorError } from './utils/twoFactor.js';
import { isTokenRefusal, tokenRefusalMessage } from './utils/tokenScopes.js';
import { portalOverrideFromEnv } from './utils/portalEnv.js';
import sleep from './utils/sleep.js';
import pkg from '../package.json' with { type: 'json' };
const version = pkg.version;

// How many times a request refused because the Instance could not reach the Partner Portal
// is made again before the command gives up. A Portal deploy -- the case this exists for --
// is over well inside five attempts at the Retry-After the Instance asks for, and waiting
// it out is the right answer: the request was never judged, so retrying is not a guess.
// Bounded all the same, so an outage that is not passing ends the command instead of
// parking it forever.
const PARTNER_PORTAL_ATTEMPTS = 5;

// A refusal of the token for what it may not do (insufficient_scope, and the Portal's
// two_factor_not_enabled and instance_not_covered should an instance relay them) keeps its
// shape -- still a StatusCodeError with its status and body, so ServerError and every
// `statusCode` check go on working -- but its message says what happened. Several commands
// print only `error.message` (exec, constants, data export, the GUI server), and "Request
// failed with status 403" left the operator guessing.
const explainTokenRefusal = (error, instance) => {
  error.instance = instance;
  error.message = tokenRefusalMessage(error, { instance });
  return error;
};

class Gateway {
  constructor({ url, token, email, partner_portal_url, restartCommand }, client) {
    this.url = url;
    this.api_url = `${url}/api/app_builder`;
    this.private_api_url = `${url}/api/private`;
    this.client = client;
    this.token = token;
    // Kept for the two-factor prompt, which names the account a code is being asked for:
    // this is the same address that goes out as `From:` below.
    this.email = email;
    // Which portal to step up against. An operator's explicit override (PARTNER_PORTAL_HOST)
    // comes first, then the environment .pos registered this URL under — which is how a
    // private-stack instance finds its own portal even when the caller rebuilt these
    // settings from MARKETPLACE_* variables along the way (sync, push and the GUI server
    // do). Portal.url() is last, and is where a PARTNER_PORTAL_URL default comes in: only
    // for an instance .pos stores no portal for. Every MCP tool builds its Gateway without
    // partner_portal_url, so ranking the default above .pos would send each step-up to
    // whichever portal the MCP client's config names.
    this.partnerPortalUrl = partner_portal_url || portalOverrideFromEnv() || portalUrlFor(url) || Portal.url();

    // No Authorization here: the credential is resolved per request by request(), which is
    // the only place that knows whether a two-factor session is standing in for the token.
    this.defaultHeaders = {
      InstanceDomain: url,
      'User-Agent': `pos-cli/${version}`,
      ...(email ? { From: email } : {})
    };

    // Set only by a caller that must not be prompted where it stands — watch mode, whose
    // queue is mid-flight and whose operator may not be at the keyboard. When it is set, an
    // instance asking for a session ends the run with a message naming this command to run
    // again, instead of stepping up mid-queue. Left unset everywhere else, so every short
    // command keeps stepping up in place and retrying the request that was refused.
    this.restartCommand = restartCommand;

    // Resolved once, not per request: readSession re-reads and re-parses .pos on every
    // call, and a deploy polls its status hundreds of times. Nothing is missed by not
    // re-reading — a step-up below assigns this.session, and one that ages out is handled
    // by authorizationHeader falling back to the token.
    // A personal token in a Gateway is always one bound to this instance (fetchSettings binds,
    // lib/personalBinding.js). It carries its own second factor and is never stepped up, so no
    // session stands in for it -- a POS_PORTAL_SESSION_TOKEN included, which is a personal session
    // and must not reach an instance.
    this.bound = isPersonalToken(token);
    this.session = this.bound ? null : readSession(url, this.partnerPortalUrl, token);

    // Names only: this goes through the CLI logger, which does no redaction, and under DEBUG=1 an
    // MCP client collects the server's stderr — with the account email in the `From` header.
    logger.Debug(`Request headers: ${Object.keys(this.defaultHeaders).join(', ')}`);
  }

  // The credential to present: a two-factor session when one is in force for this
  // instance, otherwise the long-lived token from .pos. A session that ages out during a
  // long run falls back to the token, which is what makes the instance answer
  // two_factor_required and so drives the step-up below.
  authorizationHeader() {
    return { Authorization: `Token ${this.credential()}` };
  }

  // A bound token ends with the session it was bound from, after its own lifetime, or when it
  // is revoked; the instance then asks for a second factor or refuses it. It cannot be stepped
  // up -- the Portal steps up only the personal token itself -- so the run ends with what to do,
  // and the dead token is dropped so the next run binds a new one (asking for a code if needed).
  //
  // Except for one this run was just given by the Portal and the instance refuses outright (a
  // bare 401, not two_factor_required): nothing has ended, the instance does not accept personal
  // tokens -- a stack not yet on the platformOS release that brought them. Running again would
  // bind and fail the same way, so that is said instead, with what works meanwhile.
  boundTokenEnded(error) {
    dropBoundToken(this.token);
    if (!isTwoFactorRequired(error) && isBoundThisRun(this.token)) {
      return new TwoFactorError(
        `${this.url} refused a token the Partner Portal issued for it moments ago, so this instance does not accept ` +
        'Partner Portal personal tokens yet: it runs a platformOS release from before them. Until it is upgraded, use a ' +
        `token for this instance alone: pos-cli env add <environment> --url ${this.url} (without --portal), which signs ` +
        'you in through the browser.'
      );
    }
    const again = this.restartCommand ? `Run \`${this.restartCommand}\` again` : 'Run the command again';
    return new TwoFactorError(
      `The token pos-cli bound to ${this.url} for this run has ended -- its two-factor session or its own lifetime ` +
      `is over, or it was revoked. ${again}: pos-cli binds a new one, and asks for a code if one is needed.`
    );
  }

  credential() {
    return isSessionLive(this.session) ? this.session.token : this.token;
  }

  // The instance's presign endpoints (/api/private/urls/presign-*) read the credential
  // from a bare `token:` header rather than from Authorization. They used to be handed the
  // long-lived token from MARKETPLACE_TOKEN directly, which made them the one instance
  // call a two-factor session never reached -- so once the instance started asking for a
  // session there, every asset upload of an enrolled account failed with no step-up. Going
  // through request() gives them the same session, step-up and Portal wait as the rest.
  credentialHeaders(scheme) {
    if (scheme === 'token') return { token: this.credential() };
    // A page route, which tenant Liquid renders with every header in context.headers: a
    // credential sent there could be read, logged or stored by the instance's code.
    if (scheme === 'none') return {};

    return this.authorizationHeader();
  }

  // Every Gateway request goes through here so there is exactly one place that knows how
  // to answer an Instance asking for a second factor: step up with the Portal, then retry
  // the request that was refused. Only the two_factor_required body triggers it, so an
  // expired or revoked token still fails as the authentication error it is.
  //
  // It is also where the shared headers are applied, so no caller has to pass them.
  async request({ credentialHeader, ...options }) {
    const withAuth = () => ({
      ...options,
      headers: { ...this.defaultHeaders, ...options.headers, ...this.credentialHeaders(credentialHeader) }
    });

    try {
      return await this.requestWaitingForPortal(withAuth);
    } catch (error) {
      if (this.bound && (isTwoFactorRequired(error) || error?.statusCode === 401)) throw this.boundTokenEnded(error);
      if (isTokenRefusal(error)) throw explainTokenRefusal(error, this.url);
      if (!isTwoFactorRequired(error)) throw error;

      // this.session is set only if this run ever held one, which is what tells "it aged
      // out under us" apart from "this instance wanted one and we never had it" — the two
      // need different first sentences, and only this side knows which happened.
      if (this.restartCommand) {
        throw new TwoFactorError(
          sessionInterruptedMessage({ command: this.restartCommand, expired: !!this.session })
        );
      }

      this.session = await startSession({
        portalUrl: this.partnerPortalUrl,
        instanceUrl: this.url,
        token: this.token,
        email: this.email
      });

      try {
        return await this.requestWaitingForPortal(withAuth);
      } catch (retryError) {
        if (isTokenRefusal(retryError)) throw explainTokenRefusal(retryError, this.url);
        throw retryError;
      }
    }
  }

  // The Instance says `503 partner_portal_unavailable` when it could not reach the Partner
  // Portal to validate the credential it was given. That is a wait, not a failure: nothing
  // has been decided about the token, and the only useful response is to ask again. Before
  // the Instance distinguished it, this arrived as a 401 and pos-cli told the operator to
  // refresh a token that was perfectly good.
  //
  // Said out loud rather than retried in silence, because the whole point is that the
  // operator should be able to tell this from a credential problem.
  async requestWaitingForPortal(withAuth) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await apiRequest(withAuth());
      } catch (error) {
        if (!isPartnerPortalUnavailable(error) || attempt >= PARTNER_PORTAL_ATTEMPTS) throw error;

        await this.waitForPartnerPortal(error, attempt);
      }
    }
  }

  // The spinner is paused only around the printing, not around the wait: a deploy that is
  // holding for the Portal should still look alive, and the reason it is holding should
  // still be readable underneath rather than repainted over.
  async waitForPartnerPortal(error, attempt) {
    const seconds = retryAfterSeconds(error);
    const resumeSpinners = pauseActiveSpinners();

    try {
      if (attempt === 1) {
        await logger.Warn(partnerPortalReason(error) ||
          'This Instance could not reach the Partner Portal to verify your API token.');
      }
      await logger.Info(
        `Waiting ${seconds}s for the Partner Portal, then retrying (${attempt}/${PARTNER_PORTAL_ATTEMPTS - 1}).`,
        { hideTimestamp: true }
      );
    } finally {
      resumeSpinners();
    }

    await sleep(seconds * 1000);
  }

  cloneInstanceStatus(id) {
    return this.request({ method: 'GET', uri: `${this.api_url}/instance_clone_imports/${id}` });
  }

  cloneInstanceInit(formData = {}) {
    return this.request({ method: 'POST', uri: `${this.api_url}/instance_clone_imports`, json: formData });
  }

  cloneInstanceExport(formData = {}) {
    return this.request({ method: 'POST', uri: `${this.api_url}/instance_clone_exports`, json: formData });
  }

  appExportStart(formData = {}) {
    return this.request({ method: 'POST', uri: `${this.api_url}/marketplace_releases/backup`, formData });
  }

  appExportStatus(id) {
    return this.request({ uri: `${this.api_url}/marketplace_releases/${id}` });
  }

  dataExportStart(export_internal, csv_import = false) {
    const formData = { export_internal: String(export_internal) };
    let uri = `${this.api_url}/exports`;
    if (csv_import) {
      uri += '?csv_export=true';
    }
    return this.request({ method: 'POST', uri, formData });
  }

  /**
   * `csv_export` selects which reader answers, and the two are exclusive: an export made with
   * `zip` answers 200 only with it, one made without `zip` only without it, and the wrong choice
   * is a 503 for an export that finished. Callers must know how the export was made.
   */
  dataExportStatus(id, csv_export = false) {
    let uri = `${this.api_url}/exports/${id}`;
    if (csv_export) {
      uri += '?csv_export=true';
    }
    return this.request({ uri });
  }

  dataImportStart(formData) {
    return this.request({ method: 'POST', uri: `${this.api_url}/imports`, json: formData });
  }

  /**
   * `csv_import` selects the reader that can answer for an import whose source was a ZIP; it does
   * not mean the data was CSV. A ZIP-sourced import answers 503 without it.
   */
  dataImportStatus(id, csv_import = false) {
    let uri = `${this.api_url}/imports/${id}`;
    if (csv_import) {
      uri += '?csv_import=true';
    }
    return this.request({ uri });
  }

  dataUpdate(formData) {
    return this.request({ method: 'POST', uri: `${this.api_url}/data_updates`, formData });
  }

  dataClean(confirmation, include_schema) {
    const uri = `${this.api_url}/data_clean`;
    return this.request({
      method: 'POST',
      uri,
      json: { confirmation, include_schema }
    });
  }

  dataCleanStatus(id) {
    return this.request({ method: 'GET', uri: `${this.api_url}/data_clean/${id}` });
  }

  ping() {
    return this.request({ uri: `${this.api_url}/logs` });
  }

  logs(json, { signal } = {}) {
    // Encoded rather than interpolated raw: the cursor reaches this method from a GUI
    // query string as well as from internal pollers, and an unencoded value could append
    // its own parameters to the request. `wireCursor` gives a whole number a fraction, which
    // an instance keeping its logs in Redis requires.
    const lastId = encodeURIComponent(wireCursor(json.lastId));
    return this.request({
      uri: `${this.api_url}/logs?last_id=${lastId}`,
      json: true,
      forever: true,
      signal
    });
  }

  logsv2(params) {
    if(params.query) {
      return this.client.searchSQLByQuery(params);
    } else if(params.key) {
      return this.client.searchAround(params);
    } else {
      return this.client.searchSQL(params);
    }
  }

  getInstance() {
    return this.request({ uri: `${this.api_url}/instance` });
  }

  getStatus(id) {
    return this.request({ uri: `${this.api_url}/marketplace_releases/${id}`, forever: true });
  }

  graph(json) {
    return this.request({ method: 'POST', uri: `${this.url}/api/graph`, json, forever: true });
  }

  liquid(json) {
    return this.request({ method: 'POST', uri: `${this.api_url}/liquid_exec`, json, forever: true });
  }

  test(name) {
    // The tests module's pages check the instance's environment, not a credential, and a page's
    // Liquid sees every header: none is sent.
    return this.request({ uri: `${this.url}/_tests/run.js?name=${name}`, credentialHeader: 'none' });
  }

  testRunAsync() {
    return this.request({ uri: `${this.url}/_tests/run_async`, credentialHeader: 'none' });
  }

  listModules() {
    return this.request({ uri: `${this.api_url}/installed_modules` });
  }

  removeModule(formData) {
    return this.request({ method: 'DELETE', uri: `${this.api_url}/installed_modules`, formData });
  }

  listMigrations() {
    return this.request({ uri: `${this.api_url}/migrations` });
  }

  generateMigration(formData) {
    return this.request({ method: 'POST', uri: `${this.api_url}/migrations`, formData });
  }

  runMigration(formData) {
    return this.request({ method: 'POST', uri: `${this.api_url}/migrations/run`, formData });
  }

  sendManifest(manifest, releaseId) {
    const json = { manifest };
    if (releaseId) json.marketplace_release_id = releaseId;
    return this.request({ method: 'POST', uri: `${this.api_url}/assets_manifest`, json });
  }

  sync(formData) {
    return this.request({
      method: 'PUT',
      uri: `${this.api_url}/marketplace_releases/sync`,
      formData,
      forever: true
    });
  }

  delete(formData) {
    return this.request({
      method: 'DELETE',
      uri: `${this.api_url}/marketplace_releases/sync`,
      formData,
      forever: true
    });
  }

  // Signs an object-storage upload. `uri` is the full presign URL: it may be the deploy
  // service's (DEPLOY_SERVICE_URL) rather than this instance's.
  presign(uri, { timeout } = {}) {
    return this.request({
      method: 'GET',
      uri,
      headers: { marketplace_domain: new URL(this.url).hostname },
      credentialHeader: 'token',
      timeout
    });
  }

  push(formData) {
    return this.request({ method: 'POST', uri: `${this.api_url}/marketplace_releases`, formData });
  }
}

export default Gateway;
