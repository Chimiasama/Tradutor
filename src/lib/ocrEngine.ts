import { createWorker, type Worker } from "tesseract.js";
import type { LanguageCode, MangaReadingDirection } from "../types/translation";
import { measureImageDimensions } from "./canvasExport";
import type { ParagraphChunk } from "./documentEngine";

const TESSERACT_LANG_MAP: Record<Exclude<LanguageCode, "auto">, string> = {
  en: "eng",
  ja: "jpn",
  es: "spa",
  ru: "rus",
  zh: "chi_sim",
  ko: "kor",
  pt: "por",
};

const workerCache = new Map<string, Promise<Worker>>();

function resolveTesseractLangs(sourceLanguage: LanguageCode, isManga: boolean): string {
  if (sourceLanguage !== "auto") {
    return TESSERACT_LANG_MAP[sourceLanguage] || "eng";
  }
  return isManga ? "jpn+eng" : "eng+por+spa";
}

async function getOrCreateWorker(langs: string): Promise<Worker> {
  const existing = workerCache.get(langs);
  if (existing) return existing;

  // Keep memory lean: keep at most 1 active OCR worker at a time
  for (const [key, promise] of workerCache.entries()) {
    workerCache.delete(key);
    promise
      .then((w) => w.terminate())
      .catch(() => {});
  }

  const created = createWorker(langs).catch((err) => {
    workerCache.delete(langs);
    throw err;
  });

  workerCache.set(langs, created);
  return created;
}

export async function terminateOcrWorkers(): Promise<void> {
  const entries = Array.from(workerCache.values());
  workerCache.clear();
  await Promise.all(
    entries.map((p) =>
      p
        .then((w) => w.terminate())
        .catch(() => {})
    )
  );
}

function clampBox(val: number): number {
  return Math.max(0, Math.min(1000, Math.round(val)));
}

function cleanOcrText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export interface OcrExtractionResult {
  chunks: ParagraphChunk[];
  averageConfidence: number;
}

export async function runLocalOcrOnImage(
  imageDataUrl: string,
  options: {
    sourceLanguage: LanguageCode;
    isManga: boolean;
    readingDirection?: MangaReadingDirection;
  }
): Promise<OcrExtractionResult> {
  const langs = resolveTesseractLangs(options.sourceLanguage, options.isManga);
  const [worker, dims] = await Promise.all([
    getOrCreateWorker(langs),
    measureImageDimensions(imageDataUrl, "Falha ao carregar imagem para OCR local."),
  ]);

  const result = await worker.recognize(imageDataUrl, {}, { blocks: true });
  const blocks = result.data.blocks || [];

  interface RawOcrBlock {
    text: string;
    box2d: [number, number, number, number];
    lineCount: number;
    confidence: number;
  }

  const rawBlocks: RawOcrBlock[] = [];

  for (const block of blocks) {
    const paragraphs = block.paragraphs || [];
    for (const para of paragraphs) {
      const cleaned = cleanOcrText(para.text || "");
      // Skip noise fragments with almost no alphanumeric/CJK characters
      const meaningful = cleaned.replace(/[^\p{L}\p{N}]+/gu, "");
      if (!cleaned || meaningful.length === 0) continue;
      if (meaningful.length < 2 && (para.confidence ?? 0) < 45) continue;

      const bbox = para.bbox;
      if (!bbox || bbox.x1 <= bbox.x0 || bbox.y1 <= bbox.y0) continue;

      const ymin = clampBox((bbox.y0 / dims.h) * 1000);
      const xmin = clampBox((bbox.x0 / dims.w) * 1000);
      const ymax = clampBox((bbox.y1 / dims.h) * 1000);
      const xmax = clampBox((bbox.x1 / dims.w) * 1000);

      if (ymax - ymin < 4 || xmax - xmin < 4) continue;

      const lineCount = Math.max(1, para.lines?.length || cleaned.split("\n").length);
      rawBlocks.push({
        text: cleaned.replace(/\n+/g, " "),
        box2d: [ymin, xmin, ymax, xmax],
        lineCount,
        confidence: para.confidence ?? result.data.confidence ?? 0,
      });
    }
  }

  // Fallback if block hierarchy was empty but plain text exists
  if (rawBlocks.length === 0) {
    const fallbackText = cleanOcrText(result.data.text || "");
    if (fallbackText) {
      rawBlocks.push({
        text: fallbackText,
        box2d: [40, 40, 960, 960],
        lineCount: Math.max(1, fallbackText.split("\n").length),
        confidence: result.data.confidence ?? 0,
      });
    }
  }

  // Sort reading order: RTL/LTR bands for manga, column-aware top-to-bottom for documents
  const isRtlManga = options.isManga && options.readingDirection !== "ltr_comic";
  if (options.isManga) {
    const heights = rawBlocks.map((b) => b.box2d[2] - b.box2d[0]).sort((a, b) => a - b);
    const medianH = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 80;
    const bandTol = Math.max(55, Math.min(140, Math.round(medianH * 0.7)));
    rawBlocks.sort((a, b) => {
      const [ay0, ax0, ay1, ax1] = a.box2d;
      const [by0, bx0, by1, bx1] = b.box2d;
      const aMidY = (ay0 + ay1) / 2;
      const bMidY = (by0 + by1) / 2;
      if (Math.abs(aMidY - bMidY) < bandTol) {
        return isRtlManga ? (bx0 + bx1) - (ax0 + ax1) : (ax0 + ax1) - (bx0 + bx1);
      }
      return ay0 - by0;
    });
  } else if (rawBlocks.length > 1) {
    // Group non-wide document blocks into left-to-right column lanes using box centers/overlaps
    const wide = rawBlocks.filter((b) => b.box2d[3] - b.box2d[1] > 520);
    const narrow = rawBlocks.filter((b) => b.box2d[3] - b.box2d[1] <= 520);

    if (narrow.length >= 2) {
      // Find column horizontal intervals from overlapping narrow blocks
      const sortedByX = [...narrow].sort((a, b) => a.box2d[1] - b.box2d[1]);
      const xClusters: Array<{ xmin: number; xmax: number; items: RawOcrBlock[] }> = [];
      for (const blk of sortedByX) {
        const [, bx0, , bx1] = blk.box2d;
        const match = xClusters.find((c) => {
          const overlap = Math.min(c.xmax, bx1) - Math.max(c.xmin, bx0);
          const minW = Math.max(1, Math.min(c.xmax - c.xmin, bx1 - bx0));
          return overlap > minW * 0.35;
        });
        if (match) {
          match.xmin = Math.min(match.xmin, bx0);
          match.xmax = Math.max(match.xmax, bx1);
          match.items.push(blk);
        } else {
          xClusters.push({ xmin: bx0, xmax: bx1, items: [blk] });
        }
      }

      if (xClusters.length >= 2) {
        xClusters.sort((a, b) => a.xmin - b.xmin);
        wide.sort((a, b) => a.box2d[0] - b.box2d[0]);
        const colTopMin = Math.min(...narrow.map((b) => b.box2d[0]));
        const colBotMax = Math.max(...narrow.map((b) => b.box2d[2]));
        const headers = wide.filter((b) => b.box2d[0] < colTopMin);
        const footers = wide.filter((b) => b.box2d[0] > colBotMax);
        const midWide = wide.filter((b) => b.box2d[0] >= colTopMin && b.box2d[0] <= colBotMax);

        const ordered: RawOcrBlock[] = [
          ...headers,
          ...xClusters.flatMap((c) => c.items.sort((a, b) => a.box2d[0] - b.box2d[0])),
          ...midWide,
          ...footers,
        ];
        rawBlocks.splice(0, rawBlocks.length, ...ordered);
      } else {
        rawBlocks.sort((a, b) => a.box2d[0] - b.box2d[0] || a.box2d[1] - b.box2d[1]);
      }
    } else {
      rawBlocks.sort((a, b) => a.box2d[0] - b.box2d[0] || a.box2d[1] - b.box2d[1]);
    }
  }

  let lineCursor = 1;
  const chunks: ParagraphChunk[] = rawBlocks.map((item, idx) => {
    const startLine = lineCursor;
    const endLine = startLine + item.lineCount - 1;
    lineCursor = endLine + 1;
    return {
      paragraphIndex: idx + 1,
      lineRange: startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`,
      text: item.text,
      box2d: item.box2d,
      regionType: options.isManga ? "dialogue_bubble" : "document_text",
      readingOrder: options.isManga ? idx + 1 : undefined,
    };
  });

  const avgConf =
    rawBlocks.length > 0
      ? rawBlocks.reduce((acc, item) => acc + item.confidence, 0) / rawBlocks.length
      : result.data.confidence ?? 0;

  return {
    chunks,
    averageConfidence: avgConf,
  };
}
