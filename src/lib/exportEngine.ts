import { downloadFile } from "./download";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { jsPDF } from "jspdf";
import JSZip from "jszip";
import { renderTranslatedImageOverlay } from "./canvasExport";
import { fileToOptimizedJpegDataUrl, type LoadedDocumentSource } from "./documentEngine";
import { getDisplayTranslation } from "./reviewEngine";
import { getLanguageLabel, type TranslatedPage, type TranslationProject } from "../types/translation";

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

async function getRawPageVisualDataUrl(
  page: TranslatedPage,
  source?: LoadedDocumentSource
): Promise<string | null> {
  if (page.imageDataUrl) return page.imageDataUrl;
  if (!source) return null;

  if (source.kind === "manga_image" && source.imageFiles) {
    const file = source.imageFiles[page.pageNumber - 1];
    if (!file) return null;
    return fileToOptimizedJpegDataUrl(file, 1800, 0.9);
  }

  if (source.pdfDoc) {
    const pdfPage = await source.pdfDoc.getPage(page.pageNumber);
    try {
      const baseViewport = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(2.0, Math.max(1.2, 1500 / Math.max(baseViewport.width, baseViewport.height)));
      const viewport = pdfPage.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
      const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
      canvas.width = 0;
      canvas.height = 0;
      return dataUrl;
    } finally {
      pdfPage.cleanup();
    }
  }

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
    // Split preserving spaces so both CJK (no spaces) and Latin/Cyrillic wrap cleanly
    const tokens = para.split(/(\s+)/);
    for (const token of tokens) {
      const test = currentLine + token;
      if (ctx.measureText(test).width <= maxWidth) {
        currentLine = test;
      } else {
        if (currentLine.trim()) allLines.push(currentLine.trimEnd());
        if (ctx.measureText(token.trim()).width > maxWidth) {
          // Character-level wrap for CJK or ultra-long words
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

    // Subtle header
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

    cursorY += 22; // Paragraph gap
  }

  finalizeSheet();
  canvas.width = 0;
  canvas.height = 0;
  return sheets;
}

export async function exportTranslatedDocx(project: TranslationProject): Promise<void> {
  const donePages = project.pages.filter((p) => p.status === "done");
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
  await downloadFile(blob, `${sanitizeFilename(project.title)}-traduzido.docx`);
}

function appendSearchablePage(pdf: jsPDF, page: TranslatedPage): void {
  let y = 60;
  pdf.setFontSize(16);
  pdf.text(`Página ${page.pageNumber}`, 42, y);
  pdf.setFontSize(12);
  y += 30;

  for (const segment of page.segments) {
    const lines = pdf.splitTextToSize(getDisplayTranslation(segment), pdf.internal.pageSize.getWidth() - 84) as string[];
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

export async function exportTranslatedPdf(
  project: TranslationProject,
  source?: LoadedDocumentSource,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  const donePages = project.pages.filter((p) => p.status === "done");
  if (donePages.length === 0) {
    throw new Error("Nenhuma página traduzida disponível para exportar.");
  }

  let pdf: jsPDF | null = null;

  for (let i = 0; i < donePages.length; i++) {
    const page = donePages[i];
    onProgress?.(i + 1, donePages.length);

    const searchable = !page.segments.some((segment) => segment.box2d) &&
      page.segments.every((segment) => /^[\x09\x0A\x0D\x20-\x7E\xA0-\xFF]*$/.test(getDisplayTranslation(segment)));
    if (searchable) {
      if (pdf) pdf.addPage("a4", "portrait");
      else pdf = new jsPDF({ unit: "pt", format: "a4", compress: true });
      appendSearchablePage(pdf, page);
      continue;
    }

    let sheetDataUrls: string[] = [];

    if (page.segments.some((segment) => segment.box2d)) {
      const rawUrl = await getRawPageVisualDataUrl(page, source);
      if (rawUrl) {
        const composited = await renderTranslatedImageOverlay(
          rawUrl,
          page.segments,
          "image/jpeg",
          0.9
        );
        sheetDataUrls = [composited];
      }
    }

    if (sheetDataUrls.length === 0) {
      sheetDataUrls = renderTextPageToDataUrls(project.title, page);
    }

    for (const dataUrl of sheetDataUrls) {
      const dims = await new Promise<{ w: number; h: number }>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 1240, h: img.naturalHeight || 1754 });
        img.onerror = () => reject(new Error("Falha ao medir página para PDF."));
        img.src = dataUrl;
      });

      const orientation = dims.w > dims.h ? "landscape" : "portrait";
      // Convert pixels at ~150dpi to pt (72/150 = 0.48)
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

      pdf.addImage(dataUrl, "JPEG", 0, 0, ptW, ptH, undefined, "FAST");
    }

    // Yield briefly so UI remains responsive on large batches
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (!pdf) {
    throw new Error("Não foi possível gerar páginas para o PDF.");
  }

  const blob = pdf.output("blob");
  await downloadFile(blob, `${sanitizeFilename(project.title)}-traduzido.pdf`);
}

export async function exportTranslatedImagesZip(
  project: TranslationProject,
  source?: LoadedDocumentSource,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  const donePages = project.pages.filter((p) => p.status === "done");
  if (donePages.length === 0) {
    throw new Error("Nenhuma página traduzida disponível para montar a pasta.");
  }

  const zip = new JSZip();
  const folderName = `${sanitizeFilename(project.title)}_traduzido`;
  const folder = zip.folder(folderName);
  if (!folder) throw new Error("Falha ao criar pasta ZIP.");

  let textSummary = `${project.title}\n${getLanguageLabel(
    project.confirmedSourceLanguage || project.sourceLanguage
  )} -> ${getLanguageLabel(project.targetLanguage)}\n\n`;

  const padLen = Math.max(3, String(project.totalPages).length);
  const useJpegForLarge = donePages.length > 25;

  for (let i = 0; i < donePages.length; i++) {
    const page = donePages[i];
    onProgress?.(i + 1, donePages.length);

    const pageIndexLabel = String(page.pageNumber).padStart(padLen, "0");
    textSummary += `=== PÁGINA ${page.pageNumber} ===\n`;
    for (const seg of page.segments) {
      textSummary += `${getDisplayTranslation(seg)}\n\n`;
    }

    const rawUrl = page.segments.some((segment) => segment.box2d)
      ? await getRawPageVisualDataUrl(page, source)
      : undefined;
    if (rawUrl) {
      const mime = useJpegForLarge ? "image/jpeg" : "image/png";
      const ext = useJpegForLarge ? "jpg" : "png";
      const composited = await renderTranslatedImageOverlay(rawUrl, page.segments, mime, 0.92);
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

    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  folder.file("traducao-completa.txt", textSummary);

  const zipBlob = await zip.generateAsync({ type: "blob" });
  await downloadFile(zipBlob, `${folderName}.zip`);
}
