import type { TranslatedSegment } from "../types/translation";

export function measureImageDimensions(
  src: string,
  errorLabel = "Falha ao carregar imagem."
): Promise<{ w: number; h: number }> {
  return new Promise<{ w: number; h: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const dims = { w: img.naturalWidth || img.width || 1000, h: img.naturalHeight || img.height || 1000 };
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

export function wrapCanvasText(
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

export interface OverlayRenderOptions {
  eraseMargin?: "standard" | "wide";
}

interface RawRect {
  rawX: number;
  rawY: number;
  rawW: number;
  rawH: number;
}

function resolveSafeBounds(
  target: RawRect,
  allRects: RawRect[],
  canvasW: number,
  canvasH: number,
  gap = 1.5
): { maxRightX: number; maxBottomY: number } {
  let maxRightX = Math.min(canvasW - 1, target.rawX + target.rawW);
  let maxBottomY = Math.min(canvasH - 1, target.rawY + target.rawH);

  for (const other of allRects) {
    if (other === target) continue;

    // Right boundary: any neighbor that overlaps vertically and starts to the right.
    const overlapsY =
      other.rawY < target.rawY + target.rawH - 2 && other.rawY + other.rawH > target.rawY + 2;
    if (overlapsY && other.rawX > target.rawX + 2) {
      const limitX =
        other.rawX >= target.rawX + target.rawW
          ? other.rawX - gap
          : Math.max(target.rawX + 12, other.rawX - gap);
      maxRightX = Math.min(maxRightX, limitX);
    }

    // Bottom boundary: any neighbor that overlaps horizontally and starts below target's top.
    const overlapsX =
      other.rawX < target.rawX + target.rawW - 2 && other.rawX + other.rawW > target.rawX + 2;
    if (overlapsX && other.rawY > target.rawY + 2) {
      const limitY =
        other.rawY >= target.rawY + target.rawH
          ? other.rawY - gap
          : Math.max(target.rawY + 8, other.rawY - gap);
      maxBottomY = Math.min(maxBottomY, limitY);
    }
  }

  return {
    maxRightX: Math.max(target.rawX + 8, maxRightX),
    maxBottomY: Math.max(target.rawY + 6, maxBottomY),
  };
}

function clampEraseRect(
  target: RawRect,
  allRects: RawRect[],
  padX: number,
  padY: number,
  canvasW: number,
  canvasH: number
): { x: number; y: number; w: number; h: number } {
  let left = Math.max(0, target.rawX - padX);
  let top = Math.max(0, target.rawY - padY);
  let right = Math.min(canvasW, target.rawX + target.rawW + padX);
  let bottom = Math.min(canvasH, target.rawY + target.rawH + padY);

  for (const other of allRects) {
    if (other === target) continue;

    const overlapsY =
      other.rawY < target.rawY + target.rawH && other.rawY + other.rawH > target.rawY;
    if (overlapsY) {
      if (other.rawX >= target.rawX + target.rawW) {
        right = Math.min(right, (target.rawX + target.rawW + other.rawX) / 2);
      } else if (other.rawX + other.rawW <= target.rawX) {
        left = Math.max(left, (other.rawX + other.rawW + target.rawX) / 2);
      }
    }

    const overlapsX =
      other.rawX < target.rawX + target.rawW && other.rawX + other.rawW > target.rawX;
    if (overlapsX) {
      if (other.rawY >= target.rawY + target.rawH) {
        bottom = Math.min(bottom, (target.rawY + target.rawH + other.rawY) / 2);
      } else if (other.rawY + other.rawH <= target.rawY) {
        top = Math.max(top, (other.rawY + other.rawH + target.rawY) / 2);
      }
    }
  }

  return {
    x: left,
    y: top,
    w: Math.max(1, right - left),
    h: Math.max(1, bottom - top),
  };
}

export async function renderTranslatedImageOverlay(
  imageSrc: string,
  segments: TranslatedSegment[],
  outputMime: "image/png" | "image/jpeg" = "image/png",
  quality = 0.92,
  options?: OverlayRenderOptions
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

    interface PreparedDocBlock extends RawRect {
      seg: TranslatedSegment;
      textToDraw: string;
      eraseX: number;
      eraseY: number;
      eraseW: number;
      eraseH: number;
      fillCss: string;
      inkCss: string;
      origLines: number;
    }

    interface PreparedOverlayBlock extends RawRect {
      seg: TranslatedSegment;
      textToDraw: string;
      fillCss: string;
      inkCss: string;
      isBubble: boolean;
    }

    const docBlocks: PreparedDocBlock[] = [];
    const overlayBlocks: PreparedOverlayBlock[] = [];
    const wideErase = options?.eraseMargin === "wide";
    const baseEraseScale = wideErase ? 0.24 : 0.12;
    const maxErasePx = wideErase ? 14 : 7;

    // Gather raw rectangles first so erase clamping and collision solving see every segment.
    const rawDocInputs: Array<{
      seg: TranslatedSegment;
      textToDraw: string;
      rawX: number;
      rawY: number;
      rawW: number;
      rawH: number;
      origLines: number;
    }> = [];
    const rawOverlayInputs: Array<{
      seg: TranslatedSegment;
      textToDraw: string;
      rawX: number;
      rawY: number;
      rawW: number;
      rawH: number;
      isBubble: boolean;
    }> = [];

    for (const seg of segments) {
      if (!seg.box2d || seg.box2d.length < 4) continue;
      const textToDraw = (
        seg.editedTranslation !== undefined ? seg.editedTranslation : seg.translatedText
      ).trim();
      if (!textToDraw) continue;

      const [ymin, xmin, ymax, xmax] = seg.box2d;
      const rawX = Math.max(0, (xmin / 1000) * canvas.width);
      const rawY = Math.max(0, (ymin / 1000) * canvas.height);
      const rawW = Math.min(canvas.width - rawX, Math.max(12, ((xmax - xmin) / 1000) * canvas.width));
      const rawH = Math.min(canvas.height - rawY, Math.max(8, ((ymax - ymin) / 1000) * canvas.height));

      if (seg.regionType === "document_text") {
        rawDocInputs.push({
          seg,
          textToDraw,
          rawX,
          rawY,
          rawW,
          rawH,
          origLines: estimateOriginalLineCount(seg.lineRange),
        });
      } else {
        rawOverlayInputs.push({
          seg,
          textToDraw,
          rawX,
          rawY,
          rawW,
          rawH,
          isBubble: seg.regionType === "dialogue_bubble" || seg.regionType === "narration_box",
        });
      }
    }

    const allDocRects: RawRect[] = rawDocInputs;
    for (const input of rawDocInputs) {
      const estLineH = Math.max(8, input.rawH / input.origLines);
      const padX = Math.max(2, Math.min(maxErasePx, Math.round(estLineH * baseEraseScale)));
      const padY = Math.max(2, Math.min(maxErasePx, Math.round(estLineH * baseEraseScale)));
      const clamped = clampEraseRect(input, allDocRects, padX, padY, canvas.width, canvas.height);

      // Sample all backgrounds from the untouched original image before erasing anything.
      const { fillCss, inkCss } = sampleLocalBackground(
        ctx,
        input.rawX,
        input.rawY,
        input.rawW,
        input.rawH,
        canvas.width,
        canvas.height
      );

      docBlocks.push({
        ...input,
        eraseX: clamped.x,
        eraseY: clamped.y,
        eraseW: clamped.w,
        eraseH: clamped.h,
        fillCss,
        inkCss,
      });
    }

    for (const input of rawOverlayInputs) {
      const sampled = input.isBubble
        ? sampleLocalBackground(ctx, input.rawX, input.rawY, input.rawW, input.rawH, canvas.width, canvas.height)
        : { fillCss: "rgba(15, 23, 42, 0.94)", inkCss: "#F8FAFC" };
      overlayBlocks.push({
        ...input,
        fillCss: sampled.fillCss,
        inkCss: sampled.inkCss,
      });
    }

    // Pass 1: erase all original document_text regions BEFORE drawing any translated text,
    // so a lower row's background fill can never slice off the bottom half of the row above.
    for (const b of docBlocks) {
      ctx.fillStyle = b.fillCss;
      ctx.fillRect(b.eraseX, b.eraseY, b.eraseW, b.eraseH);
    }

    // Pass 2: draw each translated block auto-fitted strictly inside its own non-overlapping column/row bounds.
    for (const b of docBlocks) {
      const { maxRightX, maxBottomY } = resolveSafeBounds(b, docBlocks, canvas.width, canvas.height, 1.5);
      const safeFitW = Math.max(10, Math.min(b.rawW, maxRightX - b.rawX));
      const safeFitH = Math.max(6, Math.min(b.rawH, maxBottomY - b.rawY));
      const innerW = Math.max(8, safeFitW - 2);
      const estimatedLineH = Math.max(7, safeFitH / b.origLines);
      let initialFontSize = Math.max(5.5, Math.min(44, Math.round(estimatedLineH * 0.78 * 2) / 2));
      if (b.origLines === 1 && safeFitH <= 28) {
        initialFontSize = Math.min(
          initialFontSize,
          Math.max(5, Math.round(safeFitH * 0.72 * 2) / 2)
        );
      }

      const isHeadingLike = b.origLines === 1 && initialFontSize >= 18 && b.textToDraw.length <= 90;
      const fontWeight = isHeadingLike ? "600" : "400";
      const minFontSize = 4.5;

      let fontSize = initialFontSize;
      let lines: string[] = [];
      let lineRatio = 1.15;
      let scaleX = 1;

      while (fontSize >= minFontSize) {
        lineRatio = fontSize <= 9.5 ? 1.05 : fontSize <= 13 ? 1.1 : 1.15;
        ctx.font = `${fontWeight} ${fontSize}px "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

        // Try natural width first, then subtle horizontal condensation (down to 0.88)
        // to absorb EN->PT expansion before shrinking font height further.
        let fitted = false;
        for (const candidateScale of [1, 0.94, 0.88]) {
          const effW = innerW / candidateScale;
          const candidateLines = wrapCanvasText(ctx, b.textToDraw, effW);
          const totalH = candidateLines.length * (fontSize * lineRatio);
          const maxLineW = candidateLines.reduce((m, ln) => Math.max(m, ctx.measureText(ln).width), 0);
          if (totalH <= safeFitH + 0.5 && maxLineW <= effW + 0.5) {
            lines = candidateLines;
            scaleX = candidateScale;
            fitted = true;
            break;
          }
        }
        if (fitted || fontSize <= minFontSize) {
          if (!fitted) {
            scaleX = 0.88;
            lines = wrapCanvasText(ctx, b.textToDraw, innerW / scaleX);
          }
          break;
        }
        fontSize = Math.max(minFontSize, fontSize - (fontSize > 8 ? 0.5 : 0.25));
      }

      const lineHeight = Math.max(5, fontSize * lineRatio);
      const totalTextH = lines.length * lineHeight;
      const descenderPad = Math.max(0.5, fontSize * 0.18);
      const clipH = Math.max(
        safeFitH,
        Math.min(maxBottomY + descenderPad, b.rawY + safeFitH + descenderPad) - b.rawY
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.max(0, b.rawX - 0.5), Math.max(0, b.rawY - 0.5), safeFitW + 1, clipH + 1);
      ctx.clip();

      ctx.fillStyle = b.inkCss;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.font = `${fontWeight} ${fontSize}px "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

      const startY =
        totalTextH <= safeFitH
          ? b.rawY + Math.max(0, (safeFitH - totalTextH) / 2)
          : b.rawY;
      ctx.translate(b.rawX + 1, 0);
      ctx.scale(scaleX, 1);
      lines.forEach((line, idx) => {
        ctx.fillText(line, 0, startY + idx * lineHeight);
      });
      ctx.restore();
    }

    // Pass 3: Manga speech bubbles / narration boxes / custom drawn regions.
    // Use opaque local fill to hide original strokes, clamp against neighbors, and clip strictly.
    for (const b of overlayBlocks) {
      const { maxRightX, maxBottomY } = resolveSafeBounds(b, overlayBlocks, canvas.width, canvas.height, 2);
      const x = Math.max(2, b.rawX);
      const y = Math.max(2, b.rawY);
      const w = Math.max(20, Math.min(b.rawW, maxRightX - x));
      const h = Math.max(18, Math.min(b.rawH, maxBottomY - y));
      const padX = Math.max(4, Math.min(12, Math.round(w * 0.08)));
      const padY = Math.max(3, Math.min(10, Math.round(h * 0.08)));
      const innerW = Math.max(12, w - padX * 2);
      const innerH = Math.max(12, h - padY * 2);

      let fontSize = Math.max(9, Math.min(24, Math.round(Math.min(w, h) * 0.17)));
      let lines: string[] = [];
      let scaleX = 1;
      const minBubbleFont = 8;

      while (fontSize >= minBubbleFont) {
        ctx.font = `600 ${fontSize}px "DM Sans", sans-serif`;
        let fitted = false;
        for (const candidateScale of [1, 0.92]) {
          const effW = innerW / candidateScale;
          const candidateLines = wrapCanvasText(ctx, b.textToDraw, effW);
          const totalTextH = candidateLines.length * (fontSize * 1.18);
          if (totalTextH <= innerH + 0.5) {
            lines = candidateLines;
            scaleX = candidateScale;
            fitted = true;
            break;
          }
        }
        if (fitted || fontSize <= minBubbleFont) {
          if (!fitted) {
            scaleX = 0.9;
            lines = wrapCanvasText(ctx, b.textToDraw, innerW / scaleX);
          }
          break;
        }
        fontSize -= 1;
      }

      const lineHeight = Math.max(9, Math.round(fontSize * 1.18));
      const bubblePad = wideErase ? 4 : 2;
      const drawX = Math.max(0, x - bubblePad);
      const drawY = Math.max(0, y - bubblePad);
      const drawW = Math.min(canvas.width - drawX, w + bubblePad * 2);
      const drawH = Math.min(canvas.height - drawY, h + bubblePad * 2);
      const radius = b.isBubble ? Math.min(18, Math.round(Math.min(drawW, drawH) * 0.2)) : 6;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(drawX, drawY, drawW, drawH, radius);
      ctx.fillStyle = b.fillCss;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = b.isBubble ? "rgba(15, 23, 42, 0.2)" : "rgba(255, 255, 255, 0.35)";
      ctx.stroke();

      // Clip text strictly inside the bubble/region so it never bleeds into adjacent art/bubbles.
      ctx.clip();
      ctx.fillStyle = b.inkCss;
      ctx.textBaseline = "top";
      ctx.textAlign = "center";
      ctx.font = `600 ${fontSize}px "DM Sans", sans-serif`;

      const startY =
        y + Math.max(padY, (h - lines.length * lineHeight) / 2);
      ctx.translate(x + w / 2, 0);
      ctx.scale(scaleX, 1);
      lines.forEach((line, idx) => {
        ctx.fillText(line, 0, startY + idx * lineHeight);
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
