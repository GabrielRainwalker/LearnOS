/**
 * Scan attachments (S-91): a learner's photo or scan of a handwritten answer.
 *
 * The file is copied into the active profile's `scans/` folder; the learner
 * store keeps only its identity (sha256, size, detected type) and lifecycle.
 * The type comes from the magic bytes, never from the extension. A PDF is
 * accepted only when it has exactly one page and is stored rasterized as PNG,
 * so everything downstream reads one image.
 *
 * Learner data never enters Git (invariant 11): `scansDir` is inside the
 * profile, and nothing here touches the transcript.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { pdfFirstPageToPng, pdfPageCount } from "../ingestion/poppler.ts";

/** One scan; larger files are refused before anything is written. */
export const SCAN_MAX_BYTES = 15 * 1024 * 1024;

export type ScanStatus = "stored" | "transcribed" | "confirmed" | "discarded";

export interface ScanRecord {
  scanId: string;
  sessionId: string;
  /** Relative to the profile's `scans/` directory. */
  file: string;
  sha256: string;
  bytes: number;
  mime: "image/png" | "image/jpeg";
  originalName: string;
  status: ScanStatus;
  transcription: string | null;
  confirmedText: string | null;
  createdAt: string;
}

type ScanFileType = "png" | "jpeg" | "pdf";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_SIGNATURE = "%PDF-";

/**
 * Validates by magic bytes (not extension) and size ≤ `SCAN_MAX_BYTES`; a PDF
 * must have exactly 1 page and is stored as its PNG. The payload is the part
 * of `ScanRecord` the store accepts; the lifecycle columns start empty.
 */
export function storeScan(
  path: string,
  scansDir: string,
  sessionId: string,
  now: Date = new Date(),
): Omit<ScanRecord, "status" | "transcription" | "confirmedText"> {
  const originalName = basename(path);
  if (statSync(path).size > SCAN_MAX_BYTES) throw tooLarge();
  const bytes = readFileSync(path);
  if (bytes.length > SCAN_MAX_BYTES) throw tooLarge();

  const type = detectType(bytes);
  if (type === null) {
    throw new Error("Tipo de arquivo não aceito: use PNG, JPG ou um PDF de uma página.");
  }

  const scanId = `scan-${randomUUID()}`;
  const isPdf = type === "pdf";
  if (isPdf) assertSinglePage(path);

  mkdirSync(scansDir, { recursive: true });
  const file = `${scanId}${type === "jpeg" ? ".jpg" : ".png"}`;
  const payload = isPdf ? rasterize(path, join(scansDir, file)) : bytes;
  if (!isPdf) writeFileSync(join(scansDir, file), payload);

  return {
    scanId,
    sessionId,
    file,
    sha256: createHash("sha256").update(payload).digest("hex"),
    bytes: payload.length,
    mime: type === "jpeg" ? "image/jpeg" : "image/png",
    originalName,
    createdAt: now.toISOString(),
  };
}

function detectType(bytes: Buffer): ScanFileType | null {
  if (bytes.length >= PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= PDF_SIGNATURE.length &&
    bytes.subarray(0, PDF_SIGNATURE.length).toString("latin1") === PDF_SIGNATURE
  ) {
    return "pdf";
  }
  return null;
}

/** A PDF must be exactly one page; refused before anything is written. */
function assertSinglePage(path: string): void {
  const pages = pdfPageCount(path);
  if (pages < 1) throw new Error("O PDF não tem páginas: nada foi gravado.");
  if (pages > 1) {
    throw new Error(`O PDF tem ${pages} páginas; o /scan aceita uma página por vez.`);
  }
}

/** Renders the only page of a validated PDF at `pngPath`. */
function rasterize(path: string, pngPath: string): Buffer {
  try {
    pdfFirstPageToPng(path, pngPath);
    return readFileSync(pngPath);
  } catch (error) {
    // A failed rasterization must not leave a half-written image behind.
    rmSync(pngPath, { force: true });
    throw error;
  }
}

function tooLarge(): Error {
  return new Error(`Arquivo grande demais: o limite de uma digitalização é ${SCAN_MAX_BYTES / (1024 * 1024)} MB.`);
}
