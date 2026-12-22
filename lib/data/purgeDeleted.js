import prompts from 'prompts';
import Portal from '../portal.js';
import logger from '../logger.js';
import { renewPortalCommand } from '../portals.js';
import { settingsFromDotPos, settingsFromEnv } from '../settings.js';
import { SESSION_TOKEN_ENV_VAR, clearSession, ensureSession } from '../twoFactorSession.js';
import { isPersonalToken } from '../utils/personalToken.js';
import { resolvePortalUrl } from '../utils/portalEnv.js';
import { isTokenRefusal } from '../utils/tokenScopes.js';
import { withTwoFactor } from '../utils/twoFactor.js';
import { normalizeBaseUrl } from '../utils/url.js';

/**
 * `pos-cli data purge-deleted`: has an instance's soft-deleted records and users removed now.
 * The platform keeps what is deleted for 30 days and then removes it by itself; this ends that
 * wait, and with it the time in which a deletion can still be taken back.
 *
 * Everything is asked of the Partner Portal and nothing of the instance. The Portal is where the
 * account is checked to own the instance's Partner, where the request is recorded, and where the
 * code is verified -- and a code never travels through an instance, which runs tenant code.
 *
 * The code confirms this one request. A two-factor session an environment already holds does
 * not stand in for it: that says a code was typed some hours ago, not that someone means this now.
 * The one exception is the Portal's to make: a personal token's session started in the last few
 * minutes is that code, so a token that needs a session is never asked for two.
 *
 * A personal token (an environment added with --portal, or one in MPKIT_TOKEN) needs the
 * portal:instances:purge scope on the instance. What goes to the Portal is the token itself or
 * its two-factor session, never the token bound to the instance that every other command uses:
 * the Portal's API refuses that one, because it is the one an instance gets to see.
 */

// What this command says itself: a sentence for whoever ran it, printed as it is.
// reportCommandError hands any other Error to the logger as an object, which quotes it.
class PurgeDeletedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PurgeDeletedError';
  }
}

// The environment as it is stored, not as fetchSettings hands it to a command: that binds a
// personal token to the instance first, and a bound token is the one thing the Portal refuses here.
const storedSettings = (environment) => {
  let settings;
  try {
    settings = settingsFromEnv() || settingsFromDotPos(environment);
  } catch (error) {
    // An environment naming a portal that is not on this machine.
    throw new PurgeDeletedError(error.message);
  }
  if (settings) return settings;

  throw new PurgeDeletedError(environment
    ? `No settings for ${environment} environment, please see pos-cli env add`
    : 'No environment specified, please pass environment for a command `pos-cli <command> [environment]`');
};

// A Partner Portal personal token: the environment names a portal, whose token it is
// (settingsFromDotPos has put it in settings.token), or carries one of its own.
const usesPersonalToken = (settings) => Boolean(settings.portal) || isPersonalToken(settings.token);

// The Portal that is asked. A portal an environment names is where that portal's token goes,
// whatever PARTNER_PORTAL_HOST says: the token reaches many instances, and it is only ever traded
// (personalBinding.js) at the portal that issued it.
const portalUrlOf = (settings) => normalizeBaseUrl(
  settings.portal ? settings.partner_portal_url : resolvePortalUrl(settings.partner_portal_url) || Portal.url()
);

const findInstance = async ({ portalUrl, token, url }) => {
  const domain = new URL(url).hostname.toLowerCase();
  const response = await Portal.findInstancesByDomain({ portalUrl, token, domain });
  const instances = Array.isArray(response?.data) ? response.data.filter(instance => instance?.uuid) : [];
  if (instances.length === 1) return instances[0];

  throw new PurgeDeletedError(instances.length
    ? `${portalUrl} has ${instances.length} instances at ${domain}, so nothing was purged.`
    : `${portalUrl} has no instance at ${domain} that this account can see. ` +
      'Check the url of the environment, and that this is the Partner Portal it is registered with.');
};

// A personal token is asked whether it reaches the instance serving the environment's url
// (/oauth/token/info), rather than searching as above: the search is behind the Portal API's
// two-factor check, so a token that needs a session would be asked for a code before it is even
// known what the code is for. The answer names the instance by uuid only.
const findCoveredInstance = async ({ portalUrl, token, url }) => {
  const host = new URL(url).hostname.toLowerCase();
  const info = await Portal.tokenInfo({ portalUrl, token, instanceHost: host });
  if (info?.resource_uuid) return { uuid: info.resource_uuid };

  throw new PurgeDeletedError(`${host} is not an instance this personal token reaches on ${portalUrl}, so nothing was purged. ` +
    "Use the instance's system URL, and check that a rule of the token covers it.");
};

// Refused rather than assumed where nobody can be asked: --auto-confirm is how a script says yes.
const confirmPurge = async ({ autoConfirm, interactive = Boolean(process.stdin.isTTY), instance, url }) => {
  if (autoConfirm) return true;
  if (!interactive) {
    throw new PurgeDeletedError('Refusing to purge without confirmation in non-interactive mode. Re-run with --auto-confirm.');
  }

  const target = instance.name ? `${instance.name} (${url})` : url;
  await logger.Warn(`You are about to permanently remove the soft-deleted records and users of ${target}.`);
  await logger.Warn('They are otherwise kept for 30 days after their deletion. This cannot be undone.');
  const response = await prompts({ type: 'confirm', name: 'confirmed', message: 'Purge them now?', initial: false });
  return !!response.confirmed;
};

// The Portal turning down the credential a personal token presented, as opposed to a code. It
// answers both 401 and names only the code's, and withTwoFactor reads a 401 that names nothing as
// a wrong code (older Portals said it that way) -- so it is told apart before it gets there.
class CredentialRefused extends Error {
  constructor(credential) {
    super('The Partner Portal did not accept the credential');
    this.name = 'CredentialRefused';
    this.credential = credential;
  }
}

const namesNoReason = (error) => {
  const body = error?.response?.body;
  return error?.statusCode === 401 && !(body && typeof body === 'object' && body.error);
};

// One purge request, and the code prompt around it. `onRefusal` is what a refusal by the Portal
// is turned into before withTwoFactor reads it.
const requestPurge = ({ portalUrl, token, instance, email, otpCode, interactive, onRefusal = error => error }) => withTwoFactor(
  code => Portal.purgeSoftDeleted({ portalUrl, token, instanceUuid: instance.uuid, otpCode: code })
    .catch((error) => { throw onRefusal(error); }),
  {
    otpCode,
    interactive,
    // The default advice is a long-lived token, which is what this request already carries.
    unattendedHint: '',
    prelude: `Purging is confirmed with a two-factor code for ${email || 'your account'} on ${portalUrl}.`
  }
);

// What a personal token presents to the Portal's API: its two-factor session when it needs one
// -- the one kept on the portal, or one started now with a code -- and itself when it needs none.
const personalCredential = async ({ portalUrl, settings, otpCode, interactive }) => {
  const session = await ensureSession({
    portalUrl, instanceUrl: settings.url, token: settings.token, email: settings.email, otpCode, interactive
  });
  return session?.token || settings.token;
};

// With at most one code asked for. A session started a moment ago is the confirmation, and a code
// sent along with it (--otp-code, which also started the session) is ignored by the Portal; with
// an older session, or a token that needs none, the Portal asks for a code and it goes with the
// request.
//
// A session the Portal no longer accepts is forgotten, so that the next run starts a new one, and
// the command ends there saying so: as with a bound token an instance refuses
// (Gateway#boundTokenEnded), it is not worked around.
const purgeWithPersonalToken = async ({ portalUrl, settings, instance, otpCode, interactive }) => {
  const credential = await personalCredential({ portalUrl, settings, otpCode, interactive });
  try {
    return await requestPurge({
      portalUrl, token: credential, instance, email: settings.email, otpCode, interactive,
      onRefusal: error => (namesNoReason(error) ? new CredentialRefused(credential) : error)
    });
  } catch (error) {
    const sessionRefused = error?.name === 'CredentialRefused' && credential !== settings.token;
    if (sessionRefused) clearSession(settings.url, portalUrl, settings.token);
    throw error;
  }
};

// What to do about a credential of a personal token the Portal turned down, which depends on
// which one it was and where it is kept.
const refusedPersonalToken = (error, { portalUrl, settings }) => {
  if (error?.credential && error.credential === process.env[SESSION_TOKEN_ENV_VAR]) {
    return `${portalUrl} did not accept the two-factor session in ${SESSION_TOKEN_ENV_VAR}: it is expired or revoked. ` +
      'Unset it to be asked for a code, or set one that is still live.';
  }
  // The rejected credential was the cached two-factor session, not the personal token itself:
  // the Portal accepted the token earlier in this run (findCoveredInstance). The session has
  // already been removed from storage by purgeWithPersonalToken.
  if (error?.credential && error.credential !== settings.token) {
    return `${portalUrl} did not accept the two-factor session kept for this token, so nothing was purged. ` +
      'It has been cleared: run the command again to start a new one.';
  }

  return `The personal token was refused by ${portalUrl} -- it is expired or revoked. ` +
    (settings.portal ? `Renew it with: ${renewPortalCommand(settings.portal)}` : 'Create a new one on the Partner Portal Tokens page.');
};

const serverMessages = (error) => {
  const errors = error?.response?.body?.errors;
  return Array.isArray(errors) ? errors.filter(message => typeof message === 'string' && message) : [];
};

// What a refusal by the Portal means to whoever ran the command. A network failure, a two-factor
// failure and a token refused for its scopes are explained by reportCommandError already.
const explain = (error, { portalUrl, environment, settings }) => {
  if (error?.name === 'CredentialRefused') return new PurgeDeletedError(refusedPersonalToken(error, { portalUrl, settings }));
  if (error?.name !== 'StatusCodeError') return error;
  if (isTokenRefusal(error)) {
    // Named in the refusal, which would otherwise name the Portal the request went to.
    error.instance = settings.url;
    return error;
  }

  if (error.statusCode === 401 && usesPersonalToken(settings)) {
    return new PurgeDeletedError(refusedPersonalToken(error, { portalUrl, settings }));
  }
  if (error.statusCode === 401) {
    return new PurgeDeletedError(`${portalUrl} did not accept the token of this environment. ` +
      `Refresh it with: pos-cli env refresh-token ${environment || '<environment>'}`);
  }
  if (error.statusCode === 404) return new PurgeDeletedError(`${portalUrl} does not support purging soft-deleted data yet.`);

  const messages = serverMessages(error);
  return messages.length ? new PurgeDeletedError(messages.join('. ')) : error;
};

/**
 * @param {string} [environment] name of the environment in .pos (MPKIT_* take precedence, as everywhere)
 * @param {{ otpCode?: string, autoConfirm?: boolean, interactive?: boolean }} options
 * @returns {Promise<{ purged: boolean, instance?: { name: string, uuid: string }, portalUrl?: string }>}
 *   `purged: false` when the confirmation was declined
 */
const purgeDeleted = async (environment, { otpCode, autoConfirm, interactive } = {}) => {
  const settings = storedSettings(environment);
  const personal = usesPersonalToken(settings);

  const portalUrl = portalUrlOf(settings);
  try {
    const instance = await (personal ? findCoveredInstance : findInstance)({ portalUrl, token: settings.token, url: settings.url });
    if (!await confirmPurge({ autoConfirm, interactive, instance, url: settings.url })) return { purged: false };

    const scheduled = personal
      ? await purgeWithPersonalToken({ portalUrl, settings, instance, otpCode, interactive })
      : await requestPurge({ portalUrl, token: settings.token, instance, email: settings.email, otpCode, interactive });

    // The Portal's answer names the instance, which a personal token had only the uuid of.
    return { purged: true, instance: { ...scheduled?.data?.instance, ...instance }, portalUrl };
  } catch (error) {
    throw explain(error, { portalUrl, environment, settings });
  }
};

export default purgeDeleted;
export { PurgeDeletedError };
