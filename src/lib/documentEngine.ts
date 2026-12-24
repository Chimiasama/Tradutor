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

interface HorizontalGap {
  start: number;
  end: number;
  width: number;
}

function findEmptyIntervals(
  spans: Array<{ start: number; end: number }>,
  minGap: number,
  expand = 0
): HorizontalGap[] {
  if (spans.length < 2) return [];
  const merged = spans
    .map((s) => ({ start: s.start - expand, end: s.end + expand }))
    .sort((a, b) => a.start - b.start);

  const consolidated: Array<{ start: number; end: number }> = [merged[0]];
  for (let i = 1; i < merged.length; i++) {
    const prev = consolidated[consolidated.length - 1];
    const curr = merged[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      consolidated.push({ start: curr.start, end: curr.end });
    }
  }

  const gaps: HorizontalGap[] = [];
  for (let i = 1; i < consolidated.length; i++) {
    const start = consolidated[i - 1].end;
    const end = consolidated[i].start;
    const width = end - start;
    if (width >= minGap) {
      gaps.push({ start, end, width });
    }
  }
  return gaps;
}

function computeBodyFontHeight(items: PositionedPdfItem[]): number {
  if (items.length === 0) return 10;
  const weighted: Array<{ h: number; w: number }> = items
    .map((it) => ({ h: it.fontH, w: Math.max(1, it.str.trim().length) }))
    .sort((a, b) => a.h - b.h);
  const totalW = weighted.reduce((acc, item) => acc + item.w, 0);
  let running = 0;
  for (const item of weighted) {
    running += item.w;
    if (running >= totalW * 0.5) return item.h;
  }
  return weighted[Math.floor(weighted.length / 2)].h;
}

/**
 * Merges PDF fragments on the same horizontal row within a single column/band.
 */
function buildLinesFromItems(
  items: PositionedPdfItem[],
  maxHorizontalGapFactor = 2.6,
  maxAbsGap = 36
): PositionedPdfLine[] {
  const sorted = [...items].sort((a, b) => {
    const midA = (a.ymin + a.ymax) / 2;
    const midB = (b.ymin + b.ymax) / 2;
    const tol = Math.min(a.fontH, b.fontH) * 0.45;
    if (Math.abs(midA - midB) <= tol) {
      return a.xmin - b.xmin;
    }
    return midA - midB;
  });

  const lines: PositionedPdfLine[] = [];
  for (const item of sorted) {
    const itemMidY = (item.ymin + item.ymax) / 2;
    const last = lines[lines.length - 1];

    if (last) {
      const lastMidY = (last.ymin + last.ymax) / 2;
      const maxFontH = Math.max(last.avgFontH, item.fontH);
      const minFontH = Math.min(last.avgFontH, item.fontH);
      const sameRow = Math.abs(itemMidY - lastMidY) <= Math.max(3, minFontH * 0.55);
      const horizontalGap = item.xmin - last.xmax;
      const allowedGap = Math.max(10, Math.min(maxAbsGap, maxFontH * maxHorizontalGapFactor));
      const reasonableGap = horizontalGap >= -maxFontH * 0.8 && horizontalGap <= allowedGap;

      if (sameRow && reasonableGap) {
        const needsSpace =
          horizontalGap > minFontH * 0.14 &&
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

  return lines;
}

/**
 * Recursive X-Y Cut layout analyzer: cleanly separates full-width headers/titles,
 * footers, and multi-column zones (2, 3, 4+ columns) so reading order flows
 * top-to-bottom within each column rather than merging across column gutters.
 */
function partitionIntoColumnLeaves(
  items: PositionedPdfItem[],
  bodyFontH: number,
  pageW: number,
  depth = 0
): PositionedPdfItem[][] {
  if (items.length <= 2 || depth >= 7) return [items];

  const zoneMinX = Math.min(...items.map((it) => it.xmin));
  const zoneMaxX = Math.max(...items.map((it) => it.xmax));
  const zoneW = zoneMaxX - zoneMinX;

  // 1) First try a strict vertical (X) column cut when the zone is wide enough
  //    to contain multiple columns separated by a consistent empty vertical gutter.
  const minGutter = Math.max(7.5, bodyFontH * 0.85);
  if (zoneW > pageW * 0.42) {
    const xGaps = findEmptyIntervals(
      items.map((it) => ({ start: it.xmin, end: it.xmax })),
      minGutter
    ).filter((g) => {
      // Ignore tiny side-margin indents; only cut inside the central 80% of the zone
      const rel = (g.start + g.end) / 2 - zoneMinX;
      return rel > zoneW * 0.12 && rel < zoneW * 0.88;
    });

    if (xGaps.length > 0) {
      // Verify each gap separates substantial column slices (not just a single stray word/number)
      const validCuts: number[] = [];
      const candidates = xGaps.map((g) => (g.start + g.end) / 2);
      const boundaries = [zoneMinX - 1, ...candidates, zoneMaxX + 1];

      let allSubstantial = true;
      for (let i = 0; i < boundaries.length - 1; i++) {
        const slice = items.filter((it) => {
          const mid = (it.xmin + it.xmax) / 2;
          return mid >= boundaries[i] && mid < boundaries[i + 1];
        });
        if (slice.length === 0) {
          allSubstantial = false;
          break;
        }
        const sliceChars = slice.reduce((acc, it) => acc + it.str.trim().length, 0);
        const sliceW =
          Math.max(...slice.map((it) => it.xmax)) - Math.min(...slice.map((it) => it.xmin));
        if (sliceChars < 3 && sliceW < bodyFontH * 2) {
          allSubstantial = false;
          break;
        }
      }

      if (allSubstantial) {
        validCuts.push(...candidates);
      } else {
        // Fallback: pick only the single widest inner gap that separates two substantial sides
        const sortedGaps = [...xGaps].sort((a, b) => b.width - a.width);
        for (const g of sortedGaps) {
          const cutX = (g.start + g.end) / 2;
          const left = items.filter((it) => (it.xmin + it.xmax) / 2 < cutX);
          const right = items.filter((it) => (it.xmin + it.xmax) / 2 >= cutX);
          if (left.length >= 2 && right.length >= 2) {
            validCuts.push(cutX);
            break;
          }
        }
      }

      if (validCuts.length > 0) {
        const cuts = [zoneMinX - 1, ...validCuts.sort((a, b) => a - b), zoneMaxX + 1];
        const leaves: PositionedPdfItem[][] = [];
        for (let i = 0; i < cuts.length - 1; i++) {
          const colItems = items.filter((it) => {
            const mid = (it.xmin + it.xmax) / 2;
            return mid >= cuts[i] && mid < cuts[i + 1];
          });
          if (colItems.length > 0) {
            leaves.push(...partitionIntoColumnLeaves(colItems, bodyFontH, pageW, depth + 1));
          }
        }
        return leaves;
      }
    }
  }

  // 2) Try horizontal (Y) cuts to isolate banners, titles, footers, or stacked sections
  //    (once a full-width title is split off, the column zone below it will pass X-cut cleanly).
  const yGaps = findEmptyIntervals(
    items.map((it) => ({ start: it.ymin, end: it.ymax })),
    Math.max(5.5, bodyFontH * 0.7)
  );

  if (yGaps.length > 0) {
    // Prefer the largest horizontal gap first so major page bands (title / body / footer) separate cleanly
    const sortedYGaps = [...yGaps].sort((a, b) => b.width - a.width);
    const best = sortedYGaps[0];
    const cutY = (best.start + best.end) / 2;
    const topItems = items.filter((it) => (it.ymin + it.ymax) / 2 < cutY);
    const botItems = items.filter((it) => (it.ymin + it.ymax) / 2 >= cutY);

    if (topItems.length > 0 && botItems.length > 0) {
      return [
        ...partitionIntoColumnLeaves(topItems, bodyFontH, pageW, depth + 1),
        ...partitionIntoColumnLeaves(botItems, bodyFontH, pageW, depth + 1),
      ];
    }
  }

  // 3) Low-crossing X-cut fallback: handles cases where a full-width heading or single
  //    spanning line sits tightly above a multi-column body without a large Y-gap,
  //    or where a single noisy OCR line accidentally crosses the column gutter.
  if (zoneW > pageW * 0.48 && items.length >= 10) {
    const lineRows = buildLinesFromItems(items, 1.35, Math.max(12, bodyFontH * 1.4));
    const wideRows = lineRows.filter(
      (l) => l.xmax - l.xmin > zoneW * 0.52 || l.avgFontH >= bodyFontH * 1.32
    );

    if (wideRows.length > 0 && wideRows.length < lineRows.length * 0.45) {
      const bodyOnly = items.filter((it) => {
        const itMidY = (it.ymin + it.ymax) / 2;
        return !wideRows.some(
          (w) => itMidY >= w.ymin - 1 && itMidY <= w.ymax + 1 && it.xmin >= w.xmin - 1 && it.xmax <= w.xmax + 1
        );
      });

      if (bodyOnly.length >= 6) {
        const bodyXGaps = findEmptyIntervals(
          bodyOnly.map((it) => ({ start: it.xmin, end: it.xmax })),
          minGutter
        ).filter((g) => {
          const rel = (g.start + g.end) / 2 - zoneMinX;
          return rel > zoneW * 0.14 && rel < zoneW * 0.86;
        });

        if (bodyXGaps.length > 0) {
          // Separate spanning rows above/below the multi-column band
          const bodyMinY = Math.min(...bodyOnly.map((it) => it.ymin));
          const bodyMaxY = Math.max(...bodyOnly.map((it) => it.ymax));
          const topSpan = items.filter(
            (it) => (it.ymin + it.ymax) / 2 < bodyMinY && !bodyOnly.includes(it)
          );
          const botSpan = items.filter(
            (it) => (it.ymin + it.ymax) / 2 > bodyMaxY && !bodyOnly.includes(it)
          );
          const midSpan = items.filter(
            (it) => !bodyOnly.includes(it) && !topSpan.includes(it) && !botSpan.includes(it)
          );

          // Only accept if at least one spanning header/footer actually caused the blockage
          if (topSpan.length > 0 || botSpan.length > 0) {
            const result: PositionedPdfItem[][] = [];
            if (topSpan.length > 0) {
              result.push(...partitionIntoColumnLeaves(topSpan, bodyFontH, pageW, depth + 1));
            }
            result.push(...partitionIntoColumnLeaves(bodyOnly, bodyFontH, pageW, depth + 1));
            if (midSpan.length > 0) {
              result.push(...partitionIntoColumnLeaves(midSpan, bodyFontH, pageW, depth + 1));
            }
            if (botSpan.length > 0) {
              result.push(...partitionIntoColumnLeaves(botSpan, bodyFontH, pageW, depth + 1));
            }
            return result;
          }

          // Fallback: if spanning line(s) are strictly interleaved horizontally inside the column body,
          // partition bodyOnly into left->right columns directly and keep interleaved wide lines separate.
          const cuts = [
            zoneMinX - 1,
            ...bodyXGaps.map((g) => (g.start + g.end) / 2).sort((a, b) => a - b),
            zoneMaxX + 1,
          ];
          const cols: PositionedPdfItem[][] = [];
          for (let i = 0; i < cuts.length - 1; i++) {
            const slice = bodyOnly.filter((it) => {
              const mid = (it.xmin + it.xmax) / 2;
              return mid >= cuts[i] && mid < cuts[i + 1];
            });
            if (slice.length > 0) cols.push(slice);
          }
          if (cols.length >= 2) {
            return [...cols, midSpan].filter((c) => c.length > 0);
          }
        }
      }
    }

    // Even if there were no wide lines (e.g., 1-2 tight OCR fragments bridging a gutter),
    // try a bin-based ink density valley detector across 200 horizontal bins.
    const bins = 200;
    const coverage = new Int32Array(bins);
    for (const row of lineRows) {
      const b0 = Math.max(0, Math.floor(((row.xmin - zoneMinX) / zoneW) * bins));
      const b1 = Math.min(bins - 1, Math.ceil(((row.xmax - zoneMinX) / zoneW) * bins));
      for (let b = b0; b <= b1; b++) coverage[b] += 1;
    }

    const totalRows = Math.max(1, lineRows.length);
    const maxAllowedCrossing = Math.max(1, Math.floor(totalRows * 0.08));
    const lowBins: Array<{ start: number; end: number }> = [];
    let runStart = -1;
    for (let b = Math.floor(bins * 0.14); b <= Math.floor(bins * 0.86); b++) {
      if (coverage[b] <= maxAllowedCrossing) {
        if (runStart < 0) runStart = b;
      } else if (runStart >= 0) {
        lowBins.push({ start: runStart, end: b - 1 });
        runStart = -1;
      }
    }
    if (runStart >= 0) lowBins.push({ start: runStart, end: Math.floor(bins * 0.86) });

    const validValleys = lowBins.filter((v) => ((v.end - v.start + 1) / bins) * zoneW >= minGutter);
    if (validValleys.length > 0) {
      const cuts = [
        zoneMinX - 1,
        ...validValleys.map((v) => zoneMinX + (((v.start + v.end + 1) / 2) / bins) * zoneW),
        zoneMaxX + 1,
      ];
      const cols: PositionedPdfItem[][] = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        const colItems = items.filter((it) => {
          const mid = (it.xmin + it.xmax) / 2;
          return mid >= cuts[i] && mid < cuts[i + 1];
        });
        if (colItems.length >= 2) {
          cols.push(colItems);
        }
      }
      if (cols.length >= 2) {
        return cols.flatMap((c) => partitionIntoColumnLeaves(c, bodyFontH, pageW, depth + 1));
      }
    }
  }

  return [items];
}

function joinLinesPreservingHyphens(lines: PositionedPdfLine[]): string {
  let joined = "";
  for (const rawLine of lines) {
    const lineText = rawLine.text.trim();
    if (!lineText) continue;
    if (!joined) {
      joined = lineText;
    } else if (/[A-Za-zÀ-ÿ]-$/.test(joined) && /^[a-zà-ÿ]/.test(lineText)) {
      // Only remove hyphenation when a word was literally broken across lines
      joined = joined.slice(0, -1) + lineText;
    } else {
      joined += " " + lineText;
    }
  }
  return joined;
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
  const [va, vb, vc, vd, ve, vf] = baseViewport.transform;
  const project = (px: number, py: number): [number, number] => [
    va * px + vc * py + ve,
    vb * px + vd * py + vf,
  ];

  for (const item of items) {
    const str = item.str ?? "";
    if (!str.trim()) continue;
    const t = item.transform;
    if (!t || t.length < 6) continue;

    const fontH = Math.max(
      Math.abs(item.height || 0),
      Math.hypot(t[2], t[3]),
      Math.hypot(t[0], t[1]),
      6
    );
    // Trust real PDF item.width whenever present so we never artificially inflate text into gutters
    const itemW =
      item.width && item.width > 0 ? item.width : str.length * fontH * 0.42;
    const tx = t[4];
    const ty = t[5];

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

  const bodyFontH = computeBodyFontHeight(positioned);
  const columnLeaves = partitionIntoColumnLeaves(positioned, bodyFontH, pageW);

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

  let globalLineNum = 0;

  for (const leafItems of columnLeaves) {
    const lines = buildLinesFromItems(leafItems, 2.8, 42);
    if (lines.length === 0) continue;

    // Estimate this column's natural left margin and width from its lines
    const sortedLefts = lines.map((l) => l.xmin).sort((a, b) => a - b);
    const colLeftX = sortedLefts[Math.min(sortedLefts.length - 1, Math.floor(sortedLefts.length * 0.15))];
    const colRightX = Math.max(...lines.map((l) => l.xmax));
    const colWidth = Math.max(1, colRightX - colLeftX);
    const leafStartBlockIdx = blocks.length;

    for (const line of lines) {
      globalLineNum += 1;
      const prev = blocks.length > leafStartBlockIdx ? blocks[blocks.length - 1] : undefined;

      if (prev) {
        const lastLine = prev.lines[prev.lines.length - 1];
        const verticalGap = line.ymin - lastLine.ymax;
        const maxFont = Math.max(prev.avgFontH, line.avgFontH);
        const minFont = Math.max(1, Math.min(prev.avgFontH, line.avgFontH));
        const fontRatio = maxFont / minFont;

        const closeVertically =
          verticalGap >= -prev.avgFontH * 0.45 && verticalGap <= prev.avgFontH * 0.85;
        const notTooLong = prev.lines.length < 22;

        // Detect first-line indent starting a new paragraph inside the same column
        const currIndent = line.xmin - colLeftX;
        const lastIndent = lastLine.xmin - colLeftX;
        const isNewIndentedParagraph =
          currIndent >= minFont * 0.72 &&
          lastIndent < minFont * 0.45 &&
          (lastLine.xmax - lastLine.xmin < colWidth * 0.9 ||
            /[.!?。！？:]$/.test(lastLine.text.trim()));

        // Detect short terminating line (end of paragraph, heading, or stat line)
        const prevEndedShortLine =
          lastLine.xmax - lastLine.xmin < colWidth * 0.76 &&
          /[.!?。！？:]$/.test(lastLine.text.trim());

        // Detect standalone heading/short label before or after body text
        const prevLooksLikeHeading =
          prev.lines.length === 1 &&
          lastLine.text.trim().length <= 64 &&
          !/[,;]$/.test(lastLine.text.trim()) &&
          (lastLine.text.trim() === lastLine.text.trim().toUpperCase() ||
            /^\d+\.\s+[A-Z]/.test(lastLine.text.trim())) &&
          /[A-Za-zÀ-ÿ]/.test(lastLine.text);

        if (
          closeVertically &&
          fontRatio < 1.2 &&
          notTooLong &&
          !isNewIndentedParagraph &&
          !prevEndedShortLine &&
          !prevLooksLikeHeading
        ) {
          prev.lines.push(line);
          prev.endLine = globalLineNum;
          prev.xmin = Math.min(prev.xmin, line.xmin);
          prev.ymin = Math.min(prev.ymin, line.ymin);
          prev.xmax = Math.max(prev.xmax, line.xmax);
          prev.ymax = Math.max(prev.ymax, line.ymax);
          continue;
        }
      }

      blocks.push({
        lines: [line],
        startLine: globalLineNum,
        endLine: globalLineNum,
        xmin: line.xmin,
        ymin: line.ymin,
        xmax: line.xmax,
        ymax: line.ymax,
        avgFontH: line.avgFontH,
      });
    }
  }

  return blocks.map((block, idx) => {
    const joinedText = joinLinesPreservingHyphens(block.lines);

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
