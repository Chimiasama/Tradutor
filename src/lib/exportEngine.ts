import { Capacitor } from "@capacitor/core";
import { downloadFile, type DownloadResult } from "./download";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { jsPDF } from "jspdf";
import JSZip from "jszip";
import { renderTranslatedImageOverlay } from "./canvasExport";
import {
  fileToOptimizedJpegDataUrl,
  renderPdfPageToDataUrl,
  type LoadedDocumentSource,
} from "./documentEngine";
import { getDisplayTranslation } from "./reviewEngine";
import {
  getLanguageLabel,
  type TranslatedPage,
  type TranslatedSegment,
  type TranslationProject,
} from "../types/translation";

function sanitizeFilename(name: string): string {
  return (name || "documento")
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, "_")
    .slice(0, 80);
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function measureImageDimensions(
  src: string,
  errorLabel: string
): Promise<{ w: number; h: number }> {
  return new Promise<{ w: number; h: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const dims = { w: img.naturalWidth || 1240, h: img.naturalHeight || 1754 };
      img.src = "";
      resolve(dims);
    };
    img.onerror = () => {
      img.src = "";
      reject(new Error(errorLabel));
    };
    img.src = src;
  });
}

async function getRawPageVisualDataUrl(
  page: TranslatedPage,
  source?: LoadedDocumentSource,
  maxDimension = 1800,
  quality = 0.9
): Promise<string | null> {
  // Prefer rendering fresh page directly from the live PDF source when available
  if (source?.pdfDoc) {
    const pdfPage = await source.pdfDoc.getPage(page.pageNumber);
    try {
      return await renderPdfPageToDataUrl(pdfPage, maxDimension, quality);
    } finally {
      pdfPage.cleanup();
    }
  }

  if (source?.kind === "manga_image" && source.imageFiles) {
    const file = source.imageFiles[page.pageNumber - 1];
    if (file) {
      return fileToOptimizedJpegDataUrl(file, maxDimension, quality);
    }
  }

  if (page.imageDataUrl) return page.imageDataUrl;
  return null;
}

function wrapTextForCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split("\n");
  const allLines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      allLines.push("");
      continue;
    }
    let currentLine = "";
    const tokens = para.split(/(\s+)/);
    for (const token of tokens) {
      const test = currentLine + token;
      if (ctx.measureText(test).width <= maxWidth) {
        currentLine = test;
      } else {
        if (currentLine.trim()) allLines.push(currentLine.trimEnd());
        if (ctx.measureText(token.trim()).width > maxWidth) {
          let partial = "";
          for (const ch of token.trimStart()) {
            if (ctx.measureText(partial + ch).width > maxWidth && partial) {
              allLines.push(partial);
              partial = ch;
            } else {
              partial += ch;
            }
          }
          currentLine = partial;
        } else {
          currentLine = token.trimStart();
        }
      }
    }
    if (currentLine.trim()) allLines.push(currentLine.trimEnd());
  }

  return allLines;
}

function renderTextPageToDataUrls(
  projectTitle: string,
  page: TranslatedPage
): string[] {
  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN_X = 96;
  const MARGIN_TOP = 104;
  const MARGIN_BOTTOM = 110;
  const MAX_TEXT_W = PAGE_W - MARGIN_X * 2;

  const sheets: string[] = [];
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];

  let cursorY = MARGIN_TOP;
  let sheetSubIndex = 1;

  const startNewSheet = () => {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    ctx.fillStyle = "#64748B";
    ctx.font = '500 20px "DM Sans", sans-serif';
    ctx.textBaseline = "top";
    ctx.fillText(
      `${projectTitle} — Página ${page.pageNumber}${sheetSubIndex > 1 ? ` (cont. ${sheetSubIndex})` : ""}`,
      MARGIN_X,
      46
    );
    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, 80);
    ctx.lineTo(PAGE_W - MARGIN_X, 80);
    ctx.stroke();

    cursorY = MARGIN_TOP;
  };

  const finalizeSheet = () => {
    ctx.fillStyle = "#94A3B8";
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillText(`Página ${page.pageNumber}`, MARGIN_X, PAGE_H - 64);
    sheets.push(canvas.toDataURL("image/jpeg", 0.9));
  };

  startNewSheet();

  for (const seg of page.segments) {
    const translated = getDisplayTranslation(seg);
    ctx.font = '400 27px "DM Sans", sans-serif';
    const lines = wrapTextForCanvas(ctx, translated, MAX_TEXT_W);
    const lineHeight = 40;

    for (const line of lines) {
      if (cursorY + lineHeight > PAGE_H - MARGIN_BOTTOM) {
        finalizeSheet();
        sheetSubIndex += 1;
        startNewSheet();
        ctx.font = '400 27px "DM Sans", sans-serif';
      }
      ctx.fillStyle = "#0F172A";
      ctx.textBaseline = "top";
      ctx.fillText(line, MARGIN_X, cursorY);
      cursorY += lineHeight;
    }

    cursorY += 22;
  }

  finalizeSheet();
  canvas.width = 0;
  canvas.height = 0;
  return sheets;
}

export async function exportTranslatedDocx(
  project: TranslationProject
): Promise<DownloadResult> {
  const donePages = project.pages.filter((p) => p.status === "done" && !p.illustrationOnly);
  if (donePages.length === 0) {
    throw new Error("Nenhuma página traduzida disponível para exportar.");
  }

  const children: Paragraph[] = [
    new Paragraph({
      text: project.title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `${getLanguageLabel(
            project.confirmedSourceLanguage || project.sourceLanguage
          )} → ${getLanguageLabel(project.targetLanguage)} · ${donePages.length} página(s) traduzida(s)`,
          color: "64748B",
          size: 20,
        }),
      ],
      spacing: { after: 320 },
    }),
  ];

  for (const page of donePages) {
    if (donePages.length > 1) {
      children.push(
        new Paragraph({
          text: `Página ${page.pageNumber}`,
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 240, after: 120 },
        })
      );
    }

    for (const seg of page.segments) {
      const text = getDisplayTranslation(seg);
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text,
              size: 24,
            }),
          ],
          spacing: { after: 160 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });

  const blob = await Packer.toBlob(doc);
  return downloadFile(blob, `${sanitizeFilename(project.title)}-traduzido.docx`);
}

function appendSearchablePage(pdf: jsPDF, page: TranslatedPage): void {
  let y = 60;
  pdf.setFontSize(16);
  pdf.text(`Página ${page.pageNumber}`, 42, y);
  pdf.setFontSize(12);
  y += 30;

  for (const segment of page.segments) {
    const lines = pdf.splitTextToSize(
      getDisplayTranslation(segment),
      pdf.internal.pageSize.getWidth() - 84
    ) as string[];
    for (const line of lines) {
      if (y > pdf.internal.pageSize.getHeight() - 48) {
        pdf.addPage("a4", "portrait");
        y = 60;
      }
      pdf.text(line, 42, y);
      y += 17;
    }
    y += 12;
  }
}

function isLatin1Safe(text: string): boolean {
  return /^[\x09\x0A\x0D\x20-\x7E\xA0-\xFF]*$/.test(text);
}

/**
 * Embeds an invisible searchable OCR text layer on top of the visual PDF page
 * at each segment's exact box2d coordinates, so the exported PDF preserves
 * original layout/images AND exposes updated searchable translated OCR text.
 */
function embedInvisibleOcrLayer(
  pdf: jsPDF,
  segments: TranslatedSegment[],
  ptW: number,
  ptH: number
): void {
  for (const seg of segments) {
    const text = getDisplayTranslation(seg).trim();
    if (!text || !isLatin1Safe(text)) continue;

    if (seg.box2d && seg.box2d.length >= 4) {
      const [ymin, xmin, ymax, xmax] = seg.box2d;
      const boxX = Math.max(4, (xmin / 1000) * ptW);
      const boxY = Math.max(8, (ymin / 1000) * ptH);
      const boxW = Math.max(24, ((xmax - xmin) / 1000) * ptW);
      const boxH = Math.max(10, ((ymax - ymin) / 1000) * ptH);

      const fontSize = Math.max(7, Math.min(18, Math.round(boxH * 0.55)));
      pdf.setFontSize(fontSize);
      const lines = pdf.splitTextToSize(text, boxW) as string[];
      const lineStep = Math.max(8, Math.min(fontSize * 1.15, boxH / Math.max(1, lines.length)));

      lines.forEach((line, idx) => {
        const baselineY = Math.min(ptH - 4, boxY + fontSize + idx * lineStep);
        pdf.text(line, boxX, baselineY, { renderingMode: "invisible" });
      });
    }
  }
}

export async function exportTranslatedPdf(
  project: TranslationProject,
  source?: LoadedDocumentSource,
  onProgress?: (current: number, total: number) => void,
  onStatusMessage?: (message: string) => void
): Promise<DownloadResult> {
  const donePages = project.pages.filter((p) => p.status === "done");
  if (donePages.length === 0) {
    throw new Error("Nenhuma página traduzida disponível para exportar.");
  }

  const isNative = Capacitor.isNativePlatform();
  const useCompactQuality = isNative || donePages.length > 25;
  const maxDim = useCompactQuality ? 1350 : 1800;
  const rawQuality = useCompactQuality ? 0.8 : 0.9;
  const outQuality = useCompactQuality ? 0.8 : 0.91;
  const yieldDelayMs = isNative ? 8 : 0;

  let pdf: jsPDF | null = null;

  for (let i = 0; i < donePages.length; i++) {
    const page = donePages[i];
    onProgress?.(i + 1, donePages.length);

    // Illustration-only pages: keep original artwork untouched (no overlay, no OCR layer)
    if (page.illustrationOnly) {
      const rawArtworkUrl = await getRawPageVisualDataUrl(page, source, maxDim, rawQuality);
      if (rawArtworkUrl) {
        const dims = await measureImageDimensions(
          rawArtworkUrl,
          "Falha ao medir ilustração para PDF."
        );

        const orientation = dims.w > dims.h ? "landscape" : "portrait";
        const ptW = Math.round(dims.w * 0.48);
        const ptH = Math.round(dims.h * 0.48);

        if (!pdf) {
          pdf = new jsPDF({
            orientation,
            unit: "pt",
            format: [ptW, ptH],
            compress: true,
          });
        } else {
          pdf.addPage([ptW, ptH], orientation);
        }

        const format = rawArtworkUrl.startsWith("data:image/png") ? "PNG" : "JPEG";
        const bytes = dataUrlToUint8Array(rawArtworkUrl);
        pdf.addImage(bytes, format, 0, 0, ptW, ptH, `p${page.pageNumber}`, "NONE");
      }
      await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
      continue;
    }

    const hasPositionedRegions = page.segments.some((segment) => Boolean(segment.box2d));
    const rawVisualUrl = hasPositionedRegions
      ? await getRawPageVisualDataUrl(page, source, maxDim, rawQuality)
      : null;

    // Layout-preserving PDF / Scanned PDF / Manga path:
    // Keeps original images, diagrams, tables, and colors while replacing text in-place
    // AND embeds an updated invisible OCR text layer for search & copy.
    if (rawVisualUrl) {
      const composited = await renderTranslatedImageOverlay(
        rawVisualUrl,
        page.segments,
        "image/jpeg",
        outQuality
      );

      const dims = await measureImageDimensions(
        composited,
        "Falha ao medir página para PDF."
      );

      const orientation = dims.w > dims.h ? "landscape" : "portrait";
      const ptW = Math.round(dims.w * 0.48);
      const ptH = Math.round(dims.h * 0.48);

      if (!pdf) {
        pdf = new jsPDF({
          orientation,
          unit: "pt",
          format: [ptW, ptH],
          compress: true,
        });
      } else {
        pdf.addPage([ptW, ptH], orientation);
      }

      const bytes = dataUrlToUint8Array(composited);
      pdf.addImage(bytes, "JPEG", 0, 0, ptW, ptH, `p${page.pageNumber}`, "NONE");
      embedInvisibleOcrLayer(pdf, page.segments, ptW, ptH);

      await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
      continue;
    }

    // Pure text documents (.docx / pasted text / PDFs without visual source attached)
    const searchable = page.segments.every((segment) =>
      isLatin1Safe(getDisplayTranslation(segment))
    );
    if (searchable) {
      if (pdf) pdf.addPage("a4", "portrait");
      else pdf = new jsPDF({ unit: "pt", format: "a4", compress: true });
      appendSearchablePage(pdf, page);
      await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
      continue;
    }

    const sheetDataUrls = renderTextPageToDataUrls(project.title, page);
    for (let sIdx = 0; sIdx < sheetDataUrls.length; sIdx++) {
      const dataUrl = sheetDataUrls[sIdx];
      const dims = await measureImageDimensions(
        dataUrl,
        "Falha ao medir página para PDF."
      );

      const orientation = dims.w > dims.h ? "landscape" : "portrait";
      const ptW = Math.round(dims.w * 0.48);
      const ptH = Math.round(dims.h * 0.48);

      if (!pdf) {
        pdf = new jsPDF({
          orientation,
          unit: "pt",
          format: [ptW, ptH],
          compress: true,
        });
      } else {
        pdf.addPage([ptW, ptH], orientation);
      }

      const bytes = dataUrlToUint8Array(dataUrl);
      pdf.addImage(bytes, "JPEG", 0, 0, ptW, ptH, `p${page.pageNumber}s${sIdx}`, "NONE");
    }

    await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
  }

  if (!pdf) {
    throw new Error("Não foi possível gerar páginas para o PDF.");
  }

  onStatusMessage?.("Finalizando arquivo PDF...");
  await new Promise((resolve) => setTimeout(resolve, 16));
  const blob = pdf.output("blob");
  pdf = null;

  return downloadFile(
    blob,
    `${sanitizeFilename(project.title)}-traduzido.pdf`,
    (written, total) => {
      if (total > 0) {
        const pct = Math.min(100, Math.round((written / total) * 100));
        onStatusMessage?.(`Salvando PDF em Downloads (${pct}%)...`);
      }
    }
  );
}

export async function exportTranslatedImagesZip(
  project: TranslationProject,
  source?: LoadedDocumentSource,
  onProgress?: (current: number, total: number) => void,
  onStatusMessage?: (message: string) => void
): Promise<DownloadResult> {
  const donePages = project.pages.filter((p) => p.status === "done");
  if (donePages.length === 0) {
    throw new Error("Nenhuma página traduzida disponível para montar a pasta.");
  }

  const isNative = Capacitor.isNativePlatform();
  const useJpegForLarge = isNative || donePages.length > 25;
  const maxDim = useJpegForLarge ? 1400 : 1800;
  const quality = useJpegForLarge ? 0.82 : 0.9;
  const yieldDelayMs = isNative ? 8 : 0;

  const zip = new JSZip();
  const folderName = `${sanitizeFilename(project.title)}_traduzido`;
  const folder = zip.folder(folderName);
  if (!folder) throw new Error("Falha ao criar pasta ZIP.");

  let textSummary = `${project.title}\n${getLanguageLabel(
    project.confirmedSourceLanguage || project.sourceLanguage
  )} -> ${getLanguageLabel(project.targetLanguage)}\n\n`;

  const padLen = Math.max(3, String(project.totalPages).length);

  for (let i = 0; i < donePages.length; i++) {
    const page = donePages[i];
    onProgress?.(i + 1, donePages.length);

    const pageIndexLabel = String(page.pageNumber).padStart(padLen, "0");

    if (page.illustrationOnly) {
      const rawArtworkUrl = await getRawPageVisualDataUrl(page, source, maxDim, quality);
      if (rawArtworkUrl) {
        const ext = rawArtworkUrl.startsWith("data:image/png") ? "png" : "jpg";
        folder.file(
          `pagina-${pageIndexLabel}-ilustracao.${ext}`,
          dataUrlToUint8Array(rawArtworkUrl)
        );
      }
      await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
      continue;
    }

    textSummary += `=== PÁGINA ${page.pageNumber} ===\n`;
    for (const seg of page.segments) {
      textSummary += `${getDisplayTranslation(seg)}\n\n`;
    }

    const rawUrl = page.segments.some((segment) => segment.box2d)
      ? await getRawPageVisualDataUrl(page, source, maxDim, quality)
      : undefined;
    if (rawUrl) {
      const mime = useJpegForLarge ? "image/jpeg" : "image/png";
      const ext = useJpegForLarge ? "jpg" : "png";
      const composited = await renderTranslatedImageOverlay(rawUrl, page.segments, mime, quality);
      folder.file(`pagina-${pageIndexLabel}-traduzida.${ext}`, dataUrlToUint8Array(composited));
    } else {
      const sheets = renderTextPageToDataUrls(project.title, page);
      sheets.forEach((sheetUrl, sIdx) => {
        const suffix = sheets.length > 1 ? `-parte-${sIdx + 1}` : "";
        folder.file(
          `pagina-${pageIndexLabel}${suffix}-traduzida.jpg`,
          dataUrlToUint8Array(sheetUrl)
        );
      });
    }

    await new Promise((resolve) => setTimeout(resolve, yieldDelayMs));
  }

  folder.file("traducao-completa.txt", textSummary);

  onStatusMessage?.("Compactando pasta ZIP...");
  await new Promise((resolve) => setTimeout(resolve, 16));
  const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
  return downloadFile(zipBlob, `${folderName}.zip`, (written, total) => {
    if (total > 0) {
      const pct = Math.min(100, Math.round((written / total) * 100));
      onStatusMessage?.(`Salvando ZIP em Downloads (${pct}%)...`);
    }
  });
}
