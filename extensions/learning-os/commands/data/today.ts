/**
 * S-147 — `/hoje`: today's plan, and the one-day time exception.
 *
 * With no argument it shows the same plan the Início area shows. `30min` records
 * one ordinary S-94 exception for today's local date (a slot from now, rounded
 * to the next five minutes); `off` records "no study today". Nothing else is
 * written: no new table, no change to the week and no change to tomorrow.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { objectiveMet } from "../../../../src/core/policy.ts";
import { type Routine, type Slot, slotsOn } from "../../../../src/core/routine.ts";
import {
  continueTarget,
  DUE_RETRIEVAL_MINUTES,
  knowledgeProgress,
  planToday,
  slotsMinutes,
  type TodayInput,
} from "../../../../src/core/today.ts";
import type { SlotKind, Target } from "../../../../src/core/types.ts";
import { dayKey, learnerTimeZone } from "../../../../src/core/usage.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

const MAX_MINUTE = 23 * 60 + 59;
const USAGE = usage("/hoje — plano de hoje; /hoje 30min — tempo só para hoje; /hoje off — hoje não vou estudar");

type RuntimeClock = (() => Date) | { now(): Date };
type TodayRuntime = LearningOsRuntime & { clock?: RuntimeClock };

export interface TodayCommandOptions {
  now?: () => Date;
}

export function register(rt: TodayRuntime, options: TodayCommandOptions = {}): void {
  const now = clockFor(rt, options);
  rt.pi.registerCommand("hoje", {
    description:
      "Plano de hoje (revisões, objeto mais fraco do concurso, continuar de onde parou) e o tempo disponível " +
      "só para hoje.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      const at = now();
      try {
        if (text === "") {
          showPlan(rt, ctx, at);
          return;
        }
        if (text.toLowerCase() === "off") {
          writeException(rt, ctx, at, []);
          return;
        }

        const minutes = parseMinutes(text);
        if (minutes === null) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        writeException(rt, ctx, at, [slotFromNow(at, learnerTimeZone(), minutes)]);
      } catch (error) {
        ctx.ui.notify(notice("Não consegui atualizar o plano de hoje.", technical(messageOf(error))), "error");
      }
    },
  });
}

function clockFor(rt: TodayRuntime, options: TodayCommandOptions): () => Date {
  const runtimeClock = rt.clock;
  if (runtimeClock !== undefined) {
    return typeof runtimeClock === "function" ? runtimeClock : () => runtimeClock.now();
  }
  return options.now ?? (() => new Date());
}

/** Records one exception for today only; an empty slot list means no study. */
function writeException(rt: LearningOsRuntime, ctx: ExtensionContext, now: Date, slots: Slot[]): void {
  const timeZone = learnerTimeZone();
  const date = dayKey(now.toISOString(), timeZone);
  const routine: Routine = rt.store.getRoutine() ?? { week: {}, timeZone };
  const exception = { date, slots };

  // The same refusal `/routine exception` applies: a malformed date or slot is
  // never stored. The routine itself is left untouched.
  slotsOn(routine, [exception], date);
  rt.store.setRoutineException(exception);

  ctx.ui.notify(
    slots.length === 0
      ? `Hoje (${date}): sem estudo. Amanhã volta a rotina.`
      : `Hoje (${date}): ${slots[0]?.start}–${slots[0]?.end}. Amanhã volta a rotina.`,
    "info",
  );
  rt.refreshUi(ctx);
}

/** The same plan the Início area draws, in text. Reads only; writes nothing. */
function showPlan(rt: LearningOsRuntime, ctx: ExtensionContext, now: Date): void {
  const routine = rt.store.getRoutine();
  const timeZone = routine?.timeZone ?? learnerTimeZone();
  const date = dayKey(now.toISOString(), timeZone);
  const exceptions = rt.store.routineExceptions();
  const todaySlots = slotsOn(routine ?? { week: {}, timeZone }, exceptions, date);

  const catalog = loadCatalogSet(rt.paths.catalogDir);
  const filled = filledSlots(rt.store);
  const targetStates = catalog.targets.map((target) => ({
    targetId: target.targetId,
    skills: target.skills ?? [],
    met: objectiveMet(
      target,
      (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
    ),
  }));

  const profile = rt.evidence.listProfiles()[0] ?? null;
  const progress = profile === null ? null : knowledgeProgress(profile.knowledge, targetStates);
  const recent = rt.store.listExercises(50).map((exercise) => exercise.targetId);
  const resume = continueTarget(catalog.targets, filled, recent);

  const input: TodayInput = {
    date,
    minutesAvailable: slotsMinutes(todaySlots),
    due: dueRetrievals(rt.store.due(now)),
    concurso:
      profile === null
        ? null
        : {
            profileId: profile.profileId,
            weakest: {
              label: progress?.weakest?.label ?? profile.title,
              targetId: progress?.weakest?.targetId ?? null,
            },
          },
    resume: resume === null ? null : { targetId: resume.targetId, label: resume.statement },
  };

  const plan = planToday(input);
  const lines = [`Hoje · ${formatMinutes(input.minutesAvailable)} disponíveis`];
  if (routine === null) {
    lines.push(notice("Sem rotina definida.", action("Configurar a rotina", "/routine set <dia> <HH:MM-HH:MM>")));
  }
  if (plan.length === 0) {
    lines.push("nada planejado para hoje.");
  } else {
    for (const [index, block] of plan.entries()) {
      lines.push(`${index + 1}. ${block.label} · ${block.minutes} min · ${block.command}`);
    }
  }
  ctx.ui.notify(lines.join("\n"), "info");
}

function dueRetrievals(due: { target: Target }[]): TodayInput["due"] {
  const seen = new Set<string>();
  const entries: TodayInput["due"] = [];
  for (const item of due) {
    if (seen.has(item.target.targetId)) continue;
    seen.add(item.target.targetId);
    entries.push({ targetId: item.target.targetId, estMin: DUE_RETRIEVAL_MINUTES });
  }
  return entries;
}

function filledSlots(store: LearningOsRuntime["store"]): Map<string, SlotKind[]> {
  return store.filledSlotsByTarget();
}

function slotFromNow(now: Date, timeZone: string, minutes: number): Slot {
  const parts = localClock(now, timeZone);
  const rounded = Math.ceil((parts.hour * 60 + parts.minute + (parts.second > 0 ? 1 : 0)) / 5) * 5;
  // Late at night the next multiple of five may not exist today; the last
  // minute still gives a valid same-day slot instead of a malformed one.
  const start = Math.min(rounded, MAX_MINUTE - 1);
  const end = Math.min(start + minutes, MAX_MINUTE);
  if (end <= start) throw new Error("não há minutos suficientes hoje — escolha outro horário ou tente amanhã.");
  return { start: formatClock(start), end: formatClock(end) };
}

function localClock(now: Date, timeZone: string): { hour: number; minute: number; second: number } {
  const parts = new Map(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return {
    hour: Number(parts.get("hour")) % 24,
    minute: Number(parts.get("minute")),
    second: Number(parts.get("second")),
  };
}

function formatClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** `30min`, `1h`, `1h30`, or a bare `30`; minutes only, never a duration string. */
function parseMinutes(text: string): number | null {
  const normalized = text.toLowerCase().replace(/\s+/g, "");
  const bareMinutes = /^(\d+)min$/.exec(normalized);
  if (bareMinutes !== null) return boundedMinutes(Number(bareMinutes[1]));
  const hours = /^(\d+)h(?:(\d{1,2})min?)?$/.exec(normalized);
  if (hours !== null) {
    const total = Number(hours[1]) * 60 + Number(hours[2] ?? 0);
    return boundedMinutes(total);
  }
  const bare = /^(\d+)$/.exec(normalized);
  return bare === null ? null : boundedMinutes(Number(bare[1]));
}

function boundedMinutes(value: number): number | null {
  return Number.isInteger(value) && value > 0 && value <= 24 * 60 ? value : null;
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
