export type LanguageCode = "auto" | "en" | "ja" | "es" | "ru" | "zh" | "ko" | "pt";

export interface LanguageOption {
  code: Exclude<LanguageCode, "auto">;
  label: string;
  nativeName: string;
  scriptFamily: string;
}

export const TARGET_LANGUAGES: LanguageOption[] = [
  { code: "en", label: "Inglês", nativeName: "English", scriptFamily: "Latin" },
  { code: "ja", label: "Japonês", nativeName: "日本語", scriptFamily: "CJK / Kana" },
  { code: "es", label: "Espanhol", nativeName: "Español", scriptFamily: "Latin" },
  { code: "ru", label: "Russo", nativeName: "Русский", scriptFamily: "Cyrillic" },
  { code: "zh", label: "Chinês (Mandarim)", nativeName: "中文 (普通话)", scriptFamily: "CJK" },
  { code: "ko", label: "Coreano", nativeName: "한국어", scriptFamily: "Hangul" },
  { code: "pt", label: "Português", nativeName: "Português", scriptFamily: "Latin" },
];

export const SOURCE_LANGUAGE_OPTIONS: Array<{ code: LanguageCode; label: string; nativeName: string }> = [
  { code: "auto", label: "Detectar automaticamente", nativeName: "Auto" },
  ...TARGET_LANGUAGES.map((l) => ({ code: l.code, label: l.label, nativeName: l.nativeName })),
];

export function getLanguageLabel(code: string): string {
  if (code === "auto") return "Automático";
  const found = TARGET_LANGUAGES.find((l) => l.code === code);
  return found ? `${found.label} (${found.nativeName})` : code.toUpperCase();
}

export type CadenceMode = "conservative" | "balanced" | "fast";

export const CADENCE_DELAY_MS: Record<CadenceMode, number> = {
  conservative: 1400,
  balanced: 650,
  fast: 150,
};

export type DocumentKind = "pdf_auto" | "pdf_scan" | "docx" | "text" | "manga_image";

export interface KeyTermSuggestion {
  sourceTerm: string;
  translatedTerm: string;
  uncertain: boolean;
  note?: string;
}

export interface DetectedLanguageInfo {
  code: string;
  name: string;
  confidence: number;
  needsConfirmation: boolean;
  alternativeCandidates: Array<{
    code: string;
    name: string;
    confidence: number;
  }>;
}

export type ReviewStatus = "unreviewed" | "reviewed" | "flagged_uncertain" | "approved";

export type UncertaintyReason =
  | "lexical_ambiguity"
  | "idiom"
  | "ocr_noise"
  | "language_mix"
  | "user_flagged";

export interface SourceCoordinate {
  projectId: string;
  pageNumber: number;
  paragraphIndex: number;
  lineRange: string;
  lineStart: number;
  lineEnd: number;
  box2d?: [number, number, number, number];
}

export interface UncertaintyFlag {
  id: string;
  projectId: string;
  segmentId: string;
  coordinate: SourceCoordinate;
  reason: UncertaintyReason;
  flaggedTerm?: string;
  note: string;
  status: "open" | "resolved";
  createdAt: number;
  resolvedAt?: number;
  resolvedTranslation?: string;
}

export interface TranslatedSegment {
  id: string;
  pageNumber: number;
  paragraphIndex: number;
  lineRange: string;
  readingOrder?: number;
  regionType?: string;
  box2d?: [number, number, number, number];
  coordinate?: SourceCoordinate;
  originalText: string;
  translatedText: string;
  editedTranslation?: string;
  reviewStatus?: ReviewStatus;
  uncertaintyNote?: string;
  reviewedAt?: number;
  keyTerms: KeyTermSuggestion[];
}

export type MangaReadingDirection = "rtl_manga" | "ltr_comic";

export interface TranslatedPage {
  pageNumber: number;
  sourceFileName?: string;
  status: "pending" | "processing" | "done" | "error";
  extractionMode: "text" | "ocr_vision";
  detectedLanguage?: DetectedLanguageInfo;
  languageConfirmedByUser?: boolean;
  segments: TranslatedSegment[];
  pageSummary?: string;
  errorMessage?: string;
  imageDataUrl?: string;
}

export interface TranslationProject {
  id: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  kind: DocumentKind;
  readingDirection?: MangaReadingDirection;
  totalPages: number;
  processedPages: number;
  sourceLanguage: LanguageCode;
  confirmedSourceLanguage?: string;
  targetLanguage: Exclude<LanguageCode, "auto">;
  cadence: CadenceMode;
  startPage: number;
  endPage: number;
  status: "idle" | "running" | "paused" | "awaiting_language" | "completed" | "error";
  pendingLanguageCheck?: {
    pageNumber: number;
    detected: DetectedLanguageInfo;
  };
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
  pages: TranslatedPage[];
}

export interface WordOccurrence {
  projectId: string;
  projectTitle: string;
  pageNumber: number;
  paragraphIndex: number;
  lineRange: string;
  snippet: string;
}

export interface WordBankEntry {
  id: string;
  sourceTerm: string;
  targetTerm: string;
  sourceLanguage: string;
  targetLanguage: string;
  readingOrPronunciation?: string;
  partOfSpeech?: string;
  note?: string;
  confirmed: boolean;
  derivedFromReview?: boolean;
  createdAt: number;
  occurrences: WordOccurrence[];
}

export interface GlossaryTermRecord {
  id: string;
  sourceTerm: string;
  targetTerm: string;
  sourceLanguage: string;
  targetLanguage: string;
  readingOrPronunciation?: string;
  partOfSpeech?: string;
  note?: string;
  uncertain: boolean;
  frequency: number;
  savedInWordBank: boolean;
  coordinates: Array<{
    segmentId: string;
    coordinate: SourceCoordinate;
    snippet: string;
  }>;
}

export interface TermLookupResult {
  detectedSourceCode: string;
  primaryTranslation: string;
  alternatives: string[];
  readingOrPronunciation: string;
  partOfSpeech: string;
  explanation: string;
}
