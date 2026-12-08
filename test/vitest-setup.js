import fs from 'fs';
import os from 'os';
import path from 'path';

// dotenv is not loaded here: a test that needs real credentials imports 'dotenv/config' itself,
// which happens before this setup runs. Credentials are not cleared here either, or those tests
// would break.

// Otherwise the MCP server appends to ~/.pos-cli/logs/mcp-min.log, mixing test noise into the log
// someone reads when debugging a real session. A test that wants to read what was logged sets
// this itself.
if (!process.env.MCP_MIN_LOG_FILE) {
  process.env.MCP_MIN_LOG_FILE = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cli-test-log-')),
    'mcp-min.log'
  );
}

// PARTNER_PORTAL_URL is the default Partner Portal (lib/utils/portalEnv.js), and people export it
// in a shell profile or an MCP client's config. Most suites that mean "no portal configured" delete
// PARTNER_PORTAL_HOST and nothing else, so an operator's PARTNER_PORTAL_URL would otherwise point
// them at a real portal. Before it became the CLI-wide default only the MCP env-add tool read it,
// and that suite sets and restores it itself, so clearing it here changes no suite's starting
// point. PARTNER_PORTAL_HOST is deliberately left alone: integration runs against a private stack
// may depend on it.
delete process.env.PARTNER_PORTAL_URL;

// Silence logger output; tests that assert on logger calls use vi.mocked(logger).Warn etc.
// `isServerMode` is the real rule, not a stub: it decides where output goes, and a suite that
// sets POS_CLI_SERVER_MODE must see it honoured.
vi.mock('#lib/logger.js', () => ({
  default: { Debug: vi.fn(), Error: vi.fn(), Info: vi.fn(), Warn: vi.fn(), Success: vi.fn() },
  isServerMode: () => process.env.POS_CLI_SERVER_MODE === '1'
}));
