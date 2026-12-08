/**
 * Which Partner Portal a command talks to, as far as the environment variables decide it.
 *
 * Two variables, with two different jobs:
 *
 * - PARTNER_PORTAL_HOST is an override. It wins over the partner_portal_url .pos stores for
 *   an environment, and it is the name pos-cli itself exports to its child processes once it
 *   has resolved a portal (partnerPortalEnv in lib/portal.js).
 * - PARTNER_PORTAL_URL is a default. It is used only where nothing more specific names a
 *   portal: an environment stored without one, or a command that has no environment at all
 *   (modules install, modules push). It never beats what .pos stores.
 *
 * The difference is how each gets set. HOST is set for a run, around one command. URL is
 * exported once — in a shell profile, in an MCP client's config so its env-add tool registers
 * private-stack instances — and then applies to every command in every project. As an
 * override it would send an instance stored against one portal to another, two-factor
 * step-ups and token refreshes included.
 *
 * Every reader of either variable goes through here, so the two cannot come to mean different
 * things in different commands. This module has no imports, so the module registry and the
 * Gateway can use it without loading the Portal client — and so tests that replace
 * lib/portal.js wholesale need not provide it.
 */
const portalOverrideFromEnv = () => process.env.PARTNER_PORTAL_HOST || undefined;

const portalDefaultFromEnv = () => process.env.PARTNER_PORTAL_URL || undefined;

/**
 * The portal for an environment whose stored partner_portal_url is `stored` (which may be
 * undefined): the override, then what .pos stored, then the default. Undefined when none of
 * the three names a portal, so a caller can tell "nothing chosen" from the public portal.
 */
const resolvePortalUrl = (stored) => portalOverrideFromEnv() || stored || portalDefaultFromEnv() || undefined;

/** The portal the environment variables name for a command with no stored portal to consult. */
const portalUrlFromEnv = () => resolvePortalUrl(undefined);

export { portalOverrideFromEnv, portalDefaultFromEnv, resolvePortalUrl, portalUrlFromEnv };
