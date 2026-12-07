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
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.on('exit', code => resolve({ code, stdout, stderr }));
});

describe('pos-cli env refresh-token: which Partner Portal it asks', () => {
  test('the partner_portal_url stored with the environment in .pos', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

    const { code, stdout, stderr } = await run(['ps']);

    expect(code, stderr).toBe(0);
    expect(ownPortal.asked).toEqual(['POST /oauth/authorize_device', 'POST /oauth/device_token']);
    // The link the operator is sent to is on that portal.
    expect(stdout).toContain(`${ownPortal.origin}/activate?user_code=ABCD`);
    expect(readDotPos().ps).toMatchObject({ token: 'token-from-own-portal', partner_portal_url: ownPortal.origin });
  });

  test('PARTNER_PORTAL_URL is honoured as an alias of PARTNER_PORTAL_HOST', async () => {
    writeDotPos({ url: 'https://instance.example.com/', token: 'old-token' });

    const { code, stderr } = await run(['ps'], { PARTNER_PORTAL_URL: envPortal.origin });

    expect(code, stderr).toBe(0);
    expect(envPortal.asked).toEqual(['POST /oauth/authorize_device', 'POST /oauth/device_token']);
    expect(readDotPos().ps.token).toBe('token-from-env-portal');
  });

  // The same precedence deploy, sync and gui serve have (partnerPortalEnv): a portal named in the
  // operator's shell is an override, under either name.
  test('a portal named in the shell overrides the one in .pos, under either name', async () => {
    for (const name of ['PARTNER_PORTAL_HOST', 'PARTNER_PORTAL_URL']) {
      envPortal.asked = [];
      ownPortal.asked = [];
      writeDotPos({ url: 'https://instance.example.com/', token: 'old-token', partner_portal_url: ownPortal.origin });

      const { code, stderr } = await run(['ps'], { [name]: envPortal.origin });

      expect(code, `${name}: ${stderr}`).toBe(0);
      expect(envPortal.asked, name).toHaveLength(2);
      expect(ownPortal.asked, name).toEqual([]);
    }
  });
});
