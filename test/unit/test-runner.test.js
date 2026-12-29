import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../lib/logger.js', () => ({
  default: {
    Info: vi.fn(),
    Error: vi.fn(),
    Success: vi.fn(),
    Print: vi.fn(),
    Debug: vi.fn(),
    Warn: vi.fn(),
  },
}));

vi.mock('../../lib/ServerError.js', () => ({
  default: {
    isNetworkError: vi.fn((e) => e?.name === 'StatusCodeError' || e?.name === 'RequestError'),
    handler: vi.fn(),
  },
}));

import { runSingleTest } from '../../lib/test-runner/index.js';
import logger from '../../lib/logger.js';
import ServerError from '../../lib/ServerError.js';

const sampleFailedReport = {
  success: false,
  total_tests: 1,
  total_errors: 1,
  total_assertions: 1,
  duration_ms: 42,
  tests: [
    {
      name: 'modules/tests/sample_test',
      success: false,
      assertions: 1,
      errors: { x: ['expected 2, got 1'] },
    },
  ],
};

describe('runSingleTest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prints failed assertions from StatusCodeError with parsed error.response.body', async () => {
    const err = new Error('Request failed with status 500');
    err.name = 'StatusCodeError';
    err.statusCode = 500;
    err.response = {
      statusCode: 500,
      body: sampleFailedReport,
      headers: {},
    };

    const gateway = { test: vi.fn().mockRejectedValue(err) };
    const ok = await runSingleTest(gateway, 'sample_test');

    expect(ok).toBe(false);
    expect(ServerError.handler).not.toHaveBeenCalled();
    const errorCalls = logger.Error.mock.calls.map((c) => String(c[0]));
    expect(errorCalls.some((msg) => msg.includes('modules/tests/sample_test'))).toBe(true);
    expect(errorCalls.some((msg) => msg.includes('expected 2, got 1'))).toBe(true);
  });

  it('prints failed assertions from StatusCodeError with JSON string error.response.body', async () => {
    const err = new Error('Request failed with status 500');
    err.name = 'StatusCodeError';
    err.statusCode = 500;
    err.response = {
      statusCode: 500,
      body: JSON.stringify(sampleFailedReport),
      headers: {},
    };

    const gateway = { test: vi.fn().mockRejectedValue(err) };
    const ok = await runSingleTest(gateway, 'sample_test');

    expect(ok).toBe(false);
    expect(ServerError.handler).not.toHaveBeenCalled();
    const errorCalls = logger.Error.mock.calls.map((c) => String(c[0]));
    expect(errorCalls.some((msg) => msg.includes('modules/tests/sample_test'))).toBe(true);
  });

  it('still supports legacy "500 - {json}" error.message format', async () => {
    const err = new Error(`500 - ${JSON.stringify(sampleFailedReport)}`);
    err.name = 'StatusCodeError';
    err.statusCode = 500;

    const gateway = { test: vi.fn().mockRejectedValue(err) };
    const ok = await runSingleTest(gateway, 'sample_test');

    expect(ok).toBe(false);
    expect(ServerError.handler).not.toHaveBeenCalled();
    const errorCalls = logger.Error.mock.calls.map((c) => String(c[0]));
    expect(errorCalls.some((msg) => msg.includes('modules/tests/sample_test'))).toBe(true);
  });

  it('delegates non-report StatusCodeError to ServerError.handler', async () => {
    const err = new Error('Request failed with status 500');
    err.name = 'StatusCodeError';
    err.statusCode = 500;
    err.response = {
      statusCode: 500,
      body: '<html>500 Internal Server Error</html>',
      headers: {},
    };

    const gateway = { test: vi.fn().mockRejectedValue(err) };
    const ok = await runSingleTest(gateway, 'sample_test');

    expect(ok).toBe(false);
    expect(ServerError.handler).toHaveBeenCalledWith(err);
  });
});
