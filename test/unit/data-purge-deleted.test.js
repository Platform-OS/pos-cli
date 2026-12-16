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
const SEARCH = { request: 'GET /api/instances/search', query: { domain: 'my-instance.example.com' }, authorization: 'Bearer instance-token' };
const purgeRequest = (body) => ({ request: `POST /api/instances/${UUID}/purge_soft_deleted`, query: {}, authorization: 'Bearer instance-token', body });

/** The Portal's answers to a purge, as Api::Instances::PurgeSoftDeletedController gives them. */
const confirmedBy = (code) => (body, answer) => {
  if (!body?.otp_code) return answer(401, { error: 'two_factor_required', errors: ['Two-factor code required'] });
  if (body.otp_code !== code) return answer(401, { error: 'two_factor_invalid', errors: ['Invalid two-factor code'] });
  return answer(200, { data: { instance: INSTANCE } });
};

/** A portal that knows one instance and records what it was asked. Reset per test. */
const startPortal = async () => {
  const portal = {};
  portal.reset = () => {
    portal.asked = [];
    portal.instances = [INSTANCE];
    portal.purge = confirmedBy('123456');
    portal.tokenRefused = false;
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

// Nothing from the operator's shell may choose the portal, the credentials or the code.
const AMBIENT = ['PARTNER_PORTAL_HOST', 'PARTNER_PORTAL_URL', 'MPKIT_URL', 'MPKIT_EMAIL', 'MPKIT_TOKEN', 'CONFIG_FILE_PATH', 'POS_PORTAL_OTP_CODE'];

/** Runs the command with no terminal: stdin is closed, so nothing can be prompted for. */
const run = (args, env = {}) => new Promise(resolve => {
  const inherited = { ...process.env };
  for (const name of AMBIENT) delete inherited[name];
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: workDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...inherited, CI: 'true', NO_COLOR: '1', ...env }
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

  // The Portal refuses every personal token here, so the command says so without sending one.
  test('a personal token is refused before anything is sent', async () => {
    writeDotPos({ token: 'posp_personal-token' });

    const { code, output } = await run(['staging', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([]);
    expect(output.trim()).toBe(
      'A personal token cannot purge soft-deleted data yet: the Partner Portal has no scope for it.\n' +
      'Use the Danger zone page of the instance on the Partner Portal, or an environment with a token of its own ' +
      '(pos-cli env add <environment> --url https://my-instance.example.com, without --portal).'
    );
  });

  test('an environment that is not in .pos is reported, and nothing is sent', async () => {
    writeDotPos();

    const { code, output } = await run(['production', '--auto-confirm', '--otp-code', '123456']);

    expect(code).toBe(1);
    expect(portal.asked).toEqual([]);
    expect(output).toContain('No settings for production environment, please see pos-cli env add');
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
});
