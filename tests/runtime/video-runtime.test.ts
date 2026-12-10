/**
 * S-100 runtime — `/video` adds, lists and opens segments.
 *
 * The extension modules, SQLite, the harness and the system opener (a recording
 * `.mjs` fixture via `LEARNING_OS_FIGURE_OPENER`, run through `process.execPath`
 * so Windows can spawn it) are real. Pi itself is a small fake that records the
 * handlers, as in the S-57 runtime test.
 *
 * Opening a segment hands the link to the opener; the process never fetches the
 * page, so the second test replaces `fetch` with a counter and expects zero.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface VideoModule {
  register(runtime: FakeRuntime): void;
  videoLink(segment: { url: string; startSec: number }): string;
  parseInterval(value: string): { startSec: number; endSec: number } | null;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const savedOpener = process.env["LEARNING_OS_FIGURE_OPENER"];
const savedRecord = process.env["LEARNING_OS_FIGURE_OPENER_RECORD"];
const savedFetch = globalThis.fetch;

afterEach(() => {
  if (savedOpener === undefined) delete process.env["LEARNING_OS_FIGURE_OPENER"];
  else process.env["LEARNING_OS_FIGURE_OPENER"] = savedOpener;
  if (savedRecord === undefined) delete process.env["LEARNING_OS_FIGURE_OPENER_RECORD"];
  else process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = savedRecord;
  globalThis.fetch = savedFetch;
});

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

function pathsFor(dir: string): Paths {
  return {
    dataDir: dir,
    dir,
    profile: "default",
    profileLocked: true,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // The file can exist before the opener has written to it: wait for content.
    if (existsSync(path) && readFileSync(path, "utf8") !== "") return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

interface VideoContext {
  dir: string;
  rt: FakeRuntime;
  harness: Harness;
  commands: Map<string, CommandDefinition>;
  ui: CapturedUi;
  recordFile: string;
  video: VideoModule;
}

async function withVideoRuntime(run: (context: VideoContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s100-video-"));
  const paths = pathsFor(dir);
  const learner = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const harness = Harness.begin(crystallographyPack, learner, "s100-session", target);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
    },
    paths,
    store: learner,
    evidence,
    session: { harness, target },
    refreshUi: () => {},
  };

  const video = await loadModule<VideoModule>("commands/sources/video.ts");
  video.register(rt);

  const ui = captureUi();
  const recordFile = join(dir, "opened.txt");
  // S-193 — a `.mjs` fixture, run by `openerFor` through `process.execPath`.
  const opener = fileURLToPath(new URL("../fixtures/fake-opener.mjs", import.meta.url));
  process.env["LEARNING_OS_FIGURE_OPENER"] = opener;
  process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = recordFile;

  try {
    await run({ dir, rt, harness, commands, ui, recordFile, video });
  } finally {
    learner.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

/** Adds a segment through the command and returns the id the notification shows. */
async function addSegment(commands: Map<string, CommandDefinition>, ui: CapturedUi, args: string): Promise<string> {
  await command(commands, "video").handler(`add ${args}`, ui.ctx);
  const message = ui.notifications.at(-1) ?? "";
  const match = /segmento (video-[0-9a-f-]+) adicionado/.exec(message);
  assert.ok(match, `the add command accepted the segment: ${message}`);
  return match[1] ?? "";
}

describe("S-100 runtime — /video", () => {
  it("/video open is refused while the source is closed and opens the link with the start time otherwise", async () => {
    await withVideoRuntime(async ({ commands, ui, recordFile, harness, video }) => {
      const youtubeId = await addSegment(
        commands,
        ui,
        'https://www.youtube.com/watch?v=abc123 1:00-2:30 --title "Lei de Bragg" --prov "Canal X" --target ponder-bragg-2theta',
      );
      const plainId = await addSegment(
        commands,
        ui,
        'https://example.org/talk 0:00-0:30 --title "Aula aberta" --prov "Site da universidade"',
      );

      // The listing prints the link, title, interval and provenance.
      await command(commands, "video").handler("ponder-bragg-2theta", ui.ctx);
      const listing = ui.notifications.at(-1) ?? "";
      assert.match(listing, new RegExp(youtubeId));
      assert.match(listing, /Lei de Bragg · 1:00-2:30 · https:\/\/www\.youtube\.com\/watch\?v=abc123/);
      assert.match(listing, /Canal X/);
      assert.doesNotMatch(listing, new RegExp(plainId), "a target filter hides segments of other targets");

      assert.equal(harness.snapshot().sourceVisibility, "visible");
      await command(commands, "video").handler(`open ${youtubeId}`, ui.ctx);
      assert.equal(
        await waitForFile(recordFile),
        "https://www.youtube.com/watch?v=abc123&t=60s",
        "a YouTube link starts at the segment's start time",
      );
      rmSync(recordFile, { force: true });

      await command(commands, "video").handler(`open ${plainId}`, ui.ctx);
      assert.equal(await waitForFile(recordFile), "https://example.org/talk", "other URLs open unchanged");
      rmSync(recordFile, { force: true });

      harness.closeSource();
      assert.equal(harness.snapshot().sourceVisibility, "hidden");
      await command(commands, "video").handler(`open ${youtubeId}`, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /fonte fechada — o vídeo volta quando a fonte reabrir/);
      assert.equal(existsSync(recordFile), false, "nothing was opened while the source is closed");

      // Listing metadata is not source text and stays available.
      await command(commands, "video").handler("", ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", new RegExp(youtubeId));

      // The helper itself: only YouTube gets the `t=` parameter.
      assert.equal(video.videoLink({ url: "https://youtu.be/abc123", startSec: 90 }), "https://youtu.be/abc123?t=90s");
      assert.equal(video.videoLink({ url: "https://vimeo.com/123", startSec: 90 }), "https://vimeo.com/123");
      assert.deepEqual(video.parseInterval("12:05-13:00"), { startSec: 725, endSec: 780 });
      assert.equal(video.parseInterval("13:00-12:05"), null);
    });
  });

  it("nothing is fetched from the network when adding or opening a segment", async () => {
    await withVideoRuntime(async ({ commands, ui, recordFile }) => {
      let fetches = 0;
      globalThis.fetch = (async () => {
        fetches += 1;
        throw new Error("the test refuses any network access");
      }) as typeof fetch;

      const segmentId = await addSegment(
        commands,
        ui,
        'https://www.youtube.com/watch?v=abc123 0:30-1:00 --title "Sem download" --prov "Canal Y"',
      );
      await command(commands, "video").handler("", ui.ctx);
      await command(commands, "video").handler(`open ${segmentId}`, ui.ctx);

      assert.equal(await waitForFile(recordFile), "https://www.youtube.com/watch?v=abc123&t=30s");
      assert.equal(fetches, 0, "the process never fetches the page");
    });
  });
});
