/**
 * S-36 — redaction for UAT logs and evidence.
 *
 * The deterministic runner never calls a paid provider, but the environment it
 * inherits may still hold keys and tokens. Everything written to
 * `uat-results/` goes through this function first.
 */

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD/i;
const MIN_SECRET_LENGTH = 8;

/**
 * Key shapes of the configured providers, redacted even when the value is not in
 * the env (an error body echoing it, a key pasted into a log): `sk-…` (Moonshot,
 * OpenAI-style), `oc_sk_…` (OpenCode Go / Zen) and any `Bearer …` header.
 */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\boc_sk[_-]?[A-Za-z0-9_-]+/g,
  /\bsk-[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
];

/**
 * Replaces the value of every env var whose name matches /KEY|TOKEN|SECRET|PASSWORD/i
 * (length ≥ 8) and any `oc_sk…`/`sk-…`/`Bearer …` pattern with "[REDACTED]".
 */
export function redact(text: string, env: NodeJS.ProcessEnv): string {
  let output = text;

  // Longest first: a short value that is a prefix of a longer secret must not
  // leave the longer one half-replaced.
  const secrets = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && typeof value === "string" && value.length >= MIN_SECRET_LENGTH)
    .map(([, value]) => value as string)
    .sort((left, right) => right.length - left.length);

  for (const secret of secrets) {
    if (!secret) continue;
    output = output.split(secret).join("[REDACTED]");
  }
  for (const pattern of TOKEN_PATTERNS) {
    output = output.replace(pattern, "[REDACTED]");
  }
  return output;
}
