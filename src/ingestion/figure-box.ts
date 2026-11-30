/**
 * S-128 — figure boxes between the vision helper's image and Poppler's crop.
 *
 * The vision helper sees the page rendered at 110 dpi, so its boxes are pixels
 * of that image. Poppler crops with `-x -y -W -H`, which are pixels at the
 * output resolution (150 dpi). Everything here is pure: a box is clamped to the
 * page, a region smaller than 2 % of the page (a rule, a stray mark) or larger
 * than 95 % (effectively the whole page) is refused, and the accepted box is
 * scaled to the crop dpi.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */

/** A rectangle in pixels of a rendered page. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Width and height of a page in points or pixels. */
export interface PageSize {
  w: number;
  h: number;
}

/** A smaller region is a rule, a bullet or a stray mark, never a figure. */
export const MIN_BOX_AREA_RATIO = 0.02;

/** A region this large is the page itself, not a figure on it. */
export const MAX_BOX_AREA_RATIO = 0.95;

/** Page size in whole pixels at `dpi`, from its size in PDF points. */
export function pixelsForPoints(points: PageSize, dpi: number): PageSize {
  if (!Number.isFinite(dpi) || dpi <= 0) throw new Error(`dpi inválido: ${dpi}`);
  return { w: Math.round((points.w * dpi) / 72), h: Math.round((points.h * dpi) / 72) };
}

/**
 * Clamps `box` to `page` and refuses a region below 2 % or above 95 % of the
 * page area. Non-finite numbers and empty rectangles are refused too.
 */
export function validBox(box: Box, page: PageSize): Box | null {
  if (![box.x, box.y, box.w, box.h, page.w, page.h].every((value) => Number.isFinite(value))) return null;
  if (page.w <= 0 || page.h <= 0) return null;

  const left = clamp(box.x, 0, page.w);
  const top = clamp(box.y, 0, page.h);
  const right = clamp(box.x + box.w, 0, page.w);
  const bottom = clamp(box.y + box.h, 0, page.h);
  const w = right - left;
  const h = bottom - top;
  if (w <= 0 || h <= 0) return null;

  const ratio = (w * h) / (page.w * page.h);
  if (ratio < MIN_BOX_AREA_RATIO || ratio > MAX_BOX_AREA_RATIO) return null;
  return { x: left, y: top, w, h };
}

/** Scales a box from one rendering resolution to another and rounds to whole pixels. */
export function scaleBox(box: Box, factor: number): Box {
  if (!Number.isFinite(factor) || factor <= 0) throw new Error(`escala inválida: ${factor}`);
  return {
    x: Math.round(box.x * factor),
    y: Math.round(box.y * factor),
    w: Math.max(1, Math.round(box.w * factor)),
    h: Math.max(1, Math.round(box.h * factor)),
  };
}

/**
 * Validates a box located at `locateDpi` against the page and returns the pixel
 * rectangle to crop at `cropDpi`, clamped to the rendered crop page. Null when
 * the region is not a figure.
 */
export function cropBox(box: Box, pagePoints: PageSize, locateDpi: number, cropDpi: number): Box | null {
  const valid = validBox(box, pixelsForPoints(pagePoints, locateDpi));
  if (valid === null) return null;

  const page = pixelsForPoints(pagePoints, cropDpi);
  const scaled = scaleBox(valid, cropDpi / locateDpi);
  const x = clamp(scaled.x, 0, page.w - 1);
  const y = clamp(scaled.y, 0, page.h - 1);
  const w = Math.min(scaled.w, page.w - x);
  const h = Math.min(scaled.h, page.h - y);
  if (w < 1 || h < 1) return null;
  return { x, y, w, h };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}
