/**
 * S-157 web — the optional video card.
 *
 * The view builder reads the profile's learner database read-only, the renderer
 * draws the card from `Main.dc.html`, and the server's CSP is checked against
 * the same embed origin the player uses. "Agora não" records `dismissed` and the
 * card disappears; "Assistir" swaps in the official embed limited to the
 * segment.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { CONTENT_SECURITY_POLICY, VIDEO_FRAME_HOSTS } from "../../web/server.ts";
import { type EstudarVideoView, estudarVideo, VIDEO_EMBED_ORIGIN, videoEmbedUrl } from "../../web/views/estudar.ts";

/**
 * `extensions/` is imported dynamically by URL, like every other runtime test:
 * a static import would pull Pi into `tsconfig.json`'s program, and the core
 * type-check must not depend on the optional peer (AGENTS.md, layout rule).
 */
const VIDEO_SUGGEST_URL = new URL("../../extensions/learning-os/video-suggest.ts", import.meta.url).href;

interface VideoSuggestionModule {
  dismissVideoSuggestion(deps: { store: SqliteLearnerStore }, suggestionId: string): { status: string };
  watchVideoSuggestion(deps: { store: SqliteLearnerStore }, suggestionId: string): { status: string };
}

let cachedVideoSuggest: Promise<VideoSuggestionModule> | null = null;

function loadVideoSuggest(): Promise<VideoSuggestionModule> {
  if (cachedVideoSuggest === null) cachedVideoSuggest = import(VIDEO_SUGGEST_URL) as Promise<VideoSuggestionModule>;
  return cachedVideoSuggest;
}

const TARGET_ID = "ponder-bragg-2theta";
const SESSION_ID = "s-video-card";
const ATTEMPT_ID = "attempt-video-card";
const VIDEO_URL = "https://www.youtube.com/watch?v=abc123";
const VIDEO_TITLE = "Vídeo de 6 min sobre a lei de Bragg";

const fixtures: string[] = [];

after(() => {
  for (const dir of fixtures) rmSync(dir, { recursive: true, force: true });
});

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  src: string;
  title: string;
  hidden: boolean;
  type: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface EstudarModule {
  renderVideoCard(
    view: EstudarVideoView,
    container: FakeNode,
    document: FakeDocument,
    handlers?: { onWatch?(suggestionId: string, embedUrl: string): void; onDismiss?(suggestionId: string): void },
  ): void;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;

let cached: Promise<EstudarModule> | null = null;

function loadEstudar(): Promise<EstudarModule> {
  if (cached === null) cached = import(ESTUDAR_URL) as Promise<EstudarModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    src: "",
    title: "",
    hidden: false,
    type: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttons(root: FakeNode, label: RegExp): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === "button" && label.test(node.textContent));
}

function harness(sourceVisibility: "visible" | "hidden" = "visible") {
  return {
    phase: "ClosedAttempt",
    sourceVisibility,
    sessionId: SESSION_ID,
    targetId: TARGET_ID,
    updatedAt: "2026-12-02T18:10:00.000Z",
  };
}

interface Fixture {
  paths: ProfilePaths;
  suggestionId: string;
  store: SqliteLearnerStore;
  cleanup(): void;
}

function makeFixture(startSec = 60, endSec = 180, url = VIDEO_URL): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-video-card-"));
  fixtures.push(dataDir);
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const store = new SqliteLearnerStore(paths.learnerDb);
  const suggestion = store.addVideoSuggestion({
    suggestionId: "video-suggestion-card",
    targetId: TARGET_ID,
    attemptId: ATTEMPT_ID,
    url,
    startSec,
    endSec,
    title: VIDEO_TITLE,
  });
  return {
    paths,
    suggestionId: suggestion.suggestionId,
    store,
    cleanup(): void {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function readView(fixture: Fixture, sourceVisibility: "visible" | "hidden" = "visible"): EstudarVideoView {
  const db = new DatabaseSync(fixture.paths.learnerDb, { readOnly: true });
  try {
    return estudarVideo(db, harness(sourceVisibility), { featureOn: true, attemptId: ATTEMPT_ID });
  } finally {
    db.close();
  }
}

describe("S-157 — video card", () => {
  it("Agora não records dismissed and hides the card", async () => {
    const video = await loadVideoSuggest();
    const fixture = makeFixture();
    try {
      const estudar = await loadEstudar();
      const view = readView(fixture);
      assert.equal(view.area, "estudar.video");
      assert.equal(view.visible, true);
      assert.equal(view.suggestion?.suggestionId, fixture.suggestionId);

      const body = fakeNode("div");
      const dismissed: string[] = [];
      estudar.renderVideoCard(view, body, fakeDocument(), {
        onDismiss: (suggestionId) => {
          const store = new SqliteLearnerStore(fixture.paths.learnerDb);
          try {
            const decided = video.dismissVideoSuggestion({ store }, suggestionId);
            dismissed.push(decided.status);
          } finally {
            store.close();
          }
        },
      });

      assert.equal(body.hidden, false);
      assert.match(textOf(body), new RegExp(VIDEO_TITLE));
      assert.match(textOf(body), /vídeo de 2 min/);
      assert.equal(buttons(body, /^Assistir$/).length, 1);
      const dismiss = buttons(body, /^Agora não$/);
      assert.equal(dismiss.length, 1);

      dismiss[0]?.dispatch("click");

      assert.equal(body.hidden, true, "the card hides on the spot");
      assert.deepEqual(body.children, [], "no watched card survives the dismissal");
      assert.deepEqual(dismissed, ["dismissed"]);
      assert.equal(fixture.store.listVideoSuggestions()[0]?.status, "dismissed");
      assert.equal(readView(fixture).visible, false, "a decided suggestion is not offered again");
    } finally {
      fixture.cleanup();
    }
  });

  it("the embed uses the official player limited to the segment", async () => {
    const video = await loadVideoSuggest();
    const fixture = makeFixture(60, 180);
    try {
      const estudar = await loadEstudar();
      const view = readView(fixture);
      const embed = `https://www.youtube-nocookie.com/embed/abc123?start=60&end=180&rel=0`;
      assert.equal(view.suggestion?.embedUrl, embed);
      assert.equal(view.suggestion?.durationSec, 120);

      const body = fakeNode("div");
      const watched: string[] = [];
      estudar.renderVideoCard(view, body, fakeDocument(), {
        onWatch: (suggestionId, embedUrl) => {
          const store = new SqliteLearnerStore(fixture.paths.learnerDb);
          try {
            video.watchVideoSuggestion({ store }, suggestionId);
            watched.push(embedUrl);
          } finally {
            store.close();
          }
        },
      });

      buttons(body, /^Assistir$/)[0]?.dispatch("click");

      const iframes = allNodes(body).filter((node) => node.tag === "iframe");
      assert.equal(iframes.length, 1, "the player is the embed, not a link");
      assert.equal(iframes[0]?.src, embed);
      assert.match(iframes[0]?.src ?? "", /start=60/);
      assert.match(iframes[0]?.src ?? "", /end=180/);
      assert.deepEqual(watched, [embed]);
      assert.equal(fixture.store.listVideoSuggestions()[0]?.status, "watched");

      assert.equal(
        videoEmbedUrl("https://youtu.be/abc123", 0, 60),
        `${VIDEO_EMBED_ORIGIN}/embed/abc123?start=0&end=60&rel=0`,
      );
      assert.equal(videoEmbedUrl("https://vimeo.com/123", 0, 60), null, "other hosts have no accepted embed");
    } finally {
      fixture.cleanup();
    }
  });

  it("frame-src allows only the accepted video hosts", () => {
    assert.deepEqual(VIDEO_FRAME_HOSTS, [VIDEO_EMBED_ORIGIN]);

    const directives = CONTENT_SECURITY_POLICY.split(";").map((directive) => directive.trim());
    const frameSrc = directives.find((directive) => directive.startsWith("frame-src "));
    assert.ok(frameSrc, "the policy has a frame-src directive");
    const hosts = frameSrc.slice("frame-src ".length).split(/\s+/);
    assert.deepEqual(hosts, [VIDEO_EMBED_ORIGIN], "only the embed origin is framed");

    for (const host of hosts) {
      assert.equal(host.includes("*"), false, "no wildcard is allowed");
      assert.equal(new URL(host).protocol, "https:");
    }
    assert.equal(hosts.includes("https://evil.example"), false);

    // Every accepted /video host maps to the one origin the policy frames.
    const accepted = [
      "https://www.youtube.com/watch?v=abc123",
      "https://m.youtube.com/watch?v=abc123",
      "https://music.youtube.com/watch?v=abc123",
      "https://youtu.be/abc123",
    ];
    for (const url of accepted) {
      const embed = videoEmbedUrl(url, 0, 60);
      assert.ok(embed, `${url} has an official embed`);
      assert.equal(new URL(embed).origin, VIDEO_EMBED_ORIGIN);
    }
  });
});
