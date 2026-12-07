/**
 * PARTNER_PORTAL_URL as an alias of PARTNER_PORTAL_HOST.
 *
 * Only the MCP env-add tool read PARTNER_PORTAL_URL, and only it ignored PARTNER_PORTAL_HOST, so an
 * operator who exported one name had a portal override in some commands and none in the others.
 * Every reader now goes through portalUrlFromEnv(); these check each of them sees the alias.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { portalUrlFromEnv } from '#lib/utils/portalEnv.js';
import Portal, { partnerPortalEnv } from '#lib/portal.js';
import { getRegistryUrl } from '#lib/modules/configFiles.js';
import Gateway from '#lib/proxy.js';

const HOST = 'https://host.portal.example.com';
const ALIAS = 'https://alias.portal.example.com';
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

describe('portalUrlFromEnv', () => {
  test('names no portal when neither variable is set', () => {
    expect(portalUrlFromEnv()).toBeUndefined();
  });

  test('reads either name', () => {
    process.env.PARTNER_PORTAL_URL = ALIAS;
    expect(portalUrlFromEnv()).toBe(ALIAS);

    delete process.env.PARTNER_PORTAL_URL;
    process.env.PARTNER_PORTAL_HOST = HOST;
    expect(portalUrlFromEnv()).toBe(HOST);
  });

  // HOST is what pos-cli exports after resolving a portal, so it has to be what is read back.
  test('PARTNER_PORTAL_HOST wins when both are set', () => {
    process.env.PARTNER_PORTAL_HOST = HOST;
    process.env.PARTNER_PORTAL_URL = ALIAS;
    expect(portalUrlFromEnv()).toBe(HOST);
  });

  test('an empty value names no portal', () => {
    process.env.PARTNER_PORTAL_URL = '';
    expect(portalUrlFromEnv()).toBeUndefined();
  });
});

describe('every reader sees the alias', () => {
  beforeEach(() => { process.env.PARTNER_PORTAL_URL = ALIAS; });

  test('Portal.url()', () => {
    expect(Portal.url()).toBe(ALIAS);
  });

  test('the module registry', () => {
    expect(getRegistryUrl()).toBe(ALIAS);
  });

  test('partnerPortalEnv exports it as PARTNER_PORTAL_HOST, over what .pos stored', () => {
    expect(partnerPortalEnv({ partner_portal_url: STORED })).toEqual({ PARTNER_PORTAL_HOST: ALIAS });
  });

  test('the Gateway, when the settings carry no portal', () => {
    expect(new Gateway({ url: 'https://unregistered.example.com', token: 't' }).partnerPortalUrl).toBe(ALIAS);
  });
});

describe('without either variable', () => {
  test('falls back to .pos and then to the public portal', () => {
    expect(partnerPortalEnv({ partner_portal_url: STORED })).toEqual({ PARTNER_PORTAL_HOST: STORED });
    expect(partnerPortalEnv({})).toEqual({});
    expect(Portal.url()).toBe('https://partners.platformos.com');
  });
});
