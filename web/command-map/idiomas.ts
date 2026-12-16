/**
 * S-221 — the command map entries owned by the idiomas area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "video", sub: "", area: "idiomas", control: "Vídeos", status: "web" },
  { command: "video", sub: "add", area: "idiomas", control: "Adicionar um vídeo", status: "web" },
  { command: "video", sub: "open", area: "idiomas", control: "Abrir o vídeo", status: "web" },
  { command: "listening", sub: "", area: "idiomas", control: "Escuta", status: "web" },
  { command: "listening", sub: "add", area: "idiomas", control: "Adicionar um trecho", status: "web" },
  { command: "listening", sub: "items", area: "idiomas", control: "Gerar itens", status: "web" },
];
