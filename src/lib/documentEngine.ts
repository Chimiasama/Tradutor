import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import mammoth from "mammoth";
import type { DocumentKind } from "../types/translation";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParagraphChunk {
  paragraphIndex: number;
  lineRange: string;
  text: string;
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
  imageBase64?: string;
  mimeType?: string;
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

export async function extractSinglePagePayload(
  source: LoadedDocumentSource,
  pageNumber: number,
  forceScanOcr: boolean
): Promise<ExtractedPagePayload> {
  if (source.kind === "manga_image" && source.imageFiles) {
    const file = source.imageFiles[pageNumber - 1];
    if (!file) throw new Error(`Imagem da página ${pageNumber} não encontrada.`);
    const dataUrl = await fileToOptimizedJpegDataUrl(file, 1800, 0.88);
    return {
      mode: "ocr_vision",
      imageBase64: dataUrl,
      mimeType: "image/jpeg",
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
      if (!forceScanOcr) {
        const textContent = await page.getTextContent();
        const items = textContent.items as Array<{
          str: string;
          transform: number[];
          hasEOL?: boolean;
        }>;

        // Reconstruct lines by Y coordinate and group into paragraphs
        const lines: string[] = [];
        let currentLine = "";
        let lastY: number | null = null;

        for (const item of items) {
          const y = item.transform?.[5] ?? 0;
          const str = item.str ?? "";
          if (lastY !== null && Math.abs(y - lastY) > 6) {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = str;
          } else {
            currentLine += (currentLine && str && !currentLine.endsWith(" ") ? " " : "") + str;
          }
          lastY = y;
          if (item.hasEOL && currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = "";
            lastY = null;
          }
        }
        if (currentLine.trim()) lines.push(currentLine.trim());

        const meaningfulChars = lines.join("").replace(/\s+/g, "").length;
        if (meaningfulChars >= 35) {
          // Group lines into logical paragraphs (every 4-6 lines or on short sentence endings)
          const paragraphs: ParagraphChunk[] = [];
          let buffer: string[] = [];
          let startLine = 1;

          lines.forEach((line, idx) => {
            const lineNum = idx + 1;
            buffer.push(line);
            const endsParagraph =
              buffer.length >= 6 ||
              (buffer.length >= 2 && /[.!?。！？]$/.test(line) && line.length < 75);

            if (endsParagraph || idx === lines.length - 1) {
              paragraphs.push({
                paragraphIndex: paragraphs.length + 1,
                lineRange: startLine === lineNum ? `${startLine}` : `${startLine}-${lineNum}`,
                text: buffer.join(" "),
              });
              buffer = [];
              startLine = lineNum + 1;
            }
          });

          return {
            mode: "text",
            paragraphs,
          };
        }
      }

      // Scanned PDF page (or user forced OCR): render only this single page and release memory right after
      const baseViewport = page.getViewport({ scale: 1 });
      const targetScale = Math.min(2.0, Math.max(1.2, 1500 / Math.max(baseViewport.width, baseViewport.height)));
      const viewport = page.getViewport({ scale: targetScale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Não foi possível criar canvas para OCR da página.");

      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
        canvas,
      }).promise;

      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      canvas.width = 0;
      canvas.height = 0;

      return {
        mode: "ocr_vision",
        imageBase64: dataUrl,
        mimeType: "image/jpeg",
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
