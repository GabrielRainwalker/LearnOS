/**
 * S-278 — navigation inside one page: leaving an open material closes the side
 * column everywhere else, returning reopens it, a stored choice still wins,
 * "Detalhes técnicos" belongs to Estudar, and a recent note stacks its text
 * above one muted, left-aligned origin line.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { Page } from "playwright";

import { SCREEN_MARKERS, SOURCE_ID } from "../web/fixtures/polish/routes.ts";
import { browserSkipReason, closeHarness, openEstudarMaterial, openScreen, type ScreenViewport } from "./harness.ts";

const VIEWPORT: ScreenViewport = { width: 1366, height: 768 };
const SOURCE_HASH = `#/estudar/${SOURCE_ID}`;
const OTHER_AREAS: Array<{ hash: string; title: string }> = [
  { hash: "#/inicio", title: "Início" },
  { hash: "#/biblioteca", title: "Biblioteca" },
  { hash: "#/aprofundar", title: "Aprofundar" },
  { hash: "#/concursos", title: "Concursos" },
  { hash: "#/idiomas", title: "Idiomas" },
  { hash: "#/percursos", title: "Percursos" },
  { hash: "#/revisoes", title: "Revisões" },
  { hash: "#/progresso", title: "Progresso" },
  { hash: "#/caderno", title: "Caderno" },
  { hash: "#/config", title: "Configurações" },
];
const skip = browserSkipReason() ?? false;

async function goToArea(page: Page, hash: string, title: string): Promise<void> {
  await page.evaluate(`(() => { window.location.hash = ${JSON.stringify(hash)}; })()`);
  const markersJson = JSON.stringify(SCREEN_MARKERS[hash] ?? []);
  await page.waitForFunction(
    `(() => {
      const body = document.body;
      if (!body) return false;
      const areaTitle = document.getElementById("area-title");
      if (!areaTitle || (areaTitle.textContent ?? "").trim() !== ${JSON.stringify(title)}) return false;
      const text = body.innerText ?? "";
      if (!(${markersJson}).every((marker) => text.includes(marker))) return false;
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      if (links.length === 0 || !links.every((link) => link.sheet !== null)) return false;
      const areaLink = document.querySelector("link[data-area]");
      return areaLink !== null && areaLink.sheet !== null;
    })()`,
    undefined,
    { timeout: 15_000 },
  );
}

async function columnState(page: Page): Promise<{ hidden: boolean; display: string } | null> {
  return (await page.evaluate(`(() => {
    const column = document.getElementById("context-column");
    if (column === null) return null;
    return { hidden: column.hidden === true, display: getComputedStyle(column).display };
  })()`)) as { hidden: boolean; display: string } | null;
}

async function waitForMaterial(page: Page): Promise<void> {
  await page.waitForFunction(
    `(() => {
      const column = document.getElementById("context-column");
      const side = document.getElementById("estudar-material-side");
      const conversation = document.getElementById("conversation");
      return column !== null && side !== null && side.hidden === false &&
        conversation !== null && conversation.hidden === false;
    })()`,
    undefined,
    { timeout: 15_000 },
  );
}

after(async () => {
  await closeHarness();
});

describe("S-278 — navigating with an open material", () => {
  it("after leaving an open material, the side column is hidden in every other area", { skip }, async () => {
    const { page, errors } = await openEstudarMaterial(VIEWPORT);
    try {
      const initial = await columnState(page);
      assert.ok(initial !== null, "the context column exists");
      assert.equal(initial.hidden, false, "the open material starts with the side column visible");

      for (const area of OTHER_AREAS) {
        await goToArea(page, area.hash, area.title);
        const state = await columnState(page);
        assert.ok(state !== null, `${area.hash}: the context column exists`);
        assert.equal(state.hidden, true, `${area.hash}: leaving the material hides the side column`);
        assert.equal(state.display, "none", `${area.hash}: the hidden side column takes no space`);
      }
      assert.deepEqual(errors, [], "navigation has no page or console errors");
    } finally {
      await page.close();
    }
  });

  it("coming back to the material shows the side column again", { skip }, async () => {
    const { page, errors } = await openEstudarMaterial(VIEWPORT);
    try {
      await goToArea(page, "#/revisoes", "Revisões");
      assert.equal((await columnState(page))?.hidden, true, "Revisões hides the side column");

      await page.evaluate(`(() => { window.location.hash = ${JSON.stringify(SOURCE_HASH)}; })()`);
      await waitForMaterial(page);
      assert.equal((await columnState(page))?.hidden, false, "returning to the material reopens the side column");
      assert.deepEqual(errors, [], "coming back has no page or console errors");
    } finally {
      await page.close();
    }
  });

  it("a stored choice for an area still wins", { skip }, async () => {
    const { page } = await openEstudarMaterial(VIEWPORT);
    try {
      await page.evaluate(`(() => {
        localStorage.setItem("learning-os.context-column.inicio", "visible");
        localStorage.setItem("learning-os.context-column.revisoes", "hidden");
        localStorage.setItem("learning-os.context-column.estudar", "hidden");
      })()`);

      await goToArea(page, "#/inicio", "Início");
      assert.equal((await columnState(page))?.hidden, false, "a stored visible choice opens the column in Início");

      await goToArea(page, "#/revisoes", "Revisões");
      assert.equal((await columnState(page))?.hidden, true, "a stored hidden choice closes the column in Revisões");

      await page.evaluate(`(() => { window.location.hash = ${JSON.stringify(SOURCE_HASH)}; })()`);
      await waitForMaterial(page);
      assert.equal(
        (await columnState(page))?.hidden,
        true,
        "a stored hidden choice still closes the column in Estudar with a material open",
      );
    } finally {
      await page.close();
    }
  });

  it("Detalhes técnicos is in the side column only in Estudar", { skip }, async () => {
    const { page } = await openEstudarMaterial(VIEWPORT);
    try {
      const inStudy = (await page.evaluate(`(() => {
        const column = document.getElementById("context-column");
        const details = document.getElementById("context-technical");
        return column !== null && details !== null && column.contains(details) &&
          details.hidden !== true && getComputedStyle(details).display !== "none";
      })()`)) as boolean;
      assert.equal(inStudy, true, "Estudar shows Detalhes técnicos in the side column");

      await page.evaluate(`localStorage.setItem("learning-os.context-column.revisoes", "visible")`);
      await goToArea(page, "#/revisoes", "Revisões");
      const outside = (await page.evaluate(`(() => {
        const column = document.getElementById("context-column");
        const details = document.getElementById("context-technical");
        return {
          columnVisible: column !== null && column.hidden !== true,
          detailsPresent: details !== null,
          detailsHidden: details === null ? null : details.hidden === true || getComputedStyle(details).display === "none",
        };
      })()`)) as { columnVisible: boolean; detailsPresent: boolean; detailsHidden: boolean | null };
      assert.equal(outside.columnVisible, true, "the stored choice keeps the column open in Revisões");
      assert.equal(outside.detailsPresent, true, "the disclosure stays in the side column DOM");
      assert.equal(outside.detailsHidden, true, "Detalhes técnicos is hidden outside Estudar");

      await page.evaluate(`(() => { window.location.hash = ${JSON.stringify(SOURCE_HASH)}; })()`);
      await waitForMaterial(page);
      await page.waitForFunction(
        `(() => {
          const details = document.getElementById("context-technical");
          return details !== null && details.hidden !== true;
        })()`,
        undefined,
        { timeout: 15_000 },
      );
    } finally {
      await page.close();
    }
  });

  it("a recent note shows its text above one muted origin line, both left-aligned", { skip }, async () => {
    const { page, errors } = await openScreen("#/caderno", VIEWPORT);
    try {
      await page.waitForFunction(`document.querySelector(".caderno-note") !== null`, undefined, { timeout: 15_000 });
      const note = (await page.evaluate(`(() => {
        const first = document.querySelector(".caderno-note");
        if (first === null) return null;
        const title = first.querySelector(".caderno-note-title");
        const metas = Array.from(first.querySelectorAll(".caderno-note-meta"));
        const meta = metas[0];
        if (!title || !meta) return { missing: true, metas: metas.length };
        const titleRect = title.getBoundingClientRect();
        const metaRect = meta.getBoundingClientRect();
        const itemRect = first.getBoundingClientRect();
        const titleStyle = getComputedStyle(title);
        const metaStyle = getComputedStyle(meta);
        return {
          metas: metas.length,
          titleText: title.textContent,
          metaText: meta.textContent,
          titleTop: titleRect.top,
          metaTop: metaRect.top,
          titleLeft: titleRect.left,
          metaLeft: metaRect.left,
          itemLeft: itemRect.left,
          titleAlign: titleStyle.textAlign,
          metaAlign: metaStyle.textAlign,
          titleColor: titleStyle.color,
          metaColor: metaStyle.color,
          titleWeight: Number(titleStyle.fontWeight),
          metaWeight: Number(metaStyle.fontWeight),
        };
      })()`)) as {
        missing?: boolean;
        metas: number;
        titleText: string;
        metaText: string;
        titleTop: number;
        metaTop: number;
        titleLeft: number;
        metaLeft: number;
        itemLeft: number;
        titleAlign: string;
        metaAlign: string;
        titleColor: string;
        metaColor: string;
        titleWeight: number;
        metaWeight: number;
      } | null;
      assert.ok(note !== null && note.missing !== true, "the first recent note renders its title and origin");
      assert.equal(note.titleText, "Lei de Bragg: os planos difratam o feixe.");
      assert.equal(note.metas, 1, "one origin line per note");
      assert.equal(note.metaText, "An Introduction to Mechanics · cap. 2 · Vetores e cinemática · 26/12 09:05");
      assert.ok(note.metaTop > note.titleTop, "the origin line sits under the note text");
      assert.ok(Math.abs(note.metaLeft - note.titleLeft) <= 1, "text and origin share the same left edge");
      assert.ok(note.titleLeft >= note.itemLeft, "the note text is inside its button");
      assert.notEqual(note.titleAlign, "center", "the note text is not centred");
      assert.notEqual(note.metaAlign, "center", "the origin line is not centred");
      assert.notEqual(note.metaColor, note.titleColor, "the origin line is muted");
      assert.ok(note.metaWeight < note.titleWeight, "the origin line is not bold-looking");
      assert.deepEqual(errors, [], "Caderno has no page or console errors");
    } finally {
      await page.close();
    }
  });
});
