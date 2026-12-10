import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('#lib/logger.js', () => ({ default: { Debug: vi.fn() } }));
vi.mock('#lib/portal.js', () => ({ default: { tokenInfo: vi.fn() } }));

import Portal from '#lib/portal.js';
import { guiSyncRefusal, tokenAccess } from '#lib/tokenAccess.js';

describe('tokenAccess', () => {
  beforeEach(() => vi.clearAllMocks());

  // The Portal resolves the patterns (scopes_granted) into the scopes they permit by name, so
  // pos-cli applies no rule of its own: it reads the names, and keeps the patterns to show.
  test('reads the scopes a personal token holds on the instance it is asked about, by name', async () => {
    Portal.tokenInfo.mockResolvedValue({
      personal: true, scopes_granted: ['instance:*:read', 'instance:code:write'],
      scopes_permitted: ['instance:records:read', 'instance:code:read', 'instance:code:write']
    });

    await expect(tokenAccess({ portalUrl: 'https://p', token: 't', instanceUuid: 'uuid-1' })).resolves.toEqual({
      scopes: ['instance:records:read', 'instance:code:read', 'instance:code:write'],
      granted: ['instance:*:read', 'instance:code:write'], personal: true
    });
    expect(Portal.tokenInfo).toHaveBeenCalledWith({ portalUrl: 'https://p', token: 't', instanceUuid: 'uuid-1' });
  });

  test('asks without an instance when none is known, and reads a token holding everything as full access', async () => {
    Portal.tokenInfo.mockResolvedValue({ personal: true, scopes_granted: ['*'], scopes_permitted: null });

    await expect(tokenAccess({ token: 't' })).resolves.toEqual({ scopes: null, granted: ['*'], personal: true });
    expect(Portal.tokenInfo).toHaveBeenCalledWith({ portalUrl: undefined, token: 't', instanceUuid: undefined });
  });

  test('reads a token holding nothing here as holding nothing', async () => {
    Portal.tokenInfo.mockResolvedValue({ personal: true, resource_uuid: null, scopes_granted: [], scopes_permitted: [] });

    await expect(tokenAccess({ token: 't', instanceUuid: 'uuid-1' })).resolves.toEqual({ scopes: [], granted: [], personal: true });
  });

  // A Portal from before personal tokens were renamed reports one as `global`.
  test('takes `global` from an older Portal as a personal token', async () => {
    Portal.tokenInfo.mockResolvedValue({ global: true, scopes_granted: ['*'], scopes_permitted: null });

    await expect(tokenAccess({ token: 't' })).resolves.toEqual({ scopes: null, granted: ['*'], personal: true });
  });

  // It only shapes what pos-cli offers; the Instance enforces. A per-instance token carries
  // no scopes, and a Portal too old to say or one that cannot be reached must not make the
  // GUI hide things the token can do.
  test.each([
    ['a per-instance token', () => Portal.tokenInfo.mockResolvedValue({ resource_uuid: 'x' })],
    ['a Portal that cannot be reached', () => Portal.tokenInfo.mockRejectedValue(new Error('ECONNREFUSED'))]
  ])('reads %s as full access', async (_name, arrange) => {
    arrange();

    await expect(tokenAccess({ token: 't' })).resolves.toEqual({ scopes: null, granted: null, personal: false });
  });
});

describe('guiSyncRefusal', () => {
  test('lets --sync start with instance:code:write or full access', () => {
    expect(guiSyncRefusal(['instance:code:read', 'instance:code:write'])).toBeNull();
    expect(guiSyncRefusal(null)).toBeNull();
  });

  test('refuses --sync without instance:code:write, naming the scope', () => {
    expect(guiSyncRefusal(['instance:records:read', 'instance:code:read'])).toContain('instance:code:write');
    expect(guiSyncRefusal(['instance:records:write'])).toContain('without --sync');
  });
});
