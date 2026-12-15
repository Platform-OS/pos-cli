import { program } from '../lib/program.js';
import { fetchSettings, settingsFromDotPos } from '../lib/settings.js';
import files from '../lib/files.js';
import { renewPortalCommand } from '../lib/portals.js';
import refreshToken from '../lib/envs/refreshToken.js';
import { partnerPortalEnv } from '../lib/portal.js';
import { reportCommandError } from '../lib/reportCommandError.js';

program
  .name('pos-cli env refresh-token')
  .arguments('[environment]', 'name of environment. Example: staging')
  .option(
    '--otp-code <otpCode>',
    'two-factor code (or a recovery code) for accounts with 2FA enabled. Can also be set as POS_PORTAL_OTP_CODE. Only used by environments that store an email; you are prompted for one when it is missing'
  )
  .action(async (environment, params) => {
    try {
      // A portal environment holds no token of its own: its portal's is the one to renew, and
      // binding first would only fail on the token being renewed.
      const entry = (files.getConfig() || {})[environment];
      if (entry?.portal) {
        throw new Error(`${environment} uses the token of portal ${entry.portal}. Renew that one with: ${renewPortalCommand(entry.portal)}`);
      }
      // The entry being refreshed is the one rewritten, so a named environment is read from
      // .pos even when MPKIT_* is exported. fetchSettings answers from MPKIT_* first, which
      // refreshed the token of whatever instance those variables named and then stored it
      // under this name, replacing the entry's url and dropping its partner_portal_url.
      const authData = (environment && settingsFromDotPos(environment)) || await fetchSettings(environment);
      // Portal.url(), which both login flows ask, reads only the environment: without this
      // an instance stored with its own partner_portal_url refreshes against the public portal.
      Object.assign(process.env, partnerPortalEnv(authData));
      await refreshToken(environment, authData, { otpCode: params.otpCode });
    } catch (e) {
      await reportCommandError(e);
      process.exit(1);
    }
  });

program.parse(process.argv);
