/**
 * S-167 — browser reminders with no resident process.
 *
 * The module only displays: it never calls the model and never writes learner
 * state. A notification is raised only while the tab is open, only after the
 * learner allowed it, once per routine slot and never during a simulation.
 *
 * `config.js` imports this file at startup (the shell imports every area), so a
 * learner who enabled reminders keeps the schedule while the site is open.
 */

/** localStorage flag set by "Ativar lembretes no navegador". */
export const REMINDER_STORAGE_FLAG = "learning-os.reminders.browser";

export const SLOT_NOTICE_TITLE = "Hora de estudar";
export const REVIEW_NOTICE_TITLE = "Revisões esperando";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^(\d{2}):(\d{2})$/;

/** The `Notification.permission` value, or "unsupported" without the API. */
export function permissionState(view = globalThis) {
  const NotificationRef = view?.Notification;
  if (NotificationRef === undefined || NotificationRef === null) return "unsupported";
  const permission = NotificationRef.permission;
  return permission === "granted" || permission === "denied" || permission === "default" ? permission : "default";
}

/** Asks the browser once; a denied permission stays denied. */
export async function requestReminderPermission(view = globalThis) {
  const NotificationRef = view?.Notification;
  if (NotificationRef === undefined || NotificationRef === null) return "unsupported";
  if (NotificationRef.permission === "granted") return "granted";
  if (typeof NotificationRef.requestPermission !== "function") return permissionState(view);
  try {
    const answer = await NotificationRef.requestPermission();
    return typeof answer === "string" ? answer : permissionState(view);
  } catch {
    return "denied";
  }
}

export function browserRemindersEnabled(view = globalThis) {
  try {
    return view?.localStorage?.getItem(REMINDER_STORAGE_FLAG) === "on";
  } catch {
    return false;
  }
}

export function setBrowserRemindersEnabled(view = globalThis, enabled = true) {
  try {
    const storage = view?.localStorage;
    if (enabled) storage?.setItem(REMINDER_STORAGE_FLAG, "on");
    else storage?.removeItem(REMINDER_STORAGE_FLAG);
  } catch {
    // A browser that refuses storage simply keeps the default: off.
  }
  return browserRemindersEnabled(view);
}

/**
 * The notices for one day: one per routine slot and one when reviews are
 * already due. The bodies never contain a retrieval question.
 */
export function buildReminders({ date, timeZone, slots = [], dueCount = 0, now = Date.now() }) {
  const notices = [];
  const zone = typeof timeZone === "string" && timeZone.length > 0 ? timeZone : "UTC";

  (Array.isArray(slots) ? slots : []).forEach((slot, index) => {
    if (slot === null || typeof slot !== "object") return;
    const at = clockInstant(date, slot.start, zone);
    if (at === null || at <= now) return;
    const end = typeof slot.end === "string" ? slot.end : "";
    notices.push({
      key: `slot:${date}:${index}`,
      kind: "slot",
      at,
      title: SLOT_NOTICE_TITLE,
      body: end.length > 0 ? `Rotina ${slot.start}–${end}` : `Rotina ${slot.start}`,
    });
  });

  const reviews = Math.max(0, Math.trunc(Number(dueCount) || 0));
  if (reviews > 0) {
    notices.push({
      key: `reviews:${date}`,
      kind: "review",
      at: now,
      title: REVIEW_NOTICE_TITLE,
      body: reviews === 1 ? "1 revisão para hoje." : `${reviews} revisões para hoje.`,
    });
  }

  return notices.sort((left, right) => left.at - right.at || left.key.localeCompare(right.key));
}

function clockInstant(date, clock, timeZone) {
  const day = DATE_PATTERN.exec(String(date ?? ""));
  const time = CLOCK_PATTERN.exec(String(clock ?? ""));
  if (day === null || time === null) return null;
  const year = Number(day[1]);
  const month = Number(day[2]);
  const dayOfMonth = Number(day[3]);
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31 || hour > 23 || minute > 59) return null;

  const wallAsUtc = Date.UTC(year, month - 1, dayOfMonth, hour, minute);
  const firstOffset = zoneOffsetMs(wallAsUtc, timeZone);
  return wallAsUtc - zoneOffsetMs(wallAsUtc - firstOffset, timeZone);
}

function zoneOffsetMs(instantMs, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = new Map(formatter.formatToParts(new Date(instantMs)).map((part) => [part.type, part.value]));
  const wallAsUtc = Date.UTC(
    Number(parts.get("year")),
    Number(parts.get("month")) - 1,
    Number(parts.get("day")),
    Number(parts.get("hour")) % 24,
    Number(parts.get("minute")),
    Number(parts.get("second")),
  );
  return wallAsUtc - instantMs;
}

function defaultNotify(notice, view) {
  const NotificationRef = view?.Notification;
  if (NotificationRef === undefined || NotificationRef === null || NotificationRef.permission !== "granted") {
    return false;
  }
  new NotificationRef(notice.title, { body: notice.body, tag: notice.key });
  return true;
}

/**
 * Schedules the notices while the tab is open. Returns a controller with
 * `start`, `stop` and `fire`; without permission nothing is scheduled at all.
 */
export function createReminderScheduler(options = {}) {
  const {
    permission = "default",
    notices = [],
    isSimulation = () => false,
    now = () => Date.now(),
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (id) => clearTimeout(id),
    view = globalThis,
  } = options;
  const notify = typeof options.notify === "function" ? options.notify : (notice) => defaultNotify(notice, view);
  const delivered = new Set();
  const timers = new Map();
  let nextTimer = 1;

  const allowed = permission === "granted";

  const fire = (notice) => {
    if (!allowed || notice === null || typeof notice !== "object") return false;
    const key = String(notice.key ?? "");
    if (key.length === 0 || delivered.has(key)) return false;
    if (isSimulation() === true) return false;
    delivered.add(key);
    notify(notice);
    return true;
  };

  const start = () => {
    if (!allowed) return 0;
    let scheduled = 0;
    for (const notice of Array.isArray(notices) ? notices : []) {
      if (notice === null || typeof notice !== "object" || delivered.has(String(notice.key ?? ""))) continue;
      const at = Number(notice.at);
      if (!Number.isFinite(at)) continue;
      const delay = at - now();
      if (delay <= 0) {
        // A past slot is gone; an already-due review is raised now.
        if (notice.kind === "review") fire(notice);
        continue;
      }
      const id = nextTimer;
      nextTimer += 1;
      timers.set(
        id,
        setTimer(() => {
          timers.delete(id);
          fire(notice);
        }, delay),
      );
      scheduled += 1;
    }
    return scheduled;
  };

  const stop = () => {
    for (const id of timers.values()) clearTimer(id);
    timers.clear();
  };

  return {
    start,
    stop,
    fire,
    delivered,
    pending: () => timers.size,
  };
}

let activeScheduler = null;
let refreshTimer = null;
const deliveredKeys = new Set();

/** How often an open tab re-reads the due reviews. */
const REFRESH_MS = 5 * 60 * 1000;

/**
 * Starts from an `inicio` view payload. Called at boot when the learner enabled
 * reminders; display only. A new call replaces the previous schedule.
 */
export function startFromInicioView(payload, view = globalThis, options = {}) {
  if (activeScheduler !== null) activeScheduler.stop();
  const routine = payload !== null && typeof payload === "object" ? payload.routine : null;
  const slots = routine !== null && typeof routine === "object" && Array.isArray(routine.slots) ? routine.slots : [];
  const timeZone =
    routine !== null && typeof routine === "object" && typeof routine.timeZone === "string"
      ? routine.timeZone
      : resolvedTimeZone(view);
  const plan = payload !== null && typeof payload === "object" && Array.isArray(payload.plan) ? payload.plan : [];
  const dueCount = plan.filter(
    (block) => block !== null && typeof block === "object" && block.kind === "review",
  ).length;
  const date = payload !== null && typeof payload === "object" ? payload.date : null;

  const notices = buildReminders({
    date,
    timeZone,
    slots,
    dueCount,
    now: typeof options.now === "number" ? options.now : Date.now(),
  }).filter((notice) => !deliveredKeys.has(notice.key));
  const scheduler = createReminderScheduler({
    permission: options.permission ?? permissionState(view),
    notices,
    isSimulation: options.isSimulation ?? (() => simulationActive(view)),
    view,
    ...(typeof options.notify === "function" ? { notify: options.notify } : {}),
  });
  scheduler.start();
  for (const key of scheduler.delivered) deliveredKeys.add(key);
  activeScheduler = scheduler;
  return scheduler;
}

function resolvedTimeZone(view) {
  try {
    return view?.Intl?.DateTimeFormat?.().resolvedOptions?.().timeZone ?? "UTC";
  } catch {
    return "UTC";
  }
}

/** The shell marks the conversation `.exam-active` while a simulation runs. */
function simulationActive(view) {
  try {
    const documentRef = view?.document;
    if (documentRef === null || documentRef === undefined) return false;
    if (documentRef.body?.classList?.contains?.("exam-active") === true) return true;
    return typeof documentRef.querySelector === "function" && documentRef.querySelector(".exam-active") !== null;
  } catch {
    return false;
  }
}

function tokenOf(href) {
  try {
    return new URL(href).searchParams.get("t") ?? "";
  } catch {
    return "";
  }
}

async function fetchInicio(view) {
  const token = tokenOf(view?.location?.href ?? "");
  if (token.length === 0 || typeof view?.fetch !== "function") return null;
  try {
    const response = await view.fetch("/api/view/inicio", {
      headers: { "X-Learning-OS-Token": token },
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function refreshBrowserReminders(view, options) {
  if (!browserRemindersEnabled(view) || permissionState(view) !== "granted") {
    stopBrowserReminders();
    return null;
  }
  const payload = await fetchInicio(view);
  if (payload === null) return null;
  return startFromInicioView(payload, view, options);
}

function ensureRefreshTimer(view, options) {
  if (refreshTimer !== null || typeof view?.setInterval !== "function") return;
  refreshTimer = view.setInterval(() => {
    void refreshBrowserReminders(view, options);
  }, REFRESH_MS);
}

/** Boot hook: reads the saved flag, the `inicio` view and starts the timers. */
export async function startBrowserReminders(view = globalThis, options = {}) {
  if (!browserRemindersEnabled(view)) return null;
  if (permissionState(view) !== "granted") return null;
  const payload = await fetchInicio(view);
  if (payload === null) return null;
  const scheduler = startFromInicioView(payload, view, options);
  ensureRefreshTimer(view, options);
  return scheduler;
}

export function stopBrowserReminders() {
  if (activeScheduler !== null) activeScheduler.stop();
  activeScheduler = null;
  deliveredKeys.clear();
  if (refreshTimer !== null) {
    try {
      globalThis.clearInterval(refreshTimer);
    } catch {
      // A test or an old browser without clearInterval still stops scheduling.
    }
    refreshTimer = null;
  }
}

if (typeof window !== "undefined") {
  void startBrowserReminders(window);
}
