/**
 * S-275 — page-side geometry measurements for the Chromium layout checks.
 *
 * The measuring function is serialized and run inside the page by Playwright;
 * it only reads the DOM and CSSOM. No DOM lib is added to the shared
 * tsconfig, so the page globals are typed structurally here.
 */
import type { Page } from "playwright";

export interface Violation {
  check: string;
  element: string;
  message: string;
}

export interface LayoutReport {
  overflow: Violation[];
  header: Violation[];
  hidden: Violation[];
  reachable: Violation[];
  cut: Violation[];
  gaps: Violation[];
  rows: Violation[];
  study: Violation[];
}

export interface MeasureOptions {
  block: { start: number; end: number };
}

interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface StyleLike {
  display: string;
  visibility: string;
  overflowX: string;
  overflowY: string;
}

interface ListLike<T> extends ArrayLike<T> {
  [Symbol.iterator](): Iterator<T>;
}

interface ElementLike {
  tagName: string;
  id: string;
  className: unknown;
  textContent: string | null;
  classList: { contains(name: string): boolean };
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): RectLike;
  contains(other: ElementLike | null): boolean;
  closest(selector: string): ElementLike | null;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): ListLike<ElementLike>;
  parentElement: ElementLike | null;
  nextElementSibling: ElementLike | null;
  children: ListLike<ElementLike>;
  labels?: ListLike<ElementLike>;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
}

interface DocumentLike {
  documentElement: ElementLike;
  body: ElementLike;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): ListLike<ElementLike>;
  getElementById(id: string): ElementLike | null;
  elementFromPoint(x: number, y: number): ElementLike | null;
}

interface WindowLike {
  document: DocumentLike;
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(element: ElementLike): StyleLike;
}

/**
 * Runs inside Chromium. Keep it self-contained: Playwright serializes the
 * function source, so it must not reference module-level values.
 */
export function measureLayoutPage(options: MeasureOptions): LayoutReport {
  const view = globalThis as unknown as WindowLike;
  const doc = view.document;
  const report: LayoutReport = {
    overflow: [],
    header: [],
    hidden: [],
    reachable: [],
    cut: [],
    gaps: [],
    rows: [],
    study: [],
  };

  const round = (value: number): number => Math.round(value * 10) / 10;
  const num = (value: number): string => String(round(value));
  const classText = (element: ElementLike): string => {
    const raw = element.className;
    return typeof raw === "string" ? raw.trim() : "";
  };
  const describe = (element: ElementLike): string => {
    const tag = String(element.tagName || "").toLowerCase();
    const id = typeof element.id === "string" && element.id.length > 0 ? `#${element.id}` : "";
    const classes = classText(element)
      .split(/\s+/u)
      .filter((name) => name.length > 0)
      .map((name) => `.${name}`)
      .join("");
    const text = String(element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 32);
    return `${tag}${id}${classes}${text.length > 0 ? ` "${text}"` : ""}`;
  };
  const labelText = (element: ElementLike): string => {
    const text = String(element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
    if (text.length > 0) return text.slice(0, 32);
    const aria = element.getAttribute("aria-label");
    if (typeof aria === "string" && aria.trim().length > 0) return aria.trim().slice(0, 32);
    return describe(element);
  };
  const displayed = (element: ElementLike): boolean => {
    const style = view.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0.5 && rect.height > 0.5;
  };
  const rectOf = (element: ElementLike): RectLike => element.getBoundingClientRect();
  const intersects = (left: number, top: number, right: number, bottom: number, rect: RectLike): RectLike | null => {
    const nextLeft = Math.max(left, rect.left);
    const nextTop = Math.max(top, rect.top);
    const nextRight = Math.min(right, rect.right);
    const nextBottom = Math.min(bottom, rect.bottom);
    if (nextRight - nextLeft <= 0.01 || nextBottom - nextTop <= 0.01) return null;
    return {
      left: nextLeft,
      top: nextTop,
      right: nextRight,
      bottom: nextBottom,
      width: nextRight - nextLeft,
      height: nextBottom - nextTop,
    };
  };

  /* 1 — the window holds the page. */
  const root = doc.documentElement;
  if (root.scrollHeight - view.innerHeight > 0) {
    report.overflow.push({
      check: "overflow",
      element: "documentElement",
      message: `documentElement scrollHeight ${num(root.scrollHeight)} > window height ${num(view.innerHeight)}`,
    });
  }
  if (root.scrollWidth - view.innerWidth > 0) {
    report.overflow.push({
      check: "overflow",
      element: "documentElement",
      message: `documentElement scrollWidth ${num(root.scrollWidth)} > window width ${num(view.innerWidth)}`,
    });
  }

  /* 2 — the page header does not cover the area below it. */
  const header = doc.querySelector(".page-header") ?? doc.querySelector("header");
  if (header === null) {
    report.header.push({ check: "header", element: "header", message: "page header not found" });
  } else {
    const headerRect = header.getBoundingClientRect();
    if (header.scrollHeight > header.clientHeight) {
      report.header.push({
        check: "header",
        element: "header",
        message: `header scrollHeight ${num(header.scrollHeight)} > clientHeight ${num(header.clientHeight)}`,
      });
    }
    let below: ElementLike | null = header.nextElementSibling;
    while (below !== null && !displayed(below)) below = below.nextElementSibling;
    if (below !== null) {
      const belowRect = below.getBoundingClientRect();
      if (headerRect.bottom > belowRect.top + 0.5) {
        report.header.push({
          check: "header",
          element: "header",
          message: `header bottom ${num(headerRect.bottom)} > area top ${num(belowRect.top)} (${describe(below)})`,
        });
      }
    }
  }

  /* 3 — hidden means hidden. */
  for (const element of doc.querySelectorAll("[hidden]")) {
    const display = view.getComputedStyle(element).display;
    if (display !== "none") {
      report.hidden.push({
        check: "hidden",
        element: describe(element),
        message: `${describe(element)} has hidden attribute but display ${display}`,
      });
    }
  }

  const CONTROL_SELECTOR = 'button, a[href], input, select, textarea, [role="button"], [role="link"]';
  const controls = Array.from(doc.querySelectorAll(CONTROL_SELECTOR));
  const isDropZoneFileInput = (element: ElementLike): boolean => {
    if (String(element.tagName || "").toLowerCase() !== "input") return false;
    const type = String(element.getAttribute("type") ?? "").toLowerCase();
    return type === "file" && element.classList.contains("visually-hidden");
  };

  /* 4 — controls are reachable. */
  for (const control of controls) {
    if (isDropZoneFileInput(control)) continue;
    if (!displayed(control)) continue;
    const rect = control.getBoundingClientRect();
    let clip: RectLike | null = intersects(0, 0, view.innerWidth, view.innerHeight, rect);
    let parent = control.parentElement;
    while (parent !== null && clip !== null) {
      const style = view.getComputedStyle(parent);
      const clipX =
        style.overflowX === "auto" ||
        style.overflowX === "scroll" ||
        style.overflowX === "hidden" ||
        style.overflowX === "clip";
      const clipY =
        style.overflowY === "auto" ||
        style.overflowY === "scroll" ||
        style.overflowY === "hidden" ||
        style.overflowY === "clip";
      const parentRect = parent.getBoundingClientRect();
      if (clipX) clip = intersects(clip.left, clip.top, Math.min(clip.right, parentRect.right), clip.bottom, clip);
      if (clip !== null && clipY)
        clip = intersects(clip.left, clip.top, clip.right, Math.min(clip.bottom, parentRect.bottom), clip);
      if (clip !== null && clipX)
        clip = intersects(Math.max(clip.left, parentRect.left), clip.top, clip.right, clip.bottom, clip);
      if (clip !== null && clipY)
        clip = intersects(clip.left, Math.max(clip.top, parentRect.top), clip.right, clip.bottom, clip);
      parent = parent.parentElement;
    }
    if (clip === null) continue;
    const cx = (clip.left + clip.right) / 2;
    const cy = (clip.top + clip.bottom) / 2;
    const hit = doc.elementFromPoint(cx, cy);
    if (hit === null) {
      report.reachable.push({
        check: "reachable",
        element: describe(control),
        message: `control ${describe(control)} at (${num(cx)}, ${num(cy)}) has nothing at its centre`,
      });
      continue;
    }
    const labelRelated = (): boolean => {
      const hitTag = String(hit.tagName || "").toLowerCase();
      const closestLabel = control.closest("label");
      if (closestLabel !== null && (closestLabel === hit || closestLabel.contains(hit))) return true;
      if (hitTag === "label") {
        const htmlFor = hit.getAttribute("for");
        if (typeof htmlFor === "string" && htmlFor.length > 0 && htmlFor === control.id) return true;
        if (hit.contains(control)) return true;
      }
      const hitLabel = hit.closest("label");
      if (hitLabel !== null) {
        const htmlFor = hitLabel.getAttribute("for");
        if (typeof htmlFor === "string" && htmlFor.length > 0 && htmlFor === control.id) return true;
        if (hitLabel.contains(control)) return true;
      }
      const labels = control.labels;
      if (labels !== undefined) {
        for (const label of Array.from(labels)) {
          if (label === hit || label.contains(hit) || hit.contains(label)) return true;
        }
      }
      return false;
    };
    const ok = hit === control || control.contains(hit) || hit.contains(control) || labelRelated();
    if (!ok) {
      report.reachable.push({
        check: "reachable",
        element: describe(control),
        message: `control ${describe(control)} at (${num(cx)}, ${num(cy)}) is covered by ${describe(hit)}`,
      });
    }
  }

  /* 5 — controls are not cut by the edge of their column. */
  const columnOf = (element: ElementLike): ElementLike => {
    return element.closest("#menu, #main-column, #context-column") ?? element.closest("main, aside, nav") ?? doc.body;
  };
  for (const control of controls) {
    if (isDropZoneFileInput(control)) continue;
    if (!displayed(control)) continue;
    const rect = rectOf(control);
    const column = columnOf(control);
    const columnRect = column.getBoundingClientRect();
    if (rect.right > columnRect.right + 0.5) {
      report.cut.push({
        check: "cut",
        element: describe(control),
        message: `control ${describe(control)} right ${num(rect.right)} > column ${describe(column)} right ${num(columnRect.right)}`,
      });
    }
  }

  /* 6 — sibling buttons do not touch. Segmented controls inside a
     role="radiogroup" are one control and keep their own 2 px gap. */
  const BUTTON_SELECTOR = 'button, a.btn, a.area-action, [role="button"]';
  const buttons = Array.from(doc.querySelectorAll(BUTTON_SELECTOR)).filter(
    (button) => displayed(button) && button.closest('[role="radiogroup"]') === null,
  );
  const byParent = new Map<ElementLike, ElementLike[]>();
  for (const button of buttons) {
    const parent = button.parentElement;
    if (parent === null) continue;
    const siblings = byParent.get(parent) ?? [];
    siblings.push(button);
    byParent.set(parent, siblings);
  }
  for (const siblings of byParent.values()) {
    if (siblings.length < 2) continue;
    const sorted = siblings
      .slice()
      .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left);
    for (let index = 0; index < sorted.length; index += 1) {
      const first = sorted[index];
      if (first === undefined) continue;
      const firstRect = first.getBoundingClientRect();
      for (let nextIndex = index + 1; nextIndex < sorted.length; nextIndex += 1) {
        const second = sorted[nextIndex];
        if (second === undefined) continue;
        const secondRect = second.getBoundingClientRect();
        const overlap = Math.min(firstRect.bottom, secondRect.bottom) - Math.max(firstRect.top, secondRect.top);
        const sameLine = overlap > Math.min(firstRect.height, secondRect.height) * 0.5;
        if (!sameLine) continue;
        const gap = secondRect.left - firstRect.right;
        if (gap + 0.01 < 6) {
          report.gaps.push({
            check: "gaps",
            element: describe(first),
            message: `buttons ${labelText(first)} and ${labelText(second)} gap ${num(gap)} px < 6 px`,
          });
        }
      }
    }
  }

  /* 7 — actions in an actionRow line up with the row or its title line. */
  for (const row of doc.querySelectorAll(".action-row")) {
    if (!displayed(row)) continue;
    const actionsBox = row.querySelector(".action-row__actions");
    if (actionsBox === null) continue;
    const rowRect = row.getBoundingClientRect();
    const rowCentre = (rowRect.top + rowRect.bottom) / 2;
    const title = row.querySelector(".action-row__title");
    const titleRect = title !== null && displayed(title) ? title.getBoundingClientRect() : null;
    const titleCentre = titleRect === null ? null : (titleRect.top + titleRect.bottom) / 2;
    for (const action of Array.from(actionsBox.children)) {
      if (!displayed(action)) continue;
      const actionRect = action.getBoundingClientRect();
      const actionCentre = (actionRect.top + actionRect.bottom) / 2;
      const rowDistance = Math.abs(actionCentre - rowCentre);
      const titleDistance = titleCentre === null ? Number.POSITIVE_INFINITY : Math.abs(actionCentre - titleCentre);
      if (Math.min(rowDistance, titleDistance) > 2.05) {
        report.rows.push({
          check: "rows",
          element: describe(action),
          message:
            `action ${labelText(action)} centre ${num(actionCentre)} is ${num(Math.min(rowDistance, titleDistance))} px from ` +
            `row centre ${num(rowCentre)}${titleCentre === null ? "" : ` and title centre ${num(titleCentre)}`}`,
        });
      }
    }
  }

  /* 8 — Estudar with a material open. */
  const composer = doc.getElementById("input-form");
  if (composer === null) {
    report.study.push({ check: "study", element: "composer", message: "composer #input-form not found" });
  } else {
    const rect = composer.getBoundingClientRect();
    const outside: string[] = [];
    if (rect.left < -0.5) outside.push(`left ${num(rect.left)} < 0`);
    if (rect.top < -0.5) outside.push(`top ${num(rect.top)} < 0`);
    if (rect.right > view.innerWidth + 0.5)
      outside.push(`right ${num(rect.right)} > window width ${num(view.innerWidth)}`);
    if (rect.bottom > view.innerHeight + 0.5)
      outside.push(`bottom ${num(rect.bottom)} > window height ${num(view.innerHeight)}`);
    if (outside.length > 0) {
      report.study.push({
        check: "study",
        element: "composer",
        message: `composer outside window: ${outside.join(", ")}`,
      });
    }
  }
  const reader = doc.getElementById("study-pages") ?? doc.querySelector(".study-pages-column");
  if (reader === null) {
    report.study.push({ check: "study", element: "reader", message: "reader #study-pages not found" });
  } else if (!displayed(reader)) {
    report.study.push({ check: "study", element: "reader", message: "reader #study-pages is not displayed" });
  } else {
    const style = view.getComputedStyle(reader);
    const scrolls = style.overflowY === "auto" || style.overflowY === "scroll";
    if (!scrolls) {
      report.study.push({
        check: "study",
        element: "reader",
        message: `reader overflow-y ${style.overflowY} is not auto or scroll`,
      });
    }
    if (reader.scrollHeight <= reader.clientHeight + 0.5) {
      report.study.push({
        check: "study",
        element: "reader",
        message: `reader scrollHeight ${num(reader.scrollHeight)} <= clientHeight ${num(reader.clientHeight)}`,
      });
    }
  }
  const pageImages = reader === null ? [] : Array.from(reader.querySelectorAll("img"));
  const pages = new Set<number>();
  for (const image of pageImages) {
    const src = String(image.getAttribute("src") ?? "");
    const match = /\/page\/(\d+)\.(?:png|jpe?g|webp|svg)(?:[?#]|$)/iu.exec(src);
    if (match !== null && match[1] !== undefined) pages.add(Number(match[1]));
  }
  if (pages.size === 0) {
    report.study.push({ check: "study", element: "reader", message: "no block page images are shown" });
  } else {
    for (const page of Array.from(pages).sort((left, right) => left - right)) {
      if (page < options.block.start || page > options.block.end) {
        report.study.push({
          check: "study",
          element: "reader",
          message: `page ${page} is outside the current block ${options.block.start}–${options.block.end}`,
        });
      }
    }
  }

  return report;
}

/** Runs every page-side check on `page`. */
export async function measureLayout(page: Page, options: MeasureOptions): Promise<LayoutReport> {
  // tsx keeps function names by wrapping declarations with a `__name` helper;
  // define the helper in the page so the serialized function runs unchanged.
  const source =
    "(() => { const __name = (value) => value; return (" +
    measureLayoutPage.toString() +
    ")(" +
    JSON.stringify(options) +
    "); })()";
  return (await page.evaluate(source)) as LayoutReport;
}
