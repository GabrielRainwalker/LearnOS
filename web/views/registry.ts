/**
 * S-221 — the view registry: view id → builder.
 *
 * Every `views/<area>.ts` exports its own `views` map; this module only joins
 * them so `views/index.ts` stops owning a central switch.
 */
import type { CatalogSet } from "../../src/packs/catalog.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

import { views as aprofundarViews } from "./aprofundar.ts";
import { views as bibliotecaViews } from "./biblioteca.ts";
import { views as cadernoViews } from "./caderno.ts";
import { views as concursosViews } from "./concursos.ts";
import { views as configViews } from "./config.ts";
import { views as estudarViews } from "./estudar.ts";
import { views as idiomasViews } from "./idiomas.ts";
import type { HarnessState, LoadViewOptions, ReadOnlyDatabases, View } from "./index.ts";
import { views as inicioViews } from "./inicio.ts";
import { views as materialHistoryViews } from "./material-history.ts";
import { views as percursosViews } from "./percursos.ts";
import { views as progressoViews } from "./progresso.ts";
import { views as revisoesViews } from "./revisoes.ts";

export interface ViewBuildContext {
  paths: ProfilePaths;
  options: LoadViewOptions;
  now: Date;
  timeZone: string;
  harness: HarnessState;
  databases: ReadOnlyDatabases;
  catalog?: CatalogSet | undefined;
}

export type ViewBuilder = (context: ViewBuildContext) => View;

export const VIEWS: Readonly<Record<string, ViewBuilder>> = {
  ...aprofundarViews,
  ...bibliotecaViews,
  ...cadernoViews,
  ...concursosViews,
  ...configViews,
  ...estudarViews,
  ...idiomasViews,
  ...inicioViews,
  ...materialHistoryViews,
  ...percursosViews,
  ...progressoViews,
  ...revisoesViews,
};
