import { createWorker, type Worker } from "tesseract.js";
import type { LanguageCode, MangaReadingDirection } from "../types/translation";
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

async function measureImageDimensions(imageSrc: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        width: img.naturalWidth || img.width || 1000,
        height: img.naturalHeight || img.height || 1000,
      });
    img.onerror = () => reject(new Error("Falha ao carregar imagem para OCR local."));
    img.src = imageSrc;
  });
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
    measureImageDimensions(imageDataUrl),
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

      const ymin = clampBox((bbox.y0 / dims.height) * 1000);
      const xmin = clampBox((bbox.x0 / dims.width) * 1000);
      const ymax = clampBox((bbox.y1 / dims.height) * 1000);
      const xmax = clampBox((bbox.x1 / dims.width) * 1000);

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

  // Sort reading order
  const isRtlManga = options.isManga && options.readingDirection !== "ltr_comic";
  rawBlocks.sort((a, b) => {
    const [ay0, ax0] = a.box2d;
    const [by0, bx0] = b.box2d;
    // Same horizontal band if Y starts within 8% of page height
    if (Math.abs(ay0 - by0) < 80) {
      return isRtlManga ? bx0 - ax0 : ax0 - bx0;
    }
    return ay0 - by0;
  });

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
