import prompts from 'prompts';
import Portal from '../portal.js';
import logger from '../logger.js';
import { settingsFromDotPos, settingsFromEnv } from '../settings.js';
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
 * The code confirms this one request. A two-factor session the environment already holds does
 * not stand in for it: that says a code was typed some hours ago, not that someone means this now.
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
// personal token to the instance first -- a Portal round trip, and possibly a prompt -- for a
// command that then cannot use it.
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

// The Portal has no scope for this, so it refuses every personal token, an administrator one
// included. Said here, before any request, with what works instead.
const refusePersonalToken = (settings) => {
  if (!settings.portal && !isPersonalToken(settings.token)) return;

  throw new PurgeDeletedError(
    'A personal token cannot purge soft-deleted data yet: the Partner Portal has no scope for it.\n' +
    'Use the Danger zone page of the instance on the Partner Portal, or an environment with a token of its own ' +
    `(pos-cli env add <environment> --url ${settings.url}, without --portal).`
  );
};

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

// Refused rather than assumed where nobody can be asked: --auto-confirm is how a script says yes.
const confirmPurge = async ({ autoConfirm, interactive = Boolean(process.stdin.isTTY), instance, url }) => {
  if (autoConfirm) return true;
  if (!interactive) {
    throw new PurgeDeletedError('Refusing to purge without confirmation in non-interactive mode. Re-run with --auto-confirm.');
  }

  await logger.Warn(`You are about to permanently remove the soft-deleted records and users of ${instance.name} (${url}).`);
  await logger.Warn('They are otherwise kept for 30 days after their deletion. This cannot be undone.');
  const response = await prompts({ type: 'confirm', name: 'confirmed', message: 'Purge them now?', initial: false });
  return !!response.confirmed;
};

const serverMessages = (error) => {
  const errors = error?.response?.body?.errors;
  return Array.isArray(errors) ? errors.filter(message => typeof message === 'string' && message) : [];
};

// What a refusal by the Portal means to whoever ran the command. A network failure, a two-factor
// failure and a token refused for its scopes are explained by reportCommandError already.
const explain = (error, { portalUrl, environment }) => {
  if (error?.name !== 'StatusCodeError' || isTokenRefusal(error)) return error;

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
  refusePersonalToken(settings);

  const portalUrl = normalizeBaseUrl(resolvePortalUrl(settings.partner_portal_url) || Portal.url());
  try {
    const instance = await findInstance({ portalUrl, token: settings.token, url: settings.url });
    if (!await confirmPurge({ autoConfirm, interactive, instance, url: settings.url })) return { purged: false };

    await withTwoFactor(
      code => Portal.purgeSoftDeleted({ portalUrl, token: settings.token, instanceUuid: instance.uuid, otpCode: code }),
      {
        otpCode,
        interactive,
        // The default advice is a long-lived token, which is what this request already carries.
        unattendedHint: '',
        prelude: `Purging is confirmed with a two-factor code for ${settings.email || 'your account'} on ${portalUrl}.`
      }
    );

    return { purged: true, instance, portalUrl };
  } catch (error) {
    throw explain(error, { portalUrl, environment });
  }
};

export default purgeDeleted;
export { PurgeDeletedError };
