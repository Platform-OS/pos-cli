import fs from 'fs';

import logger from './logger.js';
import { getPortal, missingPortalMessage } from './portals.js';
import { bindToInstance, isPersonalToken } from './personalBinding.js';
import files from './files.js';
import dir from './directories.js';
import { moduleConfigFileName, moduleManifestFileName } from './modules.js';

// Fields in pos-module.json that are structural metadata, not template substitution values.
// Returning these as mustache context would corrupt templates: object values render as
// "[object Object]" when interpolated, and mustache also treats objects as sections.
const POS_MODULE_STRUCTURAL_KEYS = new Set(['dependencies', 'devDependencies', 'registries']);

// Strips structural pos-module.json fields so only scalar substitution values remain.
// Preserves name, machine_name, version, repository_url, and any custom scalar fields.
const extractTemplateValues = (manifest) =>
  Object.fromEntries(
    Object.entries(manifest).filter(([k]) => !POS_MODULE_STRUCTURAL_KEYS.has(k))
  );

// Loads the pos-module.json scalar values for a module directory (or root for dev workflow).
// Returns {} when no pos-module.json is found.
const posModuleScalars = (module) => {
  const modManifestPath = `${dir.MODULES}/${module}/${moduleManifestFileName}`;
  if (fs.existsSync(modManifestPath)) {
    return extractTemplateValues(files.readJSON(modManifestPath, { exit: false }) || {});
  }

  // Module repo development: root pos-module.json when machine_name matches.
  if (fs.existsSync(moduleManifestFileName)) {
    const rootManifest = files.readJSON(moduleManifestFileName, { exit: false }) || {};
    if (rootManifest.machine_name === module) return extractTemplateValues(rootManifest);
  }

  return {};
};

const loadSettingsFileForModule = module => {
  // Base: scalar fields from pos-module.json (machine_name, version, name, …).
  // These are module metadata that templates can reference without duplication.
  const base = posModuleScalars(module);

  // Overlay: template-values.json adds installation-specific parameters and can override
  // the base values. Consuming apps only need to specify what differs from the manifest.
  const templatePath = `${dir.MODULES}/${module}/${moduleConfigFileName}`;
  if (fs.existsSync(templatePath)) {
    const overlay = files.readJSON(templatePath, { exit: false }) || {};
    return { ...base, ...overlay };
  }

  return base;
};

// The command's --otp-code, read off the commander program most callers pass as options.
const otpCodeOf = (options) => (typeof options?.opts === 'function' ? options.opts().otpCode : options?.otpCode);

const fetchSettings = async (environment, options = {}) => {
  const { exit = true } = options;
  let settings;
  try {
    const fromEnv = settingsFromEnv();
    if (!fromEnv) warnPartialEnv();
    settings = fromEnv || settingsFromDotPos(environment);
    // A personal token is never sent to an instance: the command gets one bound to it.
    if (settings) settings = await bindToInstance(settings, fromEnv ? null : environment, { otpCode: otpCodeOf(options) });
  } catch (error) {
    if (!exit) throw error;
    await logger.Error(error.message);
    process.exit(1);
  }
  if (settings) return settings;

  // Long-lived callers (e.g. the MCP server) pass { exit: false } so an
  // unresolved environment is a recoverable miss they can turn into a caught
  // error — never a process.exit that would tear down the whole server. CLI
  // callers keep the default exit:true for the usual "print message and die".
  if (!exit) return null;

  if (environment) {
    await logger.Error(`No settings for ${environment} environment, please see pos-cli env add`);
  } else {
    await logger.Error('No environment specified, please pass environment for a command `pos-cli <command> [environment]`');
  }

  // Ensure process exits (logger.Error should exit, but this is a safeguard)
  process.exit(1);
};

const MPKIT_VARS = ['MPKIT_URL', 'MPKIT_EMAIL', 'MPKIT_TOKEN'];

// MPKIT_URL + MPKIT_TOKEN, and MPKIT_EMAIL for a token for one instance -- which sends it as
// `From:` and has always needed it. A personal token (PERSONAL_TOKEN_PREFIXES) does not: the Portal
// knows whose it is, and the email only labels the two-factor prompt.
const settingsFromEnv = () => {
  const { MPKIT_URL: url, MPKIT_EMAIL: email, MPKIT_TOKEN: token } = process.env;
  if (!url || !token) return;
  if (email) return { url, email, token };
  if (isPersonalToken(token)) return { url, token };
};

// Some MPKIT_* set, but not enough for settingsFromEnv: the command falls back to .pos, and
// without a word it would run against whatever instance .pos names, with that environment's
// credentials, while the operator believes it uses the ones they exported.
// Called only when settingsFromEnv found nothing: with URL and token both set, only the email
// can be missing; otherwise whichever of them is.
const warnPartialEnv = () => {
  const set = MPKIT_VARS.filter((name) => process.env[name]);
  if (set.length === 0) return;

  const { MPKIT_URL: url, MPKIT_TOKEN: token } = process.env;
  const missing = url && token ? ['MPKIT_EMAIL'] : ['MPKIT_URL', 'MPKIT_TOKEN'].filter((name) => !process.env[name]);
  const are = (names) => (names.length === 1 ? 'is' : 'are');
  logger.Warn(`${set.join(', ')} ${are(set)} set, but ${missing.join(' and ')} ${are(missing)} not, ` +
    'so they are ignored and the environment comes from .pos.');
};

// What a command hands the processes and modules it starts (MARKETPLACE_*): the settings
// fetchSettings resolved -- for a personal token, the token bound to this instance, never the
// personal one. An email that is not there is left out rather than written: process.env turns
// undefined into the string "undefined", which would then go out as `From:`.
const marketplaceEnv = (settings) => ({
  MARKETPLACE_TOKEN: settings.token,
  MARKETPLACE_URL: settings.url,
  ...(settings.email ? { MARKETPLACE_EMAIL: settings.email } : {})
});

// Own properties only: an environment named `constructor` or `toString` would otherwise resolve to
// something from Object.prototype instead of to nothing.
const settingsFromDotPos = (env) => {
  const config = files.getConfig();
  const entry = config && Object.hasOwn(config, env) ? config[env] : undefined;
  return entry?.portal ? settingsFromPortal(entry) : entry;
};

// An environment added with --portal names a portal (portals.js) instead of holding a token:
// the token, the account's email and the Partner Portal's URL all come from there, so one
// personal token serves every environment that names it. Throws when the portal is not on
// this machine -- a .pos copied from a colleague, or a portal removed since.
const settingsFromPortal = (entry) => {
  const portal = getPortal(entry.portal);
  if (!portal) throw new Error(missingPortalMessage(entry.portal));

  return { ...entry, token: portal.token, email: entry.email || portal.email, partner_portal_url: portal.url };
};

export { fetchSettings, loadSettingsFileForModule, marketplaceEnv, settingsFromDotPos, settingsFromEnv };
