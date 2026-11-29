// The site under test: the local preview of the build, or a deployed site with E2E_BASE_URL.
// Requests anywhere else are blocked.

/**
 * Where `npm run demo:preview` serves the built site for the tests. Not Vite's default, 4173,
 * which Troupe's demo uses, so a Troupe preview left running isn't mistaken for this one.
 */
export const PORT = 4174;
export const LOCAL = process.env.E2E_BASE_URL === undefined;
export const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${String(PORT)}/`;
export const SITE_HOST = new URL(BASE_URL).hostname;
