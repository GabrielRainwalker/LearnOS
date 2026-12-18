import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { COMMAND_MAP as aprofundarMap } from "../../web/command-map/aprofundar.ts";
import { COMMAND_MAP as bibliotecaMap } from "../../web/command-map/biblioteca.ts";
import { COMMAND_MAP as cadernoMap } from "../../web/command-map/caderno.ts";
import { COMMAND_MAP as concursosMap } from "../../web/command-map/concursos.ts";
import { COMMAND_MAP as configMap } from "../../web/command-map/config.ts";
import { COMMAND_MAP as estudarMap } from "../../web/command-map/estudar.ts";
import { COMMAND_MAP as idiomasMap } from "../../web/command-map/idiomas.ts";
import { COMMAND_MAP as inicioMap } from "../../web/command-map/inicio.ts";
import { COMMAND_MAP as percursosMap } from "../../web/command-map/percursos.ts";
import { COMMAND_MAP as progressoMap } from "../../web/command-map/progresso.ts";
import { COMMAND_MAP as revisoesMap } from "../../web/command-map/revisoes.ts";
import { COMMAND_MAP, commandKey } from "../../web/command-map.ts";
import { routes as assetRoutes } from "../../web/routes/assets.ts";
import { routes as configRoutes } from "../../web/routes/config.ts";
import { routes as lifecycleRoutes } from "../../web/routes/lifecycle.ts";
import { routes as sessionRoutes } from "../../web/routes/session.ts";
import { routes as uploadRoutes } from "../../web/routes/uploads.ts";
import { routes as viewsRoutes } from "../../web/routes/views.ts";
import { WEB_ROUTES } from "../../web/server.ts";
import { views as aprofundarViews } from "../../web/views/aprofundar.ts";
import { views as bibliotecaViews } from "../../web/views/biblioteca.ts";
import { views as cadernoViews } from "../../web/views/caderno.ts";
import { views as concursosViews } from "../../web/views/concursos.ts";
import { views as configViews } from "../../web/views/config.ts";
import { views as estudarViews } from "../../web/views/estudar.ts";
import { views as idiomasViews } from "../../web/views/idiomas.ts";
import { isViewArea } from "../../web/views/index.ts";
import { views as inicioViews } from "../../web/views/inicio.ts";
import { views as materialHistoryViews } from "../../web/views/material-history.ts";
import { views as percursosViews } from "../../web/views/percursos.ts";
import { views as progressoViews } from "../../web/views/progresso.ts";
import { VIEWS } from "../../web/views/registry.ts";
import { views as revisoesViews } from "../../web/views/revisoes.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

describe("S-221 — server modules", () => {
  it("server.ts is under 700 lines and every route lives in a route table", () => {
    const source = readFileSync(join(ROOT, "web", "server.ts"), "utf8");
    const lineCount = source.split("\n").length;
    assert.ok(lineCount < 700, `server.ts has ${lineCount} lines, expected under 700`);
    assert.doesNotMatch(source, /url\.pathname\s*===/, "server.ts keeps no inline path comparison");
    assert.doesNotMatch(source, /url\.pathname\.startsWith\(/, "server.ts keeps no inline prefix comparison");

    const tables = [sessionRoutes, lifecycleRoutes, configRoutes, uploadRoutes, viewsRoutes, assetRoutes];
    assert.equal(tables.length, 6, "the six route groups export a table");
    const tableKeys = new Set<string>();
    for (const table of tables) {
      assert.ok(Array.isArray(table) && table.length > 0, "every route module has at least one route");
      for (const entry of table) {
        assert.equal(typeof entry.method, "string", "route has a method");
        assert.ok(typeof entry.match === "string" || entry.match instanceof RegExp, "route has a match");
        assert.equal(typeof entry.handler, "function", "route has a handler");
        assert.equal(typeof entry.classification, "object", "route has a classification");
        assert.ok(["read", "pi", "config"].includes(entry.classification.access));
        assert.ok(["gated", "view", "none", "cover"].includes(entry.classification.closure));
      }
    }
    for (const route of WEB_ROUTES) {
      tableKeys.add(`${route.method} ${route.pattern}`);
    }
    const allRoutes = tables.flat();
    for (const key of tableKeys) {
      const found = allRoutes.some((entry) => {
        const pattern =
          entry.classification.pattern ?? (typeof entry.match === "string" ? entry.match : String(entry.match));
        return `${entry.method} ${pattern}` === key;
      });
      assert.ok(found, `${key} lives in a route table`);
    }
  });

  it("every view id resolves through the registry", () => {
    const areaMaps = [
      aprofundarViews,
      bibliotecaViews,
      cadernoViews,
      concursosViews,
      configViews,
      estudarViews,
      idiomasViews,
      inicioViews,
      materialHistoryViews,
      percursosViews,
      progressoViews,
      revisoesViews,
    ];
    const union = new Map<string, unknown>();
    for (const map of areaMaps) {
      for (const [id, builder] of Object.entries(map)) {
        assert.equal(union.has(id), false, `${id} is owned by one area map`);
        union.set(id, builder);
      }
    }
    assert.deepEqual(Object.keys(VIEWS).sort(), [...union.keys()].sort(), "the registry is the union of area maps");
    for (const id of [
      "disciplines",
      "library",
      "biblioteca.lista",
      "materials",
      "material.history",
      "caderno",
      "progress",
      "reviews",
      "progresso.estudo",
      "progresso.concursos",
      "provas.perfis",
      "provas.bancos",
      "provas.banco",
      "provas.simulados",
      "provas.simulado",
      "provas.desempenho",
      "concursos.visao",
      "concursos.progresso",
      "concursos.edital-draft",
      "concursos.estudar",
      "exam.current",
      "study.current",
      "estudar.capitulos",
      "estudar.revisar",
      "estudar.investigar",
      "inicio",
      "config.rotina",
      "config.backups",
      "config.perfis",
      "config.orcamento",
      "config.sync",
      "idiomas",
      "idiomas.sessao",
      "idiomas.escuta",
      "idiomas.portugues",
      "aprofundar",
    ]) {
      assert.equal(typeof VIEWS[id], "function", `${id} resolves through the registry`);
      assert.equal(isViewArea(id), true, `${id} is a known view area`);
    }
  });

  it("COMMAND_MAP from the aggregator equals the union of the area maps", () => {
    const areaMaps = [
      inicioMap,
      estudarMap,
      bibliotecaMap,
      aprofundarMap,
      concursosMap,
      idiomasMap,
      percursosMap,
      revisoesMap,
      progressoMap,
      cadernoMap,
      configMap,
    ];
    const union = areaMaps.flat();
    assert.equal(COMMAND_MAP.length, union.length, "the aggregator carries every area entry once");
    const sortByKey = (entries: readonly { command: string; sub: string }[]) =>
      [...entries].sort((left, right) => commandKey(left).localeCompare(commandKey(right)));
    assert.deepEqual(sortByKey(COMMAND_MAP), sortByKey(union), "the aggregated map is the union of the area maps");
  });
});
