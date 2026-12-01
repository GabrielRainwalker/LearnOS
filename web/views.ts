/**
 * S-142 — the view builders moved to `web/views/index.ts` so that every screen
 * spec edits a file of its own (`web/views/inicio.ts`, `web/views/estudos.ts`,
 * …) instead of this one. This module stays as the public entry point: every
 * existing import (`loadView`, the view types, `readSimulation`, …) keeps
 * working unchanged.
 */
export * from "./views/index.ts";
