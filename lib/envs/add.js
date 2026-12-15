import logger from '../logger.js';
import * as validate from '../validators/index.js';
import { storeEnvironment, deviceAuthorizationFlow } from '../environments.js';
import { passwordLogin } from './passwordLogin.js';
import Portal from '../portal.js';
import { getPortal, missingPortalMessage, renewPortalCommand } from '../portals.js';
import { isPersonalToken, portalSetupAdvice } from '../personalBinding.js';
import { isPersonalTokenInfo } from '../utils/personalToken.js';
import { portalUrlFromEnv } from '../utils/portalEnv.js';

const DEFAULT_PORTAL_URL = 'https://partners.platformos.com';

const checkParams = (env, params) => {
  if (params.email) validate.email(params.email);

  if (params.url.slice(-1) != '/') {
    params.url = params.url + '/';
  }
  validate.url(params.url);
};

const saveToken = (settings, token) => {
  storeEnvironment(Object.assign(settings, { token: token }));
  logger.Success(`Environment ${settings.url} as ${settings.environment} has been added successfully.`);
};

/**
 * `env add <env> --url <site> --portal <name>`: an environment that uses the portal's
 * personal token instead of a token for this instance alone.
 *
 * A personal token reaches many instances, so it is not sent to the URL before the Portal
 * confirms that the URL's host belongs to one of them: a mistyped or hostile URL would
 * otherwise receive a credential for all the rest. The Portal answers for instances the
 * token covers only, by host. Only the URL and the portal's name are stored: the URL picks
 * the instance on every request, and the instance checks the token against its own uuid.
 */
const addPortalEnv = async (environment, params) => {
  if (params.token || params.email) {
    throw new Error('--portal uses the portal\'s personal token, so it cannot be combined with --token or --email.');
  }

  const portal = getPortal(params.portal);
  if (!portal) throw new Error(missingPortalMessage(params.portal));

  const host = new URL(params.url).hostname;
  let info;
  try {
    info = await Portal.tokenInfo({ portalUrl: portal.url, token: portal.token, instanceHost: host });
  } catch (error) {
    if (error?.statusCode === 401) {
      throw new Error(`The token of portal ${params.portal} is no longer valid (expired or revoked). ` +
        `Run ${renewPortalCommand(params.portal)}.`);
    }
    throw error;
  }

  if (!isPersonalTokenInfo(info)) {
    throw new Error(`The Partner Portal at ${portal.url} did not recognise portal ${params.portal}'s token as a personal token.`);
  }
  if (!info.resource_uuid) {
    throw new Error(`${host} is not an instance that portal ${params.portal}'s token reaches on ${portal.url}. ` +
      'Use the instance\'s system URL -- the one under its stack\'s own domain, never a custom domain -- and check that ' +
      'a rule of the token covers the instance (on your Tokens page).');
  }

  storeEnvironment({ environment, url: params.url, portal: params.portal });
  const scopes = Array.isArray(info.scopes_granted) ? info.scopes_granted.join(' ') : 'full access';
  logger.Success(`Environment ${params.url} as ${environment} has been added, using portal ${params.portal} (${scopes}).`);
};

// A personal token reaches many instances: it is kept out of .pos, which is shared far more freely.
const personalTokenRefusal = (environment, url) =>
  'This is a Partner Portal personal token, which pos-cli does not store in .pos.\n' +
  `  On this machine, let pos-cli make and keep one for you: ${portalSetupAdvice(environment, url)}\n` +
  '  In a script or CI, hand this one over in the environment instead:\n' +
  `    MPKIT_URL=${url} MPKIT_TOKEN=<token> pos-cli <command>`;

const addEnv = async (environment, params) => {
  logger.Debug(`[addEnv] Adding environment: ${environment}`);
  logger.Debug(`[addEnv] URL: ${params.url}`);

  checkParams(environment, params);
  if (params.portal) return addPortalEnv(environment, params);
  if (isPersonalToken(params.token)) throw new Error(personalTokenRefusal(environment, params.url));

  // The flag names the portal for this one environment, so it wins over anything ambient:
  // PARTNER_PORTAL_HOST used to beat it, which stored a portal other than the one typed on
  // the command line, without a word. Then the override, then the PARTNER_PORTAL_URL
  // default, then the public portal — stored explicitly, as it always was. Exported so
  // Portal.url() asks the same portal the environment is about to be stored against.
  const partnerPortalUrl = params.partnerPortalUrl || portalUrlFromEnv() || DEFAULT_PORTAL_URL;
  process.env.PARTNER_PORTAL_HOST = partnerPortalUrl;
  logger.Debug(`[addEnv] Partner Portal URL: ${partnerPortalUrl}${params.partnerPortalUrl ? ' (--partner-portal-url)' : ''}`);

  const settings = {
    url: params.url,
    environment: environment,
    email: params.email,
    partner_portal_url: partnerPortalUrl
  };

  let token;
  if (params.token) {
    token = params.token;
  } else if (!params.email){
    token = await deviceAuthorizationFlow(params.url);
  } else {
    token = await passwordLogin({ email: params.email, url: params.url, otpCode: params.otpCode });
  }

  if (token) {
    logger.Debug('[addEnv] Token obtained, length: ' + (token?.length || 0));
    saveToken(settings, token);
  } else {
    logger.Debug('[addEnv] ERROR: Token is falsy, cannot save environment');
  }
};

export default addEnv;
