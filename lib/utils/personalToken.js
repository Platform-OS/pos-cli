/**
 * How pos-cli tells a Partner Portal personal token from a per-instance one, with no request:
 * the Portal issues it with this prefix.
 */
const PERSONAL_TOKEN_PREFIX = 'posp_';

const isPersonalToken = (token) => String(token || '').startsWith(PERSONAL_TOKEN_PREFIX);

// Whether /oauth/token/info describes a personal token.
const isPersonalTokenInfo = (info) => !!info?.personal;

export { PERSONAL_TOKEN_PREFIX, isPersonalToken, isPersonalTokenInfo };
