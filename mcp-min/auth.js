// Shared authentication utilities for mcp-min tools
import files from '../lib/files.js';
import { settingsFromDotPos, settingsFromEnv } from '../lib/settings.js';
import { bindToInstance } from '../lib/personalBinding.js';
import { renewPortalCommand } from '../lib/portals.js';
import { mask } from './redact.js';
import { ToolError } from './tool-error.js';

const settings = { settingsFromDotPos };

/** For `meta.auth.token`, so a caller can tell which credential was used. The log's rule, imported
 * rather than restated, so the two cannot disagree. */
export function maskToken(token) {
  if (!token) return token;
  return mask(token);
}

/** The `source` a resolved `.pos` environment carries, and the name inside it. */
const DOT_POS_SOURCE = /^\.pos\((.+)\)$/;

/**
 * How a rejected stored token is fixed. Only for a `.pos` credential, the only one the command
 * rewrites: explicit params came from the caller and `MPKIT_*` is the server's own environment.
 *
 * `runBy` is part of the advice — without it an agent holding a shell runs the command itself and
 * hangs on its password prompt, which is why `refresh-token` is not an MCP tool.
 *
 * @returns {{command: string, runBy: string}|undefined}
 */
export function refreshTokenRemedy(auth) {
  const env = DOT_POS_SOURCE.exec(auth?.source ?? '')?.[1];
  if (!env) return undefined;

  // A portal environment holds no token of its own; `env refresh-token` refuses it and names this.
  if (auth.portal) {
    return {
      command: renewPortalCommand(auth.portal),
      runBy: 'a person at a terminal: it opens the Partner Portal in a browser to approve a new token'
    };
  }

  return {
    command: `pos-cli env refresh-token ${env}`,
    runBy: 'a person at a terminal: it asks for a password and a second factor'
  };
}

/**
 * Resolve authentication from params, falling back through:
 *   1. Explicit params (url + email + token)
 *   2. Named .pos environment (params.env)
 *   3. MPKIT_* environment variables
 *   4. First environment in .pos config
 *
 * A named environment beats MPKIT_* and does not fall back to it: the caller said which instance
 * they meant. The order is the contract — `__tests__/auth.env-resolve.test.js` pins each step and
 * checks this list against what the function does.
 *
 * `ctx.mayChangeInstance` guards step 4 only (see `requireNamedInstance`). `runTool` sets it from
 * the tool's own annotations, so no tool decides this for itself.
 *
 * `options.anonymous` relaxes step 1 alone, for a tool that sends no credentials: see `resolve`.
 * Every other step, and the guard, are unchanged.
 *
 * @returns {Promise<{url, email?, token?, source}>}
 */
export async function resolveAuth(params, ctx = {}, options = {}) {
  let auth = await resolve(params, ctx, options);
  // A personal token is never sent to an instance: tools get one bound to it, as the CLI does in
  // fetchSettings (lib/personalBinding.js). An anonymous tool sends no credential at all.
  if (!options.anonymous) auth = { ...(await bindToInstance(auth, environmentOf(auth.source))), source: auth.source };
  // `runTool` builds meta.auth from this. Recording it here is what lets a tool stop assembling
  // the same masked block itself, and keeps it out of the thirteen that used to.
  //
  // An anonymous tool reports only the host. Resolution still reads a named environment, so the
  // credential is in hand — but it is never sent, and publishing it said the opposite of the
  // tool's own description. Stripped here rather than at the call site, so a second anonymous
  // tool cannot forget to.
  ctx.resolvedAuth = options.anonymous ? { url: auth.url, source: auth.source } : auth;
  return auth;
}

// The .pos environment a resolved credential came from (`.pos(staging)`), where a bound token
// is kept; null for MPKIT_* and explicit params, whose bound tokens are kept in memory.
function environmentOf(source) {
  return /^\.pos\((.*)\)$/.exec(source || '')?.[1] || null;
}

async function resolve(params, ctx, { anonymous = false } = {}) {
  const settingsModule = ctx.settings || settings;
  const filesModule = ctx.files || files;

  // Priority 1: Explicit params
  if (params?.url && params?.email && params?.token) {
    return { url: params.url, email: params.email, token: params.token, source: 'params' };
  }

  // A tool that sends no credentials needs the host and nothing else. Demanding the other two of
  // it was ceremony that stopped nothing — they are never checked against anything, so any three
  // strings satisfied it — while blocking the honest case: pointing `page-fetch` at an instance
  // you have a URL for and no account on.
  if (anonymous && params?.url) {
    return { url: params.url, source: 'params' };
  }

  // Two of the three would otherwise name one instance and resolve a different one from `.pos`.
  const explicit = ['url', 'email', 'token'].filter(name => params?.[name]);
  if (explicit.length > 0) {
    const missing = ['url', 'email', 'token'].filter(name => !params?.[name]);
    throw ToolError.input('INCOMPLETE_CREDENTIALS', `Explicit credentials need url, email and token together; missing: ${missing.join(', ')}`);
  }

  // Priority 2: read from `.pos` and nowhere else. `fetchSettings`, the CLI's resolver, answers
  // from MPKIT_* first — deliberately, since CI exports those and names an environment on the
  // command line — but here the name is the instruction, so an unknown one is an error rather
  // than a quiet redirect to whatever those variables point at.
  if (params?.env) {
    const found = fromDotPos(settingsModule, filesModule, params.env);
    if (found?.url && found?.token) return { ...found, source: `.pos(${params.env})` };
    // The entry is there but unusable: the file needs fixing, which is not something the caller
    // can do by changing an argument.
    if (found) throw ToolError.project('ENV_INCOMPLETE', `Environment '${params.env}' in .pos has no url and token`);
    throw envNotFound(params.env, filesModule);
  }

  // Priority 3: MPKIT_* environment variables
  const fromEnv = settingsFromEnv();
  if (fromEnv) return { ...fromEnv, source: 'env' };

  // Priority 4: First environment in .pos config
  const conf = filesModule.getConfig();
  const names = conf ? Object.keys(conf) : [];
  const firstEnv = names[0];
  // A portal environment holds no token of its own: it resolves through settingsFromDotPos.
  const first = conf?.[firstEnv]?.portal ? fromDotPos(settingsModule, filesModule, firstEnv) : conf?.[firstEnv];
  if (first?.url && first?.token) {
    requireNamedInstance(ctx, names, firstEnv);
    return { ...first, source: `.pos(${firstEnv})` };
  }

  throw ToolError.auth('AUTH_MISSING', 'Provide url, email and token, or configure .pos / MPKIT_* environment variables');
}

/**
 * A `.pos` environment's settings. One added with `--portal` names a portal that may not be on
 * this machine — a `.pos` copied from a colleague, or a portal removed since — which
 * `settingsFromDotPos` throws as a plain Error and `classify` would call a defect in pos-cli.
 */
export function fromDotPos(settingsModule, filesModule, name) {
  try {
    return settingsModule.settingsFromDotPos(name);
  } catch (error) {
    const portal = readConfig(filesModule)[name]?.portal;
    if (!portal) throw error;
    throw ToolError.project('PORTAL_MISSING', String(error.message), {
      portal,
      remedy: {
        command: `pos-cli portal add ${portal} --url <partner portal url>`,
        runBy: 'a person at a terminal: it opens the Partner Portal in a browser to approve a token'
      }
    });
  }
}

// Already the error path: an unreadable `.pos` has no names to offer, which is where an empty one
// leaves us too, and neither may replace the error the caller can actually act on.
function readConfig(filesModule) {
  try {
    return filesModule?.getConfig?.() || {};
  } catch {
    return {};
  }
}

/**
 * A name that is not in `.pos`, answered with the names that are: the model cannot read the file,
 * and `ENV_REQUIRED` already answers this way.
 *
 * A remedy only when there is nothing to choose between — with environments configured the list is
 * the fix, and a remedy on every typo is how a field an agent should act on becomes one it skips.
 */
function envNotFound(name, filesModule) {
  const configured = Object.keys(readConfig(filesModule));
  if (configured.length > 0) {
    return ToolError.not_found(
      'ENV_NOT_FOUND',
      `Environment '${name}' is not in .pos. Configured: ${configured.join(', ')}.`,
      { environments: configured }
    );
  }

  // Nothing in `.pos`. Before sending anyone to a terminal, check what resolveAuth would have
  // reached for next: `MPKIT_*` is its step 3, read by the same `settingsFromEnv`.
  // An agent evaluation lost five calls and gave up on deploy-dry-run to this error, deploying
  // blind and destroying two pages, because it was told a person had to run `env add` while
  // working credentials sat in its own environment. An error that names a dead end is worse than
  // no error: it is read as "you cannot proceed from here".
  if (settingsFromEnv()) {
    return ToolError.not_found(
      'ENV_NOT_FOUND',
      `Environment '${name}' is not in .pos, which has no environments configured. MPKIT_URL, MPKIT_EMAIL and MPKIT_TOKEN are set, so omitting env uses the instance they name.`,
      // No remedy: there is no command for anyone to run, and the fix is in the message. A
      // remedy marked for a person here is what stopped the agent.
      { environments: [], credentialsAvailable: 'MPKIT_*' }
    );
  }

  return ToolError.not_found('ENV_NOT_FOUND', `Environment '${name}' is not in .pos, which has no environments configured.`, {
    environments: [],
    remedy: {
      command: `pos-cli env add ${name} --url <instance url>`,
      runBy: 'a person at a terminal: it needs the instance URL and a browser sign-in'
    }
  });
}

/**
 * Step 4 is the only one that names no instance — it takes whichever `.pos` entry is first — so a
 * tool that is not `readOnlyHint` is refused there rather than writing to a guess. One environment
 * is not a guess and is allowed.
 *
 * `required: env` in the schemas would be simpler and wrong: three of the four supported call
 * styles pass no `env`. See CLAUDE.md for why the rule is stated as `readOnlyHint`.
 */
function requireNamedInstance(ctx, names, firstEnv) {
  if (!ctx?.mayChangeInstance || names.length < 2) return;

  throw ToolError.input(
    'ENV_REQUIRED',
    `This call can change an instance and nothing said which one. Pass env — one of: ${names.join(', ')}. `
      + `Without it the call would have gone to ${firstEnv}, only because it is first in .pos.`,
    { environments: names, wouldHaveUsed: firstEnv }
  );
}

/**
 * Run an async function with MARKETPLACE_* set from auth, restoring the originals afterwards.
 *
 * Not concurrency-safe, and this server is concurrent: the variables are process-wide, so two
 * overlapping calls restore each other's values. Pass auth to the lib function instead —
 * `presignUrl`/`presignDirectory` and `lib/assets.js` take it. `sync-file` is the only caller
 * left and should stay the last.
 */
export async function runWithAuth(auth, fn) {
  const saved = {
    MARKETPLACE_URL: process.env.MARKETPLACE_URL,
    MARKETPLACE_TOKEN: process.env.MARKETPLACE_TOKEN,
    MARKETPLACE_EMAIL: process.env.MARKETPLACE_EMAIL
  };

  process.env.MARKETPLACE_URL = auth.url;
  process.env.MARKETPLACE_TOKEN = auth.token;
  process.env.MARKETPLACE_EMAIL = auth.email;

  try {
    return await fn();
  } finally {
    if (saved.MARKETPLACE_URL !== undefined) {
      process.env.MARKETPLACE_URL = saved.MARKETPLACE_URL;
    } else {
      delete process.env.MARKETPLACE_URL;
    }
    if (saved.MARKETPLACE_TOKEN !== undefined) {
      process.env.MARKETPLACE_TOKEN = saved.MARKETPLACE_TOKEN;
    } else {
      delete process.env.MARKETPLACE_TOKEN;
    }
    if (saved.MARKETPLACE_EMAIL !== undefined) {
      process.env.MARKETPLACE_EMAIL = saved.MARKETPLACE_EMAIL;
    } else {
      delete process.env.MARKETPLACE_EMAIL;
    }
  }
}
