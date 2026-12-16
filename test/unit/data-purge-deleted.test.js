/**
 * `pos-cli data purge-deleted`, against a stand-in Partner Portal, asserting what it was asked.
 *
 * Mostly run as a real process: what matters is what reaches the Portal -- with which token,
 * for which instance, carrying which code -- and that nothing reaches it when the command must
 * stop first. The prompt is driven in-process at the end, where a terminal can be stood in for.
 */
import { vi, describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'pos-cli-data-purge-deleted.js');

const UUID = '0b9e5f1c-6d1a-4c3e-9a51-3c1f6f0d2a77';
const INSTANCE = { name: 'my-instance', uuid: UUID };
const HOST = 'my-instance.example.com';
const SEARCH = { request: 'GET /api/instances/search', query: { domain: HOST }, authorization: 'Bearer instance-token' };
const purgeRequest = (body) => ({ request: `POST /api/instances/${UUID}/purge_soft_deleted`, query: {}, authorization: 'Bearer instance-token', body });

// A personal token, and what pos-cli asks the Portal with it.
const ROOT = 'posp_root-token';
const CODE = '123456';
const tokenInfo = (token, query = {}) => ({ request: 'GET /oauth/token/info', query, authorization: `Bearer ${token}` });
const REACHES = tokenInfo(ROOT, { instance_host: HOST });
const NEEDS_SESSION = tokenInfo(ROOT);
const sessionRequest = (body = {}) => ({
  request: 'POST /api/two_factor_session', query: {}, authorization: `Bearer ${ROOT}`, body: { instance_domain: `https://${HOST}`, ...body }
});
const personalPurge = (token, body) => ({ ...purgeRequest(body), authorization: `Bearer ${token}` });

/** The Portal's answers to a purge, as Api::Instances::PurgeSoftDeletedController gives them. */
const confirmedBy = (code) => (body, answer) => {
  if (!body?.otp_code) return answer(401, { error: 'two_factor_required', errors: ['Two-factor code required'] });
  if (body.otp_code !== code) return answer(401, { error: 'two_factor_invalid', errors: ['Invalid two-factor code'] });
  return answer(200, { data: { instance: INSTANCE } });
};

const REQUIRED = [401, { error: 'two_factor_required', errors: ['Two-factor code required'] }];

/**
 * The Portal's answers to a personal token: Oauth::TokenInfoController, Api::TwoFactorSessionsController
 * and, for a purge, Api::BaseController#authorize_personal_token followed by the command.
 */
const answerPersonalToken = (portal, asked, answer) => {
  const personal = portal.personal;
  const bearer = String(asked.authorization).replace('Bearer ', '');
  const session = personal.sessions.get(bearer);
  const root = bearer === ROOT && !personal.revoked;
  // A code is good once: one that started a session is refused if it is verified again.
  const verified = (code, accepted) => {
    if (!code) return answer(...REQUIRED);
    if (code !== CODE || personal.spentCodes.has(code)) return answer(401, { error: 'two_factor_invalid', errors: ['Invalid two-factor code'] });
    personal.spentCodes.add(code);
    return accepted();
  };

  if (asked.request === 'GET /oauth/token/info') {
    if (!root && !session) return answer(401, { error: 'invalid_token' });
    const reached = asked.query.instance_host === HOST && personal.reaches;
    return answer(200, {
      personal: true, resource_uuid: reached ? UUID : null, two_factor_required: personal.needsSession, two_factor_session: Boolean(session)
    });
  }
  if (asked.request === 'POST /api/two_factor_session') {
    if (!root) return answer(401);
    if (!personal.needsSession) return answer(422, { error: 'two_factor_not_required', errors: ['This token does not require a two-factor session'] });
    return verified(asked.body?.otp_code, () => {
      const token = `posp_session-${personal.sessions.size + 1}`;
      personal.sessions.set(token, { recent: true });
      answer(200, { token, expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() });
    });
  }
  if (asked.request === purgeRequest().request) {
    const scheduled = () => {
      portal.scheduled += 1;
      answer(200, { data: { instance: INSTANCE } });
    };
    if (!root && !session) return answer(401, { errors: ['Not authorized'] });
    if (personal.needsSession && !session) return answer(...REQUIRED);
    if (!personal.holdsScope) {
      return answer(403, {
        error: 'insufficient_scope', required_scopes: ['portal:instances:purge'], errors: ['This token needs the scope portal:instances:purge for this']
      });
    }
    if (!personal.ownerWrites) {
      return answer(403, { error: 'instance_not_covered', errors: ['This token does not reach that instance, or its owner cannot change it'] });
    }
    // The command's own rule, which it applies before it looks at how the request is confirmed.
    if (!personal.ownsPartner) {
      return answer(403, { errors: ['Not authorized', "Only an owner of the Instance's Partner can purge soft-deleted data"] });
    }
    // A session started in the last few minutes is the confirmation, and the code is not read.
    if (session?.recent) return scheduled();
    return verified(asked.body?.otp_code, scheduled);
  }
  return answer(404, { error: 'Not Found' });
};

/** A portal that knows one instance and records what it was asked. Reset per test. */
const startPortal = async () => {
  const portal = {};
  portal.reset = () => {
    portal.asked = [];
    portal.instances = [INSTANCE];
    portal.purge = confirmedBy('123456');
    portal.tokenRefused = false;
    // Purges a personal token had scheduled.
    portal.scheduled = 0;
    // The one personal token it knows: one that needs a two-factor session, holds
    // portal:instances:purge and reaches the instance, whose owner can write to it and owns its Partner.
    portal.personal = {
      needsSession: true, holdsScope: true, reaches: true, ownerWrites: true, ownsPartner: true, revoked: false,
      sessions: new Map(), spentCodes: new Set()
    };
  };
  portal.reset();
  portal.server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://portal');
      const asked = { request: `${req.method} ${url.pathname}`, query: Object.fromEntries(url.searchParams), authorization: req.headers.authorization };
      if (raw) asked.body = JSON.parse(raw);
      portal.asked.push(asked);

      const answer = (status, json) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(json === undefined ? '' : JSON.stringify(json));
      };
      if (String(asked.authorization).startsWith('Bearer posp_')) return answerPersonalToken(portal, asked, answer);
      // A bodiless 401, which is how the Portal refuses a credential.
      if (portal.tokenRefused) return answer(401);
      if (asked.request === SEARCH.request) return answer(200, { data: portal.instances });
      if (asked.request === purgeRequest().request) return portal.purge(asked.body, answer);
      return answer(404, { error: 'Not Found' });
    });
  });
  await new Promise(resolve => portal.server.listen(0, '127.0.0.1', resolve));
  portal.origin = `http://127.0.0.1:${portal.server.address().port}`;
  return portal;
};

let portal;
let workDir;

beforeAll(async () => { portal = await startPortal(); });
afterAll(() => new Promise(resolve => portal.server.close(resolve)));

beforeEach(() => {
  portal.reset();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cli-purge-deleted-'));
});
afterEach(() => fs.rmSync(workDir, { recursive: true, force: true }));

const dotPosPath = () => path.join(workDir, '.pos');
const writeDotPos = (environment = {}) => {
  const staging = { url: 'https://my-instance.example.com', token: 'instance-token', email: 'dev@example.com', partner_portal_url: portal.origin, ...environment };
  fs.writeFileSync(dotPosPath(), JSON.stringify({ staging }, null, 2));
};

// An environment added with --portal: .pos names the portal, and the portals file -- kept in the
// temp directory, never the operator's own -- holds the personal token and what is cached for it.
const portalsPath = () => path.join(workDir, 'portals.json');
const readPortals = () => JSON.parse(fs.readFileSync(portalsPath(), 'utf8'));
const writePortalEnvironment = (cached = {}) => {
  fs.writeFileSync(portalsPath(), JSON.stringify({ shared: { url: portal.origin, token: ROOT, email: 'dev@example.com', ...cached } }, null, 2));
  fs.writeFileSync(dotPosPath(), JSON.stringify({ staging: { url: `https://${HOST}`, portal: 'shared' } }, null, 2));
};
const liveSession = (token) => ({ two_factor_session: { token, expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString() } });

// Nothing from the operator's shell may choose the portal, the credentials, the code or a session.
const AMBIENT = [
  'PARTNER_PORTAL_HOST', 'PARTNER_PORTAL_URL', 'MPKIT_URL', 'MPKIT_EMAIL', 'MPKIT_TOKEN', 'CONFIG_FILE_PATH', 'POS_PORTAL_OTP_CODE',
  'POS_PORTALS_FILE', 'XDG_CONFIG_HOME', 'POS_PORTAL_SESSION_TOKEN'
];

/** Runs the command with no terminal: stdin is closed, so nothing can be prompted for. */
const run = (args, env = {}) => new Promise(resolve => {
  const inherited = { ...process.env };
  for (const name of AMBIENT) delete inherited[name];
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: workDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...inherited, CI: 'true', NO_COLOR: '1', POS_PORTALS_FILE: portalsPath(), ...env }
  });
  const deadline = setTimeout(() => child.kill(), 8000);
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  // 'close', not 'exit': output can still be flowing when the process has exited.
  child.on('close', code => {
    clearTimeout(deadline);
    resolve({ code, output });
  });
});

describe('pos-cli data purge-deleted', () => {
  test('asks the environment\'s Partner Portal to purge the instance at its url, with the code', async () => {
    writeDotPos();

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([SEARCH, purgeRequest({ otp_code: '123456' })]);
    expect(output).toContain('Purge scheduled for my-instance');
    expect(output).toContain(`audit log of ${portal.origin}`);
  });

  test('takes the code from POS_PORTAL_OTP_CODE, as the other commands do', async () => {
    writeDotPos();

    const { code, output } = await run(['staging', '--auto-confirm'], { POS_PORTAL_OTP_CODE: '123 456' });

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([SEARCH, purgeRequest({ otp_code: '123456' })]);
  });

  test('without a code and without a terminal it says how to give one, and nothing is purged', async () => {
    writeDotPos();

    const { code, output } = await run(['staging', '--auto-confirm']);

    expect(code).toBe(1);
    // The one request made carried no code, which the Portal answers by asking for one.
    expect(portal.asked).toEqual([SEARCH, purgeRequest({})]);
    expect(output).toContain('Pass --otp-code <code>, set POS_PORTAL_OTP_CODE, or run the command in an interactive terminal.');
    expect(output).not.toContain('Purge scheduled');
  });

  test('a refused code is reported as one, not as a bad token', async () => {
    writeDotPos();

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '654321']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([SEARCH, purgeRequest({ otp_code: '654321' })]);
    expect(output).toContain('The two-factor code supplied via --otp-code was rejected by the Partner Portal.');
  });

  test('without --auto-confirm and without a terminal it refuses before asking for a purge', async () => {
    writeDotPos();

    const { code, output } = await run(['staging', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([SEARCH]);
    expect(output).toContain('Refusing to purge without confirmation in non-interactive mode. Re-run with --auto-confirm.');
  });

  test('says why when the Portal forbids it', async () => {
    writeDotPos();
    portal.purge = (_body, answer) => answer(403, { errors: ['Not authorized', "Only an owner of the Instance's Partner can purge soft-deleted data"] });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    // A sentence, not the JSON string an Error object is logged as.
    expect(output.trim()).toBe("Not authorized. Only an owner of the Instance's Partner can purge soft-deleted data");
  });

  test('passes on what the Portal says when it cannot schedule the purge', async () => {
    writeDotPos();
    portal.purge = (_body, answer) => answer(422, { errors: ["This Instance's data center does not support purging soft-deleted data yet"] });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(output).toContain("This Instance's data center does not support purging soft-deleted data yet");
  });

  test('a Portal that predates the purge is named as one', async () => {
    writeDotPos();
    portal.purge = (_body, answer) => answer(404, { error: 'Not Found' });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(output).toContain(`${portal.origin} does not support purging soft-deleted data yet.`);
  });

  test('a token the Portal does not accept is sent to env refresh-token, and no purge is asked for', async () => {
    writeDotPos();
    portal.tokenRefused = true;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([SEARCH]);
    expect(output).toContain(`${portal.origin} did not accept the token of this environment. Refresh it with: pos-cli env refresh-token staging`);
  });

  test('stops when the Portal knows no instance at the environment\'s url', async () => {
    writeDotPos();
    portal.instances = [];

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([SEARCH]);
    expect(output).toContain(`${portal.origin} has no instance at my-instance.example.com that this account can see.`);
  });

  test('an environment that is not in .pos is reported, and nothing is sent', async () => {
    writeDotPos();

    const { code, output } = await run(['production', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([]);
    expect(output).toContain('No settings for production environment, please see pos-cli env add');
  });
});

/**
 * A personal token: an environment added with --portal, or a posp_ token in MPKIT_TOKEN or .pos.
 * It is its own credential for the Portal's API, or its two-factor session is -- never the token
 * bound to the instance, which is what every other command gets from fetchSettings.
 */
describe('pos-cli data purge-deleted, with a personal token', () => {
  test('starts a two-factor session with the code and purges with that session, never with a bound token', async () => {
    writePortalEnvironment();

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code, output).toBe(0);
    // No /api/personal_token/bind. The code goes out twice, and the Portal reads it once: verified
    // again for the purge it would be refused as a replay.
    expect(portal.asked).toEqual([
      REACHES, NEEDS_SESSION, sessionRequest({ otp_code: CODE }), personalPurge('posp_session-1', { otp_code: CODE })
    ]);
    expect(portal.scheduled).toBe(1);
    expect(output).toContain('Purge scheduled for my-instance');
    // Kept on the portal for the commands that follow, as a deploy's session is.
    expect(readPortals().shared.two_factor_session.token).toBe('posp_session-1');
    expect(readPortals().shared.bound_tokens).toBeUndefined();
  });

  test('with a session started longer ago, the code goes with the purge', async () => {
    writePortalEnvironment(liveSession('posp_session-old'));
    portal.personal.sessions.set('posp_session-old', { recent: false });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-old', { otp_code: CODE })]);
    expect(portal.scheduled).toBe(1);
  });

  test('with a session started longer ago and no code, it says how to give one, and nothing is purged', async () => {
    writePortalEnvironment(liveSession('posp_session-old'));
    portal.personal.sessions.set('posp_session-old', { recent: false });

    const { code, output } = await run(['staging', '--auto-confirm']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-old', {})]);
    expect(portal.scheduled).toBe(0);
    expect(output).toContain('Pass --otp-code <code>, set POS_PORTAL_OTP_CODE, or run the command in an interactive terminal.');
  });

  test('a token that needs no session sends the code with the purge', async () => {
    writePortalEnvironment();
    portal.personal.needsSession = false;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([REACHES, NEEDS_SESSION, personalPurge(ROOT, { otp_code: CODE })]);
    expect(portal.scheduled).toBe(1);
  });

  test('a session handed over in POS_PORTAL_SESSION_TOKEN is what is presented', async () => {
    writePortalEnvironment();
    portal.personal.sessions.set('posp_session-ci', { recent: true });

    const { code, output } = await run(['staging', '--auto-confirm'], { POS_PORTAL_SESSION_TOKEN: 'posp_session-ci' });

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-ci', {})]);
    expect(portal.scheduled).toBe(1);
  });

  test('takes a personal token from MPKIT_TOKEN, with no .pos and no email', async () => {
    const { code, output } = await run(['--auto-confirm', '--otp-code', CODE], {
      MPKIT_URL: `https://${HOST}`, MPKIT_TOKEN: ROOT, PARTNER_PORTAL_HOST: portal.origin
    });

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([
      REACHES, NEEDS_SESSION, sessionRequest({ otp_code: CODE }), personalPurge('posp_session-1', { otp_code: CODE })
    ]);
  });

  // An entry written before `env add --token` refused personal tokens.
  test('takes a personal token an environment in .pos holds itself', async () => {
    writeDotPos({ token: ROOT });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([
      REACHES, NEEDS_SESSION, sessionRequest({ otp_code: CODE }), personalPurge('posp_session-1', { otp_code: CODE })
    ]);
  });

  test('a token without the scope is told which one it needs, and nothing is purged', async () => {
    writePortalEnvironment();
    portal.personal.holdsScope = false;
    portal.personal.needsSession = false;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.scheduled).toBe(0);
    // Names the instance, not the Portal the request went to, and not `env refresh-token` as a fix.
    expect(output.trim()).toBe(
      `This token does not have the portal:instances:purge scope needed for this on ${HOST}.\n` +
      'Create a token with it on the Partner Portal Tokens page.\n' +
      'This is not something `pos-cli env refresh-token` can fix — the token is valid, it just does not have that scope.'
    );
  });

  test('an instance the token does not reach is reported before a code or a purge is asked for', async () => {
    writePortalEnvironment();
    portal.personal.reaches = false;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([REACHES]);
    expect(output.trim()).toBe(
      `${HOST} is not an instance this personal token reaches on ${portal.origin}, so nothing was purged. ` +
      "Use the instance's system URL, and check that a rule of the token covers it."
    );
  });

  test('an instance the owner of the token cannot change is reported as one, and nothing is purged', async () => {
    writePortalEnvironment();
    portal.personal.ownerWrites = false;
    portal.personal.needsSession = false;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.scheduled).toBe(0);
    expect(output.trim()).toBe(
      `This token does not reach https://${HOST}, or its owner cannot change it. ` +
      'Use a token created for this instance (or for all instances) on the Partner Portal Tokens page.'
    );
  });

  test('says why when the owner of the token does not own the Partner', async () => {
    writePortalEnvironment();
    portal.personal.ownsPartner = false;
    portal.personal.needsSession = false;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.scheduled).toBe(0);
    expect(output.trim()).toBe("Not authorized. Only an owner of the Instance's Partner can purge soft-deleted data");
  });

  // A session can end before the time the Portal gave it: revoked, or its token replaced. The
  // Portal turns it down like any dead credential, which says nothing about the personal token.
  test('a session the Portal no longer accepts is replaced with a new one, and the purge goes through', async () => {
    writePortalEnvironment(liveSession('posp_session-revoked'));

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code, output).toBe(0);
    expect(portal.asked).toEqual([
      REACHES,
      personalPurge('posp_session-revoked', { otp_code: CODE }),
      NEEDS_SESSION, sessionRequest({ otp_code: CODE }),
      personalPurge('posp_session-1', { otp_code: CODE })
    ]);
    expect(portal.scheduled).toBe(1);
    expect(readPortals().shared.two_factor_session.token).toBe('posp_session-1');
    expect(output).not.toContain('was rejected');
  });

  test('a session the Portal no longer accepts is not reported as a wrong code, or kept', async () => {
    writePortalEnvironment(liveSession('posp_session-revoked'));
    // No session can be started in its place either: nobody to ask, and no code given.
    const { code, output } = await run(['staging', '--auto-confirm']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-revoked', {}), NEEDS_SESSION, sessionRequest()]);
    expect(readPortals().shared.two_factor_session).toBeUndefined();
    expect(output).toContain('Pass --otp-code <code>, set POS_PORTAL_OTP_CODE, or run the command in an interactive terminal.');
    expect(output).not.toContain('env refresh-token');
  });

  test('a session in POS_PORTAL_SESSION_TOKEN the Portal does not accept is named as that', async () => {
    writePortalEnvironment();

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE], { POS_PORTAL_SESSION_TOKEN: 'posp_session-stale' });

    expect(code).toBe(1);
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-stale', { otp_code: CODE })]);
    expect(output.trim()).toBe(
      `${portal.origin} did not accept the two-factor session in POS_PORTAL_SESSION_TOKEN: it is expired or revoked. ` +
      'Unset it to be asked for a code, or set one that is still live.'
    );
  });

  test('a personal token the Portal no longer accepts is sent to portal add, not to env refresh-token', async () => {
    writePortalEnvironment();
    portal.personal.revoked = true;

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([REACHES]);
    expect(output.trim()).toBe(
      `The personal token was refused by ${portal.origin} -- it is expired or revoked. ` +
      `Renew it with: pos-cli portal add shared --url ${portal.origin} --force`
    );
  });

  // The token of a named portal reaches many instances, and is for that portal alone.
  test('PARTNER_PORTAL_HOST does not send the token of a named portal to another host', async () => {
    writePortalEnvironment();
    const received = [];
    const elsewhere = http.createServer((req, res) => {
      received.push(req.headers.authorization);
      res.writeHead(500);
      res.end();
    });
    await new Promise(resolve => elsewhere.listen(0, '127.0.0.1', resolve));

    try {
      const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE], {
        PARTNER_PORTAL_HOST: `http://127.0.0.1:${elsewhere.address().port}`
      });

      expect(code, output).toBe(0);
      expect(received).toEqual([]);
      expect(portal.scheduled).toBe(1);
    } finally {
      await new Promise(resolve => elsewhere.close(resolve));
    }
  });

  test('an environment naming a portal that is not on this machine is reported, and nothing is sent', async () => {
    fs.writeFileSync(dotPosPath(), JSON.stringify({ staging: { url: `https://${HOST}`, portal: 'shared' } }));

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', CODE]);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([]);
    expect(output).toContain('There is no portal named "shared" on this machine');
  });
});

// A controllable stand-in for the readline prompt (as in twoFactor.test.js): answers are queued,
// and an exhausted queue closes the prompt, which is what a drained stdin does.
const answers = [];
vi.mock('readline', () => ({
  default: {
    createInterface: () => {
      const handlers = {};
      return {
        on: (event, handler) => { handlers[event] = handler; },
        close: () => handlers.close?.(),
        question: (_prompt, callback) => (answers.length ? callback(answers.shift()) : handlers.close?.())
      };
    }
  }
}));

vi.mock('#lib/logger.js', () => ({
  default: { Log: vi.fn(), Debug: vi.fn(), Info: vi.fn(), Warn: vi.fn(), Success: vi.fn(), Error: vi.fn() }
}));

describe('pos-cli data purge-deleted, at a terminal', () => {
  let saved;

  beforeEach(() => {
    saved = Object.fromEntries(AMBIENT.map(name => [name, process.env[name]]));
    for (const name of AMBIENT) delete process.env[name];
    writeDotPos();
    process.env.CONFIG_FILE_PATH = dotPosPath();
    process.env.POS_PORTALS_FILE = portalsPath();
    answers.length = 0;
  });

  afterEach(() => {
    for (const name of AMBIENT) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  test('prompts for the code the Portal asks for, and again when it is refused', async () => {
    const { default: purgeDeleted } = await import('#lib/data/purgeDeleted.js');
    const { default: logger } = await import('#lib/logger.js');
    answers.push('000000', '123 456');

    const result = await purgeDeleted('staging', { autoConfirm: true, interactive: true });

    expect(result).toEqual({ purged: true, instance: INSTANCE, portalUrl: portal.origin });
    expect(portal.asked).toEqual([SEARCH, purgeRequest({}), purgeRequest({ otp_code: '000000' }), purgeRequest({ otp_code: '123456' })]);
    // Says whose code, and for which portal, before asking for it.
    expect(logger.Info).toHaveBeenCalledWith(
      `Purging is confirmed with a two-factor code for dev@example.com on ${portal.origin}.`, { hideTimestamp: true }
    );
  });

  // A code cannot be used twice inside its 30 seconds, so two prompts would mean a wait between them.
  test('a personal token is asked for one code: it starts the session, and the session confirms the purge', async () => {
    const { default: purgeDeleted } = await import('#lib/data/purgeDeleted.js');
    writePortalEnvironment();
    answers.push('123 456');

    const result = await purgeDeleted('staging', { autoConfirm: true, interactive: true });

    // The instance is named by the Portal's answer: token info gave only its uuid.
    expect(result).toEqual({ purged: true, instance: INSTANCE, portalUrl: portal.origin });
    expect(portal.asked).toEqual([
      REACHES, NEEDS_SESSION, sessionRequest(), sessionRequest({ otp_code: CODE }), personalPurge('posp_session-1', {})
    ]);
    expect(answers).toEqual([]);
  });

  test('a personal token with a session started longer ago is asked for one code, which goes with the purge', async () => {
    const { default: purgeDeleted } = await import('#lib/data/purgeDeleted.js');
    writePortalEnvironment(liveSession('posp_session-old'));
    portal.personal.sessions.set('posp_session-old', { recent: false });
    answers.push(CODE);

    const result = await purgeDeleted('staging', { autoConfirm: true, interactive: true });

    expect(result).toEqual({ purged: true, instance: INSTANCE, portalUrl: portal.origin });
    expect(portal.asked).toEqual([REACHES, personalPurge('posp_session-old', {}), personalPurge('posp_session-old', { otp_code: CODE })]);
  });
});
