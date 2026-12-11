import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#lib/logger.js', () => ({
  default: { Debug: vi.fn(), Warn: vi.fn(), Error: vi.fn(), Info: vi.fn(), Success: vi.fn() }
}));

vi.mock('#lib/files.js', () => ({ default: { readJSON: vi.fn(), getConfig: vi.fn() } }));

vi.mock('#lib/personalBinding.js', async (importOriginal) => ({
  ...(await importOriginal()),
  bindToInstance: vi.fn(async settings => settings)
}));

import { fetchSettings, marketplaceEnv, settingsFromEnv } from '#lib/settings.js';
import { bindToInstance } from '#lib/personalBinding.js';
import files from '#lib/files.js';
import logger from '#lib/logger.js';

// fetchSettings is where every CLI command gets its credentials, so it is where a personal token
// is traded for one bound to the instance -- with the command's --otp-code, for a token that
// needs a two-factor session to be bound.
describe('fetchSettings binds what it resolves', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('MPKIT_URL', undefined);
    vi.stubEnv('MPKIT_EMAIL', undefined);
    vi.stubEnv('MPKIT_TOKEN', undefined);
    files.getConfig.mockReturnValue({ staging: { url: 'https://staging.example.com', token: 'posp_root' } });
  });
  afterEach(() => vi.unstubAllEnvs());

  test('a .pos environment, keeping its bound token where the environment is', async () => {
    bindToInstance.mockResolvedValueOnce({ url: 'https://staging.example.com', token: 'posp_bound', bound: true });

    expect(await fetchSettings('staging')).toMatchObject({ token: 'posp_bound' });
    expect(bindToInstance).toHaveBeenCalledWith(expect.objectContaining({ token: 'posp_root' }), 'staging', { otpCode: undefined });
  });

  // MPKIT_* has no .pos entry to keep a bound token on: null tells bindToInstance to keep it in memory.
  test('MPKIT_*, naming no environment to keep the bound token on', async () => {
    vi.stubEnv('MPKIT_URL', 'https://ci.example.com');
    vi.stubEnv('MPKIT_EMAIL', 'a@b.c');
    vi.stubEnv('MPKIT_TOKEN', 'posp_root');

    await fetchSettings('staging');

    expect(bindToInstance).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://ci.example.com' }), null, { otpCode: undefined });
  });

  test.each([
    ['a commander program', { opts: () => ({ otpCode: '123456' }) }],
    ['plain options', { otpCode: '123456' }]
  ])('passes --otp-code from %s', async (_, options) => {
    await fetchSettings('staging', options);

    expect(bindToInstance).toHaveBeenCalledWith(expect.anything(), 'staging', { otpCode: '123456' });
  });

  test('a bind that fails ends the command with its message', async () => {
    bindToInstance.mockRejectedValueOnce(new Error('The personal token was refused by https://portal.example.com.'));
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exited'); });

    await expect(fetchSettings('staging')).rejects.toThrow('exited');

    expect(logger.Error).toHaveBeenCalledWith('The personal token was refused by https://portal.example.com.');
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });

  // The MCP server and other long-lived callers turn it into an error of their own.
  test('a bind that fails is thrown to a caller that asked not to exit', async () => {
    bindToInstance.mockRejectedValueOnce(new Error('refused'));
    const exit = vi.spyOn(process, 'exit');

    await expect(fetchSettings('staging', { exit: false })).rejects.toThrow('refused');
    expect(exit).not.toHaveBeenCalled();
    exit.mockRestore();
  });
});

// A personal token in MPKIT_TOKEN is how a script or CI hands one over: the Portal knows whose it
// is, so MPKIT_EMAIL is not needed for it, and a set that is not enough is said, not ignored.
describe('MPKIT_*', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('MPKIT_URL', undefined);
    vi.stubEnv('MPKIT_EMAIL', undefined);
    vi.stubEnv('MPKIT_TOKEN', undefined);
    files.getConfig.mockReturnValue({ staging: { url: 'https://staging.example.com', token: 'per-instance', email: 'a@b.c' } });
  });
  afterEach(() => vi.unstubAllEnvs());

  test('a personal token needs no MPKIT_EMAIL, and is bound without an environment to keep it on', async () => {
    vi.stubEnv('MPKIT_URL', 'https://ci.example.com');
    vi.stubEnv('MPKIT_TOKEN', 'posp_root');

    expect(settingsFromEnv()).toEqual({ url: 'https://ci.example.com', token: 'posp_root' });
    await fetchSettings('staging');

    expect(bindToInstance).toHaveBeenCalledWith({ url: 'https://ci.example.com', token: 'posp_root' }, null, { otpCode: undefined });
    expect(logger.Warn).not.toHaveBeenCalled();
  });

  test('a token for one instance still needs MPKIT_EMAIL', () => {
    vi.stubEnv('MPKIT_URL', 'https://ci.example.com');
    vi.stubEnv('MPKIT_TOKEN', 'per-instance');

    expect(settingsFromEnv()).toBeUndefined();
  });

  // Falling back to .pos quietly ran the command against whatever instance .pos names.
  test.each([
    [{ MPKIT_URL: 'https://ci.example.com', MPKIT_TOKEN: 'per-instance' }, 'MPKIT_URL, MPKIT_TOKEN are set, but MPKIT_EMAIL is not'],
    [{ MPKIT_TOKEN: 'posp_root' }, 'MPKIT_TOKEN is set, but MPKIT_URL is not'],
    [{ MPKIT_EMAIL: 'a@b.c' }, 'MPKIT_EMAIL is set, but MPKIT_URL and MPKIT_TOKEN are not']
  ])('says when %o is not enough, and uses .pos', async (vars, message) => {
    for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);

    expect(await fetchSettings('staging')).toMatchObject({ url: 'https://staging.example.com' });
    expect(logger.Warn).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  test('says nothing when none is set', async () => {
    await fetchSettings('staging');

    expect(logger.Warn).not.toHaveBeenCalled();
  });
});

describe('marketplaceEnv', () => {
  test('hands over the settings a command resolved', () => {
    expect(marketplaceEnv({ url: 'https://a.example.com', token: 'posp_bound', email: 'a@b.c' }))
      .toEqual({ MARKETPLACE_URL: 'https://a.example.com', MARKETPLACE_TOKEN: 'posp_bound', MARKETPLACE_EMAIL: 'a@b.c' });
  });

  // process.env turns undefined into "undefined", which would go out as `From:`.
  test('leaves out an email there is not', () => {
    expect(marketplaceEnv({ url: 'https://a.example.com', token: 'posp_bound' })).not.toHaveProperty('MARKETPLACE_EMAIL');
  });
});
