/**
 * PARTNER_PORTAL_HOST is an override, PARTNER_PORTAL_URL is a default (lib/utils/portalEnv.js).
 *
 * Only the MCP env-add tool read PARTNER_PORTAL_URL, and it ignored PARTNER_PORTAL_HOST, so an
 * operator who exported one name had a portal in some commands and not in others. Every reader
 * now goes through one module. The URL is ranked below what .pos stores because it is the one
 * exported once and left set — in a shell profile, in an MCP client's config — and as an override
 * it would move every instance in every project to one portal.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { portalUrlFromEnv, resolvePortalUrl } from '#lib/utils/portalEnv.js';
import Portal, { partnerPortalEnv } from '#lib/portal.js';
import { getRegistryUrl } from '#lib/modules/configFiles.js';
import Gateway from '#lib/proxy.js';

const HOST = 'https://host.portal.example.com';
const DEFAULT = 'https://default.portal.example.com';
const STORED = 'https://stored.portal.example.com';

let saved;
beforeEach(() => {
  saved = { HOST: process.env.PARTNER_PORTAL_HOST, URL: process.env.PARTNER_PORTAL_URL };
  delete process.env.PARTNER_PORTAL_HOST;
  delete process.env.PARTNER_PORTAL_URL;
});
afterEach(() => {
  for (const [name, value] of [['PARTNER_PORTAL_HOST', saved.HOST], ['PARTNER_PORTAL_URL', saved.URL]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('resolvePortalUrl: the override, then .pos, then the default', () => {
  test('names no portal when nothing does', () => {
    expect(resolvePortalUrl(undefined)).toBeUndefined();
    expect(portalUrlFromEnv()).toBeUndefined();
  });

  test('PARTNER_PORTAL_HOST wins over what .pos stored', () => {
    process.env.PARTNER_PORTAL_HOST = HOST;
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(resolvePortalUrl(STORED)).toBe(HOST);
  });

  test('PARTNER_PORTAL_URL does not', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(resolvePortalUrl(STORED)).toBe(STORED);
  });

  test('PARTNER_PORTAL_URL fills in when .pos stored nothing', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(resolvePortalUrl(undefined)).toBe(DEFAULT);
  });

  test('with nothing stored to consult, either variable names the portal, HOST first', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(portalUrlFromEnv()).toBe(DEFAULT);
    process.env.PARTNER_PORTAL_HOST = HOST;
    expect(portalUrlFromEnv()).toBe(HOST);
  });

  test('an empty value names no portal', () => {
    process.env.PARTNER_PORTAL_HOST = '';
    process.env.PARTNER_PORTAL_URL = '';
    expect(resolvePortalUrl(undefined)).toBeUndefined();
  });
});

describe('partnerPortalEnv (deploy, sync, gui serve, env refresh-token)', () => {
  test('exports the stored portal over a PARTNER_PORTAL_URL default', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(partnerPortalEnv({ partner_portal_url: STORED })).toEqual({ PARTNER_PORTAL_HOST: STORED });
  });

  test('exports the default when nothing is stored', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(partnerPortalEnv({})).toEqual({ PARTNER_PORTAL_HOST: DEFAULT });
  });

  test('exports the override over the stored portal', () => {
    process.env.PARTNER_PORTAL_HOST = HOST;
    expect(partnerPortalEnv({ partner_portal_url: STORED })).toEqual({ PARTNER_PORTAL_HOST: HOST });
  });

  test('exports nothing when nothing names a portal', () => {
    expect(partnerPortalEnv({})).toEqual({});
  });
});

describe('commands with no environment to consult', () => {
  test('Portal.url() and the module registry take the default', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(Portal.url()).toBe(DEFAULT);
    expect(getRegistryUrl()).toBe(DEFAULT);
  });

  test('and fall back to the public portal', () => {
    expect(Portal.url()).toBe('https://partners.platformos.com');
  });

  // Every caller appends a path that starts with a slash.
  test('Portal.url() has no trailing slash', () => {
    process.env.PARTNER_PORTAL_URL = `${DEFAULT}/`;
    expect(Portal.url()).toBe(DEFAULT);
  });
});

// Every MCP tool builds its Gateway with no partner_portal_url, so this is the ranking an MCP
// server lives by: a PARTNER_PORTAL_URL in the client's config must not move the step-up of an
// instance .pos stores against another portal.
describe('the Gateway, which finds the portal in .pos by instance URL', () => {
  let workDir;
  let savedConfigPath;
  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cli-portal-env-'));
    const configPath = path.join(workDir, 'pos-config.json');
    fs.writeFileSync(configPath, JSON.stringify({
      ps: { url: 'https://stored.example.com', token: 't', partner_portal_url: STORED }
    }));
    savedConfigPath = process.env.CONFIG_FILE_PATH;
    process.env.CONFIG_FILE_PATH = configPath;
  });
  afterEach(() => {
    if (savedConfigPath === undefined) delete process.env.CONFIG_FILE_PATH;
    else process.env.CONFIG_FILE_PATH = savedConfigPath;
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('takes the portal .pos stores over a PARTNER_PORTAL_URL default', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(new Gateway({ url: 'https://stored.example.com', token: 't' }).partnerPortalUrl).toBe(STORED);
  });

  test('takes the default for an instance .pos does not know', () => {
    process.env.PARTNER_PORTAL_URL = DEFAULT;
    expect(new Gateway({ url: 'https://unknown.example.com', token: 't' }).partnerPortalUrl).toBe(DEFAULT);
  });

  test('takes the override over .pos', () => {
    process.env.PARTNER_PORTAL_HOST = HOST;
    expect(new Gateway({ url: 'https://stored.example.com', token: 't' }).partnerPortalUrl).toBe(HOST);
  });
});
