import { describe, test, expect } from 'vitest';
import { PERSONAL_TOKEN_PREFIXES, isPersonalToken, isPersonalTokenInfo } from '#lib/utils/personalToken.js';

describe('isPersonalToken', () => {
  // posg_ is what a token made before the rename (a "global token") starts with.
  test.each(['posp_abc', 'posg_abc'])('recognises %s by its prefix', (token) => {
    expect(isPersonalToken(token)).toBe(true);
  });

  test.each(['abc', '', null, undefined, 'xposp_abc'])('takes %s for a per-instance token', (token) => {
    expect(isPersonalToken(token)).toBe(false);
  });

  test('lists the current prefix first', () => {
    expect(PERSONAL_TOKEN_PREFIXES[0]).toBe('posp_');
  });
});

describe('isPersonalTokenInfo', () => {
  test.each([
    [{ personal: true }, true],
    [{ personal: true, global: true }, true],
    [{ global: true }, true],
    [{ resource_uuid: 'x' }, false],
    [null, false]
  ])('reads %j as %s', (info, expected) => {
    expect(isPersonalTokenInfo(info)).toBe(expected);
  });
});
