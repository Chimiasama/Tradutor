import type { TranslatedSegment } from "../types/translation";

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [text];

  const lines: string[] = [];
  let currentLine = "";

  for (const word of words) {
    const test = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      currentLine = test;
    } else {
      if (currentLine) lines.push(currentLine);
      // Handle ultra-long unspaced tokens (CJK or long words)
      if (ctx.measureText(word).width > maxWidth) {
        let partial = "";
        for (const ch of word) {
          if (ctx.measureText(partial + ch).width > maxWidth && partial) {
            lines.push(partial);
            partial = ch;
          } else {
            partial += ch;
          }
        }
        currentLine = partial;
      } else {
        currentLine = word;
      }
    }
  }
  if (currentLine) lines.push(currentLine);
  return lines;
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
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas indisponível.");

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const seg of segments) {
    if (!seg.box2d || seg.box2d.length < 4) continue;
    const [ymin, xmin, ymax, xmax] = seg.box2d;
    const x = Math.max(4, (xmin / 1000) * canvas.width);
    const y = Math.max(4, (ymin / 1000) * canvas.height);
    const w = Math.max(70, ((xmax - xmin) / 1000) * canvas.width);
    const h = Math.max(36, ((ymax - ymin) / 1000) * canvas.height);

    const isBubble = seg.regionType === "dialogue_bubble" || seg.regionType === "narration_box";
    const padX = Math.max(8, Math.round(w * 0.08));
    const padY = Math.max(6, Math.round(h * 0.08));

    const textToDraw =
      seg.editedTranslation !== undefined ? seg.editedTranslation : seg.translatedText;

    // Fit font size inside the detected box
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

  const out = canvas.toDataURL(outputMime, quality);
  canvas.width = 0;
  canvas.height = 0;
  return out;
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
