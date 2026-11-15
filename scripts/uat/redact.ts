/**
 * S-36 — redaction for UAT logs and evidence.
 *
 * The deterministic runner never calls a paid provider, but the environment it
 * inherits may still hold keys and tokens. Everything written to
 * `uat-results/` goes through this function first.
 */

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD/i;
const MIN_SECRET_LENGTH = 8;

/** `sk-…` and `Bearer …` are the two shapes the tutor providers use. */
const TOKEN_PATTERNS: readonly RegExp[] = [/sk-[A-Za-z0-9_-]+/g, /Bearer\s+[A-Za-z0-9._~+/=-]+/gi];

/**
 * Replaces the value of every env var whose name matches /KEY|TOKEN|SECRET|PASSWORD/i
 * (length ≥ 8) and any `sk-…`/`Bearer …` pattern with "[REDACTED]".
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
