import { buildCsvBlob } from "../lib/csv";
import { PageRegionPicker } from "./PageRegionPicker";
import { downloadFile } from "../lib/download";
import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  BookMarked,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  Flag,
  ImageOff,
  Languages,
  Search,
} from "lucide-react";
import {
  buildSegmentCoordinate,
  confirmLanguageForProject,
  deriveLocalGlossaryFromProject,
  flagSegmentUncertainty,
  getDisplayTranslation,
  getEffectiveReviewStatus,
  matchingTerms,
  searchGlossaryItems,
  updateSegmentReview,
} from "../lib/reviewEngine";
import {
  getLanguageLabel,
  TARGET_LANGUAGES,
  type GlossaryTermRecord,
  type TranslatedSegment,
  type TranslationProject,
  type UncertaintyFlag,
  type UncertaintyReason,
  type WordBankEntry,
  type WordOccurrence,
} from "../types/translation";

interface TranslationReviewWorkspaceProps {
  projects: TranslationProject[];
  activeProjectId: string | null;
  wordBank: WordBankEntry[];
  reviewFlags: UncertaintyFlag[];
  onSelectProject: (id: string) => void;
  onSaveProject: (project: TranslationProject, flags?: UncertaintyFlag[]) => Promise<boolean>;
  onSaveWordToBank: (payload: {
    sourceTerm: string;
    targetTerm: string;
    sourceLanguage: string;
    targetLanguage: string;
    readingOrPronunciation?: string;
    partOfSpeech?: string;
    note?: string;
    derivedFromReview?: boolean;
    occurrence?: WordOccurrence;
  }) => Promise<boolean>;
  onInspectTerm: (payload: {
    term: string;
    initialTranslation?: string;
    contextSentence: string;
    sourceLanguage: string;
    targetLanguage: string;
    occurrence: WordOccurrence;
  }) => void;
  onGoToDocuments: () => void;
}

const REASON_LABELS: Record<UncertaintyReason, string> = {
  lexical_ambiguity: "Ambiguidade lexical",
  idiom: "Expressão idiomática",
  ocr_noise: "Ruído de OCR / Scan",
  language_mix: "Mistura de idiomas",
  user_flagged: "Dúvida manual",
};

export const TranslationReviewWorkspace: React.FC<TranslationReviewWorkspaceProps> = ({
  projects,
  activeProjectId,
  wordBank,
  reviewFlags,
  onSelectProject,
  onSaveProject,
  onSaveWordToBank,
  onInspectTerm,
  onGoToDocuments,
}) => {
  const translatedProjects = useMemo(
    () =>
      projects.filter((p) =>
        p.pages.some((pg) => pg.status === "done" && !pg.illustrationOnly && pg.segments.length > 0)
      ),
    [projects]
  );

  const activeProject = useMemo(() => {
    return (
      translatedProjects.find((p) => p.id === activeProjectId) ||
      translatedProjects[0] ||
      null
    );
  }, [translatedProjects, activeProjectId]);

  const [reviewSubTab, setReviewSubTab] = useState<"segments" | "glossary">("segments");
  const [statusFilter, setStatusFilter] = useState<"all" | "flagged" | "unreviewed" | "approved">("all");
  const [pageFilter, setPageFilter] = useState<number | "all">("all");
  const [segmentQuery, setSegmentQuery] = useState("");
  const [focusedSegmentId, setFocusedSegmentId] = useState<string | null>(null);

  // Inline edit state
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [draftError, setDraftError] = useState(false);
  const [region, setRegion] = useState<{ segmentId: string; add: boolean } | null>(null);
  const [downloadError, setDownloadError] = useState(false);

  const draftKey = (segmentId: string) => `poliglota:rascunho:${activeProject?.id}:${segmentId}`;
  const changeDraft = (segmentId: string, value: string) => {
    setEditingText(value);
    try {
      localStorage.setItem(draftKey(segmentId), value);
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  };

  const openEditor = (segment: TranslatedSegment) => {
    setEditingSegmentId(segment.id);
    setFlaggingSegmentId(null);
    setDraftError(false);
    try {
      setEditingText(localStorage.getItem(draftKey(segment.id)) ?? getDisplayTranslation(segment));
    } catch {
      setEditingText(getDisplayTranslation(segment));
      setDraftError(true);
    }
  };

  // Inline uncertainty flagging form state
  const [flaggingSegmentId, setFlaggingSegmentId] = useState<string | null>(null);
  const [flagReason, setFlagReason] = useState<UncertaintyReason>("lexical_ambiguity");
  const [flagTerm, setFlagTerm] = useState("");
  const [flagNote, setFlagNote] = useState("");

  // Language confirmation override selector
  const [selectedLangOverride, setSelectedLangOverride] = useState<string>("");

  // Glossary state
  const [glossarySearch, setGlossarySearch] = useState("");
  const [glossaryFilter, setGlossaryFilter] = useState<"all" | "uncertain" | "saved">("all");
  useEffect(() => {
    setPageFilter("all");
    setRegion(null);
    setFocusedSegmentId(null);
    setEditingSegmentId(null);
    setFlaggingSegmentId(null);
    if (activeProject) {
      setSelectedLangOverride(
        activeProject.confirmedSourceLanguage ||
          activeProject.pages.find((p) => p.detectedLanguage)?.detectedLanguage?.code ||
          (activeProject.sourceLanguage === "auto" ? "" : activeProject.sourceLanguage)
      );
    }
  }, [activeProject?.id]);

  // All coordinate-mapped segments for active project
  const allSegments = useMemo(() => {
    if (!activeProject) return [];
    const list: Array<{
      segment: TranslatedSegment;
      detectedLang?: string;
      imageDataUrl?: string;
      langConfidence?: number;
      langConfirmed?: boolean;
    }> = [];

    for (const page of activeProject.pages) {
      if (page.status !== "done" || page.illustrationOnly) continue;
      for (const seg of page.segments) {
        list.push({
          segment: {
            ...seg,
            coordinate: buildSegmentCoordinate(activeProject.id, seg),
          },
          detectedLang: page.detectedLanguage?.code,
          imageDataUrl: page.imageDataUrl,
          langConfidence: page.detectedLanguage?.confidence,
          langConfirmed: page.languageConfirmedByUser,
        });
      }
    }
    return list;
  }, [activeProject]);

  const projectFlags = useMemo(() => {
    if (!activeProject) return [];
    return reviewFlags.filter((f) => f.projectId === activeProject.id);
  }, [reviewFlags, activeProject?.id]);

  // Language summary across pages
  const languageSummary = useMemo(() => {
    if (!activeProject) return null;
    const donePages = activeProject.pages.filter((p) => p.status === "done" && !p.illustrationOnly);
    const uncertainPages = donePages.filter(
      (p) => p.detectedLanguage?.needsConfirmation && !p.languageConfirmedByUser
    );
    const confidences = donePages
      .map((p) => p.detectedLanguage?.confidence)
      .filter((c): c is number => typeof c === "number");
    const avgConfidence =
      confidences.length > 0
        ? confidences.reduce((sum, v) => sum + v, 0) / confidences.length
        : 1;
    const primaryCode =
      activeProject.confirmedSourceLanguage ||
      donePages.find((p) => p.detectedLanguage)?.detectedLanguage?.code ||
      activeProject.sourceLanguage;
    const allConfirmed =
      Boolean(activeProject.confirmedSourceLanguage) && uncertainPages.length === 0;

    return {
      primaryCode,
      avgConfidence,
      uncertainPages,
      allConfirmed,
    };
  }, [activeProject]);

  // Metrics
  const metrics = useMemo(() => {
    let approved = 0;
    let flagged = 0;
    let unreviewed = 0;
    for (const item of allSegments) {
      const st = getEffectiveReviewStatus(item.segment);
      if (st === "approved" || st === "reviewed") approved += 1;
      else if (st === "flagged_uncertain") flagged += 1;
      else unreviewed += 1;
    }
    return {
      total: allSegments.length,
      approved,
      flagged,
      unreviewed,
    };
  }, [allSegments]);

  // Filtered segments
  const filteredSegments = useMemo(() => {
    const q = segmentQuery.trim().toLowerCase();
    return allSegments.filter(({ segment }) => {
      if (pageFilter !== "all" && segment.pageNumber !== pageFilter) return false;
      const st = getEffectiveReviewStatus(segment);
      if (statusFilter === "flagged" && st !== "flagged_uncertain") return false;
      if (statusFilter === "approved" && st !== "approved" && st !== "reviewed") return false;
      if (statusFilter === "unreviewed" && st !== "unreviewed") return false;

      if (!q) return true;
      const coordLabel = `pág. ${segment.pageNumber} pag ${segment.pageNumber} parág. ${segment.paragraphIndex} parag ${segment.paragraphIndex} linhas ${segment.lineRange}`.toLowerCase();
      return (
        segment.originalText.toLowerCase().includes(q) ||
        getDisplayTranslation(segment).toLowerCase().includes(q) ||
        coordLabel.includes(q)
      );
    });
  }, [allSegments, pageFilter, statusFilter, segmentQuery]);

  // Derived Glossary
  const glossaryItems = useMemo<GlossaryTermRecord[]>(() => {
    if (!activeProject) return [];
    return deriveLocalGlossaryFromProject(activeProject, wordBank);
  }, [activeProject, wordBank]);

  const filteredGlossary = useMemo(
    () => searchGlossaryItems(glossaryItems, glossarySearch, glossaryFilter),
    [glossaryItems, glossarySearch, glossaryFilter]
  );

  const handleConfirmLanguage = () => {
    if (!activeProject || !selectedLangOverride) return;
    const label = getLanguageLabel(selectedLangOverride);
    const updated = confirmLanguageForProject(activeProject, selectedLangOverride, label);
    onSaveProject(updated);
  };

  const handleToggleIllustrationOnlyPage = async (pageNum: number, nextValue: boolean) => {
    if (!activeProject) return;
    const updatedPages = activeProject.pages.map((p) => {
      if (p.pageNumber !== pageNum) return p;
      return {
        ...p,
        illustrationOnly: nextValue,
        status: nextValue ? ("done" as const) : p.segments.length > 0 ? ("done" as const) : ("pending" as const),
        errorMessage: undefined,
      };
    });
    const updated: TranslationProject = {
      ...activeProject,
      pages: updatedPages,
      processedPages: updatedPages.filter((p) => p.status === "done").length,
      updatedAt: Date.now(),
    };
    if (await onSaveProject(updated)) {
      if (nextValue && pageFilter === pageNum) setPageFilter("all");
    }
  };

  const handleSubmitFlag = async (segment: TranslatedSegment) => {
    if (!activeProject) return;
    const { updatedProject, flag } = flagSegmentUncertainty(activeProject, segment, {
      reason: flagReason,
      flaggedTerm: flagTerm,
      note: flagNote,
    });
    if (!(await onSaveProject(updatedProject, [flag]))) return;
    setFlaggingSegmentId(null);
    setFlagTerm("");
    setFlagNote("");
  };

  const saveSegment = async (segment: TranslatedSegment, value: string, approve: boolean) => {
    if (!activeProject || !value.trim()) return false;
    const flags = projectFlags.filter((flag) => flag.segmentId === segment.id && flag.status === "open");
    const updated = updateSegmentReview(activeProject, segment.id, segment.pageNumber, {
      reviewStatus: approve ? "approved" : flags.length ? "flagged_uncertain" : "unreviewed",
      editedTranslation: value.trim(),
    });
    const resolved = approve ? flags.map((flag): UncertaintyFlag => ({
      ...flag,
      status: "resolved",
      resolvedAt: Date.now(),
      resolvedTranslation: value.trim(),
    })) : [];
    if (!(await onSaveProject(updated, resolved))) return false;

    try {
      const savedDraft = localStorage.getItem(draftKey(segment.id));
      if (savedDraft !== null && (savedDraft === value || savedDraft.trim() === value.trim())) {
        localStorage.removeItem(draftKey(segment.id));
      }
    } catch {
      // The translation is already committed to IndexedDB.
    }
    setEditingSegmentId((id) => id === segment.id ? null : id);
    return true;
  };

  const handleApproveSegment = (segment: TranslatedSegment, value = getDisplayTranslation(segment)) =>
    saveSegment(segment, value, true);

  const handleSaveRegion = async (segment: TranslatedSegment, box2d: NonNullable<TranslatedSegment["box2d"]>) => {
    if (!activeProject || !region) return;

    const pages = activeProject.pages.map((page) => {
      if (page.pageNumber !== segment.pageNumber) return page;
      const paragraphIndex = Math.max(0, ...page.segments.map((item) => item.paragraphIndex)) + 1;
      const part: TranslatedSegment = region.add
        ? { id: crypto.randomUUID(), pageNumber: page.pageNumber, paragraphIndex,
            lineRange: String(paragraphIndex), originalText: "", translatedText: "", keyTerms: [], regionType: "dialogue_bubble", box2d }
        : { ...segment, regionType: segment.regionType ?? "dialogue_bubble", box2d };
      part.coordinate = buildSegmentCoordinate(activeProject.id, part);

      return {
        ...page,
        segments: region.add
          ? [...page.segments, part]
          : page.segments.map((item) => item.id === part.id ? part : item),
      };
    });
    if (await onSaveProject({ ...activeProject, pages, updatedAt: Date.now() })) setRegion(null);
  };

  const handleSaveGlossaryTerm = async (item: GlossaryTermRecord) => {
    if (!activeProject) return;
    const firstCoord = item.coordinates[0];
    return onSaveWordToBank({
      sourceTerm: item.sourceTerm,
      targetTerm: item.targetTerm,
      sourceLanguage: item.sourceLanguage,
      targetLanguage: item.targetLanguage,
      readingOrPronunciation: item.readingOrPronunciation,
      partOfSpeech: item.partOfSpeech,
      note: item.note,
      derivedFromReview: true,
      occurrence: firstCoord
        ? {
            projectId: activeProject.id,
            projectTitle: activeProject.title,
            pageNumber: firstCoord.coordinate.pageNumber,
            paragraphIndex: firstCoord.coordinate.paragraphIndex,
            lineRange: firstCoord.coordinate.lineRange,
            snippet: firstCoord.snippet,
          }
        : undefined,
    });
  };

  const handleSaveAllGlossaryToBank = async () => {
    for (const item of filteredGlossary) {
      if (!item.savedInWordBank && !(await handleSaveGlossaryTerm(item))) return;
    }
  };

  const handleExportGlossary = async (format: "csv" | "json") => {
    if (!activeProject || filteredGlossary.length === 0) return;
    setDownloadError(false);
    let blob: Blob;
    if (format === "json") {
      blob = new Blob([JSON.stringify(filteredGlossary, null, 2)], {
        type: "application/json;charset=utf-8",
      });
    } else {
      const headers = [
        "Termo Original",
        "Tradução",
        "Leitura",
        "Classe",
        "Frequência",
        "Incerto",
        "Coordenadas (Página · Parágrafo · Linha)",
        "Nota",
      ];
      const rows = filteredGlossary.map((g) => {
        const coords = g.coordinates
          .map(
            (c) =>
              `Pág. ${c.coordinate.pageNumber} · Parág. ${c.coordinate.paragraphIndex} · L. ${c.coordinate.lineRange}`
          )
          .join(" | ");
        return [
          g.sourceTerm,
          g.targetTerm,
          g.readingOrPronunciation || "",
          g.partOfSpeech || "",
          String(g.frequency),
          g.uncertain ? "Sim" : "Não",
          coords,
          g.note || "",
        ];
      });
      blob = buildCsvBlob(headers, rows);
    }

    try {
      await downloadFile(blob, `${activeProject.title}-glossario.${format}`);
    } catch {
      setDownloadError(true);
    }
  };

  if (!activeProject) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">
          Nenhum conteúdo traduzido disponível para revisão
        </h2>
        <p className="mx-auto max-w-md text-sm text-slate-500">
          Traduza um PDF, documento Word, texto ou página de mangá primeiro para inspecionar trechos por página, parágrafo e linha, sinalizar dúvidas e gerar o glossário pesquisável.
        </p>
        <button
          type="button"
          onClick={onGoToDocuments}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          <span>Ir para Documentos e Mangás</span>
        </button>
      </div>
    );
  }

  const availablePages = activeProject.pages
    .filter((p) => p.status === "done" && !p.illustrationOnly)
    .map((p) => p.pageNumber);
  const illustrationPages = activeProject.pages
    .filter((p) => p.illustrationOnly)
    .map((p) => p.pageNumber);

  return (
    <div className="space-y-6">
      {/* Header + Project Switcher */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Revisão Interativa de Tradução
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Audite traduções mapeadas por página, parágrafo e linha, sinalize incertezas, confirme o idioma detectado e gere um glossário pesquisável.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            value={activeProject.id}
            onChange={(e) => onSelectProject(e.target.value)}
            aria-label="Selecionar projeto para revisar"
            className="max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-indigo-600 focus:outline-none"
          >
            {translatedProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.processedPages} pág.)
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 4-column Tabular Metric Strip */}
      <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <div className="space-y-1">
          <div className="text-xs text-slate-500">Trechos mapeados</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {metrics.total}
          </div>
        </div>
        <div className="space-y-1 border-l border-slate-100 pl-4">
          <div className="text-xs text-slate-500">Aprovados</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-700">
            {metrics.approved}
          </div>
        </div>
        <div className="space-y-1 sm:border-l sm:border-slate-100 sm:pl-4">
          <div className="text-xs text-slate-500">Sinalizados com dúvida</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-amber-700">
            {metrics.flagged}
          </div>
        </div>
        <div className="space-y-1 border-l border-slate-100 pl-4">
          <div className="text-xs text-slate-500">Termos no glossário</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-indigo-700">
            {glossaryItems.length}
          </div>
        </div>
      </div>

      {/* Language Identification & Confirmation Bar */}
      {languageSummary && (
        <div
          className={`flex flex-col gap-3 rounded-xl border p-4 lg:flex-row lg:items-center lg:justify-between ${
            languageSummary.uncertainPages.length > 0 || !languageSummary.allConfirmed
              ? "border-amber-300 bg-amber-50/70"
              : "border-slate-200 bg-white"
          }`}
        >
          <div className="flex items-start gap-3">
            <Languages className="mt-0.5 h-4 w-4 shrink-0 text-slate-700" />
            <div className="space-y-0.5 text-sm">
              <div className="font-medium text-slate-900">
                Identificação de idioma:{" "}
                <span className="font-semibold">
                  {getLanguageLabel(languageSummary.primaryCode)}
                </span>{" "}
                <span className="font-mono tabular-nums text-xs text-slate-600">
                  ({Math.round(languageSummary.avgConfidence * 100)}% confiança média)
                </span>
                {languageSummary.allConfirmed ? (
                  <span className="ml-2 text-xs font-medium text-emerald-700">
                    · Confirmado pelo usuário
                  </span>
                ) : (
                  <span className="ml-2 text-xs font-medium text-amber-800">
                    · Aguardando confirmação
                  </span>
                )}
              </div>
              {languageSummary.uncertainPages.length > 0 && (
                <p className="text-xs text-amber-900">
                  Páginas com baixa confiança ou mistura de escrita:{" "}
                  <span className="font-mono tabular-nums">
                    {languageSummary.uncertainPages.map((p) => `Pág. ${p.pageNumber}`).join(", ")}
                  </span>
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={selectedLangOverride}
              onChange={(e) => setSelectedLangOverride(e.target.value)}
              aria-label="Idioma confirmado"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
            >
              {TARGET_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label} ({l.nativeName})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleConfirmLanguage}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Confirmar idioma</span>
            </button>
          </div>
        </div>
      )}

      {/* Sub-navigation Segmented Control */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-lg bg-slate-200/70 p-1 self-start">
          <button
            type="button"
            onClick={() => setReviewSubTab("segments")}
            className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              reviewSubTab === "segments"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Trechos por Coordenada ({metrics.total})
          </button>
          <button
            type="button"
            onClick={() => setReviewSubTab("glossary")}
            className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              reviewSubTab === "glossary"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Glossário Derivado ({glossaryItems.length})
          </button>
        </div>
      </div>

      {/* PANEL A: Coordinate-Mapped Segment Review */}
      {reviewSubTab === "segments" && (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: `Todos (${metrics.total})` },
                  { id: "flagged", label: `Com dúvida (${metrics.flagged})` },
                  { id: "unreviewed", label: `Não revisados (${metrics.unreviewed})` },
                  { id: "approved", label: `Aprovados (${metrics.approved})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={pageFilter}
                onChange={(e) =>
                  setPageFilter(e.target.value === "all" ? "all" : Number(e.target.value))
                }
                aria-label="Filtrar por página"
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
              >
                <option value="all">Todas as páginas</option>
                {availablePages.map((pg) => (
                  <option key={pg} value={pg}>
                    Página {pg}
                  </option>
                ))}
              </select>

              {pageFilter !== "all" && (
                <button
                  type="button"
                  onClick={() => void handleToggleIllustrationOnlyPage(pageFilter, true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                >
                  <ImageOff className="h-3.5 w-3.5" />
                  <span>Pág. {pageFilter}: só desenho</span>
                </button>
              )}

              <div className="relative min-w-[220px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={segmentQuery}
                  onChange={(e) => setSegmentQuery(e.target.value)}
                  placeholder="Filtrar texto ou coordenada..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              {filteredSegments.some(
                ({ segment }) =>
                  getEffectiveReviewStatus(segment) !== "approved" &&
                  getDisplayTranslation(segment).trim().length > 0
              ) && (
                <button
                  type="button"
                  onClick={async () => {
                    if (!activeProject) return;
                    const targets = filteredSegments.filter(
                      ({ segment }) =>
                        getEffectiveReviewStatus(segment) !== "approved" &&
                        getDisplayTranslation(segment).trim().length > 0
                    );
                    if (targets.length === 0) return;
                    const targetIds = new Set(targets.map((t) => t.segment.id));
                    const now = Date.now();
                    const pages = activeProject.pages.map((page) => ({
                      ...page,
                      segments: page.segments.map((seg) =>
                        targetIds.has(seg.id)
                          ? { ...seg, reviewStatus: "approved" as const, reviewedAt: now }
                          : seg
                      ),
                    }));
                    const resolved = projectFlags
                      .filter((f) => f.status === "open" && targetIds.has(f.segmentId))
                      .map((f): UncertaintyFlag => ({
                        ...f,
                        status: "resolved",
                        resolvedAt: now,
                      }));
                    await onSaveProject({ ...activeProject, pages, updatedAt: now }, resolved);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Aprovar visíveis</span>
                </button>
              )}
            </div>
          </div>

          {illustrationPages.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3.5 py-2 text-xs text-amber-950">
              <ImageOff className="h-3.5 w-3.5 shrink-0 text-amber-700" />
              <span>Páginas ignoradas (somente desenho):</span>
              {illustrationPages.map((pg) => (
                <button
                  key={pg}
                  type="button"
                  onClick={() => void handleToggleIllustrationOnlyPage(pg, false)}
                  className="rounded border border-amber-300 bg-white px-2 py-0.5 font-mono tabular-nums text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                  title={`Restaurar tradução da página ${pg}`}
                >
                  Pág. {pg} ×
                </button>
              ))}
            </div>
          )}

          {filteredSegments.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-500">
              Nenhum trecho corresponde aos filtros selecionados.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSegments.map(({ segment, detectedLang, imageDataUrl }) => {
                const coord = segment.coordinate || buildSegmentCoordinate(activeProject.id, segment);
                const status = getEffectiveReviewStatus(segment);
                const displayTranslation = getDisplayTranslation(segment);
                const segFlags = projectFlags.filter(
                  (f) => f.segmentId === segment.id && f.status === "open"
                );
                const isFocused = focusedSegmentId === segment.id;
                const sourceLanguage = detectedLang || activeProject.confirmedSourceLanguage || activeProject.sourceLanguage;
                const terms = matchingTerms(segment.originalText, sourceLanguage, activeProject.targetLanguage, wordBank);

                return (
                  <div
                    key={segment.id}
                    className={`rounded-xl border bg-white p-4 space-y-3 transition-colors ${
                      isFocused
                        ? "border-indigo-600 ring-1 ring-indigo-600"
                        : status === "flagged_uncertain"
                        ? "border-amber-300"
                        : "border-slate-200"
                    }`}
                  >
                    {/* Coordinate + Status + Actions Row */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-2.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono tabular-nums font-semibold text-slate-900">
                          Pág. {coord.pageNumber} · Parág. {coord.paragraphIndex} · Linhas{" "}
                          {coord.lineRange}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        {status === "approved" || status === "reviewed" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Aprovado</span>
                          </span>
                        ) : status === "flagged_uncertain" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            <span>Sinalizado com dúvida</span>
                          </span>
                        ) : (
                          <span className="text-slate-500">Não revisado</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditor(segment)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>{displayTranslation ? "Editar" : "Inserir tradução"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setFlaggingSegmentId(
                              flaggingSegmentId === segment.id ? null : segment.id
                            );
                            setEditingSegmentId(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                        >
                          <Flag className="h-3.5 w-3.5" />
                          <span>Sinalizar dúvida</span>
                        </button>

                        {status !== "approved" && displayTranslation.trim() && (
                          <button
                            type="button"
                            onClick={() => handleApproveSegment(segment)}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 whitespace-nowrap"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Aprovar</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Side-by-side Original vs Translation */}
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-slate-400">
                          Original ({getLanguageLabel(detectedLang || activeProject.sourceLanguage)})
                        </div>
                        {imageDataUrl && region?.segmentId === segment.id ? (
                          <PageRegionPicker
                            image={imageDataUrl}
                            pageNumber={segment.pageNumber}
                            onApply={(box) => handleSaveRegion(segment, box)}
                            onClose={() => setRegion(null)}
                          />
                        ) : imageDataUrl ? (
                          <>
                            <div className="relative">
                              <img src={imageDataUrl} alt={`Página ${segment.pageNumber}`} className="w-full rounded-lg" />
                              {segment.box2d && (
                                <span
                                  className="pointer-events-none absolute border-2 border-indigo-600 bg-indigo-300/20"
                                  style={{
                                    top: `${segment.box2d[0] / 10}%`, left: `${segment.box2d[1] / 10}%`,
                                    height: `${(segment.box2d[2] - segment.box2d[0]) / 10}%`,
                                    width: `${(segment.box2d[3] - segment.box2d[1]) / 10}%`,
                                  }}
                                />
                              )}
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs font-medium text-indigo-700">
                              <button type="button" onClick={() => setRegion({ segmentId: segment.id, add: false })}>
                                {segment.box2d ? "Ajustar região" : "Marcar região"}
                              </button>
                              {segment.paragraphIndex === 1 && (
                                <button type="button" onClick={() => setRegion({ segmentId: segment.id, add: true })}>
                                  Adicionar região
                                </button>
                              )}
                            </div>
                            {segment.originalText && <p className="text-sm">{segment.originalText}</p>}
                          </>
                        ) : (
                          <p className="text-sm leading-relaxed text-slate-600">{segment.originalText}</p>
                        )}
                      </div>

                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-slate-400">
                          Tradução ({getLanguageLabel(activeProject.targetLanguage)})
                          {segment.editedTranslation !== undefined ? " · Editada manualmente" : ""}
                        </div>
                        {editingSegmentId === segment.id ? (
                          <div className="space-y-2">
                            <textarea
                              rows={3}
                              value={editingText}
                              aria-label="Tradução do trecho"
                              onChange={(e) => changeDraft(segment.id, e.target.value)}
                              onKeyDown={async (e) => {
                                if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
                                e.preventDefault();
                                const index = filteredSegments.findIndex((item) => item.segment.id === segment.id);
                                const next = filteredSegments[index + 1]?.segment;
                                if (await saveSegment(segment, editingText, false) && next) openEditor(next);
                              }}
                              className="w-full rounded-lg border border-indigo-500 px-3 py-2 text-sm leading-relaxed text-slate-900 focus:outline-none"
                              autoFocus
                            />
                            {terms.length > 0 && (
                              <div className="flex flex-wrap gap-2">
                                {terms.map((term) => (
                                  <button
                                    key={term.id}
                                    type="button"
                                    onClick={() => changeDraft(segment.id, `${editingText.trimEnd()}${editingText.trim() ? " " : ""}${term.targetTerm}`)}
                                    className="rounded border border-indigo-200 px-2 py-1 text-xs text-indigo-800"
                                  >
                                    {term.sourceTerm} → {term.targetTerm}
                                  </button>
                                ))}
                              </div>
                            )}
                            {draftError && (
                              <p role="alert" className="text-xs text-red-800">
                                O rascunho automático falhou. Salve a tradução antes de sair.
                              </p>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={!editingText.trim()}
                                onClick={() => saveSegment(segment, editingText, false)}
                                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-700 disabled:opacity-50"
                              >
                                Salvar rascunho
                              </button>
                              <button
                                type="button"
                                disabled={!editingText.trim()}
                                onClick={() => handleApproveSegment(segment, editingText.trim())}
                                className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                              >
                                Salvar e aprovar
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingSegmentId(null)}
                                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600"
                              >
                                Fechar editor
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm font-medium leading-relaxed text-slate-900">
                            {displayTranslation || "Tradução pendente"}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Existing Uncertainty Notes / Open Flags */}
                    {(segment.uncertaintyNote || segFlags.length > 0) && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                        {segFlags.map((fl) => (
                          <div key={fl.id} className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="font-semibold">{REASON_LABELS[fl.reason]}</span>
                              {fl.flaggedTerm ? ` (${fl.flaggedTerm})` : ""}: {fl.note}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleApproveSegment(segment)}
                              className="font-medium text-amber-900 underline hover:text-amber-700"
                            >
                              Marcar como resolvida
                            </button>
                          </div>
                        ))}
                        {segFlags.length === 0 && segment.uncertaintyNote && (
                          <div>Nota de dúvida: {segment.uncertaintyNote}</div>
                        )}
                      </div>
                    )}

                    {/* Inline Flag Uncertainty Form */}
                    {flaggingSegmentId === segment.id && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-700">
                              Motivo da dúvida
                            </label>
                            <select
                              value={flagReason}
                              onChange={(e) => setFlagReason(e.target.value as UncertaintyReason)}
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-600 focus:outline-none"
                            >
                              {Object.entries(REASON_LABELS).map(([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-700">
                              Termo específico (opcional)
                            </label>
                            <input
                              type="text"
                              value={flagTerm}
                              onChange={(e) => setFlagTerm(e.target.value)}
                              placeholder="Ex: expressão ou kanji duvidoso"
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-600 focus:outline-none"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700">
                            Observação para revisão
                          </label>
                          <input
                            type="text"
                            value={flagNote}
                            onChange={(e) => setFlagNote(e.target.value)}
                            placeholder="Descreva a dúvida neste trecho..."
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-600 focus:outline-none"
                          />
                        </div>

                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setFlaggingSegmentId(null)}
                            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSubmitFlag(segment)}
                            className="rounded-md bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                          >
                            Registrar dúvida na coordenada
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Quick Term Chips */}
                    {segment.keyTerms && segment.keyTerms.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-xs text-slate-400">Termos extraídos:</span>
                        {segment.keyTerms.map((kt, idx) => (
                          <button
                            key={`${segment.id}-rkt-${idx}`}
                            type="button"
                            onClick={() =>
                              onInspectTerm({
                                term: kt.sourceTerm,
                                initialTranslation: kt.translatedTerm,
                                contextSentence: segment.originalText,
                                sourceLanguage: detectedLang || activeProject.sourceLanguage,
                                targetLanguage: activeProject.targetLanguage,
                                occurrence: {
                                  projectId: activeProject.id,
                                  projectTitle: activeProject.title,
                                  pageNumber: coord.pageNumber,
                                  paragraphIndex: coord.paragraphIndex,
                                  lineRange: coord.lineRange,
                                  snippet: segment.originalText.slice(0, 120),
                                },
                              })
                            }
                            className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                              kt.uncertain
                                ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                                : "border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-400 hover:text-indigo-700"
                            }`}
                          >
                            {kt.sourceTerm} → {kt.translatedTerm}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PANEL B: Searchable Glossary Derived from Translated Content */}
      {reviewSubTab === "glossary" && (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[240px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={glossarySearch}
                  onChange={(e) => setGlossarySearch(e.target.value)}
                  placeholder="Pesquisar termo, leitura ou pág..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <select
                value={glossaryFilter}
                onChange={(e) =>
                  setGlossaryFilter(e.target.value as "all" | "uncertain" | "saved")
                }
                aria-label="Filtrar glossário"
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
              >
                <option value="all">Todos ({glossaryItems.length})</option>
                <option value="uncertain">Termos com dúvida</option>
                <option value="saved">Já salvos no Banco</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={filteredGlossary.length === 0}
                onClick={handleSaveAllGlossaryToBank}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                <BookMarked className="h-3.5 w-3.5" />
                <span>Salvar todos no Banco</span>
              </button>

              <button
                type="button"
                disabled={filteredGlossary.length === 0}
                onClick={() => handleExportGlossary("csv")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>CSV</span>
              </button>

              <button
                type="button"
                disabled={filteredGlossary.length === 0}
                onClick={() => handleExportGlossary("json")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                <span>JSON</span>
              </button>
            </div>
          </div>

          {downloadError && <p role="alert" className="text-sm text-red-800">Falha ao exportar o glossário.</p>}

          {filteredGlossary.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">
                Nenhum termo encontrado para este filtro
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                    <th className="px-4 py-3">Original</th>
                    <th className="px-4 py-3">Tradução</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Coordenadas no Documento</th>
                    <th className="px-4 py-3 text-right">Banco de Palavras</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredGlossary.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-900">{item.sourceTerm}</div>
                        {item.readingOrPronunciation && (
                          <div className="mt-0.5 text-xs font-mono text-slate-500">
                            {item.readingOrPronunciation}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-indigo-700">{item.targetTerm}</div>
                        {(item.partOfSpeech || item.note) && (
                          <p className="mt-0.5 text-xs text-slate-500 max-w-xs">
                            {item.partOfSpeech ? `${item.partOfSpeech} · ` : ""}
                            {item.note || ""}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top text-xs whitespace-nowrap">
                        <div className="font-mono tabular-nums text-slate-600">
                          {item.frequency}x
                        </div>
                        <div
                          className={`mt-0.5 font-medium ${
                            item.uncertain ? "text-amber-700" : "text-slate-500"
                          }`}
                        >
                          {item.uncertain ? "Revisão sugerida" : "Consistente"}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="space-y-1">
                          {item.coordinates.slice(0, 3).map((c) => (
                            <button
                              key={`${item.id}-${c.segmentId}`}
                              type="button"
                              onClick={() => {
                                setFocusedSegmentId(c.segmentId);
                                setPageFilter(c.coordinate.pageNumber);
                                setStatusFilter("all");
                                setReviewSubTab("segments");
                              }}
                              className="group flex items-center gap-1 text-left text-xs font-mono tabular-nums text-slate-600 hover:text-indigo-700"
                            >
                              <span>
                                Pág. {c.coordinate.pageNumber} · Parág.{" "}
                                {c.coordinate.paragraphIndex} · L. {c.coordinate.lineRange}
                              </span>
                              <ArrowUpRight className="h-3 w-3 opacity-50 group-hover:opacity-100" />
                            </button>
                          ))}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        {item.savedInWordBank ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                            <Check className="h-3.5 w-3.5" />
                            <span>Salvo</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSaveGlossaryTerm(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:text-indigo-700"
                          >
                            <BookMarked className="h-3.5 w-3.5" />
                            <span>Salvar</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
