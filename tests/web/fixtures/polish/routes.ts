/**
 * Shared polish fixtures for the linkedom scan (S-266) and the Chromium smoke
 * test (S-274): the path-to-fixture map and the marker text of every screen.
 */
import { readFileSync } from "node:fs";

export const CATALOG = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8")) as Record<
  string,
  unknown
>;
export const VIEWS = JSON.parse(readFileSync(new URL("./views.json", import.meta.url), "utf8")) as Record<
  string,
  Record<string, unknown>
>;
const STUDY_CURRENT = JSON.parse(readFileSync(new URL("./study-current.json", import.meta.url), "utf8")) as {
  bound: Record<string, unknown>;
  noBlock: Record<string, unknown>;
};
export const STUDY_CURRENT_BOUND = STUDY_CURRENT.bound;
export const STUDY_CURRENT_NO_BLOCK = STUDY_CURRENT.noBlock;

export const SOURCE_ID = "an-introduction-to-mechanics";
export const PROFILE_ID = "enade-ecomp-2026";
export const CONFIG_SECTIONS = [
  "modelo",
  "rotina",
  "lembretes",
  "backup",
  "dois-computadores",
  "orcamento",
  "perfis",
  "recursos",
  "sobre",
] as const;
export const TUTOR_MESSAGE = String(VIEWS.tutor?.message ?? "");
export const SCREEN_MARKERS: Record<string, string[]> = {
  "#/inicio": ["Início", "An Introduction to Mechanics"],
  "#/estudar": ["An Introduction to Mechanics"],
  "#/biblioteca": ["Biblioteca", "An Introduction to Mechanics"],
  "#/aprofundar": ["Aprofundar", "Reconhecer os vetores"],
  "#/concursos": ["Concursos", "ENADE 2026 — Engenharia de Computação"],
  "#/idiomas": ["Idiomas", "Tidal power"],
  "#/percursos": ["Percursos", "Cristalografia"],
  "#/revisoes": ["Revisões", "Difusão nos sólidos"],
  "#/progresso": ["Progresso", "An Introduction to Mechanics"],
  "#/caderno": ["Caderno", "Lei de Bragg"],
  "#/config": ["Configurações", "Modelo e chaves"],
  [`#/progresso/estudo/${SOURCE_ID}`]: ["An Introduction to Mechanics", "Vetores e cinemática"],
  [`#/concursos/${PROFILE_ID}`]: ["ENADE 2026 — Engenharia de Computação", "Concursos"],
  "#/config/modelo": ["Modelo e chaves"],
  "#/config/rotina": ["Rotina", "19:00", "20:00", "20:30", "21:30"],
  "#/config/lembretes": ["Lembretes"],
  "#/config/backup": ["Backup", "Antes de atualizar o banco"],
  "#/config/dois-computadores": ["Dois computadores"],
  "#/config/orcamento": ["Orçamento"],
  "#/config/perfis": ["Perfis"],
  "#/config/recursos": ["Recursos"],
  "#/config/sobre": ["Sobre"],
};

function view(name: string): unknown {
  const value = VIEWS[name];
  if (value === undefined) throw new Error(`missing polish fixture view '${name}'`);
  return value;
}

/** Pathname to JSON body for every read the polish screens use. */
export const POLISH_ROUTES: Record<string, unknown> = {
  "/api/config/models": CATALOG,
  "/api/config/features": { features: CATALOG.features ?? [] },
  "/api/widget": { widget: [], status: null },
  "/api/version": { stale: false },
  "/api/input": {},
  "/api/commands": { commands: [] },
  "/api/ui-pending": { dialogs: [] },
  "/api/session/new": {},
  "/api/view/concursos.visao": view("concursosVisao"),
  "/api/view/provas.perfis": view("provasPerfis"),
  "/api/view/concursos.index": view("concursosIndex"),
  "/api/view/config.rotina": view("configRotina"),
  "/api/view/config.backups": view("configBackups"),
  "/api/view/config.sync": view("configSync"),
  "/api/view/config.orcamento": view("configOrcamento"),
  "/api/view/config.perfis": view("configPerfis"),
  "/api/view/estudar.capitulos": view("estudarCapitulos"),
  "/api/view/material.history": view("materialHistory"),
  "/api/view/inicio": view("inicio"),
  "/api/view/materials": view("materials"),
  "/api/view/aprofundar": view("aprofundar"),
  "/api/view/idiomas": view("idiomas"),
  "/api/view/disciplines": view("disciplines"),
  "/api/view/reviews": view("reviews"),
  "/api/view/progress": view("progress"),
  "/api/view/caderno": view("caderno"),
  "/api/view/study.current": STUDY_CURRENT_BOUND,
};
