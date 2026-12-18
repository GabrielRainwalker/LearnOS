/**
 * S-246 — `reading_plan`: the tutor proposes reading blocks per learner.
 *
 * The proposal is checked by the harness against the chapter and its active
 * items (`validatePlan`, S-244). An accepted proposal replaces the active plan
 * with `origin: "tutor"` and keeps the reason shown to the learner; a refused
 * proposal is stored with the validator's reasons and the active plan stays.
 * The tool returns plan metadata only — never source text, prompts or keys.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import type { Target } from "../../../src/core/types.ts";
import type { Chapter } from "../../../src/ingestion/chapters.ts";
import { autoPlan, type PlanItem, type ReadingPlan, validatePlan } from "../../../src/ingestion/reading-blocks.ts";
import { READING_ID } from "../../../src/packs/reading/index.ts";
import type { ReadingPlanBlock } from "../../../src/state/learner-store.ts";
import type { LearningOsRuntime } from "../runtime.ts";

/**
 * Plain JSON Schema on purpose: `typebox` is an optional Pi peer, and the
 * deterministic runtime tests load this module without it.
 */
const READING_PLAN_PARAMETERS = {
  type: "object",
  properties: {
    sourceId: { type: "string", description: "Id of the source corpus." },
    chapterOrd: { type: "number", description: "Chapter number of that source." },
    blocks: {
      type: "array",
      description: "The proposed blocks, in order; they must tile the chapter.",
      items: {
        type: "object",
        properties: {
          startPage: { type: "number" },
          endPage: { type: "number" },
          title: { type: "string" },
          readOnly: { type: "boolean" },
        },
        required: ["startPage", "endPage"],
      },
    },
    reason: { type: "string", description: "One sentence in pt-BR, shown to the learner." },
    fromBlock: {
      type: "number",
      description: "1-based index from which the proposal replaces the remaining blocks.",
    },
  },
  required: ["sourceId", "chapterOrd", "blocks", "reason"],
  additionalProperties: false,
} as unknown as TSchema;

export interface ReadingPlanToolDetails {
  accepted: boolean;
  origin?: "tutor";
  version?: number;
  reason?: string | null;
  refusal?: string[];
  blocks?: number;
}

const PHASES_WITH_PLAN = new Set(["Target", "Input", "Advance"]);

function rejected(reason: string): AgentToolResult<ReadingPlanToolDetails> {
  return {
    content: [{ type: "text", text: `REJECTED: ${reason}` }],
    details: { accepted: false, refusal: [reason] },
  };
}

function chapterOf(rt: LearningOsRuntime, sourceId: string, chapterOrd: number): Chapter | null {
  return rt.evidence.chapters(sourceId).find((candidate) => candidate.ord === chapterOrd) ?? null;
}

function targetMatches(target: Target, sourceId: string, chapterOrd: number): boolean {
  if (target.domainId !== READING_ID) return false;
  const block = target.publicParameters["block"];
  if (typeof block === "object" && block !== null && !Array.isArray(block)) {
    const record = block as Record<string, unknown>;
    if (record["sourceId"] === sourceId && record["chapterOrd"] === chapterOrd) return true;
  }
  return target.publicParameters["sourceId"] === sourceId && target.publicParameters["chapterOrd"] === chapterOrd;
}

function activeItems(rt: LearningOsRuntime, sourceId: string, chapterOrd: number): PlanItem[] {
  return rt.evidence.readingItems({ sourceId, chapterOrd, status: "active" }).map((item) => ({
    itemId: item.itemId,
    category: item.category,
    citations: item.citations.map((citation) => ({ blockId: citation.blockId })),
  }));
}

function reasonProblems(value: unknown): string[] {
  if (typeof value !== "string" || value.trim() === "") {
    return ["reason must be one non-empty sentence in pt-BR"];
  }
  const trimmed = value.trim();
  if (/[\r\n]/u.test(trimmed)) return ["reason must be one sentence in pt-BR"];
  const sentences = trimmed
    .split(/[.!?]+(?=\s|$)/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (sentences.length !== 1) return ["reason must be one sentence in pt-BR"];
  return [];
}

function normalizeBlock(raw: unknown, index: number, problems: string[]): ReadingPlanBlock {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    problems.push(`block ${index + 1} is invalid`);
    return { startPage: Number.NaN, endPage: Number.NaN, title: null, readOnly: false };
  }
  const record = raw as Record<string, unknown>;
  const startPage = typeof record["startPage"] === "number" ? record["startPage"] : Number.NaN;
  const endPage = typeof record["endPage"] === "number" ? record["endPage"] : Number.NaN;
  let title: string | null = null;
  if (record["title"] !== undefined && record["title"] !== null) {
    if (typeof record["title"] === "string") title = record["title"];
    else problems.push(`block ${index + 1} needs title as a string or null`);
  }
  let readOnly = false;
  if (record["readOnly"] !== undefined) {
    if (typeof record["readOnly"] === "boolean") readOnly = record["readOnly"];
    else problems.push(`block ${index + 1} needs readOnly as a boolean`);
  }
  return { startPage, endPage, title, readOnly };
}

/** A storable copy for a refused proposal whose bounds may be malformed. */
function storableBlocks(blocks: readonly ReadingPlanBlock[]): ReadingPlanBlock[] {
  return blocks.map((block) => {
    const start = Number.isFinite(block.startPage) ? Math.trunc(block.startPage) : 1;
    const rawEnd = Number.isFinite(block.endPage) ? Math.trunc(block.endPage) : start;
    return {
      startPage: start,
      endPage: Math.max(start, rawEnd),
      title: block.title,
      readOnly: block.readOnly,
    };
  });
}

function sameBlock(left: ReadingPlanBlock, right: ReadingPlanBlock): boolean {
  return (
    left.startPage === right.startPage &&
    left.endPage === right.endPage &&
    left.title === right.title &&
    left.readOnly === right.readOnly
  );
}

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerTool({
    name: "reading_plan",
    label: "Reading plan",
    description:
      "Propose the reading blocks of a bound chapter. The harness validates every proposal against the chapter and its items; a refused proposal keeps the active plan and returns the reasons. Only while a reading target of the chapter is bound in Target, Input or Advance, and never while the source is hidden.",
    promptSnippet:
      "reading_plan: propose the remaining blocks of a bound reading chapter with one pt-BR reason; validated by the harness.",
    parameters: READING_PLAN_PARAMETERS,
    async execute(_id, raw): Promise<AgentToolResult<ReadingPlanToolDetails>> {
      const params = raw as {
        sourceId?: unknown;
        chapterOrd?: unknown;
        blocks?: unknown;
        reason?: unknown;
        fromBlock?: unknown;
      };
      const sourceId = typeof params.sourceId === "string" ? params.sourceId.trim() : "";
      const chapterOrd = typeof params.chapterOrd === "number" ? params.chapterOrd : Number.NaN;
      if (sourceId === "" || !Number.isInteger(chapterOrd) || chapterOrd < 1) {
        return rejected("sourceId and a positive integer chapterOrd are required");
      }
      if (!rt.session) return rejected("no active target");
      const snapshot = rt.session.harness.snapshot();
      if (!targetMatches(snapshot.target, sourceId, chapterOrd)) {
        return rejected(`no reading target bound to '${sourceId}' chapter ${chapterOrd}`);
      }
      if (snapshot.sourceVisibility === "hidden") {
        return rejected(`source is closed (phase ${snapshot.phase})`);
      }
      if (!PHASES_WITH_PLAN.has(snapshot.phase)) {
        return rejected(`reading_plan is not available in phase ${snapshot.phase} (allowed: Target, Input, Advance)`);
      }
      const chapter = chapterOf(rt, sourceId, chapterOrd);
      if (chapter === null) return rejected(`unknown chapter ${chapterOrd} of '${sourceId}'`);

      const items = activeItems(rt, sourceId, chapterOrd);
      const firstLines = rt.evidence.chapterBlockFirstLines(sourceId, chapterOrd);
      const automatic = autoPlan(chapter, items, firstLines);
      const active =
        rt.store.activeReadingPlan(sourceId, chapterOrd) ??
        rt.store.recordReadingPlan({
          sourceId,
          chapterOrd,
          origin: "auto",
          blocks: automatic.blocks,
          reason: null,
        });

      const problems = [...reasonProblems(params.reason)];
      if (!Array.isArray(params.blocks)) {
        problems.push("blocks must be an array");
      }
      const proposed = (Array.isArray(params.blocks) ? params.blocks : []).map((block, index) =>
        normalizeBlock(block, index, problems),
      );

      let mergedBlocks = proposed;
      if (params.fromBlock !== undefined) {
        const fromBlock = params.fromBlock;
        if (typeof fromBlock !== "number" || !Number.isInteger(fromBlock) || fromBlock < 1) {
          problems.push("fromBlock must be a positive integer");
        } else if (fromBlock > active.blocks.length) {
          problems.push(`fromBlock ${fromBlock} is beyond the active plan's ${active.blocks.length} blocks`);
        } else {
          const prefixLength = fromBlock - 1;
          const prefixMatches =
            proposed.length >= prefixLength &&
            active.blocks.slice(0, prefixLength).every((block, index) => {
              const incoming = proposed[index];
              return incoming !== undefined && sameBlock(incoming, block);
            });
          if (!prefixMatches) {
            problems.push("blocks before fromBlock must equal the active plan's");
          } else {
            mergedBlocks = [...active.blocks.slice(0, prefixLength), ...proposed.slice(prefixLength)];
          }
        }
      }

      if (problems.length === 0) {
        const plan: ReadingPlan = { blocks: mergedBlocks.map((block) => ({ ...block })) };
        const validation = validatePlan(chapter, plan, items);
        if (!validation.ok) problems.push(...validation.reasons);
      }

      if (problems.length > 0) {
        const reasonText =
          typeof params.reason === "string" && params.reason.trim() !== "" ? params.reason.trim() : null;
        rt.store.recordReadingPlan({
          sourceId,
          chapterOrd,
          origin: "tutor",
          blocks: storableBlocks(proposed),
          reason: reasonText,
          status: "refused",
          refusal: problems,
        });
        return {
          content: [{ type: "text", text: `REJECTED: ${problems.join("; ")}` }],
          details: { accepted: false, reason: reasonText, refusal: problems },
        };
      }

      const reason = typeof params.reason === "string" ? params.reason.trim() : "";
      const saved = rt.store.recordReadingPlan({
        sourceId,
        chapterOrd,
        origin: "tutor",
        blocks: mergedBlocks,
        reason,
      });
      return {
        content: [
          {
            type: "text",
            text: `ACCEPTED: reading plan version ${saved.version} with ${saved.blocks.length} blocks.`,
          },
        ],
        details: {
          accepted: true,
          origin: "tutor",
          version: saved.version,
          reason: saved.reason,
          blocks: saved.blocks.length,
        },
      };
    },
  });
}
