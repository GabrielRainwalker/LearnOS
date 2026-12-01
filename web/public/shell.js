/**
 * S-142 — the V3.2 shell: the side menu, the hash router and the theme.
 *
 * Plain ES module with no build step. It never touches the network and never
 * computes pedagogical state; it only maps a hash to an area and paints the
 * menu. The theme is display only: it is written to `localStorage`, never sent
 * to the server and never stored in a learning store.
 */

/** The order of the V3.2 side menu, exactly as drawn in `Main.dc.html`. */
export const MENU = [
  { id: "inicio", label: "Início", href: "#/inicio" },
  { id: "estudar", label: "Estudar", href: "#/estudar" },
  { id: "biblioteca", label: "Biblioteca", href: "#/biblioteca" },
  { id: "aprofundar", label: "Aprofundar", href: "#/aprofundar" },
  { id: "concursos", label: "Concursos", href: "#/concursos" },
  { id: "idiomas", label: "Idiomas", href: "#/idiomas" },
  { id: "percursos", label: "Percursos", href: "#/percursos" },
  { id: "revisoes", label: "Revisões", href: "#/revisoes" },
  { id: "progresso", label: "Progresso", href: "#/progresso" },
  { id: "caderno", label: "Caderno", href: "#/caderno" },
  { id: "config", label: "Configurações", href: "#/config" },
];

const AREA_IDS = new Set(MENU.map((entry) => entry.id));

/**
 * The one area a hash names. `#/concursos/provas` is the concursos area with
 * the `provas` sub-tab; `#/provas/…` is the old hash and lands in concursos.
 * An unknown hash falls back to Estudar, the page's default screen.
 *
 * @param {string} hash
 * @returns {{ area: string, tab: string | null }}
 */
export function routeFor(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const withoutHash = raw.startsWith("#") ? raw.slice(1) : raw;
  const parts = withoutHash.split("/").filter((part) => part.length > 0);
  const head = parts[0] ?? "";

  if (head === "provas") return { area: "concursos", tab: "provas" };
  if (AREA_IDS.has(head)) return { area: head, tab: parts[1] ?? null };
  return { area: "estudar", tab: null };
}

/**
 * Paints the menu in `nav`. Anchors carry the hash so the router owns the
 * navigation; the active entry carries `aria-current="page"` and the last
 * entry (Configurações) is separated at the bottom.
 */
export function renderMenu(nav, activeId = null, documentRef = globalThis.document) {
  if (nav === null || nav === undefined || typeof nav.replaceChildren !== "function") return nav;
  nav.replaceChildren();
  for (const entry of MENU) {
    const link = documentRef.createElement("a");
    link.className = entry.id === "config" ? "menu-link menu-link-bottom" : "menu-link";
    link.href = entry.href;
    link.textContent = entry.label;
    if (entry.id === activeId) link.setAttribute("aria-current", "page");
    nav.append(link);
  }
  return nav;
}

/** The storage key of the theme choice; the value is `light`, `dark` or `system`. */
export const THEME_KEY = "learning-os.theme";

/** The three choices, in the order the toggle cycles them. */
export const THEMES = ["light", "dark", "system"];

function normalizeTheme(value) {
  return value === "light" || value === "dark" ? value : "system";
}

function storageOf(documentRef) {
  try {
    return documentRef?.defaultView?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readStoredTheme(documentRef) {
  try {
    const stored = storageOf(documentRef)?.getItem(THEME_KEY);
    return normalizeTheme(stored);
  } catch {
    return "system";
  }
}

function writeStoredTheme(choice, documentRef) {
  try {
    storageOf(documentRef)?.setItem(THEME_KEY, choice);
  } catch {
    // Private mode or a disabled storage: the theme still applies for this page.
  }
}

function prefersDark(documentRef) {
  try {
    const media =
      documentRef?.defaultView?.matchMedia?.("(prefers-color-scheme: dark)") ??
      globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    return media?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Applies `choice` (`light`, `dark` or `system`) and returns the effective
 * theme. A missing choice reads the stored one; an unreadable storage means
 * `system`, which follows `prefers-color-scheme`.
 *
 * The result is written as `data-theme="light|dark"` on `<html>`, never as
 * `system`: CSS only knows the two rendered themes.
 */
export function applyTheme(choice, doc = globalThis.document) {
  const wanted = choice === undefined || choice === null ? readStoredTheme(doc) : normalizeTheme(choice);
  writeStoredTheme(wanted, doc);
  const resolved = wanted === "system" ? (prefersDark(doc) ? "dark" : "light") : wanted;
  try {
    doc?.documentElement?.setAttribute("data-theme", resolved);
  } catch {
    // A document without a root element only happens in tests.
  }
  return resolved;
}
