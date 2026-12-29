/** `/study`: bind a catalog target and start the exercise; list targets by discipline. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness } from "../../../src/core/controller.ts";
import { blockingGaps } from "../../../src/core/gaps.ts";
import { objectiveMet } from "../../../src/core/policy.ts";
import type { SlotKind, Target } from "../../../src/core/types.ts";
import type { Chapter } from "../../../src/ingestion/chapters.ts";
import {
  type AssignedBlock,
  assignItems,
  autoPlan,
  type PlanItem,
  type ReadingPlan,
} from "../../../src/ingestion/reading-blocks.ts";
import { categoryCounts, categoryCountsText, normalizeReadingKey } from "../../../src/ingestion/reading-items.ts";
import { type CatalogSet, loadCatalogSet } from "../../../src/packs/catalog.ts";
import { READING_CATEGORIES, READING_ID, type ReadingCategory } from "../../../src/packs/reading/index.ts";
import { getPack } from "../../../src/packs/registry.ts";
import type { ReadingItem, SqliteEvidenceStore } from "../../../src/state/evidence-store.ts";
import type { ReadingPlanRecord, SqliteLearnerStore } from "../../../src/state/learner-store.ts";
import { blockedReason, syncGaps } from "../gaps-sync.ts";
import { action, notice, technical, usage } from "../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

const DEFAULT_PACK_ID = "crystallography.cubic-bragg";

/**
 * S-250's hidden-kickoff marker. A leading zero-width space survives the Pi
 * RPC string transport, so the web can recognize the extension's tutor
 * kickoff without showing it as the learner's own message.
 */
export const KICKOFF_MARKER = "\u200B";

let sessionSequence = 0;

function nextSessionId(): string {
  sessionSequence += 1;
  return `s-${Date.now().toString(36)}-${sessionSequence}`;
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.study, {
    description: "Iniciar um objetivo do catálogo ou estudar um capítulo de uma fonte.",
    handler: async (args, ctx) => {
      // S-231: loading an exercise suspends the previous one first if it was idle.
      if ((args ?? "").trim() !== "") suspendIdleExercise(rt, ctx);
      const { targetId, packId, retention, chapterOrd, invalidChapter } = parseStudyArgs(args ?? "");
      try {
        if (invalidChapter) {
          ctx.ui.notify(usage("/study <fonte> --chapter <n>"), "error");
          return;
        }
        if (chapterOrd !== null) {
          if (!targetId) {
            ctx.ui.notify(usage("/study <fonte> --chapter <n>"), "error");
            return;
          }
          startChapter(rt, ctx, targetId, chapterOrd, retention);
          return;
        }
        if (!targetId) {
          listTargets(rt, ctx);
          return;
        }

        // S-244: `/study <fonte>` without a chapter follows the reading loop
        // from the first unfinished chapter of the source.
        if (rt.evidence.getSource(targetId) !== null) {
          startChapter(rt, ctx, targetId, null, retention);
          return;
        }

        const catalog = loadCatalogSet(rt.paths.catalogDir);
        const pack = getPack(packId ?? DEFAULT_PACK_ID);
        const chosen = catalog.targets.find(
          (candidate) => candidate.targetId === targetId && (packId === null || candidate.domainId === pack.id),
        );
        if (!chosen) {
          ctx.ui.notify(
            notice("Não encontrei esse objetivo no catálogo.", technical(`objetivo: ${targetId} · pacote: ${pack.id}`)),
            "error",
          );
          return;
        }

        // S-72: a confirmed gap in the deps closure refuses the target before
        // anything is created. The target where the gap was found stays free.
        const gaps = syncGaps(rt);
        const blocking = blockingGaps(chosen, catalog, gaps);
        const gap = blocking[0];
        if (gap) {
          ctx.ui.notify(
            notice(
              "Seu alvo bloqueado: falta consolidar essa habilidade.",
              action("Abrir a remediação", "/remediate"),
              technical(blockedReason(gap, catalog)),
            ),
            "error",
          );
          return;
        }

        startTarget(rt, ctx, chosen, retention);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui iniciar o estudo.", technical(message)), "error");
      }
    },
  });
}

/**
 * Starts a catalog target for `/study <targetId>` and `/next` — one routine, so
 * the course command never copies the start behaviour. `--retention` only
 * narrows the slots through the pack's own `defaultSlots` rule.
 */
export function startTarget(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  chosen: Target,
  retention: Target["retention"] | null = null,
): void {
  const pack = getPack(chosen.domainId);
  const target: Target =
    retention === null || retention === chosen.retention
      ? chosen
      : { ...chosen, retention, requiredSlots: pack.defaultSlots(retention) };

  const sessionId = nextSessionId();
  rt.session = { harness: Harness.begin(pack, rt.store, sessionId, target), target };
  rt.refreshUi(ctx);
  rt.pi.sendUserMessage(
    `${KICKOFF_MARKER}Novo alvo ${target.targetId} (${target.retention}): ${target.statement}\nPacote: ${pack.label}. Comece pela orientação: qual é a pergunta condutora e qual bloco ler primeiro?`,
  );
}

interface BlockBinding {
  index: number;
  count: number;
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
  closing: boolean;
  itemIds: string[];
  target: Target;
  itemId: string;
}

interface ChapterProgress {
  plan: ReadingPlanRecord;
  items: readonly ReadingItem[];
  itemsById: ReadonlyMap<string, ReadingItem>;
  assigned: readonly AssignedBlock[];
  done: boolean[];
  closingItemIds: readonly string[];
  closingDone: boolean;
  finished: boolean;
}

type AttemptIndex = ReadonlyMap<string, readonly { ok: boolean }[]>;

/**
 * `/study <fonte>` / `/study <fonte> --chapter n` — the reading loop of
 * ADR-022: bind the chapter's active plan (automatic when none exists), find
 * its first unfinished block or closing step, bind the first unmastered
 * category target with items in it, and open reading without a tutor turn.
 */
export function startChapter(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
  requestedOrd: number | null,
  retention: Target["retention"] | null,
): void {
  const source = rt.evidence.getSource(sourceId);
  if (source === null) {
    ctx.ui.notify(notice("Não encontrei essa fonte no acervo.", technical(`fonte: ${sourceId}`)), "error");
    return;
  }

  const chapters = rt.evidence.chapters(sourceId);
  if (chapters.length === 0) {
    ctx.ui.notify(
      notice(
        "Essa fonte ainda não tem capítulos.",
        action("Definir os capítulos", `/library chapters ${sourceId} --auto`),
        technical(`fonte: ${sourceId}`),
      ),
      "error",
    );
    return;
  }

  if (requestedOrd !== null) {
    const chapter = chapters.find((candidate) => candidate.ord === requestedOrd);
    if (chapter === undefined) {
      notifyUnknownChapter(ctx, sourceId, requestedOrd, chapters);
      return;
    }
    studyOneChapter(rt, ctx, sourceId, chapter, chapters, retention, true);
    return;
  }

  const attempts = collectAttempts(rt.store);
  for (const chapter of chapters) {
    const targets = chapterCatalogTargets(loadCatalogSet(rt.paths.catalogDir), sourceId, chapter.ord);
    if (targets.length === 0) {
      studyOneChapter(rt, ctx, sourceId, chapter, chapters, retention, false);
      return;
    }
    const active = rt.store.activeReadingPlan(sourceId, chapter.ord);
    if (active === null) {
      studyOneChapter(rt, ctx, sourceId, chapter, chapters, retention, false);
      return;
    }
    const items = activeItems(rt.evidence, sourceId, chapter.ord);
    const progress = chapterProgress(rt, sourceId, chapter, active, items, attempts);
    if (!progress.finished) {
      studyOneChapter(rt, ctx, sourceId, chapter, chapters, retention, false);
      return;
    }
  }

  const last = chapters.at(-1);
  ctx.ui.notify(
    last === undefined
      ? "Todos os capítulos desta fonte foram concluídos."
      : notice(
          "Todos os capítulos desta fonte foram concluídos.",
          technical(`último capítulo: ${last.ord} · ${last.title}`),
        ),
    "info",
  );
}

function notifyUnknownChapter(
  ctx: ExtensionContext,
  sourceId: string,
  chapterOrd: number,
  chapters: readonly Chapter[],
): void {
  ctx.ui.notify(
    notice(
      "Esse capítulo não existe nesta fonte.",
      action("Ver os capítulos", `/library chapters ${sourceId}`),
      technical(
        `fonte: ${sourceId} · capítulo pedido: ${chapterOrd} · capítulos: ${chapters
          .map((candidate) => candidate.ord)
          .join(", ")}`,
      ),
    ),
    "error",
  );
}

function studyOneChapter(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
  chapter: Chapter,
  chapters: readonly Chapter[],
  retention: Target["retention"] | null,
  explicit: boolean,
): void {
  const targets = chapterCatalogTargets(loadCatalogSet(rt.paths.catalogDir), sourceId, chapter.ord);
  if (targets.length === 0) {
    // S-183 — a category is a target only with two items; say which are short.
    const counts = categoryCounts(rt.evidence.readingItems({ sourceId, chapterOrd: chapter.ord, status: "active" }));
    const state = categoryCountsText(counts);
    const short = counts.some((entry) => entry.count < entry.threshold);
    ctx.ui.notify(
      notice(
        `O capítulo ${chapter.ord} ainda não tem alvos.`,
        `${state}: ${short ? "faltam itens para virar alvo; rode de novo para completar." : "itens suficientes; rode de novo para gravar os alvos."}`,
        action("Gerar os itens", `/library items ${sourceId} --chapter ${chapter.ord}`),
        technical(`fonte: ${sourceId} · capítulo: ${chapter.ord}`),
      ),
      "error",
    );
    return;
  }

  const items = activeItems(rt.evidence, sourceId, chapter.ord);
  const plan = ensureActivePlan(rt, sourceId, chapter, items);
  const attempts = collectAttempts(rt.store);
  const progress = chapterProgress(rt, sourceId, chapter, plan, items, attempts);
  if (progress.finished) {
    const next = chapters.find((candidate) => candidate.ord > chapter.ord);
    const nextNotice =
      next === undefined
        ? "Este é o último capítulo desta fonte."
        : action("Estudar o próximo capítulo", `/study ${sourceId} --chapter ${next.ord}`);
    const nextDetail = next === undefined ? null : technical(`próximo capítulo: ${next.ord} · ${next.title}`);
    ctx.ui.notify(
      nextDetail === null
        ? notice(`Capítulo ${chapter.ord} concluído — todos os alvos foram cumpridos.`, nextNotice)
        : notice(`Capítulo ${chapter.ord} concluído — todos os alvos foram cumpridos.`, nextNotice, nextDetail),
      "info",
    );
    if (!explicit) return;
    return;
  }

  const filled = rt.store.filledSlotsByTarget();
  const binding = pickBinding(progress, targets, filled, chapter);
  if (binding === null) {
    if (explicit) {
      ctx.ui.notify(`Capítulo ${chapter.ord} concluído — todos os alvos foram cumpridos.`, "info");
    }
    return;
  }
  startBlock(rt, ctx, sourceId, chapter.ord, binding, retention);
}

function ensureActivePlan(
  rt: LearningOsRuntime,
  sourceId: string,
  chapter: Chapter,
  items: readonly ReadingItem[],
): ReadingPlanRecord {
  const existing = rt.store.activeReadingPlan(sourceId, chapter.ord);
  if (existing !== null) return existing;
  const firstLines = rt.evidence.chapterBlockFirstLines(sourceId, chapter.ord);
  const plan = autoPlan(chapter, items.map(toPlanItem), firstLines);
  return rt.store.recordReadingPlan({
    sourceId,
    chapterOrd: chapter.ord,
    origin: "auto",
    blocks: plan.blocks,
    reason: null,
  });
}

function chapterProgress(
  rt: LearningOsRuntime,
  sourceId: string,
  chapter: Chapter,
  plan: ReadingPlanRecord,
  items: readonly ReadingItem[],
  attempts: AttemptIndex,
): ChapterProgress {
  const planValue: ReadingPlan = { blocks: plan.blocks.map((block) => ({ ...block })) };
  const assignedPlan = assignItems(planValue, items.map(toPlanItem));
  const assigned = assignedPlan.blocks;
  const closingItemIds = assignedPlan.closingItemIds;
  const itemsById = new Map(items.map((item) => [item.itemId, item] as const));

  // S-244: moving past a read-only block remembers how far the learner read
  // on the active plan, so the next `/study` (and a restart) sees it as done.
  const bound = boundBlockOf(rt.session?.target ?? null);
  let readThroughPage = plan.readThroughPage;
  if (bound !== null && bound.sourceId === sourceId && bound.chapterOrd === chapter.ord) {
    const boundBlock = assigned[bound.index];
    if (boundBlock !== undefined && boundBlock.readOnly && boundBlock.endPage > readThroughPage) {
      rt.store.markReadThrough(sourceId, chapter.ord, boundBlock.endPage);
      readThroughPage = boundBlock.endPage;
    }
  }

  const done = assigned.map((block) =>
    block.readOnly ? block.endPage <= readThroughPage : blockDone(block.itemIds, attempts, itemsById),
  );

  const closingDone = closingItemIds.length === 0 || blockDone(closingItemIds, attempts, itemsById);
  return {
    plan,
    items,
    itemsById,
    assigned,
    done,
    closingItemIds,
    closingDone,
    finished: done.every((entry) => entry) && closingDone,
  };
}

function boundBlockOf(target: Target | null): {
  sourceId: string;
  chapterOrd: number;
  index: number;
} | null {
  if (target === null) return null;
  const raw = target.publicParameters["block"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const sourceId = record["sourceId"];
  const chapterOrd = record["chapterOrd"];
  const index = record["index"];
  if (typeof sourceId !== "string") return null;
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd)) return null;
  if (typeof index !== "number" || !Number.isInteger(index)) return null;
  return { sourceId, chapterOrd, index };
}

function pickBinding(
  progress: ChapterProgress,
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  chapter: Chapter,
): BlockBinding | null {
  const mastered = (target: Target): boolean => {
    const targetFilled = filled.get(target.targetId) ?? [];
    if (
      objectiveMet(
        target,
        targetFilled.map((slot) => ({ slot })),
      )
    )
      return true;
    const missing = target.requiredSlots.filter((slot) => !targetFilled.includes(slot));
    return missing.length > 0 && missing.every((slot) => slot === "later_retrieval");
  };
  const categoryOf = (target: Target): ReadingCategory | null => {
    const category = target.publicParameters["category"];
    return typeof category === "string" && (READING_CATEGORIES as readonly string[]).includes(category)
      ? (category as ReadingCategory)
      : null;
  };
  const blockCount = progress.assigned.length;

  for (let index = 0; index < progress.assigned.length; index++) {
    if (progress.done[index] === true) continue;
    const block = progress.assigned[index];
    if (block === undefined) continue;
    if (block.readOnly || block.itemIds.length === 0) {
      const target = targets.find((candidate) => !mastered(candidate)) ?? targets[0];
      if (target === undefined) continue;
      return {
        index,
        count: blockCount,
        startPage: block.startPage,
        endPage: block.endPage,
        title: block.title,
        readOnly: true,
        closing: false,
        itemIds: [],
        target,
        itemId: stringItemId(target),
      };
    }

    const categoryItems = new Map<ReadingCategory, string[]>();
    for (const itemId of block.itemIds) {
      const item = progress.itemsById.get(itemId);
      if (item === undefined) continue;
      const list = categoryItems.get(item.category) ?? [];
      list.push(itemId);
      categoryItems.set(item.category, list);
    }

    for (const target of targets) {
      if (mastered(target)) continue;
      const category = categoryOf(target);
      if (category === null) continue;
      const itemIds = categoryItems.get(category);
      if (itemIds === undefined || itemIds.length === 0) continue;
      return {
        index,
        count: blockCount,
        startPage: block.startPage,
        endPage: block.endPage,
        title: block.title,
        readOnly: false,
        closing: false,
        itemIds: [...block.itemIds],
        target,
        itemId: itemIds[0] ?? stringItemId(target),
      };
    }
  }

  if (progress.closingItemIds.length > 0 && !progress.closingDone) {
    const closingCategories = new Set<ReadingCategory>();
    for (const itemId of progress.closingItemIds) {
      const item = progress.itemsById.get(itemId);
      if (item !== undefined) closingCategories.add(item.category);
    }
    for (const target of targets) {
      if (mastered(target)) continue;
      const category = categoryOf(target);
      if (category === null || !closingCategories.has(category)) continue;
      const itemId =
        progress.closingItemIds.find((id) => progress.itemsById.get(id)?.category === category) ??
        progress.closingItemIds[0] ??
        stringItemId(target);
      return {
        index: blockCount,
        count: blockCount,
        startPage: chapter.startPage,
        endPage: chapter.endPage,
        title: null,
        readOnly: false,
        closing: true,
        itemIds: [...progress.closingItemIds],
        target,
        itemId,
      };
    }
  }

  return null;
}

function startBlock(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  sourceId: string,
  chapterOrd: number,
  binding: BlockBinding,
  retention: Target["retention"] | null,
): void {
  const pack = getPack(READING_ID);
  const base =
    retention === null || retention === binding.target.retention
      ? binding.target
      : { ...binding.target, retention, requiredSlots: pack.defaultSlots(retention) };
  const block = {
    sourceId,
    chapterOrd,
    index: binding.index,
    startPage: binding.startPage,
    endPage: binding.endPage,
    itemIds: [...binding.itemIds],
    readOnly: binding.readOnly,
  };
  const target: Target = {
    ...base,
    publicParameters: {
      ...base.publicParameters,
      itemId: binding.itemId,
      block,
    },
  };
  const sessionId = nextSessionId();
  const harness = Harness.begin(pack, rt.store, sessionId, target);
  // S-244 §7: reading starts without waiting for a tutor turn.
  harness.openReading();
  rt.session = { harness, target };
  rt.refreshUi(ctx);

  const label = binding.closing ? "Fechamento do capítulo" : `Bloco ${binding.index + 1} de ${binding.count}`;
  const summary = `${label} · páginas ${binding.startPage}–${binding.endPage}`;
  const readOnlyNote = binding.readOnly ? "\nEste trecho ainda não tem perguntas." : "";
  rt.pi.sendUserMessage(
    `${KICKOFF_MARKER}${summary}\nLeia as páginas ${binding.startPage} a ${binding.endPage}.${readOnlyNote}`,
  );
}

function activeItems(store: SqliteEvidenceStore, sourceId: string, chapterOrd: number): ReadingItem[] {
  return store.readingItems({ sourceId, chapterOrd, status: "active" });
}

function toPlanItem(item: Pick<ReadingItem, "itemId" | "category" | "citations">): PlanItem {
  return {
    itemId: item.itemId,
    category: item.category,
    citations: item.citations.map((citation) => ({ blockId: citation.blockId })),
  };
}

function stringItemId(target: Target): string {
  const itemId = target.publicParameters["itemId"];
  return typeof itemId === "string" ? itemId : target.targetId;
}

function collectAttempts(store: SqliteLearnerStore): AttemptIndex {
  const byItem = new Map<string, { ok: boolean }[]>();
  for (const summary of store.listSessions()) {
    const state = store.load(summary.sessionId);
    if (state === null) continue;
    for (const attempt of state.attempts) {
      const list = byItem.get(attempt.itemId) ?? [];
      list.push({ ok: attempt.verification?.ok === true });
      byItem.set(attempt.itemId, list);
    }
  }
  return byItem;
}

function blockDone(
  itemIds: readonly string[],
  attempts: AttemptIndex,
  itemsById: ReadonlyMap<string, ReadingItem>,
): boolean {
  if (itemIds.length === 0) return false;
  const attempted = itemIds.filter((itemId) => (attempts.get(itemId)?.length ?? 0) > 0);
  if (attempted.length === 0) return false;
  if (attempted.length === itemIds.length) return true;
  const attemptedKeys = new Set(
    attempted.map((itemId) => keySignature(itemsById.get(itemId))).filter((key): key is string => key !== null),
  );
  return itemIds.every((itemId) => {
    if (attempted.includes(itemId)) return true;
    const key = keySignature(itemsById.get(itemId));
    return key !== null && attemptedKeys.has(key);
  });
}

function keySignature(item: ReadingItem | undefined): string | null {
  if (item === undefined) return null;
  try {
    return normalizeReadingKey({ kind: item.key.kind, answer: item.key.answer });
  } catch {
    return `${item.key.kind}:${String(item.key.answer)}`;
  }
}

/** The chapter's S-139 targets, in category order; other packs are left alone. */
function chapterCatalogTargets(catalog: CatalogSet, sourceId: string, chapterOrd: number): Target[] {
  const order = new Map<ReadingCategory, number>(READING_CATEGORIES.map((category, index) => [category, index]));

  return catalog.targets
    .filter((target) => {
      if (target.domainId !== READING_ID) return false;
      const parameters = target.publicParameters;
      return parameters["sourceId"] === sourceId && parameters["chapterOrd"] === chapterOrd;
    })
    .sort((left, right) => categoryRank(left, order) - categoryRank(right, order));
}

function categoryRank(target: Target, order: ReadonlyMap<ReadingCategory, number>): number {
  const category = target.publicParameters["category"];
  return typeof category === "string" && order.has(category as ReadingCategory)
    ? (order.get(category as ReadingCategory) ?? READING_CATEGORIES.length)
    : READING_CATEGORIES.length;
}

/** Lists every catalog target grouped by discipline, marking a met objective. */
function listTargets(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const { targets } = loadCatalogSet(rt.paths.catalogDir);
  const filled = rt.store.filledSlotsByTarget();

  const byDiscipline = new Map<string, Target[]>();
  for (const target of targets) {
    const discipline = target.discipline ?? "Sem disciplina";
    const group = byDiscipline.get(discipline) ?? [];
    group.push(target);
    byDiscipline.set(discipline, group);
  }

  const rows = [...byDiscipline.entries()].flatMap(([discipline, group]) =>
    group.map((target) => {
      const slots = filled.get(target.targetId) ?? [];
      const met = objectiveMet(
        target,
        slots.map((slot) => ({ slot })),
      );
      return `${discipline} → ${target.targetId} · ${target.statement}${met ? " · ✓" : ""}`;
    }),
  );

  ctx.ui.notify(`Alvos por disciplina (✓ = objetivo cumprido)\n${rows.join("\n")}`, "info");
}

function parseStudyArgs(args: string): {
  targetId: string;
  packId: string | null;
  retention: Target["retention"] | null;
  chapterOrd: number | null;
  invalidChapter: boolean;
} {
  let packId: string | null = null;
  let retention: Target["retention"] | null = null;
  let chapterOrd: number | null = null;
  let invalidChapter = false;
  const words: string[] = [];
  const tokens = args.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === "--pack" && tokens[i + 1]) packId = tokens[++i] ?? packId;
    else if (t === "--retention" && tokens[i + 1]) {
      const r = tokens[++i];
      if (r === "fluente" || r === "consultar" || r === "descartar") retention = r;
    } else if (t === "--chapter") {
      const raw = tokens[++i];
      const parsed = raw === undefined ? Number.NaN : Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) invalidChapter = true;
      else chapterOrd = parsed;
    } else if (t) words.push(t);
  }
  return { targetId: words.join(" "), packId, retention, chapterOrd, invalidChapter };
}
