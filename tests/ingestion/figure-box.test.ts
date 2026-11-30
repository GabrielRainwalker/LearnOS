/**
 * S-128 — the pure side of cropping figures from exam pages.
 *
 * The vision helper returns boxes in pixels of the page rendered at 110 dpi;
 * `validBox` clamps such a box to the page and refuses a region too small to be
 * a figure or almost the whole page, and `cropBox` turns it into the pixel
 * rectangle of the 150 dpi crop Poppler writes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cropBox,
  MAX_BOX_AREA_RATIO,
  MIN_BOX_AREA_RATIO,
  pixelsForPoints,
  scaleBox,
  validBox,
} from "../../src/ingestion/figure-box.ts";

describe("S-128 — figure boxes", () => {
  it("a box smaller than 2% of the page is rejected", () => {
    const page = { w: 1000, h: 1000 };
    assert.equal(MIN_BOX_AREA_RATIO, 0.02);
    assert.equal(MAX_BOX_AREA_RATIO, 0.95);

    assert.equal(validBox({ x: 0, y: 0, w: 100, h: 100 }, page), null, "1% of the page");
    assert.equal(validBox({ x: 10, y: 10, w: 40, h: 40 }, page), null, "0.16% of the page");
    assert.deepEqual(validBox({ x: 0, y: 0, w: 150, h: 150 }, page), { x: 0, y: 0, w: 150, h: 150 });

    assert.equal(validBox({ x: 0, y: 0, w: 980, h: 980 }, page), null, "98% of the page is not a figure");
    assert.equal(validBox({ x: 0, y: 0, w: 0, h: 300 }, page), null, "empty width");
    assert.equal(validBox({ x: Number.NaN, y: 0, w: 300, h: 300 }, page), null, "not a number");
  });

  it("a box is clamped to the page and scaled to the crop dpi", () => {
    const pagePoints = { w: 612, h: 792 };
    const located = pixelsForPoints(pagePoints, 110);
    assert.deepEqual(located, { w: 935, h: 1210 });

    const box = { x: -20, y: 1000, w: 400, h: 400 };
    assert.deepEqual(validBox(box, located), { x: 0, y: 1000, w: 380, h: 210 });
    assert.deepEqual(scaleBox({ x: 0, y: 1000, w: 380, h: 210 }, 150 / 110), { x: 0, y: 1364, w: 518, h: 286 });

    const crop = cropBox(box, pagePoints, 110, 150);
    assert.ok(crop, "the clamped box is croppable");
    assert.deepEqual(crop, { x: 0, y: 1364, w: 518, h: 286 });

    const cropPage = pixelsForPoints(pagePoints, 150);
    assert.deepEqual(cropPage, { w: 1275, h: 1650 });
    assert.ok(crop.x + crop.w <= cropPage.w && crop.y + crop.h <= cropPage.h, "the crop stays inside the page");

    assert.equal(cropBox({ x: 0, y: 0, w: 50, h: 50 }, pagePoints, 110, 150), null, "a tiny box is refused");
  });
});
