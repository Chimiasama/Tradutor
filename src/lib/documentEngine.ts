import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import mammoth from "mammoth";
import type { DocumentKind } from "../types/translation";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParagraphChunk {
  paragraphIndex: number;
  lineRange: string;
  text: string;
  box2d?: [number, number, number, number];
  regionType?: string;
  readingOrder?: number;
}

export interface LoadedDocumentSource {
  kind: DocumentKind;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
  pdfDoc?: pdfjsLib.PDFDocumentProxy;
  pdfObjectUrl?: string;
  textPages?: ParagraphChunk[][];
  imageFiles?: File[];
  cleanup: () => void;
}

const CHARS_PER_CHUNK_PAGE = 2200;
const MAX_PARAGRAPHS_PER_PAGE = 10;

export function splitTextIntoPages(rawText: string): ParagraphChunk[][] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const rawParagraphs = normalized
    .split(/\n{2,}|\n(?=\s*[A-Z0-9\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af\u0400-\u04ff])/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const fallbackParagraphs =
    rawParagraphs.length > 0
      ? rawParagraphs
      : normalized
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);

  const pages: ParagraphChunk[][] = [];
  let currentPage: ParagraphChunk[] = [];
  let currentChars = 0;
  let currentLineCursor = 1;

  for (const para of fallbackParagraphs) {
    const lineCount = Math.max(1, para.split("\n").length, Math.ceil(para.length / 85));
    const startLine = currentLineCursor;
    const endLine = startLine + lineCount - 1;
    currentLineCursor = endLine + 1;

    if (
      currentPage.length > 0 &&
      (currentChars + para.length > CHARS_PER_CHUNK_PAGE || currentPage.length >= MAX_PARAGRAPHS_PER_PAGE)
    ) {
      pages.push(currentPage);
      currentPage = [];
      currentChars = 0;
      currentLineCursor = lineCount + 1;
      currentPage.push({
        paragraphIndex: 1,
        lineRange: lineCount === 1 ? "1" : `1-${lineCount}`,
        text: para,
      });
      currentChars = para.length;
      continue;
    }

    currentPage.push({
      paragraphIndex: currentPage.length + 1,
      lineRange: startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`,
      text: para,
    });
    currentChars += para.length;
  }

  if (currentPage.length > 0) {
    pages.push(currentPage);
  }

  return pages;
}

const naturalFileCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function isSupportedImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name);
}

export function sortImageFilesNaturally(files: File[]): File[] {
  return [...files].sort((a, b) => naturalFileCollator.compare(a.name, b.name));
}

export async function loadFilesAsDocumentSource(
  files: File[],
  forcePdfScanMode = false,
  customTitle?: string
): Promise<LoadedDocumentSource> {
  if (files.length === 0) {
    throw new Error("Nenhum arquivo selecionado.");
  }

  const primary = files[0];
  const lowerName = primary.name.toLowerCase();

  // Multiple or single image files (Manga / Scanned photos) — preserve exact caller sequence
  if (isSupportedImageFile(primary)) {
    const imageFiles = files.filter(isSupportedImageFile);
    const totalSize = imageFiles.reduce((acc, f) => acc + f.size, 0);
    const defaultTitle =
      imageFiles.length === 1
        ? primary.name.replace(/\.[^.]+$/, "")
        : `${primary.name.replace(/\.[^.]+$/, "")} (+${imageFiles.length - 1} pág.)`;
    return {
      kind: "manga_image",
      title: customTitle?.trim() || defaultTitle,
      fileName:
        imageFiles.length === 1 ? primary.name : `${imageFiles.length} imagens em sequência`,
      fileSizeBytes: totalSize,
      totalPages: imageFiles.length,
      imageFiles,
      cleanup: () => {},
    };
  }

  // PDF (streamed via Blob Object URL to avoid loading 200MB into JS heap at once)
  if (primary.type === "application/pdf" || lowerName.endsWith(".pdf")) {
    const objectUrl = URL.createObjectURL(primary);
    try {
      const loadingTask = pdfjsLib.getDocument({
        url: objectUrl,
        disableAutoFetch: true,
        rangeChunkSize: 65536,
      });
      const pdfDoc = await loadingTask.promise;
      return {
        kind: forcePdfScanMode ? "pdf_scan" : "pdf_auto",
        title: primary.name.replace(/\.pdf$/i, ""),
        fileName: primary.name,
        fileSizeBytes: primary.size,
        totalPages: pdfDoc.numPages,
        pdfDoc,
        pdfObjectUrl: objectUrl,
        cleanup: () => {
          loadingTask.destroy().catch(() => {});
          URL.revokeObjectURL(objectUrl);
        },
      };
    } catch (err) {
      URL.revokeObjectURL(objectUrl);
      throw err;
    }
  }

  // Word (.docx)
  if (
    lowerName.endsWith(".docx") ||
    primary.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const arrayBuffer = await primary.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer });
    const textPages = splitTextIntoPages(result.value);
    if (textPages.length === 0) {
      throw new Error("Não foi possível encontrar texto legível neste arquivo Word.");
    }
    return {
      kind: "docx",
      title: primary.name.replace(/\.docx$/i, ""),
      fileName: primary.name,
      fileSizeBytes: primary.size,
      totalPages: textPages.length,
      textPages,
      cleanup: () => {},
    };
  }

  // Plain text / Markdown
  const text = await primary.text();
  const textPages = splitTextIntoPages(text);
  if (textPages.length === 0) {
    throw new Error("O arquivo de texto está vazio.");
  }
  return {
    kind: "text",
    title: primary.name.replace(/\.[^.]+$/, ""),
    fileName: primary.name,
    fileSizeBytes: primary.size,
    totalPages: textPages.length,
    textPages,
    cleanup: () => {},
  };
}

export function loadRawTextAsDocumentSource(rawText: string, customTitle?: string): LoadedDocumentSource {
  const textPages = splitTextIntoPages(rawText);
  if (textPages.length === 0) {
    throw new Error("Cole ou digite um texto para iniciar a tradução.");
  }
  const bytes = new Blob([rawText]).size;
  return {
    kind: "text",
    title: customTitle?.trim() || "Texto colado",
    fileName: "texto-direto.txt",
    fileSizeBytes: bytes,
    totalPages: textPages.length,
    textPages,
    cleanup: () => {},
  };
}

export interface ExtractedPagePayload {
  mode: "text" | "ocr_vision";
  paragraphs?: ParagraphChunk[];
  previewDataUrl?: string;
}

export async function fileToOptimizedJpegDataUrl(file: File, maxDimension = 1800, quality = 0.86): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Falha ao carregar imagem ${file.name}`));
      el.src = url;
    });

    const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Contexto Canvas indisponível.");

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function renderPdfPageToDataUrl(
  pdfPage: pdfjsLib.PDFPageProxy,
  maxDimension = 1500,
  quality = 0.86
): Promise<string> {
  const baseViewport = pdfPage.getViewport({ scale: 1 });
  const targetScale = Math.min(
    2.2,
    Math.max(1.2, maxDimension / Math.max(baseViewport.width, baseViewport.height))
  );
  const viewport = pdfPage.getViewport({ scale: targetScale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Não foi possível criar canvas para renderizar a página PDF.");

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await pdfPage.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

interface PositionedPdfItem {
  str: string;
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  fontH: number;
}

interface PositionedPdfLine {
  text: string;
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  avgFontH: number;
}

function clampNorm(value: number): number {
  return Math.max(0, Math.min(1000, Math.round(value)));
}

function extractPositionedParagraphsFromPdfItems(
  items: Array<{
    str?: string;
    transform?: number[];
    width?: number;
    height?: number;
    hasEOL?: boolean;
  }>,
  baseViewport: pdfjsLib.PageViewport
): ParagraphChunk[] {
  const pageW = Math.max(1, baseViewport.width);
  const pageH = Math.max(1, baseViewport.height);

  const positioned: PositionedPdfItem[] = [];

  for (const item of items) {
    const str = item.str ?? "";
    if (!str.trim()) continue;
    const t = item.transform;
    if (!t || t.length < 6) continue;

    const fontH = Math.max(
      Math.abs(item.height || 0),
      Math.hypot(t[2], t[3]),
      Math.hypot(t[0], t[1]),
      8
    );
    const itemW = Math.max(Math.abs(item.width || 0), str.length * fontH * 0.42);
    const tx = t[4];
    const ty = t[5];

    const [va, vb, vc, vd, ve, vf] = baseViewport.transform;
    const project = (px: number, py: number): [number, number] => [
      va * px + vc * py + ve,
      vb * px + vd * py + vf,
    ];

    const [p1x, p1y] = project(tx, ty - fontH * 0.22);
    const [p2x, p2y] = project(tx + itemW, ty + fontH * 0.96);

    const x0 = Math.min(p1x, p2x);
    const x1 = Math.max(p1x, p2x);
    const y0 = Math.min(p1y, p2y);
    const y1 = Math.max(p1y, p2y);

    positioned.push({
      str,
      xmin: x0,
      ymin: y0,
      xmax: x1,
      ymax: y1,
      fontH,
    });
  }

  if (positioned.length === 0) return [];

  // Sort items into rough top-to-bottom, left-to-right order
  positioned.sort((a, b) => {
    const midA = (a.ymin + a.ymax) / 2;
    const midB = (b.ymin + b.ymax) / 2;
    const tol = Math.max(a.fontH, b.fontH) * 0.45;
    if (Math.abs(midA - midB) <= tol) {
      return a.xmin - b.xmin;
    }
    return midA - midB;
  });

  // Group into column-aware visual lines
  const lines: PositionedPdfLine[] = [];
  for (const item of positioned) {
    const itemMidY = (item.ymin + item.ymax) / 2;
    const last = lines[lines.length - 1];

    if (last) {
      const lastMidY = (last.ymin + last.ymax) / 2;
      const maxFontH = Math.max(last.avgFontH, item.fontH);
      const sameRow = Math.abs(itemMidY - lastMidY) <= maxFontH * 0.55;
      const horizontalGap = item.xmin - last.xmax;
      // Avoid merging across distinct columns or table cells with wide horizontal separation
      const reasonableGap = horizontalGap >= -maxFontH * 0.8 && horizontalGap <= Math.max(28, maxFontH * 2.6);

      if (sameRow && reasonableGap) {
        const needsSpace =
          horizontalGap > maxFontH * 0.14 &&
          !last.text.endsWith(" ") &&
          !item.str.startsWith(" ");
        last.text += (needsSpace ? " " : "") + item.str;
        last.xmin = Math.min(last.xmin, item.xmin);
        last.ymin = Math.min(last.ymin, item.ymin);
        last.xmax = Math.max(last.xmax, item.xmax);
        last.ymax = Math.max(last.ymax, item.ymax);
        last.avgFontH = (last.avgFontH + item.fontH) / 2;
        continue;
      }
    }

    lines.push({
      text: item.str.trim(),
      xmin: item.xmin,
      ymin: item.ymin,
      xmax: item.xmax,
      ymax: item.ymax,
      avgFontH: item.fontH,
    });
  }

  // Group consecutive visual lines into layout-preserving paragraph blocks
  const blocks: Array<{
    lines: PositionedPdfLine[];
    startLine: number;
    endLine: number;
    xmin: number;
    ymin: number;
    xmax: number;
    ymax: number;
    avgFontH: number;
  }> = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const prev = blocks[blocks.length - 1];

    if (prev) {
      const lastLine = prev.lines[prev.lines.length - 1];
      const verticalGap = line.ymin - lastLine.ymax;
      const fontRatio =
        Math.max(prev.avgFontH, line.avgFontH) / Math.max(1, Math.min(prev.avgFontH, line.avgFontH));

      // Check horizontal overlap (same column) and similar left margin
      const overlapX = Math.min(prev.xmax, line.xmax) - Math.max(prev.xmin, line.xmin);
      const minW = Math.max(1, Math.min(prev.xmax - prev.xmin, line.xmax - line.xmin));
      const sameColumn = overlapX > minW * 0.25 || Math.abs(prev.xmin - line.xmin) < prev.avgFontH * 2.5;
      const similarMargin = Math.abs(prev.xmin - line.xmin) < Math.max(36, prev.avgFontH * 3);
      const closeVertically = verticalGap >= -prev.avgFontH * 0.4 && verticalGap <= prev.avgFontH * 1.15;
      const notTooBig = prev.lines.length < 6;
      const prevEndedShortSentence =
        prev.lines.length >= 2 &&
        /[.!?。！？]$/.test(lastLine.text) &&
        lastLine.xmax - lastLine.xmin < (prev.xmax - prev.xmin) * 0.72;

      if (sameColumn && similarMargin && closeVertically && fontRatio < 1.28 && notTooBig && !prevEndedShortSentence) {
        prev.lines.push(line);
        prev.endLine = lineNum;
        prev.xmin = Math.min(prev.xmin, line.xmin);
        prev.ymin = Math.min(prev.ymin, line.ymin);
        prev.xmax = Math.max(prev.xmax, line.xmax);
        prev.ymax = Math.max(prev.ymax, line.ymax);
        return;
      }
    }

    blocks.push({
      lines: [line],
      startLine: lineNum,
      endLine: lineNum,
      xmin: line.xmin,
      ymin: line.ymin,
      xmax: line.xmax,
      ymax: line.ymax,
      avgFontH: line.avgFontH,
    });
  });

  return blocks.map((block, idx) => {
    const joinedText = block.lines
      .map((l) => l.text.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/-\s+/g, "");

    const box2d: [number, number, number, number] = [
      clampNorm((block.ymin / pageH) * 1000),
      clampNorm((block.xmin / pageW) * 1000),
      clampNorm((block.ymax / pageH) * 1000),
      clampNorm((block.xmax / pageW) * 1000),
    ];

    return {
      paragraphIndex: idx + 1,
      lineRange:
        block.startLine === block.endLine
          ? `${block.startLine}`
          : `${block.startLine}-${block.endLine}`,
      text: joinedText,
      box2d,
      regionType: "document_text",
    };
  });
}

export async function extractSinglePagePayload(
  source: LoadedDocumentSource,
  pageNumber: number,
  treatPdfAsImages: boolean,
  options?: { includePdfPreview?: boolean }
): Promise<ExtractedPagePayload> {
  if (source.kind === "manga_image" && source.imageFiles) {
    const file = source.imageFiles[pageNumber - 1];
    if (!file) throw new Error(`Imagem da página ${pageNumber} não encontrada.`);
    const dataUrl = await fileToOptimizedJpegDataUrl(file, 1800, 0.88);
    return {
      mode: "ocr_vision",
      previewDataUrl: dataUrl,
    };
  }

  if (source.textPages) {
    const paragraphs = source.textPages[pageNumber - 1];
    if (!paragraphs) throw new Error(`Página ${pageNumber} não encontrada.`);
    return {
      mode: "text",
      paragraphs,
    };
  }

  if (source.pdfDoc) {
    const page = await source.pdfDoc.getPage(pageNumber);
    try {
      const baseViewport = page.getViewport({ scale: 1 });

      if (!treatPdfAsImages) {
        const textContent = await page.getTextContent();
        const items = textContent.items as Array<{
          str?: string;
          transform?: number[];
          width?: number;
          height?: number;
          hasEOL?: boolean;
        }>;

        const paragraphs = extractPositionedParagraphsFromPdfItems(items, baseViewport);
        const meaningfulChars = paragraphs.map((p) => p.text).join("").replace(/\s+/g, "").length;

        if (meaningfulChars > 0) {
          // Render preview image for layout-preserving display when requested (keeps IndexedDB small on 500-page PDFs)
          const shouldRenderPreview = options?.includePdfPreview ?? source.totalPages <= 35;
          const previewDataUrl = shouldRenderPreview
            ? await renderPdfPageToDataUrl(page, 1350, 0.82)
            : undefined;

          return {
            mode: "text",
            paragraphs,
            previewDataUrl,
          };
        }
      }

      // Scanned PDF page (or user forced image/OCR mode): render single page and release memory right after
      const dataUrl = await renderPdfPageToDataUrl(page, 1600, 0.86);
      return {
        mode: "ocr_vision",
        previewDataUrl: dataUrl,
      };
    } finally {
      page.cleanup();
    }
  }

  throw new Error("Fonte do documento indisponível.");
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
