/**
 * S-275 — layout checks in a real browser: nothing overlaps, overflows or
 * shows while hidden, on every screen and at both reference window sizes.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";

import { SCREEN_MARKERS, SOURCE_ID } from "../web/fixtures/polish/routes.ts";
import { browserSkipReason, closeHarness, openEstudarMaterial, openScreen, type ScreenViewport } from "./harness.ts";
import { type LayoutReport, measureLayout, type Violation } from "./measure.ts";

const VIEWPORTS: ScreenViewport[] = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
];

type CheckKey = keyof LayoutReport;

interface KnownFailure {
  screen: string;
  check: CheckKey;
  reason: string;
}

/**
 * Failures found on real screens that are waiting for a fix spec. Every entry
 * names the screen, the check and why it is still failing; remove an entry as
 * soon as its fix lands.
 */
const KNOWN: KnownFailure[] = [];

interface Observation {
  label: string;
  hash: string;
  viewport: ScreenViewport;
  material: boolean;
  report: LayoutReport;
}

const observations: Observation[] = [];
const skip = browserSkipReason() ?? false;

async function record(
  label: string,
  hash: string,
  viewport: ScreenViewport,
  material: boolean,
  open: () => Promise<Awaited<ReturnType<typeof openScreen>>>,
): Promise<void> {
  const { page } = await open();
  try {
    const report = await measureLayout(page, { block: { start: 1, end: 8 } });
    observations.push({ label, hash, viewport, material, report });
  } finally {
    await page.close();
  }
}

before(async () => {
  if (skip !== false) return;
  for (const viewport of VIEWPORTS) {
    for (const hash of Object.keys(SCREEN_MARKERS)) {
      await record(hash, hash, viewport, false, () => openScreen(hash, viewport));
    }
    for (const variant of ["bound", "no-block"] as const) {
      const label = `#/estudar/${SOURCE_ID} (${variant === "bound" ? "block 1 bound" : "block null"})`;
      await record(label, `#/estudar/${SOURCE_ID}`, viewport, true, () => openEstudarMaterial(viewport, variant));
    }
  }
});

after(async () => {
  await closeHarness();
});

function isKnown(observation: Observation, check: CheckKey, _violation: Violation): boolean {
  return KNOWN.some((entry) => entry.screen === observation.label && entry.check === check);
}

function staleKnownEntries(entries: KnownFailure[], list: Observation[]): KnownFailure[] {
  return entries.filter(
    (entry) =>
      !list.some((observation) => observation.label === entry.screen && observation.report[entry.check].length > 0),
  );
}

function failuresFor(check: CheckKey, materialOnly = false): string[] {
  const failures: string[] = [];
  for (const observation of observations) {
    if (materialOnly && !observation.material) continue;
    for (const violation of observation.report[check]) {
      if (isKnown(observation, check, violation)) continue;
      failures.push(
        `${observation.label} ${observation.viewport.width}x${observation.viewport.height}: ${violation.message}`,
      );
    }
  }
  return failures;
}

function assertNoUnexpected(check: CheckKey, materialOnly = false): void {
  const failures = failuresFor(check, materialOnly);
  assert.deepEqual(failures, [], failures.join("\n"));
}

describe("S-275 — layout checks in Chromium", () => {
  it("the KNOWN list has no entry that no longer fails", { skip }, () => {
    const stale = staleKnownEntries(KNOWN, observations);
    assert.deepEqual(
      stale.map((entry) => `${entry.screen} ${entry.check}`),
      [],
      "every KNOWN entry still matches at least one measured violation",
    );
    const unmatched = staleKnownEntries(
      [{ screen: "#/nao-existe", check: "gaps", reason: "defect that no longer fails" }],
      observations,
    );
    assert.equal(unmatched.length, 1, "a KNOWN entry that matches no violation is reported as stale");
  });

  it("the layout checks run with no known exceptions", { skip }, () => {
    assert.deepEqual(KNOWN, [], "the layout checks run with an empty KNOWN list");
    assert.equal(staleKnownEntries(KNOWN, observations).length, 0);
    assert.ok(observations.length > 0, "the screens were measured");
  });

  it("no screen is taller or wider than the window", { skip }, () => {
    assertNoUnexpected("overflow");
  });

  it("the page header never covers the area below it", { skip }, () => {
    assertNoUnexpected("header");
  });

  it("no element with the hidden attribute is displayed", { skip }, () => {
    assertNoUnexpected("hidden");
  });

  it("no visible control is covered by another element", { skip }, () => {
    assertNoUnexpected("reachable");
  });

  it("no control is cut by the edge of its column", { skip }, () => {
    assertNoUnexpected("cut");
  });

  it("sibling buttons keep at least 6 px between them", { skip }, () => {
    assertNoUnexpected("gaps");
  });

  it("actions in a row line up with the row", { skip }, () => {
    assertNoUnexpected("rows");
  });

  it("Estudar with a material open keeps the composer in the window and shows only the current block", { skip }, () => {
    assertNoUnexpected("study", true);
    assert.ok(
      observations.some((observation) => observation.material),
      "Estudar with a material open was measured at both window sizes",
    );
  });

  it("each check fails on a page built to break it", { skip }, async () => {
    const brokenPages: Array<{ check: CheckKey; name: string; html: string; expects?: string[] }> = [
      {
        check: "overflow",
        name: "tall and wide page",
        html: `<!doctype html><style>html,body{margin:0}.huge{width:2000px;height:1600px}</style><div class="huge"></div>`,
      },
      {
        check: "header",
        name: "header over content",
        html: `<!doctype html><style>html,body{margin:0}.page-header{height:80px;background:#eee}#content{height:120px;position:relative;top:-40px;background:#ddd}</style><header class="page-header"></header><div id="content"></div>`,
      },
      {
        check: "hidden",
        name: "hidden element still displayed",
        html: `<!doctype html><style>.revealed{display:block}</style><div hidden class="revealed">hidden</div>`,
      },
      {
        check: "reachable",
        name: "covered control",
        html: `<!doctype html><style>html,body{margin:0}#under{position:absolute;left:20px;top:20px;width:140px;height:40px}#over{position:absolute;inset:0;width:300px;height:200px;z-index:2;background:#ccc}</style><button id="under">Behind</button><div id="over"></div>`,
      },
      {
        check: "cut",
        name: "control wider than its column",
        html: `<!doctype html><style>html,body{margin:0}#main-column{width:200px}#wide{display:block;width:320px;height:40px}</style><main id="main-column"><button id="wide">Wide</button></main>`,
      },
      {
        check: "gaps",
        name: "glued sibling buttons",
        html: `<!doctype html><style>html,body{margin:0}.group{display:flex;gap:0}button{height:32px;margin:0}</style><div class="group"><button>Um</button><button>Dois</button></div>`,
      },
      {
        check: "rows",
        name: "action far from row and title centres",
        html: `<!doctype html><style>html,body{margin:0}.action-row{display:flex;justify-content:space-between;align-items:flex-start;width:320px;height:100px;padding:0}.action-row__text{display:flex;flex-direction:column}.action-row__title{line-height:20px;font-size:16px}.action-row__actions{display:flex;margin-top:60px}button{margin:0;height:28px}</style><div class="action-row"><div class="action-row__text"><span class="action-row__title">Título</span><span class="action-row__meta">meta</span></div><div class="action-row__actions"><button>Ação</button></div></div>`,
      },
      {
        check: "study",
        name: "composer outside, reader not scrolling, wrong pages",
        html: `<!doctype html><style>html,body{margin:0}#study-pages{display:block;height:200px;width:300px;overflow:visible}#study-pages img{display:block;width:300px;height:150px}#input-form{position:absolute;left:0;top:500px;width:200px;height:60px}</style><section id="study-pages"><div class="study-source-pages"><img src="/api/source/x/page/9.png"><img src="/api/source/x/page/10.png"></div></section><form id="input-form"><button>Enviar</button></form>`,
        expects: ["composer", "overflow", "outside"],
      },
    ];

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 600, height: 400 } });
      const page = await context.newPage();
      for (const broken of brokenPages) {
        await page.setContent(broken.html, { waitUntil: "load" });
        const report = await measureLayout(page, { block: { start: 1, end: 8 } });
        const violations = report[broken.check];
        assert.ok(
          violations.length > 0,
          `the ${broken.check} check fails on "${broken.name}": ${JSON.stringify(report[broken.check])}`,
        );
        const messages = violations.map((violation) => violation.message).join("\n");
        for (const fragment of broken.expects ?? []) {
          assert.ok(
            messages.includes(fragment),
            `${broken.check} reports "${fragment}" on "${broken.name}": ${messages}`,
          );
        }
      }
      await context.close();
    } finally {
      await browser.close();
    }
  });
});
