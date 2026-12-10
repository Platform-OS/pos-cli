/**
 * `pos-cli env refresh-token`, run as a real process against stand-in Partner Portals, asserting
 * which portal it asked.
 *
 * Spawned rather than imported because the defect was in the wiring between the bin and
 * Portal.url(): the command read the environment's settings from .pos, and Portal.url() — which
 * both login flows ask — reads only process.env. An instance registered with its own
 * partner_portal_url was refreshed against https://partners.platformos.com, and the operator was
 * sent to a device-authorization page on a portal that does not manage their instance. The unit
 * suite for refreshToken() replaces Portal.url() outright, so it could not see that.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'pos-cli-env-refresh-token.js');

/** A portal that completes the device flow at once and records what it was asked. */
const startPortal = async (accessToken) => {
  const portal = { asked: [] };
  portal.server = http.createServer((req, res) => {
    portal.asked.push(`${req.method} ${req.url}`);
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/oauth/authorize_device') {
      return res.end(JSON.stringify({
        verification_uri_complete: `${portal.origin}/activate?user_code=ABCD`,
        device_code: 'device-code',
        interval: 0.01
      }));
    }
    if (req.url === '/oauth/device_token') {
      return res.end(JSON.stringify({ access_token: accessToken }));
    }
    res.end('{}');
  });
  await new Promise(resolve => portal.server.listen(0, '127.0.0.1', resolve));
  portal.origin = `http://127.0.0.1:${portal.server.address().port}`;
  return portal;
};

let ownPortal;
let envPortal;
let workDir;

beforeAll(async () => {
  ownPortal = await startPortal('token-from-own-portal');
  envPortal = await startPortal('token-from-env-portal');
});

afterAll(() => Promise.all([ownPortal, envPortal].map(p => new Promise(resolve => p.server.close(resolve)))));

beforeEach(() => {
  ownPortal.asked = [];
  envPortal.asked = [];
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cli-refresh-portal-'));
});

afterEach(() => fs.rmSync(workDir, { recursive: true, force: true }));

/** Writes .pos with one environment that has no email, which is what selects the device flow. */
const writeDotPos = (environment) => {
  fs.writeFileSync(path.join(workDir, '.pos'), JSON.stringify({ ps: environment }, null, 2));
};
const readDotPos = () => JSON.parse(fs.readFileSync(path.join(workDir, '.pos'), 'utf8'));

const run = (args, env = {}) => new Promise(resolve => {
  // Nothing from the operator's shell may choose a portal or the credentials: the test is about
  // which one the command picks by itself.
  const inherited = { ...process.env };
  for (const name of ['PARTNER_PORTAL_HOST', 'PARTNER_PORTAL_URL', 'MPKIT_URL', 'MPKIT_EMAIL', 'MPKIT_TOKEN', 'CONFIG_FILE_PATH']) {
    delete inherited[name];
  }
  // CI makes the device flow print the verification link instead of opening a browser.
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: workDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...inherited, CI: 'true', ...env }
  });
  // A command that never gets its token polls on; end it rather than let it outlive the test.
  const deadline = setTimeout(() => child.kill(), 8000);
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  // 'close', not 'exit': stdout can still be flowing when the process has exited.
  child.on('close', code => {
    clearTimeout(deadline);
    resolve({ code, stdout, stderr });
  });
});

const DEVICE_FLOW = ['POST /oauth/authorize_device', 'POST /oauth/device_token'];

describe('pos-cli env refresh-token: which Partner Portal it asks', () => {
  test('the partner_portal_url stored with the environment in .pos', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

    const { code, stdout, stderr } = await run(['ps']);

    expect(code, stderr).toBe(0);
    expect(ownPortal.asked).toEqual(DEVICE_FLOW);
    // The link the operator is sent to is on that portal.
    expect(stdout).toContain(`${ownPortal.origin}/activate?user_code=ABCD`);
    expect(readDotPos().ps).toMatchObject({ token: 'token-from-own-portal', partner_portal_url: ownPortal.origin });
  });

  // Stored values are often typed by hand; `//oauth/authorize_device` is a different path.
  test('a stored portal with a trailing slash is asked at the right path', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: `${ownPortal.origin}/` });

    const { code, stderr } = await run(['ps']);

    expect(code, stderr).toBe(0);
    expect(ownPortal.asked).toEqual(DEVICE_FLOW);
  });

  // PARTNER_PORTAL_URL is a default: exported once, it must not move an instance .pos already
  // stores against another portal. That is what an MCP client config or a shell profile does.
  test('PARTNER_PORTAL_URL does not override the portal .pos stores', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

    const { code, stderr } = await run(['ps'], { PARTNER_PORTAL_URL: envPortal.origin });

    expect(code, stderr).toBe(0);
    expect(ownPortal.asked).toEqual(DEVICE_FLOW);
    expect(envPortal.asked).toEqual([]);
  });

  test('PARTNER_PORTAL_URL is used, and then stored, for an environment that stores no portal', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token' });

    const { code, stderr } = await run(['ps'], { PARTNER_PORTAL_URL: envPortal.origin });

    expect(code, stderr).toBe(0);
    expect(envPortal.asked).toEqual(DEVICE_FLOW);
    // The token is filed under the portal that minted it, so later step-ups go there too.
    expect(readDotPos().ps).toMatchObject({ token: 'token-from-env-portal', partner_portal_url: envPortal.origin });
  });

  // The same precedence deploy, sync and gui serve have (partnerPortalEnv).
  test('PARTNER_PORTAL_HOST overrides .pos, and the token is stored under the portal that minted it', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

    const { code, stderr } = await run(['ps'], { PARTNER_PORTAL_HOST: envPortal.origin, PARTNER_PORTAL_URL: ownPortal.origin });

    expect(code, stderr).toBe(0);
    expect(envPortal.asked).toEqual(DEVICE_FLOW);
    expect(ownPortal.asked).toEqual([]);
    expect(readDotPos().ps).toMatchObject({ token: 'token-from-env-portal', partner_portal_url: envPortal.origin });
  });

  // MPKIT_* used to answer instead of the named entry: the public portal was asked, and the entry
  // was rewritten with the MPKIT url and without its partner_portal_url.
  test('a named environment is refreshed from .pos even when MPKIT_* is exported', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

    const { code, stderr } = await run(['ps'], {
      MPKIT_URL: 'https://other-instance.example.com', MPKIT_EMAIL: 'ci@example.com', MPKIT_TOKEN: 'ci-token'
    });

    expect(code, stderr).toBe(0);
    expect(ownPortal.asked).toEqual(DEVICE_FLOW);
    expect(readDotPos().ps).toEqual({
      url: 'https://instance.example.com/', token: 'token-from-own-portal', partner_portal_url: ownPortal.origin
    });
  });
});
