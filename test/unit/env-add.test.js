
import process from 'process';
import fs from 'fs';
import cli from '#test/utils/exec';
import { settingsFromDotPos } from '#lib/settings.js';

process.env['CI'] = 'true';

const run = (options) => cli(`env add ${options}`);

describe('commander env add', () => {
  // fs, not `rm -f`: nothing here needs a shell, and the suite spawns no shell at all.
  afterEach(() => fs.rmSync('.pos', { force: true }));

  test('adding with email and token', async () => {
    const { stdout } = await run('--url https://example.com --email pos-cli-ci@platformos.com --token 12345 e1');

    expect(stdout).toMatch('Environment https://example.com/ as e1 has been added successfully');

    const settings = settingsFromDotPos('e1');
    expect(settings['token']).toMatch('12345');
  });

  test('adding with email and token and partner_portal_url', async () => {
    const { stdout } = await run('--url https://example.com --email pos-cli-ci@platformos.com --token 12345 e2 --partner-portal-url http://portal.example.com');

    expect(stdout).toMatch('Environment https://example.com/ as e2 has been added successfully');

    const settings = settingsFromDotPos('e2');
    expect(settings['token']).toMatch('12345');
    expect(settings['partner_portal_url']).toMatch('http://portal.example.com');
  });

  // A personal token is not written into a project's .pos: pos-cli keeps one itself (portal add),
  // and a script hands one over in MPKIT_TOKEN.
  test('refuses a personal token, saying where it goes instead', async () => {
    const { stderr, stdout, code } = await run('--url https://example.com --token posp_abc123 e3');

    expect(code).not.toBe(0);
    expect(stderr + stdout).toMatch('pos-cli does not store in .pos');
    expect(stderr + stdout).toMatch('pos-cli env add e3 --url https://example.com/ --portal <name>');
    expect(stderr + stdout).toMatch('MPKIT_URL=https://example.com/ MPKIT_TOKEN=<token>');
    expect(stderr + stdout).not.toMatch('posp_abc123');
    expect(settingsFromDotPos('e3')).toBeUndefined();
  });
});
