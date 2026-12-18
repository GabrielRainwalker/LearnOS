/**
 * S-220 — banners and toasts: the S-217 version notice and the transient toast
 * rules (S-187). Moved from `app.js` with no behaviour change.
 */

const SESSION_TOKEN =
  typeof window === "undefined" || typeof window.location?.href !== "string"
    ? ""
    : (new URL(window.location.href).searchParams.get("t") ?? "");
const MODULE_SUFFIX = SESSION_TOKEN.length > 0 ? `?t=${encodeURIComponent(SESSION_TOKEN)}` : "";

const ui = await import(`../ui.js${MODULE_SUFFIX}`);
const estudar = await import(`../areas/estudar.js${MODULE_SUFFIX}`);

/**
 * S-217 — what the top banner says for a `/api/version` answer.
 *
 * Pure so a test can read it without a browser. `null` means the page loaded the
 * code that is on disk. Only the launcher can restart the server (it watches
 * exit code 75), so without it the text asks for `npm run web` and no button is
 * offered. During a study attempt or a simulation the button asks first.
 */
export function versionBannerNotice(version) {
  if (version === null || typeof version !== "object" || version.stale !== true) return null;
  const launched = version.launcher === true;
  if (!launched) {
    return {
      text: "há uma versão nova do Learning_OS (git pull feito). feche e rode npm run web de novo",
      action: null,
      confirm: null,
    };
  }
  return {
    text: "há uma versão nova do Learning_OS (git pull feito).",
    action: "Reiniciar agora",
    confirm: version.busy === true ? "a sessão é retomada de onde parou" : null,
  };
}

/**
 * S-187 — an error toast is transient: it closes after eight seconds or with
 * "×", and it never becomes a pinned line of the context column.
 */
export const TOAST_TTL_MS = 8000;

/** Drops the toasts older than `TOAST_TTL_MS`; pure, so the page and tests agree. */
export function expireToasts(state, now = Date.now()) {
  if (state === null || typeof state !== "object" || !Array.isArray(state.toasts)) return state;
  const kept = state.toasts.filter(
    (toast) => typeof toast?.createdAt !== "number" || now - toast.createdAt < TOAST_TTL_MS,
  );
  return kept.length === state.toasts.length ? state : { ...state, toasts: kept };
}

/**
 * S-217 — the top banner for "the code on disk is newer than the code this
 * process loaded". It never reloads on its own: with the launcher the button
 * asks `/api/restart` (exit 75, the launcher starts it again); without the
 * launcher the text asks for `npm run web` and no button exists.
 */
export function mountVersionBanner(runtime) {
  const { document, window, token } = runtime;
  let versionBanner = document.getElementById("version-banner");
  if (versionBanner === null) {
    versionBanner = document.createElement("section");
    versionBanner.id = "version-banner";
    // The page body is the three-column grid; the banner rides above the main
    // column so it never adds a fourth grid item.
    versionBanner.className = "notice notice--warning version-banner";
    versionBanner.setAttribute("role", "status");
    (document.getElementById("main-column") ?? document.body).prepend(versionBanner);
  }
  // S-222 — hidden unless it actually has text to show.
  versionBanner.hidden = true;
  if (versionBanner.replaceChildren !== undefined && versionBanner.children?.length === 0) {
    versionBanner.hidden = true;
  }

  const showVersionNotice = (version) => {
    const notice = versionBannerNotice(version);
    versionBanner.replaceChildren();
    const noticeText = notice !== null && typeof notice.text === "string" ? notice.text.trim() : "";
    versionBanner.hidden = notice === null || noticeText.length === 0;
    if (versionBanner.hidden) return;
    const text = document.createElement("span");
    text.className = "notice__text";
    text.textContent = noticeText;
    versionBanner.append(text);
    if (notice.action === null) return;
    const restart = ui.button(document, {
      label: notice.action,
      kind: "primary",
      className: "version-restart",
      onClick: async () => {
        if (notice.confirm !== null && !window.confirm(notice.confirm)) return;
        restart.disabled = true;
        try {
          await fetch("/api/restart", { method: "POST", headers: { "X-Learning-OS-Token": token } });
        } catch {
          restart.disabled = false;
        }
      },
    });
    versionBanner.append(restart);
  };

  const checkVersion = async () => {
    try {
      const response = await fetch("/api/version", { headers: { "X-Learning-OS-Token": token } });
      if (!response.ok) return;
      showVersionNotice(await response.json());
    } catch {
      // A missed check is not a version change; the next tick tries again.
    }
  };

  runtime.versionBanner = versionBanner;
  runtime.checkVersion = checkVersion;
  return { versionBanner, showVersionNotice, checkVersion };
}

/**
 * S-187 — a toast is transient: one timer closes whatever reaches eight
 * seconds. A successful close cancels the timer, so nothing stays pinned.
 */
export function mountToasts(runtime) {
  const { document, toasts } = runtime;
  let toastTimer = null;
  const renderToasts = () => {
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = null;
    runtime.state = expireToasts(runtime.state);
    toasts.replaceChildren();
    let nextExpiry = null;
    for (const toast of runtime.state.toasts) {
      const item = document.createElement("div");
      item.className = `toast ${toast.type}`;
      const text = document.createElement("span");
      text.textContent = toast.message;
      const close = ui.button(document, {
        label: "×",
        kind: "quiet",
        className: "toast-close",
        onClick: () => {
          runtime.state = estudar.dismissToast(runtime.state, toast.id);
          renderToasts();
        },
      });
      close.setAttribute("aria-label", "fechar");
      item.append(text, close);
      toasts.append(item);
      if (typeof toast.createdAt === "number") {
        const expiry = toast.createdAt + TOAST_TTL_MS;
        if (nextExpiry === null || expiry < nextExpiry) nextExpiry = expiry;
      }
    }
    if (nextExpiry !== null) {
      toastTimer = setTimeout(
        () => {
          toastTimer = null;
          runtime.state = expireToasts(runtime.state);
          renderToasts();
        },
        Math.max(0, nextExpiry - Date.now()),
      );
      if (toastTimer !== null && typeof toastTimer === "object" && typeof toastTimer.unref === "function") {
        toastTimer.unref();
      }
    }
  };
  runtime.renderToasts = renderToasts;
  return renderToasts;
}
