/**
 * S-184 — the small markdown renderer of the learner view.
 *
 * The tutor writes markdown (`**Item novo**`, lists, fenced code). The page used
 * to show it raw. This module parses the small subset the tutor actually writes
 * and builds elements with `textContent` only: raw HTML is ordinary text and is
 * never assigned to `innerHTML`, so a model reply cannot become markup.
 *
 * KaTeX stays in `math.js`; `app.js` runs it over the finished paragraphs and
 * list items, so code blocks keep their literal `$`.
 */

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const ORDERED_ITEM = /^\s*\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+(.*)$/;

/**
 * @typedef {{ type: "paragraph", text: string }
 *   | { type: "code", text: string }
 *   | { type: "heading", level: number, text: string }
 *   | { type: "list", ordered: boolean, items: string[] }} MarkdownBlock
 */

/**
 * Splits the text into block data. No markup is interpreted here: inline
 * emphasis is a rendering concern, never a string of HTML.
 *
 * @returns {MarkdownBlock[]}
 */
export function markdownBlocks(text) {
  const source = typeof text === "string" ? text : "";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let paragraph = [];
  let index = 0;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.startsWith("```")) {
      flushParagraph();
      const code = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      flushParagraph();
      blocks.push({ type: "heading", level: (heading[1] ?? "").length, text: heading[2] ?? "" });
      index += 1;
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      flushParagraph();
      const ordered = ORDERED_ITEM.test(line);
      const items = [];
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        const match = LIST_ITEM.exec(candidate);
        if (match === null || ORDERED_ITEM.test(candidate) !== ordered) break;
        items.push(match[1] ?? "");
        index += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    if (line.trim().length === 0) {
      flushParagraph();
      index += 1;
      continue;
    }

    paragraph.push(line);
    index += 1;
  }

  flushParagraph();
  return blocks;
}

/** A text node, or a span when the injected document has no text nodes. */
function textNode(documentRef, value) {
  if (typeof documentRef.createTextNode === "function") return documentRef.createTextNode(value);
  const node = documentRef.createElement("span");
  node.textContent = value;
  return node;
}

/** The next inline marker in `text`, or null. Code spans win over emphasis. */
function nextInline(text, from) {
  let best = null;
  for (const marker of ["`", "**", "__", "*", "_"]) {
    const index = text.indexOf(marker, from);
    if (index === -1) continue;
    if (best === null || index < best.index || (index === best.index && marker.length > best.marker.length)) {
      best = { index, marker };
    }
  }
  return best;
}

/**
 * Appends `text` to `parent`, turning code spans, bold and italics into
 * elements. Everything else is a text node; an unmatched marker stays literal.
 */
export function renderInline(parent, text, documentRef) {
  const source = typeof text === "string" ? text : "";
  let index = 0;

  while (index < source.length) {
    const marker = nextInline(source, index);
    if (marker === null) {
      parent.appendChild(textNode(documentRef, source.slice(index)));
      return;
    }
    if (marker.index > index) {
      parent.appendChild(textNode(documentRef, source.slice(index, marker.index)));
    }

    const close = source.indexOf(marker.marker, marker.index + marker.marker.length);
    if (close === -1 || close === marker.index + marker.marker.length) {
      parent.appendChild(textNode(documentRef, marker.marker));
      index = marker.index + marker.marker.length;
      continue;
    }

    const inner = source.slice(marker.index + marker.marker.length, close);
    const tag = marker.marker === "`" ? "code" : marker.marker.length === 2 ? "strong" : "em";
    const node = documentRef.createElement(tag);
    // Nested emphasis inside a code span is literal; elsewhere it may recurse.
    if (tag === "code") node.textContent = inner;
    else renderInline(node, inner, documentRef);
    parent.appendChild(node);
    index = close + marker.marker.length;
  }
}

/**
 * Appends the parsed blocks to `container`, assigning text through text nodes.
 * There is deliberately no HTML string anywhere in this path.
 */
export function renderMarkdown(container, text, document) {
  const documentRef = document ?? container.ownerDocument ?? globalThis.document;

  for (const block of markdownBlocks(text)) {
    if (block.type === "code") {
      const pre = documentRef.createElement("pre");
      const code = documentRef.createElement("code");
      code.textContent = block.text;
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }
    if (block.type === "heading") {
      const tag = `h${Math.min(6, Math.max(1, block.level))}`;
      const heading = documentRef.createElement(tag);
      renderInline(heading, block.text, documentRef);
      container.appendChild(heading);
      continue;
    }
    if (block.type === "list") {
      const list = documentRef.createElement(block.ordered ? "ol" : "ul");
      for (const item of block.items) {
        const entry = documentRef.createElement("li");
        renderInline(entry, item, documentRef);
        list.appendChild(entry);
      }
      container.appendChild(list);
      continue;
    }
    const paragraph = documentRef.createElement("p");
    renderInline(paragraph, block.text, documentRef);
    container.appendChild(paragraph);
  }
}
