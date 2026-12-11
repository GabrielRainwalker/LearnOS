/**
 * S-143 — LaTeX from the tutor, rendered with KaTeX.
 *
 * The tutor writes `$…$` inline and `$$…$$` display math. This module splits a
 * text into plain and math segments and renders only the math through KaTeX:
 * plain text always reaches the page as a text node, so model text can never
 * become markup. `\$` is a literal dollar sign; code spans and fences are
 * copied verbatim and never parsed as math.
 *
 * KaTeX is a web-only dependency. The browser loads the vendored copy the
 * server exports under `/vendor/katex/` (the same session token as every other
 * static file); Node, where the tests run, resolves the package directly.
 * KaTeX is configured with `trust: false` and `strict: "ignore"` and never
 * fetches anything from the network.
 *
 * S-170 — `mhchem` ships inside the `katex` package; loading its contrib adds
 * `\ce{…}` and `\pu{…}` to the same KaTeX instance. No new dependency.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const VENDOR_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const KATEX_OPTIONS = { throwOnError: false, trust: false, strict: "ignore" };
const ERROR_COLOR = "#cc0000";

// A browser has a real `document`; the Node tests inject only `window.location`
// (for hash routing), so they keep resolving the installed package.
const HAS_DOM = typeof window !== "undefined" && typeof window.document?.createElement === "function";

async function loadKatex() {
  if (HAS_DOM) {
    // The contrib imports `../katex.mjs`; the server appends the session token
    // to that relative import, so the browser loads the same module instance.
    const [module] = await Promise.all([
      import(`/vendor/katex/katex.mjs${VENDOR_SUFFIX}`),
      import(`/vendor/katex/contrib/mhchem.mjs${VENDOR_SUFFIX}`),
    ]);
    return module.default ?? module;
  }
  await import("katex/contrib/mhchem");
  const module = await import("katex");
  return module.default ?? module;
}

const katex = await loadKatex();

/**
 * Splits `text` into plain and math segments. Math delimiters are dropped
 * from `value`; an unmatched `$` stays ordinary text.
 *
 * @param {string} text
 * @returns {Array<{ kind: "text" | "inline" | "display", value: string }>}
 */
export function splitMath(text) {
  const source = typeof text === "string" ? text : "";
  const segments = [];
  let plain = "";
  let index = 0;

  const flush = () => {
    if (plain.length === 0) return;
    segments.push({ kind: "text", value: plain });
    plain = "";
  };

  while (index < source.length) {
    const char = source[index];

    // `\$` is a literal dollar sign, never a math delimiter.
    if (char === "\\" && source[index + 1] === "$") {
      plain += "$";
      index += 2;
      continue;
    }

    // A code span or fence is copied verbatim: math is never parsed inside it.
    if (char === "`") {
      const size = backtickRun(source, index);
      const close = source.indexOf("`".repeat(size), index + size);
      if (close === -1) {
        plain += source.slice(index);
        index = source.length;
        continue;
      }
      plain += source.slice(index, close + size);
      index = close + size;
      continue;
    }

    if (char === "$") {
      const display = source[index + 1] === "$";
      const open = display ? 2 : 1;
      const close = closingDollar(source, index + open, display);
      if (close !== -1 && close > index + open) {
        flush();
        segments.push({ kind: display ? "display" : "inline", value: source.slice(index + open, close) });
        index = close + open;
        continue;
      }
    }

    plain += char;
    index += 1;
  }

  flush();
  return segments;
}

/** Length of the backtick run starting at `start`. */
function backtickRun(source, start) {
  let end = start;
  while (source[end] === "`") end += 1;
  return end - start;
}

/**
 * The closing delimiter for a math segment, or -1. A backslash escapes the
 * next character (so `\$` inside math is not a delimiter). Inline math stops
 * at the end of the line; display math may span lines.
 */
function closingDollar(source, from, display) {
  let index = from;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\n" && !display) return -1;
    if (char === "$" && (!display || source[index + 1] === "$")) return index;
    index += 1;
  }
  return -1;
}

/** A text node, or a detached element when the injected document has no text nodes. */
function textNode(documentRef, value) {
  if (typeof documentRef.createTextNode === "function") return documentRef.createTextNode(value);
  const node = documentRef.createElement("span");
  node.textContent = value;
  return node;
}

/** The red fallback for LaTeX KaTeX could not even try to render. */
function errorNode(documentRef, raw, display) {
  const node = documentRef.createElement(display ? "div" : "span");
  node.className = `math math-${display ? "display" : "inline"} math-error`;
  if (node.style !== undefined && node.style !== null) node.style.color = ERROR_COLOR;
  node.textContent = raw;
  return node;
}

/**
 * Renders `text` as a fragment of text nodes and KaTeX output.
 *
 * Only KaTeX's own markup is assigned with `innerHTML`; every other character
 * is a text node. Invalid LaTeX never throws and never blanks the message:
 * KaTeX returns its red source text, and an unexpected failure falls back to
 * the raw source.
 *
 * @param {string} text
 * @param {Document} [document]
 * @returns {DocumentFragment}
 */
export function renderMath(text, document = typeof globalThis === "undefined" ? undefined : globalThis.document) {
  const documentRef = document;
  if (documentRef === undefined || documentRef === null) {
    throw new Error("renderMath needs a document");
  }
  const fragment =
    typeof documentRef.createDocumentFragment === "function"
      ? documentRef.createDocumentFragment()
      : documentRef.createElement("span");

  for (const segment of splitMath(text)) {
    if (segment.kind === "text") {
      fragment.appendChild(textNode(documentRef, segment.value));
      continue;
    }
    const display = segment.kind === "display";
    const wrapper = documentRef.createElement(display ? "div" : "span");
    wrapper.className = `math math-${segment.kind}`;
    let markup = "";
    try {
      markup = katex.renderToString(segment.value, { ...KATEX_OPTIONS, displayMode: display });
    } catch {
      markup = "";
    }
    if (markup.length > 0) {
      wrapper.innerHTML = markup;
      fragment.appendChild(wrapper);
      continue;
    }
    const raw = display ? `$$${segment.value}$$` : `$${segment.value}$`;
    fragment.appendChild(errorNode(documentRef, raw, display));
  }

  return fragment;
}
