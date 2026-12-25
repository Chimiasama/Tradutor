import type { TranslatedSegment } from "../types/translation";

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      if (lines.length > 0) lines.push("");
      continue;
    }

    const tokens = trimmed.split(/(\s+)/);
    let currentLine = "";

    for (const token of tokens) {
      const test = currentLine + token;
      if (ctx.measureText(test).width <= maxWidth) {
        currentLine = test;
      } else {
        if (currentLine.trim()) lines.push(currentLine.trimEnd());
        const cleanToken = token.trimStart();
        if (ctx.measureText(cleanToken).width > maxWidth) {
          let partial = "";
          for (const ch of cleanToken) {
            if (ctx.measureText(partial + ch).width > maxWidth && partial) {
              lines.push(partial);
              partial = ch;
            } else {
              partial += ch;
            }
          }
          currentLine = partial;
        } else {
          currentLine = cleanToken;
        }
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trimEnd());
  }

  return lines.length > 0 ? lines : [text];
}

function estimateOriginalLineCount(lineRange?: string): number {
  if (!lineRange) return 1;
  const parts = lineRange.split("-").map((n) => parseInt(n.trim(), 10));
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return Math.max(1, parts[1] - parts[0] + 1);
  }
  return 1;
}

function median(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function sampleLocalBackground(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  canvasW: number,
  canvasH: number
): { fillCss: string; inkCss: string } {
  const pad = 3;
  const sx = Math.max(0, Math.floor(x - pad));
  const sy = Math.max(0, Math.floor(y - pad));
  const sw = Math.min(canvasW - sx, Math.ceil(w + pad * 2));
  const sh = Math.min(canvasH - sy, Math.ceil(h + pad * 2));

  if (sw <= 2 || sh <= 2) {
    return { fillCss: "#FFFFFF", inkCss: "#0F172A" };
  }

  try {
    const imgData = ctx.getImageData(sx, sy, sw, sh).data;
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];

    const pushPixel = (px: number, py: number) => {
      const idx = (py * sw + px) * 4;
      rs.push(imgData[idx]);
      gs.push(imgData[idx + 1]);
      bs.push(imgData[idx + 2]);
    };

    const stepX = Math.max(1, Math.floor(sw / 24));
    const stepY = Math.max(1, Math.floor(sh / 24));

    // Sample perimeter pixels around the text box (avoids text ink inside)
    for (let px = 0; px < sw; px += stepX) {
      pushPixel(px, 0);
      pushPixel(px, Math.min(sh - 1, 1));
      pushPixel(px, sh - 1);
      pushPixel(px, Math.max(0, sh - 2));
    }
    for (let py = 0; py < sh; py += stepY) {
      pushPixel(0, py);
      pushPixel(Math.min(sw - 1, 1), py);
      pushPixel(sw - 1, py);
      pushPixel(Math.max(0, sw - 2), py);
    }

    const r = median(rs);
    const g = median(gs);
    const b = median(bs);
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

    return {
      fillCss: `rgb(${r}, ${g}, ${b})`,
      inkCss: luminance > 142 ? "#0F172A" : "#F8FAFC",
    };
  } catch {
    return { fillCss: "#FFFFFF", inkCss: "#0F172A" };
  }
}

export async function renderTranslatedImageOverlay(
  imageSrc: string,
  segments: TranslatedSegment[],
  outputMime: "image/png" | "image/jpeg" = "image/png",
  quality = 0.92
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Falha ao renderizar imagem traduzida."));
    el.src = imageSrc;
  });

  const canvas = document.createElement("canvas");
  try {
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas indisponível.");

    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.src = "";

  for (const seg of segments) {
    if (!seg.box2d || seg.box2d.length < 4) continue;

    const textToDraw = (
      seg.editedTranslation !== undefined ? seg.editedTranslation : seg.translatedText
    ).trim();
    if (!textToDraw) continue;

    const [ymin, xmin, ymax, xmax] = seg.box2d;
    const rawX = (xmin / 1000) * canvas.width;
    const rawY = (ymin / 1000) * canvas.height;
    const rawW = ((xmax - xmin) / 1000) * canvas.width;
    const rawH = ((ymax - ymin) / 1000) * canvas.height;

    const isDocumentText = seg.regionType === "document_text";

    if (isDocumentText) {
      // Seamless layout-preserving text replacement for PDFs and scanned documents
      const padEraseX = Math.max(1, Math.round(canvas.width * 0.0012));
      const padEraseY = Math.max(1, Math.round(canvas.height * 0.0012));
      const x = Math.max(0, rawX - padEraseX);
      const y = Math.max(0, rawY - padEraseY);
      const w = Math.min(canvas.width - x, Math.max(16, rawW + padEraseX * 2));
      const h = Math.min(canvas.height - y, Math.max(10, rawH + padEraseY * 2));

      const { fillCss, inkCss } = sampleLocalBackground(
        ctx,
        rawX,
        rawY,
        Math.max(12, rawW),
        Math.max(10, rawH),
        canvas.width,
        canvas.height
      );

      // Erase original text region with exact local page/panel background
      ctx.save();
      ctx.fillStyle = fillCss;
      ctx.fillRect(x, y, w, h);

      // Clip text rendering strictly to this column box so translated prose never bleeds across gutters
      ctx.beginPath();
      ctx.rect(x, y, w, Math.min(canvas.height - y, h + padEraseY * 2));
      ctx.clip();

      const origLines = estimateOriginalLineCount(seg.lineRange);
      const estimatedLineH = Math.max(9, rawH / origLines);
      let fontSize = Math.max(7, Math.min(46, Math.round(estimatedLineH * 0.78)));
      const innerW = Math.max(14, w - 2);
      const maxAllowedH = h + Math.max(2, padEraseY);

      const isHeadingLike = origLines === 1 && fontSize >= 18 && textToDraw.length <= 90;
      const fontWeight = isHeadingLike ? "600" : "400";

      let lines: string[] = [];
      let lineRatio = 1.18;
      while (fontSize >= 6.5) {
        lineRatio = fontSize <= 11 ? 1.12 : 1.18;
        ctx.font = `${fontWeight} ${fontSize}px "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        lines = wrapCanvasText(ctx, textToDraw, innerW);
        const totalH = lines.length * (fontSize * lineRatio);
        if (totalH <= maxAllowedH || fontSize <= 6.5) break;
        fontSize = Math.max(6.5, fontSize - 0.5);
      }

      const lineHeight = Math.max(7.5, fontSize * lineRatio);
      const totalTextH = lines.length * lineHeight;

      ctx.fillStyle = inkCss;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";

      const startY =
        totalTextH <= h
          ? y + Math.max(0.5, (h - totalTextH) / 2)
          : y + 0.5;
      lines.forEach((line, idx) => {
        ctx.fillText(line, x + 1, startY + idx * lineHeight);
      });
      ctx.restore();
      continue;
    }

    // Manga speech bubbles / narration boxes / custom drawn regions
    const x = Math.max(4, rawX);
    const y = Math.max(4, rawY);
    const w = Math.max(70, rawW);
    const h = Math.max(36, rawH);

    const isBubble = seg.regionType === "dialogue_bubble" || seg.regionType === "narration_box";
    const padX = Math.max(8, Math.round(w * 0.08));
    const padY = Math.max(6, Math.round(h * 0.08));

    let fontSize = Math.max(12, Math.min(24, Math.round(Math.min(w, h) * 0.16)));
    let lines: string[] = [];
    while (fontSize >= 10) {
      ctx.font = `600 ${fontSize}px "DM Sans", sans-serif`;
      lines = wrapCanvasText(ctx, textToDraw, Math.max(40, w - padX * 2));
      const totalTextH = lines.length * (fontSize * 1.25);
      if (totalTextH <= h - padY * 2 || fontSize === 10) break;
      fontSize -= 1;
    }

    const lineHeight = Math.round(fontSize * 1.25);
    const boxHeight = Math.max(h, lines.length * lineHeight + padY * 2);

    ctx.save();
    ctx.beginPath();
    const radius = isBubble ? Math.min(18, Math.round(Math.min(w, boxHeight) * 0.2)) : 6;
    ctx.roundRect(x, y, w, boxHeight, radius);
    ctx.fillStyle = isBubble ? "rgba(255, 255, 255, 0.94)" : "rgba(15, 23, 42, 0.88)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isBubble ? "rgba(15, 23, 42, 0.25)" : "rgba(255, 255, 255, 0.35)";
    ctx.stroke();

    ctx.fillStyle = isBubble ? "#0F172A" : "#F8FAFC";
    ctx.textBaseline = "top";
    ctx.textAlign = "center";

    const startY = y + Math.max(padY, (boxHeight - lines.length * lineHeight) / 2);
    lines.forEach((line, idx) => {
      ctx.fillText(line, x + w / 2, startY + idx * lineHeight);
    });
    ctx.restore();
  }

    return canvas.toDataURL(outputMime, quality);
  } finally {
    img.src = "";
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function createSampleJapaneseMangaFile(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 840;
  canvas.height = 1120;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas indisponível.");

  // Paper background
  ctx.fillStyle = "#F8FAFC";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Panel 1 (Top wide)
  ctx.fillStyle = "#E2E8F0";
  ctx.fillRect(40, 40, 760, 460);
  ctx.strokeStyle = "#0F172A";
  ctx.lineWidth = 5;
  ctx.strokeRect(40, 40, 760, 460);

  // Dramatic door silhouette inside Panel 1
  ctx.fillStyle = "#1E293B";
  ctx.fillRect(320, 140, 200, 360);
  ctx.fillStyle = "#CBD5E1";
  ctx.fillRect(340, 160, 160, 340);
  ctx.fillStyle = "#0F172A";
  ctx.beginPath();
  ctx.arc(475, 330, 10, 0, Math.PI * 2);
  ctx.fill();

  // Speech Bubble 1 (top right — manga reading order 1)
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.ellipse(650, 175, 115, 95, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "#0F172A";
  ctx.font = "bold 28px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("待って！", 650, 138);
  ctx.font = "bold 24px sans-serif";
  ctx.fillText("その扉を", 650, 178);
  ctx.fillText("開けないで！", 650, 214);

  // Speech Bubble 2 (top left — reading order 2)
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.ellipse(175, 295, 105, 78, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#0F172A";
  ctx.font = "bold 25px sans-serif";
  ctx.fillText("えっ…", 175, 285);
  ctx.fillText("どうして？", 175, 322);

  // Panel 2 (Bottom left)
  ctx.fillStyle = "#F1F5F9";
  ctx.fillRect(40, 535, 365, 540);
  ctx.lineWidth = 5;
  ctx.strokeRect(40, 535, 365, 540);

  // Narration box
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(72, 575, 300, 140);
  ctx.lineWidth = 3;
  ctx.strokeRect(72, 575, 300, 140);
  ctx.fillStyle = "#0F172A";
  ctx.font = "bold 24px sans-serif";
  ctx.fillText("古い図書館の奥で", 222, 632);
  ctx.fillText("時計が止まった。", 222, 672);

  // Panel 3 (Bottom right)
  ctx.fillStyle = "#CBD5E1";
  ctx.fillRect(435, 535, 365, 540);
  ctx.lineWidth = 5;
  ctx.strokeRect(435, 535, 365, 540);

  // Speech Bubble 3
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.ellipse(618, 700, 135, 95, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "#0F172A";
  ctx.font = "bold 24px sans-serif";
  ctx.fillText("向こう側に", 618, 675);
  ctx.fillText("誰かがいるんだ…", 618, 715);

  // SFX text
  ctx.font = "bold 44px sans-serif";
  ctx.fillStyle = "#1E293B";
  ctx.fillText("ゴゴゴ…", 618, 955);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Falha ao gerar página de exemplo."));
    }, "image/png");
  });

  canvas.width = 0;
  canvas.height = 0;
  return new File([blob], "manga_exemplo_jp.png", { type: "image/png" });
}
