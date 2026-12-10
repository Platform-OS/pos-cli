/**
 * How pos-cli tells a Partner Portal personal token from a per-instance one, with no request:
 * the Portal issues it with one of these prefixes. `posp_` is the current one; `posg_` is what
 * tokens made before the rename (when these were called global tokens) start with, and the
 * Portal still accepts them.
 */
const PERSONAL_TOKEN_PREFIXES = ['posp_', 'posg_'];

const isPersonalToken = (token) => {
  const value = String(token || '');
  return PERSONAL_TOKEN_PREFIXES.some(prefix => value.startsWith(prefix));
};

// Whether /oauth/token/info describes a personal token. `global` is the name a Portal from
// before the rename reports it under.
const isPersonalTokenInfo = (info) => !!(info?.personal ?? info?.global);

export { PERSONAL_TOKEN_PREFIXES, isPersonalToken, isPersonalTokenInfo };
