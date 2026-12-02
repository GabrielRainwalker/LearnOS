/**
 * S-162 — a link is only a candidate if it opens.
 *
 * The Formula API result is encrypted, so the model's text cannot prove that a
 * URL exists (ADR-018 §2). Every URL goes through an HTTPS `HEAD` with a
 * five-second budget and falls back to a ranged `GET`; at most three redirects
 * are followed. A dead link is dropped and counted, never stored.
 */
import type { FoundSource } from "./source-finder.ts";

export type LinkStatus =
  | { url: string; ok: true; finalUrl: string }
  | {
      url: string;
      ok: false;
      reason: "not_https" | "timeout" | "status" | "too_many_redirects" | "network";
    };

export const LINK_TIMEOUT_MS = 5_000;
export const MAX_LINK_REDIRECTS = 3;

/**
 * Checks one URL. The learner's link is data: a failed check is a status, never
 * an exception.
 */
export async function checkLink(url: string, deps: { fetch: typeof fetch; timeoutMs?: number }): Promise<LinkStatus> {
  let current = url;
  const timeoutMs = deps.timeoutMs ?? LINK_TIMEOUT_MS;

  for (let redirects = 0; ; redirects++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return { url, ok: false, reason: "not_https" };
    }
    if (parsed.protocol !== "https:") return { url, ok: false, reason: "not_https" };

    let response = await request(deps.fetch, current, "HEAD", {}, timeoutMs);
    if (response.kind !== "response" || !opens(response.status)) {
      response = await request(deps.fetch, current, "GET", { Range: "bytes=0-0" }, timeoutMs);
    }

    if (response.kind === "timeout") return { url, ok: false, reason: "timeout" };
    if (response.kind === "network") return { url, ok: false, reason: "network" };

    if (isRedirect(response.status)) {
      if (response.location !== null) {
        if (redirects >= MAX_LINK_REDIRECTS) {
          return { url, ok: false, reason: "too_many_redirects" };
        }
        try {
          current = new URL(response.location, current).href;
        } catch {
          return { url, ok: false, reason: "network" };
        }
        continue;
      }
    }

    return opens(response.status) ? { url, ok: true, finalUrl: current } : { url, ok: false, reason: "status" };
  }
}

/**
 * Checks every candidate that carries a URL. Book suggestions without a URL
 * are kept as they are; dropped links keep the checker's reason.
 */
export async function filterLiveLinks(
  found: readonly FoundSource[],
  deps: { fetch: typeof fetch },
): Promise<{ live: FoundSource[]; dropped: LinkStatus[] }> {
  const checked = await Promise.all(
    found.map(async (source) => ({
      source,
      status: source.url === undefined ? null : await checkLink(source.url, deps),
    })),
  );

  const live: FoundSource[] = [];
  const dropped: LinkStatus[] = [];
  for (const entry of checked) {
    if (entry.status === null || entry.status.ok) live.push(entry.source);
    else dropped.push(entry.status);
  }
  return { live, dropped };
}

function opens(status: number): boolean {
  return status >= 200 && status < 400;
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

type RequestResult =
  | { kind: "response"; status: number; location: string | null }
  | { kind: "timeout" }
  | { kind: "network" };

async function request(
  fetchImpl: typeof fetch,
  url: string,
  method: "HEAD" | "GET",
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<RequestResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      fetchImpl(url, { method, headers, redirect: "manual", signal: controller.signal }),
      timeout,
    ]);
    if (response === "timeout") return { kind: "timeout" };
    return {
      kind: "response",
      status: response.status,
      location: response.headers.get("location"),
    };
  } catch {
    return timedOut ? { kind: "timeout" } : { kind: "network" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
