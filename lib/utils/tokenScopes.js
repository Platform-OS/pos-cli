/**
 * A Partner Portal personal token carries scopes -- `instance:records:read`,
 * `instance:code:write`, ... -- and an Instance refuses whatever a token's scopes do not cover
 * as `403 {"error":"insufficient_scope","required_scopes":[...]}`.
 *
 * Told apart from every other refusal on purpose. It is not a 401: the token is valid and
 * `pos-cli env refresh-token` would only mint another one with the same scopes, so the
 * advice a 401 carries is exactly wrong here.
 *
 * pos-cli knows none of the rules scopes follow -- wildcards, which reads hand over a secret,
 * what a write covers. The Partner Portal decides, and reports the scopes a token holds by
 * name (`scopes_permitted`, see lib/tokenAccess.js), so all pos-cli ever asks is whether a
 * name is in that list.
 */
const INSUFFICIENT_SCOPE = 'insufficient_scope';

// The Partner Portal refuses a personal token with two more 403s, each needing its own fix and
// neither fixable by `refresh-token`:
// - two_factor_not_enabled: the token needs a two-factor session, but its account has no
//   second factor (turned off since, or never set up while its Partner requires one), so no
//   session can ever be had. Asking for a code would loop forever.
// - instance_not_covered: the token has the scope, but does not reach that instance, or its
//   owner cannot change it.
const TWO_FACTOR_NOT_ENABLED = 'two_factor_not_enabled';
const INSTANCE_NOT_COVERED = 'instance_not_covered';

/**
 * Whether a token may do what needs `scope`, given the scopes the Partner Portal says it
 * holds (lib/tokenAccess.js). `null` means it holds every scope -- a per-instance token, or
 * one the Portal reports as unlimited -- and so does an answer that is not a list, since
 * this only shapes what pos-cli offers and the Instance enforces the rest.
 */
const permits = (permitted, scope) => !Array.isArray(permitted) || permitted.includes(scope);

const bodyOf = (error) => {
  const body = error?.response?.body;
  return body && typeof body === 'object' ? body : null;
};

const isInsufficientScopeRefusal = (error) =>
  error?.statusCode === 403 && bodyOf(error)?.error === INSUFFICIENT_SCOPE;

// A two-factor refusal, so the Portal answers it 401 like the others and only the body
// tells it apart. 403 is still read, as the Portal answered it briefly during development.
const isTwoFactorNotEnabled = (error) =>
  [401, 403].includes(error?.statusCode) && bodyOf(error)?.error === TWO_FACTOR_NOT_ENABLED;

const isInstanceNotCovered = (error) =>
  error?.statusCode === 403 && bodyOf(error)?.error === INSTANCE_NOT_COVERED;

const requiredScopesOf = (error) => {
  const scopes = bodyOf(error)?.required_scopes;
  return Array.isArray(scopes) ? scopes.filter(scope => typeof scope === 'string' && scope) : [];
};

const hostOf = (error) => {
  try {
    return new URL(error?.options?.uri).host;
  } catch {
    return null;
  }
};

// What the Instance said, when it said anything. It answers in GraphQL's shape --
// `errors: [{ message }]` -- but plain strings are read too.
const instanceReason = (error) => {
  const errors = bodyOf(error)?.errors;
  if (!Array.isArray(errors)) return null;

  const messages = errors
    .map(entry => (typeof entry === 'string' ? entry : entry?.message))
    .filter(Boolean);

  return messages.length ? messages.join('\n') : null;
};

const scopeList = (scopes) => {
  if (scopes.length === 1) return `the ${scopes[0]} scope`;

  return `the ${scopes.slice(0, -1).join(', ')} and ${scopes[scopes.length - 1]} scopes`;
};

const hostOfUrl = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

// `instance` is the instance URL when the caller knows it. Preferred over the request's own
// host, which is not the instance's when the request went elsewhere -- a presign sent to
// DEPLOY_SERVICE_URL.
const insufficientScopeMessage = (error, { instance } = {}) => {
  const scopes = requiredScopesOf(error);
  const host = hostOfUrl(instance) || hostOf(error) || 'this instance';

  // An empty required_scopes means no scope would help: the request is closed to every
  // token limited to scopes, or the instance could not tell what it needs (a GraphQL
  // document it could not read). Telling the operator to add a scope would send them after
  // one that does not exist.
  if (!scopes.length) {
    const reason = instanceReason(error);
    return `This token's scopes do not allow this on ${host}.` +
      (reason ? `\n${reason}` : '') +
      '\nNo scope covers it: use a token that is not limited to scopes (an Administrator token, or one from `pos-cli env add`).' +
      '\nThis is not something `pos-cli env refresh-token` can fix — the token is valid, it is just limited.';
  }

  return `This token does not have ${scopeList(scopes)} needed for this on ${host}.` +
    '\nCreate a token with it on the Partner Portal Tokens page.' +
    '\nThis is not something `pos-cli env refresh-token` can fix — the token is valid, it just does not have that scope.';
};

const twoFactorNotEnabledMessage = () =>
  'This token needs a two-factor session, but two-factor authentication is not enabled on its account. ' +
  'Enable it again on the Partner Portal (Your account → Two-factor authentication), or create a new token.';

// `instance` names the instance when the caller knows it. A refusal from the Portal's own
// API carries the Portal's URL, not the instance's, so the host is never guessed from it.
const instanceNotCoveredMessage = (instance) =>
  `This token does not reach ${instance || 'this instance'}, or its owner cannot change it. ` +
  'Use a token created for this instance (or for all instances) on the Partner Portal Tokens page.';

// Every refusal of a valid token for what it is not allowed to do, whichever side sent it.
// Callers that only need "is this one of those, and what do we say" ask these two.
const isTokenRefusal = (error) =>
  isInsufficientScopeRefusal(error) || isTwoFactorNotEnabled(error) || isInstanceNotCovered(error);

// `instance` defaults to the one the Gateway recorded on the error (explainTokenRefusal), so
// a caller reporting the refusal later -- reportCommandError, ServerError -- names the same
// instance the Gateway did rather than the host the request went to.
const tokenRefusalMessage = (error, { instance = error?.instance } = {}) => {
  if (isInsufficientScopeRefusal(error)) return insufficientScopeMessage(error, { instance });
  if (isTwoFactorNotEnabled(error)) return twoFactorNotEnabledMessage();
  if (isInstanceNotCovered(error)) return instanceNotCoveredMessage(instance);
  return null;
};

export {
  INSTANCE_NOT_COVERED,
  INSUFFICIENT_SCOPE,
  TWO_FACTOR_NOT_ENABLED,
  instanceNotCoveredMessage,
  instanceReason,
  insufficientScopeMessage,
  isInstanceNotCovered,
  isInsufficientScopeRefusal,
  isTokenRefusal,
  isTwoFactorNotEnabled,
  tokenRefusalMessage,
  twoFactorNotEnabledMessage,
  permits,
  requiredScopesOf
};
