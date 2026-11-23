/**
 * S-96 — the smallest Google Calendar REST client the mirror needs.
 *
 * No SDK, no runtime dependency: `fetch` plus the OAuth installed-app flow.
 * The calendar API base is `LEARNING_OS_GOOGLE_API_BASE` when set; the tests
 * point it at a local `node:http` server and production never sets it. The
 * OAuth endpoint follows the same override so the fake server owns the whole
 * conversation.
 *
 * Secrets (client secret, authorization code, access and refresh tokens) are
 * data that never reaches a log line or an error message. Errors carry the
 * method, the path and Google's own error code, nothing else.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";

/** The part of `fetch` this module uses; tests pass the same global. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const CALENDAR_APP_CREATED_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";

const DEFAULT_API_BASE = "https://www.googleapis.com";
const DEFAULT_OAUTH_BASE = "https://oauth2.googleapis.com";
const DEFAULT_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/** The `installed` block of a "Desktop app" OAuth client. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** The token file Google answered; `expires_at` is added by us. */
export interface OAuthToken {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  expires_in?: number;
  expires_at?: string;
}

export interface GoogleCalendar {
  id: string;
  summary?: string;
  timeZone?: string;
}

export interface GoogleEventDateTime {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

export interface GoogleEvent {
  id?: string;
  summary?: string;
  description?: string;
  start?: GoogleEventDateTime;
  end?: GoogleEventDateTime;
  extendedProperties?: { private?: Record<string, string> };
}

export interface GoogleEventInput {
  summary: string;
  description: string;
  start: { dateTime: string };
  end: { dateTime: string };
  extendedProperties: { private: Record<string, string> };
}

/** One HTTP failure from Google; `status` is the only part callers branch on. */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export function googleApiBase(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return trimTrailingSlash(env["LEARNING_OS_GOOGLE_API_BASE"]?.trim() || DEFAULT_API_BASE);
}

/** OAuth follows the API override when the fake server owns every route. */
export function googleOAuthBase(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env["LEARNING_OS_GOOGLE_OAUTH_BASE"]?.trim();
  if (configured) return trimTrailingSlash(configured);
  return trimTrailingSlash(env["LEARNING_OS_GOOGLE_API_BASE"]?.trim() || DEFAULT_OAUTH_BASE);
}

export function googleAuthorizeUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env["LEARNING_OS_GOOGLE_AUTHORIZE_URL"]?.trim() || DEFAULT_AUTHORIZE_URL;
}

export interface OAuthOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
  now?: Date;
}

/** Reads a Google OAuth client JSON without ever echoing its content. The hidden content is the secret. */
export function readOAuthClientFile(path: string): OAuthClient {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new Error(`could not read the OAuth client JSON at ${path}`);
  }
  return parseOAuthClient(raw, path);
}

export function parseOAuthClient(raw: unknown, source = "OAuth client JSON"): OAuthClient {
  if (!isRecord(raw)) throw new Error(`${source} is not a JSON object`);
  const installed = isRecord(raw["installed"]) ? raw["installed"] : raw;
  const clientId = installed["client_id"];
  const clientSecret = installed["client_secret"];
  if (typeof clientId !== "string" || clientId.length === 0) {
    throw new Error(`${source} has no client_id`);
  }
  if (typeof clientSecret !== "string" || clientSecret.length === 0) {
    throw new Error(`${source} has no client_secret`);
  }
  return { clientId, clientSecret };
}

export function readOAuthTokenFile(path: string): OAuthToken {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new Error(`could not read the OAuth token at ${path}`);
  }
  return parseOAuthToken(raw);
}

/** Writes the token with mode 600 where the OS supports it. */
export function writeOAuthTokenFile(path: string, token: OAuthToken): void {
  writeFileSync(path, `${JSON.stringify(token, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows and some filesystems have no POSIX mode; the token is still not in Git.
  }
}

export function parseOAuthToken(raw: unknown): OAuthToken {
  if (!isRecord(raw)) throw new Error("OAuth token is not a JSON object");
  const accessToken = raw["access_token"];
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new Error("OAuth token has no access_token");
  }
  const token: OAuthToken = { access_token: accessToken };
  if (typeof raw["refresh_token"] === "string") token.refresh_token = raw["refresh_token"];
  if (typeof raw["token_type"] === "string") token.token_type = raw["token_type"];
  if (typeof raw["scope"] === "string") token.scope = raw["scope"];
  if (typeof raw["expires_at"] === "string") token.expires_at = raw["expires_at"];
  if (typeof raw["expires_in"] === "number") token.expires_in = raw["expires_in"];
  return token;
}

/**
 * Exchanges the loopback authorization code for a token. The request carries
 * the client secret and the PKCE verifier; neither appears in an error.
 */
export async function exchangeAuthorizationCode(
  client: OAuthClient,
  code: string,
  redirectUri: string,
  codeVerifier: string,
  options: OAuthOptions = {},
): Promise<OAuthToken> {
  const form = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    code,
    code_verifier: codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  return postToken(form, options);
}

/** Refreshes the access token; a token without `refresh_token` asks for a new connect. */
export async function refreshOAuthToken(
  client: OAuthClient,
  token: OAuthToken,
  options: OAuthOptions = {},
): Promise<OAuthToken> {
  if (token.refresh_token === undefined || token.refresh_token.length === 0) {
    throw new Error("the stored token has no refresh_token; run `npm run calendar:connect` again");
  }
  const form = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    refresh_token: token.refresh_token,
    grant_type: "refresh_token",
  });
  const fresh = await postToken(form, options);
  // Google returns a refresh_token only on the first exchange; keep the stored one.
  if (fresh.refresh_token === undefined) fresh.refresh_token = token.refresh_token;
  if (fresh.scope === undefined && token.scope !== undefined) fresh.scope = token.scope;
  return fresh;
}

async function postToken(form: URLSearchParams, options: OAuthOptions): Promise<OAuthToken> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${googleOAuthBase(env)}/token`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OAuth token endpoint answered HTTP ${response.status}${errorDetail(text)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error("OAuth token endpoint returned invalid JSON");
  }
  const fresh = parseOAuthToken(raw);
  if (typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>)["expires_in"] === "number") {
    const seconds = (raw as Record<string, unknown>)["expires_in"] as number;
    const now = options.now ?? new Date();
    fresh.expires_at = new Date(now.getTime() + seconds * 1000).toISOString();
  }
  return fresh;
}

export interface GoogleApiOptions {
  accessToken: string;
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
}

/**
 * A calendar-scoped client. Reads retry once (a lost connection or a 5xx);
 * writes never retry, so a failed create/update/delete cannot run twice.
 */
export class GoogleApi {
  private readonly accessToken: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: GoogleApiOptions) {
    const env = options.env ?? process.env;
    this.accessToken = options.accessToken;
    this.baseUrl = googleApiBase(env);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** The calendar, or null when the stored id no longer exists. */
  async getCalendar(calendarId: string): Promise<GoogleCalendar | null> {
    try {
      return await this.request<GoogleCalendar>("GET", `/calendar/v3/calendars/${encodeURIComponent(calendarId)}`, {
        retry: true,
      });
    } catch (error) {
      if (error instanceof GoogleApiError && error.status === 404) return null;
      throw error;
    }
  }

  async createCalendar(summary: string, timeZone: string): Promise<GoogleCalendar> {
    const calendar = await this.request<GoogleCalendar>("POST", "/calendar/v3/calendars", {
      body: { summary, timeZone },
    });
    if (calendar === null || typeof calendar.id !== "string" || calendar.id.length === 0) {
      throw new Error("Google created a calendar without an id");
    }
    return calendar;
  }

  /** Every event carrying `privateExtendedProperty=learningOs=1`, all pages. */
  async listEvents(calendarId: string): Promise<GoogleEvent[]> {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({
        privateExtendedProperty: "learningOs=1",
        maxResults: "2500",
        showDeleted: "false",
      });
      if (pageToken !== undefined) query.set("pageToken", pageToken);
      const page = await this.request<{ items?: GoogleEvent[]; nextPageToken?: string }>(
        "GET",
        `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${query.toString()}`,
        { retry: true },
      );
      for (const event of page?.items ?? []) events.push(event);
      pageToken = page?.nextPageToken;
    } while (pageToken !== undefined && pageToken.length > 0);
    return events;
  }

  async insertEvent(calendarId: string, event: GoogleEventInput): Promise<GoogleEvent> {
    const created = await this.request<GoogleEvent>(
      "POST",
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      { body: event },
    );
    if (created === null) throw new Error("Google created an event without a response body");
    return created;
  }

  async patchEvent(calendarId: string, eventId: string, event: GoogleEventInput): Promise<GoogleEvent> {
    const updated = await this.request<GoogleEvent>(
      "PATCH",
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { body: event },
    );
    if (updated === null) throw new Error("Google patched an event without a response body");
    return updated;
  }

  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    await this.request<never>(
      "DELETE",
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    );
  }

  private async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; retry?: boolean } = {},
  ): Promise<T | null> {
    const attempts = options.retry === true ? 2 : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.send<T>(method, path, options.body);
      } catch (error) {
        if (attempt >= attempts || !retryable(error)) throw error;
      }
    }
    // Unreachable: the loop either returns or throws on the last attempt.
    throw new Error(`${method} ${path} failed`);
  }

  private async send<T>(method: string, path: string, body: unknown): Promise<T | null> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${this.accessToken}`,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (error) {
      throw new Error(`${method} ${path} failed: ${messageOf(error)}`);
    }

    const text = await response.text();
    if (!response.ok) {
      throw new GoogleApiError(
        response.status,
        `${method} ${path} failed with HTTP ${response.status}${errorDetail(text)}`,
      );
    }
    if (text.trim().length === 0) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`${method} ${path} returned invalid JSON`);
    }
  }
}

/** Removes known secrets from any text about to be printed or thrown. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let safe = text;
  for (const secret of secrets) {
    if (secret === undefined || secret.length < 4) continue;
    safe = safe.split(secret).join("[redacted]");
  }
  return safe;
}

function retryable(error: unknown): boolean {
  if (error instanceof GoogleApiError) return error.status === 429 || error.status >= 500;
  // A network failure has no status; reads may retry it once.
  return true;
}

/** `: invalid_grant` from Google's JSON, never a free-form body. */
function errorDetail(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) return "";
    const description = parsed["error_description"];
    if (typeof description === "string" && description.length > 0) return `: ${description}`;
    const code = parsed["error"];
    if (typeof code === "string" && code.length > 0) return `: ${code}`;
    if (isRecord(code)) {
      const message = code["message"];
      if (typeof message === "string" && message.length > 0) return `: ${message}`;
    }
  } catch {
    // A non-JSON body contributes no detail.
  }
  return "";
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
