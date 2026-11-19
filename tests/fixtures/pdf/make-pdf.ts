/**
 * Minimal PDF writer for the S-59 tests.
 *
 * No dependency and no committed binary: the test builds a catalog, a pages
 * tree, one Helvetica base font and one content stream per page, with a
 * correct xref table. Each string in a page is one line; an empty string is a
 * blank line, which is how the tests separate paragraphs. An empty page array
 * produces a page without text (the scanned-PDF case).
 */
import { writeFileSync } from "node:fs";

/** Text lines of one page; `""` is a blank line. */
export type PdfPage = readonly string[];

const FONT_OBJECT = 3;
const FIRST_PAGE_OBJECT = 4;

export function writePdf(filePath: string, pages: readonly PdfPage[]): void {
  if (pages.length === 0) throw new Error("a PDF needs at least one page");
  writeFileSync(filePath, pdfBuffer(pages));
}

export function pdfBuffer(pages: readonly PdfPage[]): Buffer {
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
  ];

  pages.forEach((lines, index) => {
    const pageObject = FIRST_PAGE_OBJECT + index * 2;
    const contentObject = pageObject + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 ${FONT_OBJECT} 0 R >> >> /Contents ${contentObject} 0 R >>`,
    );
    const data = `${contentStream(lines)}\n`;
    objects.push(`<< /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}endstream`);
  });

  const kids = pages.map((_page, index) => `${FIRST_PAGE_OBJECT + index * 2} 0 R`).join(" ");
  objects[1] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}

function contentStream(lines: readonly string[]): string {
  const parts = ["BT", "/F1 12 Tf", "72 720 Td", "14 TL"];
  for (const line of lines) {
    parts.push(line === "" ? "T*" : `(${escapePdfText(line)}) Tj T*`);
  }
  parts.push("ET");
  return parts.join("\n");
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}
