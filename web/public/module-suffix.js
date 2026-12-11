/**
 * S-173 — the session-token suffix a module adds to a sibling import.
 *
 * Static files require the session token (S-110), and a native ES import does
 * not carry it: a plain `import "./x.js"` asks the server for `x.js` without a
 * token and receives 401. Every module that imports a sibling therefore imports
 * it dynamically with this suffix.
 *
 * This module imports nothing itself, so it is always safe to load; the caller
 * still has to reach it with a token, exactly like any other static file.
 *
 * @param {{ href?: string } | undefined} locationRef
 * @returns {string} `?t=<token>`, or `""` when there is no usable location.
 */
export function moduleSuffix(locationRef = globalThis.location) {
  const href = typeof locationRef?.href === "string" ? locationRef.href : "";
  if (href.length === 0) return "";
  try {
    const token = new URL(href).searchParams.get("t") ?? "";
    return token.length > 0 ? `?t=${encodeURIComponent(token)}` : "";
  } catch {
    return "";
  }
}
