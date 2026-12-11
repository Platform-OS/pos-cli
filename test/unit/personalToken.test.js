import { describe, test, expect } from 'vitest';
import { isPersonalToken, isPersonalTokenInfo } from '#lib/utils/personalToken.js';

describe('isPersonalToken', () => {
  test('recognises a token by its prefix', () => {
    expect(isPersonalToken('posp_abc')).toBe(true);
  });

  test.each(['abc', '', null, undefined, 'xposp_abc', 'posg_abc'])('takes %s for a per-instance token', (token) => {
    expect(isPersonalToken(token)).toBe(false);
  });
});

describe('isPersonalTokenInfo', () => {
  test.each([
    [{ personal: true }, true],
    [{ global: true }, false],
    [{ resource_uuid: 'x' }, false],
    [null, false]
  ])('reads %j as %s', (info, expected) => {
    expect(isPersonalTokenInfo(info)).toBe(expected);
  });
});
