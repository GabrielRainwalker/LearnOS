/**
 * `/routine` — the active profile's study week, its breaks and its one-day
 * exceptions (S-94).
 *
 * The routine is the learner's, in the learner's time zone (`LEARNING_OS_TZ`
 * overrides, as in `/usage`). `/routine set` replaces one weekday, `/routine
 * clear` removes it, and `/routine exception` replaces one local date only;
 * every other date keeps following the week. All learner-facing text is pt-BR.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  nextSlot,
  type Routine,
  type RoutineException,
  type Slot,
  slotsOn,
  type Weekday,
} from "../../../../src/core/routine.ts";
import { dayKey, learnerTimeZone } from "../../../../src/core/usage.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

const DAY_BY_TOKEN: Readonly<Record<string, Weekday>> = {
  dom: 0,
  seg: 1,
  ter: 2,
  qua: 3,
  qui: 4,
  sex: 5,
  sab: 6,
  sáb: 6,
};

const DAY_SHORT: Readonly<Record<Weekday, string>> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};

/** Brazilian week order: Monday first, Sunday last. */
const WEEK_ORDER: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const SLOT_PATTERN = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const USAGE = usage(
  "/routine | /routine set <seg|ter|qua|qui|sex|sab|dom> <HH:MM-HH:MM>[,…] [--pausa <min>] | " +
    "/routine clear <dia> | /routine exception <AAAA-MM-DD> <HH:MM-HH:MM>[,…] | none",
);

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("routine", {
    description: "Rotina de estudo: mostra a semana e a próxima sessão; define horários, limpa um dia e cria exceções.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      try {
        if (text === "") {
          show(rt, ctx);
          return;
        }

        const separator = text.search(/\s/);
        const verb = separator === -1 ? text : text.slice(0, separator);
        const rest = separator === -1 ? "" : text.slice(separator).trim();

        if (verb === "set") {
          set(rt, ctx, rest);
          return;
        }
        if (verb === "clear") {
          clear(rt, ctx, rest);
          return;
        }
        if (verb === "exception") {
          exception(rt, ctx, rest);
          return;
        }
        ctx.ui.notify(USAGE, "error");
      } catch (error) {
        ctx.ui.notify(notice("Não consegui atualizar a rotina.", technical(messageOf(error))), "error");
      }
    },
  });
}

/** `/routine set <dia> <faixas> [--pausa <min>]` replaces that weekday. */
function set(rt: LearningOsRuntime, ctx: ExtensionContext, rest: string): void {
  const tokens = words(rest);
  const dayToken = tokens[0];
  const day = dayToken === undefined ? null : (DAY_BY_TOKEN[dayToken.toLowerCase()] ?? null);
  if (day === null) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const pauseAt = tokens.indexOf("--pausa");
  let breakMinutes: number | undefined;
  let slotTokens = tokens.slice(1);
  if (pauseAt >= 0) {
    const raw = tokens[pauseAt + 1];
    const minutes = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(minutes) || minutes < 0) {
      ctx.ui.notify("Pausa inválida — use minutos inteiros ≥ 0.", "error");
      return;
    }
    breakMinutes = minutes;
    slotTokens = [...tokens.slice(1, pauseAt), ...tokens.slice(pauseAt + 2)];
  }

  const parsed = parseSlots(slotTokens.join(""));
  if (parsed.length === 0) {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const slots = parsed.map((slot) => (breakMinutes === undefined ? slot : { ...slot, breakMinutes }));

  const timeZone = learnerTimeZone();
  const current = rt.store.getRoutine();
  const week = { ...(current?.week ?? {}), [day]: slots };
  const candidate: Routine = { week, timeZone };
  // The same refusal the reader applies, so an invalid week is never stored.
  slotsOn(candidate, rt.store.routineExceptions(), dayKey(new Date().toISOString(), timeZone));

  rt.store.setRoutine(candidate);
  ctx.ui.notify(`rotina de ${DAY_SHORT[day]} salva: ${formatSlots(slots)}.`, "info");
  rt.refreshUi(ctx);
}

/** `/routine clear <dia>` removes that weekday and keeps the rest. */
function clear(rt: LearningOsRuntime, ctx: ExtensionContext, rest: string): void {
  const dayToken = words(rest)[0];
  const day = dayToken === undefined ? null : (DAY_BY_TOKEN[dayToken.toLowerCase()] ?? null);
  if (day === null) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const current = rt.store.getRoutine();
  if (current === null) {
    ctx.ui.notify("Nenhuma rotina configurada para limpar.", "info");
    return;
  }
  const week = { ...current.week };
  delete week[day];
  rt.store.setRoutine({ week, timeZone: learnerTimeZone() });
  ctx.ui.notify(`rotina de ${DAY_SHORT[day]} removida.`, "info");
  rt.refreshUi(ctx);
}

/** `/routine exception <data> <faixas>|none` replaces one local date only. */
function exception(rt: LearningOsRuntime, ctx: ExtensionContext, rest: string): void {
  const tokens = words(rest);
  const date = tokens[0];
  if (date === undefined || !DATE_PATTERN.test(date)) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const body = tokens.slice(1).join("");
  const slots = body.toLowerCase() === "none" ? [] : parseSlots(body);
  if (body === "" || (slots.length === 0 && body.toLowerCase() !== "none")) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const routine = rt.store.getRoutine() ?? { week: {}, timeZone: learnerTimeZone() };
  const candidate: RoutineException = { date, slots };
  const exceptions = [...rt.store.routineExceptions().filter((entry) => entry.date !== date), candidate];
  // Refuses a malformed date and overlapping slots before anything is written.
  slotsOn(routine, exceptions, date);

  if (rt.store.getRoutine() === null) rt.store.setRoutine(routine);
  rt.store.setRoutineException(candidate);
  ctx.ui.notify(
    slots.length === 0 ? `exceção em ${date}: sem estudo.` : `exceção em ${date}: ${formatSlots(slots)}.`,
    "info",
  );
  rt.refreshUi(ctx);
}

/** The week, the exceptions from today on, and the next session. */
function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const now = new Date();
  const routine = rt.store.getRoutine();
  if (routine === null) {
    ctx.ui.notify(
      notice(
        "Ainda não há nenhuma rotina configurada.",
        action("Configurar a rotina", "/routine set <dia> <HH:MM-HH:MM>"),
      ),
      "info",
    );
    return;
  }

  const exceptions = rt.store.routineExceptions();
  const today = dayKey(now.toISOString(), routine.timeZone);
  const lines = [`Rotina (${routine.timeZone})`];
  for (const day of WEEK_ORDER) {
    lines.push(`${DAY_SHORT[day]}  ${formatSlots(routine.week[day] ?? [])}`);
  }

  lines.push("Exceções a partir de hoje:");
  const upcoming = exceptions.filter((entry) => entry.date >= today);
  if (upcoming.length === 0) lines.push("  nenhuma");
  for (const entry of upcoming) {
    lines.push(`  ${entry.date}  ${entry.slots.length === 0 ? "sem estudo" : formatSlots(entry.slots)}`);
  }

  const next = nextSlot(routine, exceptions, now);
  lines.push(
    next === null
      ? "próxima sessão: —"
      : `próxima sessão: ${DAY_SHORT[weekdayOf(next.date)]} ${next.date} ${next.slot.start}`,
  );
  ctx.ui.notify(lines.join("\n"), "info");
}

/** `09:00-10:00,14:00-15:00` → two slots; malformed input is refused later by `slotsOn`. */
function parseSlots(text: string): Slot[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];

  const slots: Slot[] = [];
  for (const part of trimmed.split(",")) {
    const match = SLOT_PATTERN.exec(part.trim());
    if (!match) throw new Error(`faixa de horário inválida: '${part.trim()}'. Use HH:MM-HH:MM.`);
    const start = match[1];
    const end = match[2];
    if (start === undefined || end === undefined) throw new Error(`faixa de horário inválida: '${part.trim()}'`);
    slots.push({ start, end });
  }
  return slots;
}

function formatSlots(slots: readonly Slot[]): string {
  if (slots.length === 0) return "—";
  return slots
    .map((slot) => {
      const pause = slot.breakMinutes === undefined ? "" : ` (pausa ${slot.breakMinutes})`;
      return `${slot.start}-${slot.end}${pause}`;
    })
    .join(", ");
}

function weekdayOf(date: string): Weekday {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1)).getUTCDay() as Weekday;
}

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
