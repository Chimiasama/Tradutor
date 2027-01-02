import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { matchingTerms } from "./reviewEngine";
import type {
  DetectedLanguageInfo,
  KeyTermSuggestion,
  LanguageCode,
  WordBankEntry,
} from "../types/translation";

export interface MachineTranslationResponse {
  translations: string[];
  detectedLanguage: DetectedLanguageInfo;
  engine: string;
}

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

function toGoogleLangCode(code: LanguageCode): string {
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
    return { code: "ja", confidence: Math.min(0.98, 0.72 + ((kana + han) / total) * 0.25) };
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
      return null;
    }
    restored = restored.replace(regex, () => targetTerm);
  }
  return restored;
}

function parseJsonPayload<T>(raw: unknown): T {
  if (typeof raw === "string") {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

class HttpStatusError extends Error {
  status: number;
  retryAfterMs?: number;
  constructor(status: number, service: string, retryAfterMs?: number) {
    super(`${service} HTTP ${status}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerVal: string | null | undefined): number | undefined {
  if (!headerVal) return undefined;
  const sec = Number(headerVal);
  if (Number.isFinite(sec) && sec > 0) return Math.min(3000, sec * 1000);
  return undefined;
}

async function fetchWithTimeoutLocal(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  timeoutMs = 20000
): Promise<Response> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (controller.signal.aborted) {
      throw new Error("tempo esgotado");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

async function httpGetJson<T>(
  url: string,
  params: Record<string, string>,
  signal?: AbortSignal,
  serviceLabel = "MT"
): Promise<{ status: number; data: T }> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const query = new URLSearchParams(params).toString();
  const fullUrl = `${url}?${query}`;

  // Try standard fetch first (sends real WebView/browser User-Agent & HTTP/2)
  let fetchError: unknown;
  try {
    const res = await fetchWithTimeoutLocal(
      fullUrl,
      { method: "GET", headers: { Accept: "application/json" } },
      signal,
      18000
    );
    if (!res.ok) {
      throw new HttpStatusError(
        res.status,
        serviceLabel,
        parseRetryAfterMs(res.headers.get("retry-after"))
      );
    }
    return { status: res.status, data: (await res.json()) as T };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof HttpStatusError) throw err;
    fetchError = err;
  }

  // Fallback to native CapacitorHttp on Android/iOS (bypasses any WebView CORS/proxy restriction)
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      params,
      headers: { Accept: "application/json" },
      connectTimeout: 15000,
      readTimeout: 22000,
      disableRedirects: true,
    });
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (res.status < 200 || res.status >= 300) {
      const retryHeader = res.headers?.["Retry-After"] || res.headers?.["retry-after"];
      throw new HttpStatusError(res.status, serviceLabel, parseRetryAfterMs(retryHeader));
    }
    return { status: res.status, data: parseJsonPayload<T>(res.data) };
  }

  throw fetchError instanceof Error ? fetchError : new Error(`${serviceLabel} falha de rede`);
}

async function directGoogleClassicNmt(
  text: string,
  sourceLanguage: LanguageCode,
  targetLanguage: Exclude<LanguageCode, "auto">,
  signal?: AbortSignal
): Promise<{ translated: string; detectedCode?: string; confidence?: number }> {
  const { data } = await httpGetJson<unknown[]>(
    "https://translate.googleapis.com/translate_a/single",
    {
      client: "gtx",
      sl: toGoogleLangCode(sourceLanguage),
      tl: toGoogleLangCode(targetLanguage),
      dt: "t",
      q: text,
    },
    signal
  );

  const sentences = Array.isArray(data?.[0]) ? data[0] : [];
  const translated = sentences
    .map((part) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : ""))
    .join("");

  const detectedRaw = typeof data?.[2] === "string" ? data[2] : undefined;
  const confidenceRaw = typeof data?.[6] === "number" ? data[6] : undefined;

  return {
    translated,
    detectedCode: detectedRaw ? normalizeLanguageCode(detectedRaw) : undefined,
    confidence:
      typeof confidenceRaw === "number" && confidenceRaw > 0 && confidenceRaw <= 1
        ? confidenceRaw
        : undefined,
  };
}

async function directMyMemory(
  text: string,
  sourceLanguage: LanguageCode,
  targetLanguage: Exclude<LanguageCode, "auto">,
  signal?: AbortSignal
): Promise<{ translated: string; detectedCode?: string }> {
  const effectiveSource =
    sourceLanguage === "auto"
      ? detectLanguageByScript(text)?.code || (targetLanguage === "pt" ? "en" : "pt")
      : sourceLanguage;

  if (effectiveSource === targetLanguage) {
    return { translated: text, detectedCode: effectiveSource };
  }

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
    let data: {
      responseStatus?: number;
      responseData?: { translatedText?: string };
    } | null = null;
    let lastErr: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await httpGetJson<{
          responseStatus?: number;
          responseData?: { translatedText?: string };
        }>(
          "https://api.mymemory.translated.net/get",
          {
            q: chunk,
            langpair: `${toMyMemoryLangCode(effectiveSource)}|${toMyMemoryLangCode(targetLanguage)}`,
          },
          signal,
          "MyMemory"
        );
        data = res.data;
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        lastErr = err;
        if (err instanceof HttpStatusError && isRetryableStatus(err.status) && attempt < 2) {
          await sleep(err.retryAfterMs ?? 600 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }
    }

    if (!data) throw lastErr instanceof Error ? lastErr : new Error("MyMemory indisponível");
    const part = data?.responseData?.translatedText;
    if (!part) throw new Error("Resposta vazia do MyMemory.");
    translatedParts.push(decodeHtmlEntities(part).trim());
  }

  return {
    translated: translatedParts.join(" ").trim(),
    detectedCode: effectiveSource,
  };
}

const MAX_DIRECT_CACHE = 1500;
const directCache = new Map<string, string>();

function hasTranslatableLetters(text: string): boolean {
  return /\p{L}/u.test(text);
}

function getDirectCache(source: string, target: string, text: string): string | undefined {
  const key = `${source}|${target}|${text}`;
  const val = directCache.get(key);
  if (val === undefined) return undefined;
  directCache.delete(key);
  directCache.set(key, val);
  return val;
}

function setDirectCache(source: string, target: string, text: string, value: string): void {
  if (!text || text.length > 1500 || /ZXGLOS\d+XZ/i.test(text)) return;
  const key = `${source}|${target}|${text}`;
  if (directCache.size >= MAX_DIRECT_CACHE) {
    const oldest = directCache.keys().next().value;
    if (oldest !== undefined) directCache.delete(oldest);
  }
  directCache.set(key, value);
}

async function directClients5BatchNmt(
  items: string[],
  sourceLanguage: LanguageCode,
  targetLanguage: Exclude<LanguageCode, "auto">,
  signal?: AbortSignal
): Promise<{ translations: string[]; detectedCode?: string }> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const query = new URLSearchParams({
    client: "dict-chrome-ex",
    sl: toGoogleLangCode(sourceLanguage),
    tl: toGoogleLangCode(targetLanguage),
  }).toString();

  const form = new URLSearchParams();
  for (const item of items) {
    form.append("q", item);
  }
  const encodedBody = form.toString();
  const url = `https://clients5.google.com/translate_a/t?${query}`;

  let data: unknown;
  let lastErr: unknown;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // 1. Try fetch first (real Chrome WebView User-Agent + HTTP/2; CORS is `*`)
      try {
        const res = await fetchWithTimeoutLocal(
          url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: encodedBody,
          },
          signal,
          22000
        );
        if (!res.ok) {
          throw new HttpStatusError(
            res.status,
            "Google NMT",
            parseRetryAfterMs(res.headers.get("retry-after"))
          );
        }
        data = await res.json();
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof HttpStatusError) throw err;

        // 2. Fallback to CapacitorHttp on native Android/iOS if WebView fetch was blocked
        if (Capacitor.isNativePlatform()) {
          const capRes = await CapacitorHttp.post({
            url,
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            data: encodedBody,
            connectTimeout: 15000,
            readTimeout: 25000,
            disableRedirects: true,
          });
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          if (capRes.status < 200 || capRes.status >= 300) {
            const retryHeader =
              capRes.headers?.["Retry-After"] || capRes.headers?.["retry-after"];
            throw new HttpStatusError(
              capRes.status,
              "Google NMT",
              parseRetryAfterMs(retryHeader)
            );
          }
          data = parseJsonPayload<unknown>(capRes.data);
          break;
        }
        throw err;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      lastErr = err;
      if (attempt === 0 && (!(err instanceof HttpStatusError) || isRetryableStatus(err.status))) {
        await sleep(err instanceof HttpStatusError && err.retryAfterMs ? err.retryAfterMs : 600);
        continue;
      }
      throw err;
    }
  }

  if (data === undefined) {
    throw lastErr instanceof Error ? lastErr : new Error("Google NMT indisponível");
  }

  if (!Array.isArray(data) || data.length !== items.length) {
    throw new Error("Resposta inesperada do Google NMT.");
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

function formatDirectTranslationError(err: unknown): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "Sem conexão com a internet neste dispositivo. Reconecte-se e tente novamente.";
  }
  const raw = err instanceof Error ? err.message : String(err || "");
  if (/HTTP 429/.test(raw)) {
    return "Limite temporário do serviço gratuito de tradução atingido (HTTP 429). Aguarde alguns segundos e toque em Retomar.";
  }
  if (/tempo esgotado|timeout/i.test(raw)) {
    return "O serviço de tradução demorou demais para responder (tempo esgotado). Toque em Retomar para continuar.";
  }
  if (raw.trim()) {
    return `Falha no serviço online de tradução (${raw.trim()}). Tente retomar em instantes.`;
  }
  return "Não foi possível obter resposta do serviço online de tradução. Tente retomar em instantes.";
}

async function directTranslateSingle(
  text: string,
  sourceLanguage: LanguageCode,
  targetLanguage: Exclude<LanguageCode, "auto">,
  signal?: AbortSignal
): Promise<{ translated: string; detectedCode?: string; confidence?: number; engine: string }> {
  if (!text.trim() || !hasTranslatableLetters(text)) {
    return { translated: text, engine: "noop" };
  }

  // 1. Primary CORS-friendly native batch endpoint (works on Android APK & web)
  try {
    const res = await directClients5BatchNmt([text], sourceLanguage, targetLanguage, signal);
    return {
      translated: res.translations[0] ?? text,
      detectedCode: res.detectedCode,
      confidence: res.detectedCode ? 0.92 : undefined,
      engine: "google_nmt",
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
  }

  // 2. Native Android/iOS fallback via CapacitorHttp
  if (Capacitor.isNativePlatform()) {
    try {
      const nmt = await directGoogleClassicNmt(text, sourceLanguage, targetLanguage, signal);
      return { ...nmt, engine: "google_nmt" };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
    }
  }

  // 3. CORS-enabled MyMemory fallback
  const mm = await directMyMemory(text, sourceLanguage, targetLanguage, signal);
  return { ...mm, confidence: 0.72, engine: "mymemory" };
}

async function translateDirectlyWithoutServer(params: {
  texts: string[];
  sourceLanguage: LanguageCode;
  targetLanguage: Exclude<LanguageCode, "auto">;
  glossary: Array<{ sourceTerm: string; targetTerm: string }>;
  signal?: AbortSignal;
}): Promise<MachineTranslationResponse> {
  const { texts, sourceLanguage, targetLanguage, glossary, signal } = params;

  if (sourceLanguage !== "auto" && sourceLanguage === targetLanguage) {
    return {
      translations: texts,
      detectedLanguage: {
        code: sourceLanguage,
        name: LANGUAGE_NAMES[sourceLanguage] || sourceLanguage.toUpperCase(),
        confidence: 1,
        needsConfirmation: false,
        alternativeCandidates: [],
      },
      engine: "identity",
    };
  }

  const maskedEntries = texts.map((text) => applyGlossaryPlaceholders(text, glossary));
  const hasMasks = maskedEntries.some((entry) => entry.replacements.length > 0);
  const inputToEngine = hasMasks ? maskedEntries.map((entry) => entry.maskedText) : texts;

  const results = new Array<string>(inputToEngine.length).fill("");
  const uniqueMap = new Map<string, number[]>();
  let detectedCode: string | undefined;
  let detectedConfidence: number | undefined;
  let usedEngine = "google_nmt";

  for (let i = 0; i < inputToEngine.length; i++) {
    const trimmed = inputToEngine[i].trim();
    if (!trimmed) {
      results[i] = "";
      continue;
    }
    if (!hasTranslatableLetters(trimmed)) {
      results[i] = trimmed;
      continue;
    }
    const cached = getDirectCache(sourceLanguage, targetLanguage, trimmed);
    if (cached !== undefined) {
      results[i] = cached;
      continue;
    }
    const list = uniqueMap.get(trimmed);
    if (list) list.push(i);
    else uniqueMap.set(trimmed, [i]);
  }

  const uniqueTexts = Array.from(uniqueMap.keys());
  const batches: string[][] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const item of uniqueTexts) {
    if (current.length > 0 && (current.length >= 35 || currentLen + item.length > 3000)) {
      batches.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(item);
    currentLen += item.length;
  }
  if (current.length > 0) batches.push(current);

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batch = batches[bIdx];
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (bIdx > 0) {
      await sleep(160);
    }

    let translatedBatch: string[] | null = null;
    try {
      const res = await directClients5BatchNmt(batch, sourceLanguage, targetLanguage, signal);
      translatedBatch = res.translations;
      if (!detectedCode && res.detectedCode) detectedCode = res.detectedCode;
      if (detectedConfidence === undefined && res.detectedCode) detectedConfidence = 0.92;
      usedEngine = "google_nmt";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      translatedBatch = null;
    }

    if (!translatedBatch) {
      translatedBatch = [];
      for (const item of batch) {
        const single = await directTranslateSingle(item, sourceLanguage, targetLanguage, signal);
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
      setDirectCache(sourceLanguage, targetLanguage, origText, value);
      for (const pos of uniqueMap.get(origText) || []) {
        results[pos] = value;
      }
    });
  }

  const finalTranslations = [...results];
  if (hasMasks) {
    for (let i = 0; i < maskedEntries.length; i++) {
      const { replacements } = maskedEntries[i];
      if (replacements.length === 0) continue;
      const restored = restoreGlossaryPlaceholders(finalTranslations[i], replacements);
      if (restored !== null) {
        finalTranslations[i] = restored;
      } else {
        const fallback = await directTranslateSingle(
          texts[i],
          sourceLanguage,
          targetLanguage,
          signal
        );
        finalTranslations[i] = fallback.translated.trim();
      }
    }
  }

  const combinedSample = texts.join(" ").slice(0, 1200);
  const scriptHint = detectLanguageByScript(combinedSample);
  const resolvedCode =
    sourceLanguage !== "auto"
      ? sourceLanguage
      : detectedCode || scriptHint?.code || "en";
  const resolvedConfidence =
    sourceLanguage !== "auto" ? 1 : detectedConfidence ?? scriptHint?.confidence ?? 0.78;
  const needsConfirmation = sourceLanguage === "auto" && resolvedConfidence < 0.72;
  const alternatives: Array<{ code: string; name: string; confidence: number }> = [];
  if (scriptHint && scriptHint.code !== resolvedCode) {
    alternatives.push({
      code: scriptHint.code,
      name: LANGUAGE_NAMES[scriptHint.code] || scriptHint.code.toUpperCase(),
      confidence: scriptHint.confidence,
    });
  }

  return {
    translations: finalTranslations,
    detectedLanguage: {
      code: resolvedCode,
      name: LANGUAGE_NAMES[resolvedCode] || resolvedCode.toUpperCase(),
      confidence: Number(resolvedConfidence.toFixed(2)),
      needsConfirmation,
      alternativeCandidates: alternatives,
    },
    engine: usedEngine,
  };
}

const MAX_PROXY_ITEMS = 60;
const MAX_SINGLE_SEGMENT_CHARS = 6000;

function splitOversizedSegment(text: string, maxLen = MAX_SINGLE_SEGMENT_CHARS): string[] {
  if (text.length <= maxLen) return [text];
  const parts: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf(". ", maxLen);
    if (cut < maxLen * 0.4) cut = remaining.lastIndexOf(" ", maxLen);
    if (cut < maxLen * 0.4) cut = maxLen;
    parts.push(remaining.slice(0, cut + 1).trim());
    remaining = remaining.slice(cut + 1).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

async function sendProxyChunk(params: {
  texts: string[];
  sourceLanguage: LanguageCode;
  targetLanguage: Exclude<LanguageCode, "auto">;
  glossary: Array<{ sourceTerm: string; targetTerm: string }>;
  signal?: AbortSignal;
}): Promise<MachineTranslationResponse> {
  const { texts, sourceLanguage, targetLanguage, glossary, signal } = params;

  try {
    const response = await fetch("/api/translate/machine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        texts,
        sourceLanguage,
        targetLanguage,
        glossary,
      }),
      signal,
    });

    const contentType = response.headers.get("content-type") || "";
    const isJson = contentType.includes("application/json");

    if (response.ok && isJson) {
      return (await response.json()) as MachineTranslationResponse;
    }

    if (!response.ok && isJson) {
      let message = "Falha na tradução automática.";
      try {
        const payload = (await response.json()) as { error?: string };
        if (payload?.error) message = payload.error;
      } catch {
        // ignore JSON parse errors
      }
      throw new Error(message);
    }

    // Non-JSON response (e.g., static hosting / SPA fallback returning <!doctype html>)
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof Error && err.message !== "Failed to fetch" && !err.message.includes("JSON")) {
      throw err;
    }
  }

  try {
    return await translateDirectlyWithoutServer({
      texts,
      sourceLanguage,
      targetLanguage,
      glossary,
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new Error(formatDirectTranslationError(err));
  }
}

export async function translateTextsWithoutAi(params: {
  texts: string[];
  sourceLanguage: LanguageCode;
  targetLanguage: Exclude<LanguageCode, "auto">;
  wordBank?: WordBankEntry[];
  signal?: AbortSignal;
}): Promise<MachineTranslationResponse> {
  const { texts, sourceLanguage, targetLanguage, wordBank = [], signal } = params;

  if (texts.length === 0) {
    return {
      translations: [],
      detectedLanguage: {
        code: sourceLanguage === "auto" ? "en" : sourceLanguage,
        name: sourceLanguage === "auto" ? "Inglês" : sourceLanguage.toUpperCase(),
        confidence: 1,
        needsConfirmation: false,
        alternativeCandidates: [],
      },
      engine: "noop",
    };
  }

  const relevantGlossary = wordBank
    .filter(
      (entry) =>
        entry.confirmed &&
        entry.targetLanguage === targetLanguage &&
        (sourceLanguage === "auto" || entry.sourceLanguage === sourceLanguage)
    )
    .map((entry) => ({
      sourceTerm: entry.sourceTerm.trim(),
      targetTerm: entry.targetTerm.trim(),
    }))
    .filter(
      (entry) =>
        entry.sourceTerm.length > 0 &&
        entry.sourceTerm.length <= 120 &&
        entry.targetTerm.length > 0 &&
        entry.targetTerm.length <= 120
    )
    .slice(0, 150);

  // Flatten any unusually long single segment so every request item stays well within limits
  const flatTexts: string[] = [];
  const segmentRanges: Array<{ start: number; count: number }> = [];
  for (const text of texts) {
    const pieces = splitOversizedSegment(text);
    segmentRanges.push({ start: flatTexts.length, count: pieces.length });
    flatTexts.push(...pieces);
  }

  // Inside the Android/iOS APK there is no local Express server (/api/* returns index.html).
  // Use native CapacitorHttp directly against the classical non-AI translation services.
  if (Capacitor.isNativePlatform()) {
    try {
      const directResult = await translateDirectlyWithoutServer({
        texts: flatTexts,
        sourceLanguage,
        targetLanguage,
        glossary: relevantGlossary,
        signal,
      });
      return {
        ...directResult,
        translations: segmentRanges.map(({ start, count }) =>
          directResult.translations.slice(start, start + count).join(" ").trim()
        ),
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new Error(formatDirectTranslationError(err));
    }
  }

  // Split dense pages (e.g., RPG manuals/tables with >120 positioned text blocks) into safe batches
  const flatTranslations: string[] = [];
  let detectedLanguage: DetectedLanguageInfo | undefined;
  let engine = "google_nmt";

  for (let offset = 0; offset < flatTexts.length; offset += MAX_PROXY_ITEMS) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const slice = flatTexts.slice(offset, offset + MAX_PROXY_ITEMS);
    const chunkResponse = await sendProxyChunk({
      texts: slice,
      sourceLanguage,
      targetLanguage,
      glossary: relevantGlossary,
      signal,
    });
    flatTranslations.push(...chunkResponse.translations);
    if (!detectedLanguage) {
      detectedLanguage = chunkResponse.detectedLanguage;
    }
    if (chunkResponse.engine !== "noop") {
      engine = chunkResponse.engine;
    }
  }

  return {
    translations: segmentRanges.map(({ start, count }) =>
      flatTranslations.slice(start, start + count).join(" ").trim()
    ),
    detectedLanguage: detectedLanguage ?? {
      code: sourceLanguage === "auto" ? "en" : sourceLanguage,
      name: sourceLanguage === "auto" ? "Inglês" : sourceLanguage.toUpperCase(),
      confidence: 1,
      needsConfirmation: false,
      alternativeCandidates: [],
    },
    engine,
  };
}

export function matchWordBankTermsInSegment(
  originalText: string,
  targetLanguage: string,
  wordBank: WordBankEntry[],
  sourceLanguage?: string
): KeyTermSuggestion[] {
  if (!originalText.trim() || wordBank.length === 0) return [];
  const effectiveSource = sourceLanguage && sourceLanguage !== "auto" ? sourceLanguage : undefined;
  const candidateEntries = effectiveSource
    ? matchingTerms(originalText, effectiveSource, targetLanguage, wordBank)
    : Array.from(
        new Set(
          wordBank
            .filter((entry) => entry.targetLanguage === targetLanguage)
            .map((entry) => entry.sourceLanguage)
        )
      ).flatMap((lang) => matchingTerms(originalText, lang, targetLanguage, wordBank));

  const seen = new Set<string>();
  const matched: KeyTermSuggestion[] = [];
  for (const entry of candidateEntries) {
    const key = `${entry.sourceLanguage}|${entry.sourceTerm.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push({
      sourceTerm: entry.sourceTerm,
      translatedTerm: entry.targetTerm,
      uncertain: false,
      note: entry.note,
    });
    if (matched.length >= 8) break;
  }
  return matched;
}
