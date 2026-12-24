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
    .slice(0, 150)
    .map((entry) => ({
      sourceTerm: entry.sourceTerm,
      targetTerm: entry.targetTerm,
    }));

  const response = await fetch("/api/translate/machine", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      texts,
      sourceLanguage,
      targetLanguage,
      glossary: relevantGlossary,
    }),
    signal,
  });

  if (!response.ok) {
    let message = "Falha na tradução automática.";
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload?.error) message = payload.error;
    } catch {
      // ignore JSON parse errors
    }
    throw new Error(message);
  }

  return (await response.json()) as MachineTranslationResponse;
}

export function matchWordBankTermsInSegment(
  originalText: string,
  targetLanguage: string,
  wordBank: WordBankEntry[]
): KeyTermSuggestion[] {
  if (!originalText.trim() || wordBank.length === 0) return [];
  const lowerOriginal = originalText.toLowerCase();
  const matched: KeyTermSuggestion[] = [];
  const seen = new Set<string>();

  for (const entry of wordBank) {
    if (entry.targetLanguage !== targetLanguage) continue;
    const needle = entry.sourceTerm.trim().toLowerCase();
    if (!needle || seen.has(needle)) continue;
    if (lowerOriginal.includes(needle)) {
      seen.add(needle);
      matched.push({
        sourceTerm: entry.sourceTerm,
        translatedTerm: entry.targetTerm,
        uncertain: false,
        note: entry.note,
      });
    }
    if (matched.length >= 8) break;
  }

  return matched;
}
