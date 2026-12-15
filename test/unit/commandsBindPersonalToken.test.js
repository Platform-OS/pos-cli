import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

// The commands that start other processes or long-running work -- deploy, sync, gui serve --
// hand their credentials on in MARKETPLACE_*. A personal token must reach them already bound to
// the instance: the Portal trades it, and nothing downstream ever sees the personal one. These
// run the real bin scripts and the real fetchSettings / bindToInstance; only the Portal's
// answer and the work the command would then do are stubbed.

const PERSONAL = 'posp_root_personal_token';
const BOUND = 'posp_bound_to_ci';

vi.mock('#lib/logger.js', () => ({
  default: { Debug: vi.fn(), Warn: vi.fn(), Error: vi.fn(), Info: vi.fn(), Success: vi.fn(), Print: vi.fn() }
}));

// Each bin script defines its options on the shared program: a fresh one per run.
const programs = vi.hoisted(() => ({ current: null }));
vi.mock('#lib/program.js', () => ({ get program() { return programs.current; } }));

vi.mock('#lib/portal.js', async (importOriginal) => {
  const original = await importOriginal();
  original.default.bindPersonalToken = vi.fn(async () => ({ access_token: BOUND, expires_in: 3600 }));
  return original;
});

// No two-factor session is needed for this token; the step-up itself is covered elsewhere.
vi.mock('#lib/twoFactorSession.js', () => ({ ensureSession: vi.fn(async () => null), ensureSessionForCommand: vi.fn(async () => {}) }));

vi.mock('#lib/deploy/strategy.js', () => ({ default: { run: vi.fn() } }));
vi.mock('#lib/watch.js', () => ({
  start: vi.fn(async () => ({ watcher: {}, liveReloadServer: null })),
  setupGracefulShutdown: vi.fn(),
  sendFile: vi.fn()
}));
vi.mock('#lib/server.js', () => ({ start: vi.fn() }));
vi.mock('#lib/swagger-client.js', () => ({ SwaggerProxy: { client: vi.fn(async () => ({ instance: { uuid: 'u' } })) } }));
vi.mock('#lib/tokenAccess.js', () => ({ tokenAccess: vi.fn(async () => ({ scopes: null })), guiSyncRefusal: vi.fn(() => null) }));

const runCommand = async (script, args) => {
  vi.resetModules();
  const { Command } = await import('commander');
  programs.current = new Command();
  process.argv = ['node', script, ...args];
  await import(`../../bin/${script}.js`);
};

describe('a personal MPKIT_TOKEN reaches what a command starts bound to the instance', () => {
  const savedArgv = process.argv;

  beforeEach(() => {
    vi.clearAllMocks();
    // Stubbed, including what the commands write, so unstubAllEnvs puts every one back.
    for (const name of ['MARKETPLACE_TOKEN', 'MARKETPLACE_URL', 'MARKETPLACE_EMAIL', 'MPKIT_EMAIL']) vi.stubEnv(name, undefined);
    vi.stubEnv('MPKIT_URL', 'https://ci.example.com');
    vi.stubEnv('MPKIT_TOKEN', PERSONAL);
  });

  afterEach(() => {
    process.argv = savedArgv;
    vi.unstubAllEnvs();
  });

  const expectBound = (env) => {
    expect(env.MARKETPLACE_TOKEN).toBe(BOUND);
    expect(env.MARKETPLACE_URL).toBe('https://ci.example.com');
    // No MPKIT_EMAIL: left out, not the string "undefined".
    expect(env.MARKETPLACE_EMAIL).toBeUndefined();
  };

  test('deploy', async () => {
    const { default: Portal } = await import('#lib/portal.js');
    const { default: strategy } = await import('#lib/deploy/strategy.js');
    await runCommand('pos-cli-deploy', []);

    await vi.waitFor(() => expect(strategy.run).toHaveBeenCalled());
    expectBound(strategy.run.mock.calls[0][0].opts.env);
    expect(strategy.run.mock.calls[0][0].opts.authData.token).toBe(BOUND);
    expect(Portal.bindPersonalToken).toHaveBeenCalledWith(expect.objectContaining({ token: PERSONAL, instanceHost: 'ci.example.com' }));
  });

  test('sync', async () => {
    const { start } = await import('#lib/watch.js');
    await runCommand('pos-cli-sync', []);

    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    expectBound(start.mock.calls[0][0]);
  });

  test('gui serve --sync, for the web server and the watcher', async () => {
    const { start: server } = await import('#lib/server.js');
    const { start: watch } = await import('#lib/watch.js');
    await runCommand('pos-cli-gui-serve', ['--sync']);

    await vi.waitFor(() => expect(watch).toHaveBeenCalled());
    expectBound(server.mock.calls[0][0]);
    expectBound(watch.mock.calls[0][0]);
  });
});
