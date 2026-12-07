import logger from '../logger.js';
import * as validate from '../validators/index.js';
import { storeEnvironment, deviceAuthorizationFlow } from '../environments.js';
import { passwordLogin } from './passwordLogin.js';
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

const addEnv = async (environment, params) => {
  logger.Debug(`[addEnv] Adding environment: ${environment}`);
  logger.Debug(`[addEnv] URL: ${params.url}`);

  checkParams(environment, params);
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
