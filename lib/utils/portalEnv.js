/**
 * The Partner Portal the operator's environment names, or undefined when it names none.
 *
 * PARTNER_PORTAL_URL is an alias of PARTNER_PORTAL_HOST, and every reader of either goes
 * through here so the two names cannot come to mean different things in different commands.
 * HOST is read first because it is the name pos-cli itself exports (partnerPortalEnv in
 * lib/portal.js): a command that resolved a portal and exported it must read back what it
 * exported, even when the operator's shell also carries a different PARTNER_PORTAL_URL.
 *
 * Its own module, with no imports, so that the module registry and the Gateway can read it
 * without loading the Portal client — and without every test that replaces lib/portal.js
 * having to provide it.
 */
const portalUrlFromEnv = () => process.env.PARTNER_PORTAL_HOST || process.env.PARTNER_PORTAL_URL || undefined;

export { portalUrlFromEnv };
