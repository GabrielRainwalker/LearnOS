/**
 * Minimal PDF writer for the S-59 and S-60 tests.
 *
 * No dependency and no committed binary: the test builds a catalog, a pages
 * tree, one Helvetica base font and one content stream per page, with a
 * correct xref table. Each string in a page is one line; an empty string is a
 * blank line, which is how the tests separate paragraphs. An empty page array
 * produces a page without text (the scanned-PDF case). An optional image spec
 * embeds an uncompressed RGB XObject on that page, which is the raster figure
 * `pdfimages` extracts.
 */
import { writeFileSync } from "node:fs";

/** Text lines of one page; `""` is a blank line. */
export type PdfPage = readonly string[];

/** One embedded raster image; pixels are uncompressed 8-bit RGB. */
export interface PdfImageSpec {
  /** 1-based page number that embeds the image. */
  page: number;
  width?: number;
  height?: number;
}

export interface PdfOptions {
  images?: readonly PdfImageSpec[];
}

const FONT_OBJECT = 3;
const FIRST_PAGE_OBJECT = 4;
const DEFAULT_IMAGE_SIZE = 40;

export function writePdf(filePath: string, pages: readonly PdfPage[], options: PdfOptions = {}): void {
  if (pages.length === 0) throw new Error("a PDF needs at least one page");
  writeFileSync(filePath, pdfBuffer(pages, options));
}

export function pdfBuffer(pages: readonly PdfPage[], options: PdfOptions = {}): Buffer {
  if (pages.length === 0) throw new Error("a PDF needs at least one page");

  const imagesByPage = new Map<number, PdfImageSpec[]>();
  for (const image of options.images ?? []) {
    if (!Number.isInteger(image.page) || image.page < 1 || image.page > pages.length) {
      throw new Error(`image page ${image.page} is outside the ${pages.length}-page document`);
    }
    const list = imagesByPage.get(image.page) ?? [];
    list.push(image);
    imagesByPage.set(image.page, list);
  }

  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
  ];

  const firstImageObject = FIRST_PAGE_OBJECT + pages.length * 2;
  const imageObjects: { object: number; image: PdfImageSpec }[] = [];
  const pageImageObjects = new Map<number, number[]>();
  pages.forEach((_page, index) => {
    const pageNumber = index + 1;
    const ids = (imagesByPage.get(pageNumber) ?? []).map((image) => {
      const object = firstImageObject + imageObjects.length;
      imageObjects.push({ object, image });
      return object;
    });
    pageImageObjects.set(pageNumber, ids);
  });

  pages.forEach((lines, index) => {
    const pageNumber = index + 1;
    const pageObject = FIRST_PAGE_OBJECT + index * 2;
    const contentObject = pageObject + 1;
    const imageObjectsForPage = pageImageObjects.get(pageNumber) ?? [];
    const xObjects = imageObjectsForPage.map((object, k) => `/Im${k} ${object} 0 R`).join(" ");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 ${FONT_OBJECT} 0 R >>` +
        (xObjects ? ` /XObject << ${xObjects} >>` : "") +
        ` >> /Contents ${contentObject} 0 R >>`,
    );
    const data = `${contentStream(lines, imageObjectsForPage.length)}\n`;
    objects.push(`<< /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}endstream`);
  });

  for (const { image } of imageObjects) {
    const width = image.width ?? DEFAULT_IMAGE_SIZE;
    const height = image.height ?? DEFAULT_IMAGE_SIZE;
    const pixels = rgbPixels(width, height);
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\n` +
        `stream\n${pixels.toString("latin1")}\nendstream`,
    );
  }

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

/** Deterministic, non-uniform pixels so every extracted PNG has a stable hash. */
function rgbPixels(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      pixels[at] = (x * 7) % 256;
      pixels[at + 1] = (y * 11) % 256;
      pixels[at + 2] = (x * 3 + y * 5) % 256;
    }
  }
  return pixels;
}

function contentStream(lines: readonly string[], imageCount: number): string {
  const parts = ["BT", "/F1 12 Tf", "72 720 Td", "14 TL"];
  for (const line of lines) {
    parts.push(line === "" ? "T*" : `(${escapePdfText(line)}) Tj T*`);
  }
  parts.push("ET");
  for (let k = 0; k < imageCount; k++) {
    const size = DEFAULT_IMAGE_SIZE;
    parts.push(`q ${size} 0 0 ${size} 100 ${600 - k * (size + 4)} cm /Im${k} Do Q`);
  }
  return parts.join("\n");
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}
