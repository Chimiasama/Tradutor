import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const app = express();

app.use(express.json({ limit: "4mb" }));

const SUPPORTED_SOURCE_CODES = ["auto", "en", "ja", "es", "ru", "zh", "ko", "pt"] as const;
const SUPPORTED_TARGET_CODES = ["en", "ja", "es", "ru", "zh", "ko", "pt"] as const;

type SourceLangCode = (typeof SUPPORTED_SOURCE_CODES)[number];
type TargetLangCode = (typeof SUPPORTED_TARGET_CODES)[number];

const LANGUAGE_NAMES: Record<string, string> = {
  en: "Inglês",
  ja: "Japonês",
  es: "Espanhol",
  ru: "Russo",
  zh: "Chinês (Mandarim)",
  ko: "Coreano",
  pt: "Português",
  fr: "Francês",
  de: "Alemão",
  it: "Italiano",
};

const TranslateRequestSchema = z.object({
  texts: z.array(z.string().max(16000)).min(1).max(300),
  sourceLanguage: z.enum(SUPPORTED_SOURCE_CODES).default("auto"),
  targetLanguage: z.enum(SUPPORTED_TARGET_CODES),
  glossary: z
    .array(
      z.object({
        sourceTerm: z.string().trim().min(1).max(120),
        targetTerm: z.string().trim().min(1).max(120),
      })
    )
    .max(200)
    .optional(),
});

function normalizeLanguageCode(raw: string | undefined): string {
  if (!raw) return "en";
  const lower = raw.toLowerCase();
  if (lower.startsWith("zh")) return "zh";
  if (lower.startsWith("pt")) return "pt";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("es")) return "es";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("ko")) return "ko";
  if (lower.startsWith("ru")) return "ru";
  return lower.split("-")[0] || "en";
}

function toGoogleLangCode(code: SourceLangCode | TargetLangCode): string {
  if (code === "zh") return "zh-CN";
  return code;
}

function toMyMemoryLangCode(code: string): string {
  if (code === "zh") return "zh-CN";
  if (code === "pt") return "pt-BR";
  return code;
}

function detectLanguageByScript(sample: string): { code: string; confidence: number } | null {
  const cleaned = sample.replace(/\s+/g, "");
  if (!cleaned) return null;

  const kana = (cleaned.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || []).length;
  const hangul = (cleaned.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || []).length;
  const han = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  const cyrillic = (cleaned.match(/[\u0400-\u04ff]/g) || []).length;
  const total = cleaned.length;

  if (kana >= 2 || (kana >= 1 && han >= 1)) {
    return { code: "ja", confidence: Math.min(0.98, 0.72 + (kana + han) / total * 0.25) };
  }
  if (hangul >= 2) {
    return { code: "ko", confidence: Math.min(0.98, 0.75 + (hangul / total) * 0.22) };
  }
  if (han >= 2 && kana === 0) {
    return { code: "zh", confidence: Math.min(0.95, 0.7 + (han / total) * 0.22) };
  }
  if (cyrillic >= 3) {
    return { code: "ru", confidence: Math.min(0.97, 0.75 + (cyrillic / total) * 0.2) };
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isCjkTerm(term: string): boolean {
  return /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(term);
}

function applyGlossaryPlaceholders(
  text: string,
  glossary: Array<{ sourceTerm: string; targetTerm: string }>
): { maskedText: string; replacements: Array<{ token: string; targetTerm: string }> } {
  if (!glossary.length || !text.trim()) {
    return { maskedText: text, replacements: [] };
  }

  const sorted = [...glossary].sort((a, b) => b.sourceTerm.length - a.sourceTerm.length);
  let masked = text;
  const replacements: Array<{ token: string; targetTerm: string }> = [];

  for (const entry of sorted) {
    if (replacements.length >= 25) break;
    const escaped = escapeRegExp(entry.sourceTerm);
    const pattern = isCjkTerm(entry.sourceTerm)
      ? new RegExp(escaped, "g")
      : new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");

    if (pattern.test(masked)) {
      const token = `ZXGLOS${replacements.length}XZ`;
      masked = masked.replace(pattern, token);
      replacements.push({ token, targetTerm: entry.targetTerm });
    }
  }

  return { maskedText: masked, replacements };
}

function restoreGlossaryPlaceholders(
  translated: string,
  replacements: Array<{ token: string; targetTerm: string }>
): string | null {
  if (replacements.length === 0) return translated;
  let restored = translated;
  for (const { token, targetTerm } of replacements) {
    const regex = new RegExp(token, "gi");
    if (!regex.test(restored)) {
      // Token was altered by MT engine; signal caller to use raw translation
      return null;
    }
    restored = restored.replace(regex, () => targetTerm);
  }
  return restored;
}

function getValidatedLibreTranslateUrl(): URL | null {
  const raw = process.env.LIBRETRANSLATE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host === "169.254.169.254" || host === "metadata.google.internal") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const MAX_CACHE_SIZE = 2500;
const translationCache = new Map<string, string>();

function getCacheKey(source: string, target: string, text: string): string {
  return `${source}|${target}|${text}`;
}

function getCachedTranslation(source: string, target: string, text: string): string | undefined {
  const key = getCacheKey(source, target, text);
  const hit = translationCache.get(key);
  if (hit === undefined) return undefined;
  // Refresh insertion order (LRU)
  translationCache.delete(key);
  translationCache.set(key, hit);
  return hit;
}

function setCachedTranslation(source: string, target: string, text: string, translated: string): void {
  if (!text || text.length > 1500 || /ZXGLOS\d+XZ/i.test(text)) return;
  const key = getCacheKey(source, target, text);
  if (translationCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey !== undefined) translationCache.delete(oldestKey);
  }
  translationCache.set(key, translated);
}

function hasTranslatableLetters(text: string): boolean {
  return /\p{L}/u.test(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function translateViaLibreTranslate(
  text: string,
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{ translated: string; detectedCode?: string; confidence?: number } | null> {
  const baseUrl = getValidatedLibreTranslateUrl();
  if (!baseUrl) return null;

  const endpoint = new URL("/translate", baseUrl).toString();
  const body: Record<string, string> = {
    q: text,
    source: sourceLanguage,
    target: targetLanguage,
    format: "text",
  };
  const apiKey = process.env.LIBRETRANSLATE_API_KEY?.trim();
  if (apiKey) body.api_key = apiKey;

  const response = await fetchWithTimeout(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) return null;
  const data = (await response.json()) as {
    translatedText?: string;
    detectedLanguage?: { language?: string; confidence?: number };
  };
  if (typeof data.translatedText !== "string") return null;

  return {
    translated: data.translatedText,
    detectedCode: data.detectedLanguage?.language
      ? normalizeLanguageCode(data.detectedLanguage.language)
      : undefined,
    confidence:
      typeof data.detectedLanguage?.confidence === "number"
        ? Math.min(1, data.detectedLanguage.confidence / 100)
        : undefined,
  };
}

/**
 * Primary classical NMT batch endpoint supporting multiple `q=` form values
 * in a single POST request without delimiter hacks or frequent 429 throttling.
 */
async function translateBatchViaClients5Nmt(
  items: string[],
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{ translations: string[]; detectedCode?: string }> {
  const params = new URLSearchParams({
    client: "dict-chrome-ex",
    sl: toGoogleLangCode(sourceLanguage),
    tl: toGoogleLangCode(targetLanguage),
  });
  const form = new URLSearchParams();
  for (const item of items) {
    form.append("q", item);
  }

  const url = `https://clients5.google.com/translate_a/t?${params.toString()}`;
  let response: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    response = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        redirect: "error",
      },
      20000
    );
    if (response.ok) break;
    if (
      attempt === 0 &&
      (response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504)
    ) {
      const retryAfterSec = Number(response.headers.get("retry-after"));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(2500, retryAfterSec * 1000)
          : 700;
      await sleep(waitMs);
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw new Error(`Clients5 NMT HTTP ${response?.status ?? 0}`);
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data) || data.length !== items.length) {
    throw new Error("Clients5 NMT unexpected response shape");
  }

  let detectedCode: string | undefined;
  const translations = data.map((entry) => {
    if (typeof entry === "string") return entry.trim();
    if (Array.isArray(entry) && typeof entry[0] === "string") {
      if (!detectedCode && typeof entry[1] === "string") {
        detectedCode = normalizeLanguageCode(entry[1]);
      }
      return entry[0].trim();
    }
    return "";
  });

  return { translations, detectedCode };
}

async function translateViaGoogleClassicNmt(
  text: string,
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{ translated: string; detectedCode?: string; confidence?: number }> {
  const params = new URLSearchParams({
    client: "gtx",
    sl: toGoogleLangCode(sourceLanguage),
    tl: toGoogleLangCode(targetLanguage),
    dt: "t",
    q: text,
  });

  const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0",
    },
    redirect: "error",
  });

  if (!response.ok) {
    throw new Error(`Classic MT HTTP ${response.status}`);
  }

  const data = (await response.json()) as unknown[];
  const sentences = Array.isArray(data[0]) ? data[0] : [];
  const translated = sentences
    .map((part) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : ""))
    .join("");

  const detectedRaw = typeof data[2] === "string" ? data[2] : undefined;
  const confidenceRaw = typeof data[6] === "number" ? data[6] : undefined;

  return {
    translated,
    detectedCode: detectedRaw ? normalizeLanguageCode(detectedRaw) : undefined,
    confidence:
      typeof confidenceRaw === "number" && confidenceRaw > 0 && confidenceRaw <= 1
        ? confidenceRaw
        : undefined,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

async function translateViaMyMemory(
  text: string,
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{ translated: string; detectedCode?: string }> {
  const effectiveSource =
    sourceLanguage === "auto"
      ? detectLanguageByScript(text)?.code || (targetLanguage === "pt" ? "en" : "pt")
      : sourceLanguage;

  if (effectiveSource === targetLanguage) {
    return { translated: text, detectedCode: effectiveSource };
  }

  // MyMemory GET supports up to ~450 chars reliably; split long text by sentences if needed
  const chunks: string[] = [];
  if (text.length <= 450) {
    chunks.push(text);
  } else {
    const sentences = text.split(/(?<=[.!?。！？\n])\s+/);
    let buf = "";
    for (const sentence of sentences) {
      if (buf && buf.length + sentence.length > 450) {
        chunks.push(buf);
        buf = sentence;
      } else {
        buf = buf ? `${buf} ${sentence}` : sentence;
      }
    }
    if (buf) chunks.push(buf);
  }

  const translatedParts: string[] = [];
  for (const chunk of chunks) {
    const params = new URLSearchParams({
      q: chunk,
      langpair: `${toMyMemoryLangCode(effectiveSource)}|${toMyMemoryLangCode(targetLanguage)}`,
    });
    const url = `https://api.mymemory.translated.net/get?${params.toString()}`;

    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetchWithTimeout(url, { method: "GET" });
      if (response.status !== 429) break;
      const retryAfterSec = Number(response.headers.get("retry-after"));
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(2000, retryAfterSec * 1000)
          : 450 * Math.pow(2, attempt);
      await sleep(delayMs);
    }

    if (!response || !response.ok) {
      throw new Error(`MyMemory HTTP ${response?.status ?? 0}`);
    }
    const data = (await response.json()) as {
      responseStatus?: number;
      responseData?: { translatedText?: string };
    };
    const part = data.responseData?.translatedText;
    if (!part) throw new Error("MyMemory empty response");
    translatedParts.push(decodeHtmlEntities(part).trim());
  }

  return {
    translated: translatedParts.join(" ").trim(),
    detectedCode: effectiveSource,
  };
}

async function translateSingleText(
  text: string,
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{ translated: string; detectedCode?: string; confidence?: number; engine: string }> {
  if (!text.trim() || !hasTranslatableLetters(text)) {
    return { translated: text, engine: "noop" };
  }

  // 1. Optional self-hosted LibreTranslate configured on the server
  try {
    const libre = await translateViaLibreTranslate(text, sourceLanguage, targetLanguage);
    if (libre) {
      return { ...libre, engine: "libretranslate" };
    }
  } catch {
    // Fall through
  }

  // 2. Primary fast classical NMT endpoint
  try {
    const batch = await translateBatchViaClients5Nmt([text], sourceLanguage, targetLanguage);
    return {
      translated: batch.translations[0] ?? text,
      detectedCode: batch.detectedCode,
      confidence: batch.detectedCode ? 0.92 : undefined,
      engine: "google_nmt",
    };
  } catch {
    // Fall through
  }

  // 3. Secondary classic Google Translate NMT endpoint
  try {
    const result = await translateViaGoogleClassicNmt(text, sourceLanguage, targetLanguage);
    return { ...result, engine: "google_nmt" };
  } catch {
    // Fall through
  }

  // 4. MyMemory translation memory / SMT fallback
  const mm = await translateViaMyMemory(text, sourceLanguage, targetLanguage);
  return { ...mm, confidence: 0.72, engine: "mymemory" };
}

async function translateBatchWithClassicEngine(
  texts: string[],
  sourceLanguage: SourceLangCode,
  targetLanguage: TargetLangCode
): Promise<{
  translations: string[];
  detectedCode?: string;
  confidence?: number;
  engine: string;
}> {
  const results = new Array<string>(texts.length).fill("");
  let detectedCode: string | undefined;
  let detectedConfidence: number | undefined;
  let usedEngine = "google_nmt";

  // Deduplicate unique translatable items and serve cache hits immediately
  const uniqueMap = new Map<string, number[]>();

  for (let i = 0; i < texts.length; i++) {
    const trimmed = texts[i].trim();
    if (!trimmed) {
      results[i] = "";
      continue;
    }
    if (!hasTranslatableLetters(trimmed)) {
      results[i] = trimmed;
      continue;
    }

    const cached = getCachedTranslation(sourceLanguage, targetLanguage, trimmed);
    if (cached !== undefined) {
      results[i] = cached;
      continue;
    }

    const indices = uniqueMap.get(trimmed);
    if (indices) {
      indices.push(i);
    } else {
      uniqueMap.set(trimmed, [i]);
    }
  }

  const uniqueTexts = Array.from(uniqueMap.keys());
  if (uniqueTexts.length === 0) {
    return {
      translations: results,
      detectedCode: sourceLanguage === "auto" ? undefined : sourceLanguage,
      confidence: sourceLanguage === "auto" ? undefined : 1,
      engine: "cache",
    };
  }

  // Build batches up to 40 items / ~3500 chars for native POST array translation
  const batches: string[][] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const item of uniqueTexts) {
    if (current.length > 0 && (current.length >= 40 || currentLen + item.length > 3500)) {
      batches.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(item);
    currentLen += item.length;
  }
  if (current.length > 0) batches.push(current);

  const hasLibreTranslate = Boolean(getValidatedLibreTranslateUrl());

  for (const batch of batches) {
    let translatedBatch: string[] | null = null;

    // Try primary native batch endpoint first (unless custom LibreTranslate is configured)
    if (!hasLibreTranslate) {
      try {
        const res = await translateBatchViaClients5Nmt(batch, sourceLanguage, targetLanguage);
        translatedBatch = res.translations;
        if (!detectedCode && res.detectedCode) detectedCode = res.detectedCode;
        if (detectedConfidence === undefined && res.detectedCode) detectedConfidence = 0.92;
        usedEngine = "google_nmt";
      } catch {
        translatedBatch = null;
      }
    }

    // Fallback: translate items individually through the full fallback chain
    if (!translatedBatch) {
      translatedBatch = [];
      for (const item of batch) {
        const single = await translateSingleText(item, sourceLanguage, targetLanguage);
        translatedBatch.push(single.translated.trim());
        if (!detectedCode && single.detectedCode) detectedCode = single.detectedCode;
        if (detectedConfidence === undefined && single.confidence !== undefined) {
          detectedConfidence = single.confidence;
        }
        if (single.engine !== "noop") usedEngine = single.engine;
      }
    }

    batch.forEach((origText, idx) => {
      const value = (translatedBatch![idx] ?? origText).trim();
      setCachedTranslation(sourceLanguage, targetLanguage, origText, value);
      const positions = uniqueMap.get(origText) || [];
      for (const pos of positions) {
        results[pos] = value;
      }
    });
  }

  return {
    translations: results,
    detectedCode,
    confidence: detectedConfidence,
    engine: usedEngine,
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, mode: "classical_mt_no_ai" });
});

app.post("/api/translate/machine", async (req, res) => {
  const parsed = TranslateRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue
      ? ` (${firstIssue.path.join(".") || "payload"}: ${firstIssue.message})`
      : "";
    console.warn("Translate validation failed:", detail);
    res.status(400).json({
      error: `Dados de tradução inválidos${detail}.`,
    });
    return;
  }

  const { texts, sourceLanguage, targetLanguage, glossary = [] } = parsed.data;

  // Short-circuit if source and target are explicitly identical
  if (sourceLanguage !== "auto" && sourceLanguage === targetLanguage) {
    const code = sourceLanguage;
    res.json({
      translations: texts,
      detectedLanguage: {
        code,
        name: LANGUAGE_NAMES[code] || code.toUpperCase(),
        confidence: 1,
        needsConfirmation: false,
        alternativeCandidates: [],
      },
      engine: "identity",
    });
    return;
  }

  try {
    // Prepare optional glossary-protected copies
    const maskedEntries = texts.map((text) => applyGlossaryPlaceholders(text, glossary));
    const hasMasks = maskedEntries.some((entry) => entry.replacements.length > 0);
    const inputToEngine = hasMasks ? maskedEntries.map((entry) => entry.maskedText) : texts;

    const batchResult = await translateBatchWithClassicEngine(
      inputToEngine,
      sourceLanguage,
      targetLanguage
    );

    const finalTranslations = [...batchResult.translations];
    if (hasMasks) {
      for (let i = 0; i < maskedEntries.length; i++) {
        const { replacements } = maskedEntries[i];
        if (replacements.length === 0) continue;
        const restored = restoreGlossaryPlaceholders(finalTranslations[i], replacements);
        if (restored !== null) {
          finalTranslations[i] = restored;
        } else {
          // Re-translate this single segment cleanly without placeholders so no artifact remains
          const fallback = await translateSingleText(texts[i], sourceLanguage, targetLanguage);
          finalTranslations[i] = fallback.translated.trim();
        }
      }
    }

    const combinedSample = texts.join(" ").slice(0, 1200);
    const scriptHint = detectLanguageByScript(combinedSample);
    const resolvedCode =
      sourceLanguage !== "auto"
        ? sourceLanguage
        : batchResult.detectedCode || scriptHint?.code || "en";
    const resolvedConfidence =
      sourceLanguage !== "auto"
        ? 1
        : batchResult.confidence ?? scriptHint?.confidence ?? 0.82;

    const needsConfirmation = sourceLanguage === "auto" && resolvedConfidence < 0.72;
    const alternatives: Array<{ code: string; name: string; confidence: number }> = [];
    if (scriptHint && scriptHint.code !== resolvedCode) {
      alternatives.push({
        code: scriptHint.code,
        name: LANGUAGE_NAMES[scriptHint.code] || scriptHint.code.toUpperCase(),
        confidence: scriptHint.confidence,
      });
    }

    res.json({
      translations: finalTranslations,
      detectedLanguage: {
        code: resolvedCode,
        name: LANGUAGE_NAMES[resolvedCode] || resolvedCode.toUpperCase(),
        confidence: Number(resolvedConfidence.toFixed(2)),
        needsConfirmation,
        alternativeCandidates: alternatives,
      },
      engine: batchResult.engine,
    });
  } catch (err) {
    console.error("Machine translation error:", err instanceof Error ? err.message : err);
    res.status(502).json({
      error:
        "Não foi possível concluir a tradução automática no momento. Verifique sua conexão ou tente novamente em instantes.",
    });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Poliglota Studio running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
