/**
 * S-221 — `/api/view/*`, `/api/widget` and `/api/commands`.
 */
import { buildMap, type MapMark, type MapNode } from "../../src/core/map.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import { activeProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { layoutMap, type MapLayout } from "../map-layout.ts";
import { PiProcessExitedError } from "../pi-rpc.ts";
import { isProvasView } from "../views/concursos.ts";
import {
  CadernoClosedError,
  type DisciplinesView,
  ExamNotActiveError,
  isViewArea,
  loadView,
  StudyNotActiveError,
  type ViewAction,
} from "../views/index.ts";
import { attachNoteIds, type RouteContext, type RouteEntry, sendJson } from "./session.ts";

const PROVAS_ROUTES = [
  "provas.perfis",
  "provas.bancos",
  "provas.banco",
  "provas.simulados",
  "provas.simulado",
  "provas.desempenho",
] as const;

/** S-114: the visual map of one course. */
export interface MapView {
  area: "map";
  courseId: string;
  title: string;
  discipline: string;
  tree: MapNode[];
  layout: MapLayout;
  actions: ViewAction[];
}

/** The map of a course, or `null` when the catalog has no such course. */
export function loadMapView(paths: ProfilePaths, courseId: string, catalog?: CatalogSet): MapView | null {
  const set = catalog ?? loadCatalogSet(paths.catalogDir);
  const course = set.courses.find((candidate) => candidate.courseId === courseId);
  if (course === undefined) return null;

  const disciplines = loadView(paths, "disciplines", { catalog: set }) as DisciplinesView;
  const marks = new Map<string, MapMark>();
  for (const group of disciplines.disciplines) {
    for (const line of group.targets) marks.set(line.targetId, line.mark);
  }

  const byId = new Map(set.targets.map((target) => [target.targetId, target]));
  const selection = course.targets.flatMap((targetId) => {
    const target = byId.get(targetId);
    return target === undefined ? [] : [target];
  });
  const tree = buildMap(selection, marks);

  return {
    area: "map",
    courseId: course.courseId,
    title: course.title,
    discipline: course.discipline,
    tree,
    layout: layoutMap(tree),
    actions: [{ label: "mapa textual", command: `/map --course ${course.courseId}` }],
  };
}

function handleWidget(ctx: RouteContext): void {
  sendJson(ctx.res, 200, { widget: ctx.widget.lines, status: ctx.widget.status });
}

/**
 * S-175 — the browser asks for the palette list. The payload is exactly the
 * `commands` array from Pi's `get_commands`, cached until the child restarts.
 */
async function handleCommands(ctx: RouteContext): Promise<void> {
  const { res, pi } = ctx;
  if (pi.exited) {
    ctx.commands.cache = null;
    sendJson(res, 503, { error: "pi process has exited" });
    return;
  }
  try {
    ctx.commands.cache = ctx.commands.cache ?? (await pi.getCommands());
    sendJson(res, 200, { commands: ctx.commands.cache });
  } catch (error) {
    if (error instanceof PiProcessExitedError || pi.exited) {
      ctx.commands.cache = null;
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    const message = error instanceof Error ? error.message : "get_commands failed";
    sendJson(res, 502, { error: message });
  }
}

async function handleMapView(ctx: RouteContext): Promise<void> {
  const { res, url } = ctx;
  const courseId = url.searchParams.get("course");
  if (courseId === null || courseId.trim().length === 0) {
    sendJson(res, 400, { error: "course is required" });
    return;
  }
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    const view = loadMapView(profile, courseId);
    if (view === null) {
      sendJson(res, 404, { error: `unknown course '${courseId}'` });
      return;
    }
    sendJson(res, 200, view);
  } catch (error) {
    const message = error instanceof Error ? error.message : "view failed";
    sendJson(res, 500, { error: message });
  }
}

async function handleExamCurrent(ctx: RouteContext): Promise<void> {
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    sendJson(ctx.res, 200, loadView(profile, "exam.current"));
  } catch (error) {
    if (error instanceof ExamNotActiveError) {
      sendJson(ctx.res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : "view failed";
    sendJson(ctx.res, 500, { error: message });
  }
}

async function handleStudyCurrent(ctx: RouteContext): Promise<void> {
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    sendJson(ctx.res, 200, loadView(profile, "study.current"));
  } catch (error) {
    if (error instanceof StudyNotActiveError) {
      sendJson(ctx.res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : "view failed";
    sendJson(ctx.res, 500, { error: message });
  }
}

async function handleProvasView(ctx: RouteContext): Promise<void> {
  const { res, url } = ctx;
  const area = url.pathname.slice("/api/view/".length);
  if (!isProvasView(area)) {
    sendJson(res, 404, { error: "unknown area" });
    return;
  }
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    const id = url.searchParams.get("id") ?? undefined;
    sendJson(res, 200, loadView(profile, area, { id }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "view failed";
    sendJson(res, 500, { error: message });
  }
}

async function handleViewArea(ctx: RouteContext): Promise<void> {
  const { res, url } = ctx;
  const area = url.pathname.slice("/api/view/".length);
  if (!isViewArea(area)) {
    sendJson(res, 404, { error: "unknown area" });
    return;
  }
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    const query = url.searchParams.get("q");
    const targetId = url.searchParams.get("target");
    const options = {
      ...(query === null || query.length === 0 ? {} : { query }),
      ...(targetId === null || targetId.length === 0 ? {} : { targetId }),
    };
    const view = loadView(profile, area, options);
    if (area === "caderno") attachNoteIds(view, profile.notesDir, options);
    sendJson(res, 200, view);
  } catch (error) {
    if (error instanceof CadernoClosedError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : "view failed";
    sendJson(res, 500, { error: message });
  }
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/view/map",
    handler: handleMapView,
    classification: { access: "read", closure: "view" },
  },
  {
    method: "GET",
    match: "/api/view/exam.current",
    handler: handleExamCurrent,
    classification: { access: "read", closure: "view" },
  },
  {
    method: "GET",
    match: "/api/view/study.current",
    handler: handleStudyCurrent,
    classification: { access: "read", closure: "view" },
  },
  ...PROVAS_ROUTES.map(
    (area): RouteEntry => ({
      method: "GET",
      match: `/api/view/${area}`,
      handler: handleProvasView,
      classification: { access: "read", closure: "view" },
    }),
  ),
  {
    method: "GET",
    match: "/api/view/:area",
    handler: handleViewArea,
    classification: { access: "read", closure: "view" },
  },
  {
    method: "GET",
    match: "/api/widget",
    handler: handleWidget,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "GET",
    match: "/api/commands",
    handler: handleCommands,
    classification: { access: "read", closure: "none" },
  },
];
