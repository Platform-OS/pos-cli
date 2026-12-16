import { apiRequest } from './apiRequest.js';
import logger from './logger.js';
import { normalizeBaseUrl } from './utils/url.js';
import { portalUrlFromEnv, resolvePortalUrl } from './utils/portalEnv.js';

/**
 * The PARTNER_PORTAL_HOST entry to spread into a command's exported environment, or `{}`
 * when there is nothing to export.
 *
 * `sync`, `deploy` and `gui serve` all rebuild a child environment from MARKETPLACE_*
 * variables, and watch.js, push.js and the GUI server rebuild their Gateway settings from
 * those — losing the environment's partner_portal_url on the way. A Gateway recovers it
 * from .pos by URL, but Portal.url(), which every other portal call reads, cannot, so a
 * private-stack instance would step up against the public portal without this.
 * `env refresh-token` uses it for the same reason: both of its login flows ask Portal.url().
 *
 * One helper because the precedence has to be the same in every command that uses it, and
 * it is resolvePortalUrl's (lib/utils/portalEnv.js): PARTNER_PORTAL_HOST overrides what .pos
 * stored, and PARTNER_PORTAL_URL only fills in when .pos stored nothing. And it is omitted
 * rather than set to undefined, because process.env stringifies — assigning undefined
 * stores the literal "undefined", which Portal.url() and the Gateway would both read back as
 * a real portal URL.
 */
const partnerPortalEnv = (authData = {}) => {
  const host = resolvePortalUrl(authData.partner_portal_url);
  return host ? { PARTNER_PORTAL_HOST: host } : {};
};

// Every call below is a lookup or a token exchange against a JSON API, so none of them has
// a reason to run for minutes. This is a ceiling on a connection that stalled, not a
// latency budget: generous enough that a busy portal or a slow password hash is never cut
// off, short enough that a dead socket is reported while the operator is still watching.
// Without it these inherit undici's five-minute defaults, which read as a hung command.
const REQUEST_TIMEOUT = 30000;

// A caller that repeats -- the module publish poll -- passes a shorter one, since a check
// that has not answered by the time the next is due has been overtaken by it.
const portalRequest = (options) => apiRequest({ timeout: REQUEST_TIMEOUT, ...options });

// The OAuth client id the Partner Portal issues personal tokens under.
const PERSONAL_TOKENS_CLIENT_ID = 'partner-portal-personal-tokens';

const Portal = {
  // Without a trailing slash, since every caller appends a path that starts with one. The
  // value is often one an operator typed — `env add --partner-portal-url`, an exported
  // variable — and `https://portal.example.com/` would otherwise be asked for
  // `//oauth/authorize_device`, which a proxy can answer 404: "instance not registered".
  url: () => {
    return normalizeBaseUrl(portalUrlFromEnv() || 'https://partners.platformos.com');
  },

  // otpCode travels in its own header rather than as a third colon-delimited field of
  // UserAuthorization: a password may contain a colon, and there would be no telling which
  // segment was which.
  login: (email, password, url, otpCode) => {
    logger.Debug('Portal.login ' + email + ' to ' + Portal.url());

    const headers = { UserAuthorization: `${email}:${password}`, InstanceDomain: url };
    if (otpCode) headers.UserOtpCode = otpCode;

    return portalRequest({
      uri: `${Portal.url()}/api/user_tokens`,
      headers
    });
  },
  jwtToken: (email, password, otpCode) => {
    const formData = { email: email, password: password };
    if (otpCode) formData.otp_code = otpCode;

    return portalRequest({
      method: 'POST',
      uri: `${Portal.url()}/api/authenticate`,
      formData
    });
  },
  // What the Portal knows about a token, including whether its holder must prove a second
  // factor before deploying and whether they already have. The Instance asks this same
  // endpoint when it validates the token, so both sides read one verdict.
  // With instanceUuid the Portal answers for that instance: a personal token's scopes come
  // back as they apply there (narrowed where its owner may only read).
  // With instanceHost instead, a personal token is asked whether it reaches the instance
  // serving that host (`pos-cli env add --portal` binds an environment this way, before it
  // ever sends the token there): resource_uuid comes back as that instance's uuid, or null.
  tokenInfo: ({ portalUrl, token, instanceUuid, instanceHost }) => {
    const base = normalizeBaseUrl(portalUrl || Portal.url());
    const params = instanceUuid ? { instance_uuid: instanceUuid } : instanceHost ? { instance_host: instanceHost } : null;
    const query = params ? `?${new URLSearchParams(params)}` : '';

    return portalRequest({
      method: 'GET',
      uri: `${base}/oauth/token/info${query}`,
      headers: { Authorization: `Bearer ${token}` }
    });
  },

  // Exchanges a credential the caller already holds for a short-lived two-factor session
  // an Instance will accept for a deploy. Deliberately a Portal call and not an Instance
  // one: Instances run tenant-authored code, so a code that travelled through one could be
  // harvested and replayed inside the thirty seconds it stays valid.
  twoFactorSession: ({ portalUrl, token, instanceDomain, otpCode }) => {
    const base = normalizeBaseUrl(portalUrl || Portal.url());
    logger.Debug(`[Portal.twoFactorSession] Requesting a session from ${base} for ${instanceDomain}`);

    return portalRequest({
      method: 'POST',
      uri: `${base}/api/two_factor_session`,
      headers: { Authorization: `Bearer ${token}` },
      body: { instance_domain: instanceDomain, otp_code: otpCode || undefined }
    });
  },

  // The instances the token's holder can read that serve this domain: how a command that knows
  // an instance by its URL learns the uuid the Portal knows it by.
  findInstancesByDomain: ({ portalUrl, token, domain }) => {
    const base = normalizeBaseUrl(portalUrl || Portal.url());

    return portalRequest({
      method: 'GET',
      uri: `${base}/api/instances/search?${new URLSearchParams({ domain })}`,
      headers: { Authorization: `Bearer ${token}` }
    });
  },

  // Asks the Portal to have an instance's soft-deleted records and users removed now. A Portal
  // call and not an Instance one: the Portal is where the owner is checked, the request is
  // recorded and the code is verified -- and a code must never travel through an Instance.
  purgeSoftDeleted: ({ portalUrl, token, instanceUuid, otpCode }) => {
    const base = normalizeBaseUrl(portalUrl || Portal.url());
    logger.Debug(`[Portal.purgeSoftDeleted] Asking ${base} to purge ${instanceUuid}`);

    return portalRequest({
      method: 'POST',
      uri: `${base}/api/instances/${encodeURIComponent(instanceUuid)}/purge_soft_deleted`,
      headers: { Authorization: `Bearer ${token}` },
      body: { otp_code: otpCode || undefined }
    });
  },
  findModules: (token, name) => {
    return portalRequest({
      method: 'GET',
      uri: `${Portal.url()}/api/pos_modules/?modules=${name}`,
      headers: { Authorization: `Bearer ${token}` }
    });
  },
  moduleVersions(modules, registryUrl) {
    const base = registryUrl || Portal.url();
    return portalRequest({
      uri: `${base}/api/pos_modules?modules=${modules.join(',')}`
    });
  },
  createVersion: (token, url, name, posModuleId) => {
    return portalRequest({
      method: 'POST',
      uri: `${Portal.url()}/api/pos_modules/${posModuleId}/pos_module_versions`,
      body: { pos_module_version: { archive: url, name: name } },
      headers: { Authorization: `Bearer ${token}` }
    });
  },
  // `options` carries the publish poll's own, shorter timeout; see lib/modules.js.
  moduleVersionStatus: (token, posModuleId, moduleVersionId, options = {}) => {
    return portalRequest({
      method: 'GET',
      uri: `${Portal.url()}/api/pos_modules/${posModuleId}/pos_module_versions/${moduleVersionId}`,
      headers: { Authorization: `Bearer ${token}` },
      ...options
    });
  },
  moduleVersionsSearch: (moduleVersionName, registryUrl) => {
    const base = registryUrl || Portal.url();
    return portalRequest({
      method: 'GET',
      uri: `${base}/api/pos_module_version?name=${moduleVersionName}`
    });
  },
  requestDeviceAuthorization: (instanceDomain) => {
    logger.Debug(`[Portal.requestDeviceAuthorization] Sending request to ${Portal.url()}/oauth/authorize_device`);
    logger.Debug(`[Portal.requestDeviceAuthorization] Instance domain: ${instanceDomain}`);
    return portalRequest({
      method: 'POST',
      uri: `${Portal.url()}/oauth/authorize_device`,
      formData: {
        domain: instanceDomain
      },
      json: true
    });
  },
  // `pos-cli portal add`: a device flow that ends in a personal token the user chooses on the
  // Portal's token form, rather than in a token for one instance.
  requestPersonalTokenDevice: ({ portalUrl, clientName }) => {
    const base = normalizeBaseUrl(portalUrl);
    return portalRequest({
      method: 'POST',
      uri: `${base}/oauth/personal_token/device`,
      formData: { client_name: clientName },
      json: true
    });
  },
  fetchPersonalToken: ({ portalUrl, deviceCode }) => {
    const base = normalizeBaseUrl(portalUrl);
    return portalRequest({
      method: 'POST',
      uri: `${base}/oauth/personal_token/device/token`,
      formData: { device_code: deviceCode },
      json: true
    });
  },
  // Trades a personal token (or its two-factor session) for one bound to the instance serving
  // instanceHost, which is the only form an instance accepts a personal token in (personalBinding.js).
  bindPersonalToken: ({ portalUrl, token, instanceHost }) => {
    const base = normalizeBaseUrl(portalUrl);
    return portalRequest({
      method: 'POST',
      uri: `${base}/api/personal_token/bind`,
      headers: { Authorization: `Bearer ${token}` },
      formData: { instance_host: instanceHost },
      json: true
    });
  },
  // RFC 7009. The personal tokens' application is a public client, and the Portal revokes a
  // personal token's two-factor sessions with it and has every stack drop its cached verdict.
  revokePersonalToken: ({ portalUrl, token }) => {
    const base = normalizeBaseUrl(portalUrl);
    return portalRequest({
      method: 'POST',
      uri: `${base}/oauth/revoke`,
      formData: { token, client_id: PERSONAL_TOKENS_CLIENT_ID },
      json: true
    });
  },
  fetchDeviceAccessToken: (deviceCode) => {
    logger.Debug(`[Portal.fetchDeviceAccessToken] Fetching access token from ${Portal.url()}/oauth/device_token`);
    return portalRequest({
      method: 'POST',
      uri: `${Portal.url()}/oauth/device_token`,
      formData: {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: deviceCode
      },
      json: true
    });
  }
};

export default Portal;
export { partnerPortalEnv };
