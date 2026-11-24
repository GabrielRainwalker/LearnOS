/**
 * S-96 — `npm run calendar:connect`: the one OAuth consent Gabriel runs at the
 * keyboard, before any automatic sync exists.
 *
 * It uses Google's installed-app flow: a loopback redirect on
 * `127.0.0.1:<random port>`, PKCE (S256) and the system browser. The scope is
 * `calendar.app.created`, the narrowest one that lets the app create and edit
 * only the calendars it created itself. The client JSON is read from
 * `<perfil>/google-oauth-client.json`; no prompt ever asks for it and no code
 * prints it. The token lands in `<perfil>/google-oauth-token.json` with mode
 * 600 where the OS supports it.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveDataDir } from "../../src/state/data-dir.ts";
import { activeProfile, ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import {
  CALENDAR_APP_CREATED_SCOPE,
  exchangeAuthorizationCode,
  type FetchLike,
  googleAuthorizeUrl,
  readOAuthClientFile,
  redactSecrets,
  writeOAuthTokenFile,
} from "./google.ts";

const CALLBACK_PATH = "/oauth2callback";
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export interface ConnectOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
  stdout?: (line: string) => void;
  /** Opens the consent page; returns false when no browser could be started. */
  openBrowser?: (url: string) => boolean;
  loginTimeoutMs?: number;
}

export async function connectCalendar(options: ConnectOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const stdout = options.stdout ?? ((line: string) => console.log(line));
  const openBrowser = options.openBrowser ?? openInBrowser;
  const timeoutMs = options.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;

  const secrets: (string | undefined)[] = [];
  let server: Server | null = null;

  try {
    const dataDir = resolveDataDir(env);
    const paths = profilePaths(dataDir, activeProfile(dataDir));
    ensureProfile(paths);

    const clientPath = join(paths.dir, "google-oauth-client.json");
    if (!existsSync(clientPath)) {
      throw new Error(
        `missing OAuth client JSON: in Google Cloud create an OAuth client of type "Desktop app" and save it as ${clientPath}`,
      );
    }
    const client = readOAuthClientFile(clientPath);
    secrets.push(client.clientSecret);

    const codeVerifier = randomBytes(64).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");

    server = createServer();
    const port = await listenOnLoopback(server);
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;

    const authorize = new URL(googleAuthorizeUrl(env));
    authorize.searchParams.set("client_id", client.clientId);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("scope", CALENDAR_APP_CREATED_SCOPE);
    authorize.searchParams.set("code_challenge", codeChallenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("access_type", "offline");
    authorize.searchParams.set("prompt", "consent");

    const consent = authorize.toString();
    if (openBrowser(consent)) {
      stdout("Abrindo o navegador para o consentimento do Google…");
    } else {
      stdout(`Abra esta URL no navegador:\n${consent}`);
    }

    const code = await waitForCode(server, state, port, timeoutMs);
    secrets.push(code);
    const token = await exchangeAuthorizationCode(client, code, redirectUri, codeVerifier, { env, fetchImpl });
    secrets.push(token.access_token, token.refresh_token);

    const tokenPath = join(paths.dir, "google-oauth-token.json");
    writeOAuthTokenFile(tokenPath, token);
    stdout(`Token salvo em ${tokenPath} (modo 600).`);
  } catch (error) {
    throw new Error(redactSecrets(messageOf(error), secrets));
  } finally {
    if (server !== null) server.close();
  }
}

function listenOnLoopback(server: Server): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("could not open a loopback port for the OAuth callback"));
        return;
      }
      resolvePort(address.port);
    });
  });
}

function waitForCode(server: Server, expectedState: string, port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolveCode, reject) => {
    const timer = setTimeout(() => {
      finish(new Error("OAuth consent timed out; run `npm run calendar:connect` again"));
    }, timeoutMs);
    timer.unref();

    function finish(error: Error | null, code?: string): void {
      clearTimeout(timer);
      server.close();
      if (error !== null) {
        reject(error);
        return;
      }
      resolveCode(code ?? "");
    }

    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname !== CALLBACK_PATH) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("not found");
        return;
      }

      if (url.searchParams.get("state") !== expectedState) {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        response.end("state inválido");
        finish(new Error("OAuth callback state does not match; nothing was saved"));
        return;
      }

      const denied = url.searchParams.get("error");
      if (denied !== null) {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        response.end("consentimento recusado");
        finish(new Error(`OAuth consent was refused: ${denied}`));
        return;
      }

      const code = url.searchParams.get("code");
      if (code === null || code.length === 0) {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        response.end("código ausente");
        finish(new Error("OAuth callback has no authorization code"));
        return;
      }

      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end('<!doctype html><meta charset="utf-8"><p>Learning_OS conectado. Pode fechar esta aba.</p>');
      finish(null, code);
    });
  });
}

/** Uses the platform opener; a failure only means the URL is printed instead. */
function openInBrowser(url: string): boolean {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ENTRY = process.argv[1] === undefined ? null : resolve(process.argv[1]);

if (ENTRY === fileURLToPath(import.meta.url)) {
  try {
    await connectCalendar();
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
