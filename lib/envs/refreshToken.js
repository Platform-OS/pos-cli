import logger from '../logger.js';
import { storeEnvironment, deviceAuthorizationFlow } from '../environments.js';
import { passwordLogin } from './passwordLogin.js';
import { resolvePortalUrl } from '../utils/portalEnv.js';

const refreshToken = async (environment, authData, { otpCode } = {}) => {
  let token;

  if (!authData.email) {
    token = await deviceAuthorizationFlow(authData.url);
  } else {
    token = await passwordLogin({ email: authData.email, url: authData.url, otpCode });
  }

  if (token) {
    // Stored beside the token is the portal that minted it, which is not always the one .pos
    // had: PARTNER_PORTAL_HOST overrides it, and PARTNER_PORTAL_URL fills in when there was
    // none. Keeping the old value would leave a token from one portal filed under another,
    // and every later two-factor step-up for this environment would present it to the wrong
    // one. Undefined stays undefined: nothing chose a portal, so nothing is pinned.
    const partner_portal_url = resolvePortalUrl(authData.partner_portal_url);
    storeEnvironment({ ...authData, environment, token, partner_portal_url });
    logger.Success(`Token for ${authData.url} as ${environment} has been refreshed successfully.`);
  } else {
    logger.Warn('Could not obtain a new token. Your existing token has not been changed.');
  }

  return token;
};

export default refreshToken;
