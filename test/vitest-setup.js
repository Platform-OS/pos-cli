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

// PARTNER_PORTAL_URL is an alias of PARTNER_PORTAL_HOST (lib/utils/portalEnv.js), and people
// export it in their shell profile. Suites that mean "no portal override" delete HOST only, so an
// operator's alias would otherwise point every one of them at a real portal. Until the alias
// existed nothing read this variable, so clearing it leaves the suite as it always ran; a test
// about the alias sets it itself.
delete process.env.PARTNER_PORTAL_URL;

// Silence logger output; tests that assert on logger calls use vi.mocked(logger).Warn etc.
// `isServerMode` is the real rule, not a stub: it decides where output goes, and a suite that
// sets POS_CLI_SERVER_MODE must see it honoured.
vi.mock('#lib/logger.js', () => ({
  default: { Debug: vi.fn(), Error: vi.fn(), Info: vi.fn(), Warn: vi.fn(), Success: vi.fn() },
  isServerMode: () => process.env.POS_CLI_SERVER_MODE === '1'
}));
