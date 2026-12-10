/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from "react";
import {
  BookMarked,
  Camera,
  ClipboardCheck,
  FileText,
  Menu,
  Trash2,
  X,
} from "lucide-react";
import { CameraTranslator } from "./components/CameraTranslator";
import { DocumentWorkspace } from "./components/DocumentWorkspace";
import { TermInspectorPanel } from "./components/TermInspectorPanel";
import { TranslationReviewWorkspace } from "./components/TranslationReviewWorkspace";
import { WordBankView } from "./components/WordBankView";
import {
  deleteProjectById,
  deleteWordBankEntry,
  getAllProjects,
  getAllReviewFlags,
  getAllWordBankEntries,
  saveProject,
  saveReviewFlag,
  saveWordBankEntry,
} from "./lib/db";
import {
  TARGET_LANGUAGES,
  type TranslationProject,
  type UncertaintyFlag,
  type WordBankEntry,
  type WordOccurrence,
} from "./types/translation";

type WorkspaceTab = "documents" | "review" | "camera" | "wordbank";

interface InspectingTermState {
  term: string;
  initialTranslation?: string;
  contextSentence: string;
  sourceLanguage: string;
  targetLanguage: string;
  occurrence: WordOccurrence;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("documents");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [projects, setProjects] = useState<TranslationProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [wordBank, setWordBank] = useState<WordBankEntry[]>([]);
  const [reviewFlags, setReviewFlags] = useState<UncertaintyFlag[]>([]);

  const [inspectingTerm, setInspectingTerm] = useState<InspectingTermState | null>(null);
  const [highlightLocation, setHighlightLocation] = useState<{
    projectId: string;
    pageNumber: number;
    paragraphIndex: number;
  } | null>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([getAllProjects(), getAllWordBankEntries(), getAllReviewFlags()]).then(
      ([loadedProjects, loadedWords, loadedFlags]) => {
        if (!mounted) return;
        // Recover any project that was mid-run when tab closed
        const normalizedProjects = loadedProjects.map((p) =>
          p.status === "running"
            ? {
                ...p,
                status: "paused" as const,
                pages: p.pages.map((pg) =>
                  pg.status === "processing" ? { ...pg, status: "pending" as const } : pg
                ),
              }
            : p
        );
        setProjects(normalizedProjects);
        if (normalizedProjects.length > 0) {
          setActiveProjectId(normalizedProjects[0].id);
        }
        setWordBank(loadedWords);
        setReviewFlags(loadedFlags);
      }
    );
    return () => {
      mounted = false;
    };
  }, []);

  const handleSaveProject = useCallback((project: TranslationProject) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === project.id);
      const next = exists
        ? prev.map((p) => (p.id === project.id ? project : p))
        : [project, ...prev];
      return next.sort((a, b) => b.updatedAt - a.updatedAt);
    });
    saveProject(project);
  }, []);

  const handleDeleteProject = useCallback(
    async (id: string) => {
      await deleteProjectById(id);
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== id);
        if (activeProjectId === id) {
          setActiveProjectId(next[0]?.id ?? null);
        }
        return next;
      });
    },
    [activeProjectId]
  );

  const handleSaveWordToBank = useCallback(
    async (payload: {
      sourceTerm: string;
      targetTerm: string;
      sourceLanguage: string;
      targetLanguage: string;
      readingOrPronunciation?: string;
      partOfSpeech?: string;
      note?: string;
      occurrence?: WordOccurrence;
    }) => {
      setWordBank((prev) => {
        const existing = prev.find(
          (w) =>
            w.sourceTerm.toLowerCase() === payload.sourceTerm.toLowerCase() &&
            w.targetLanguage === payload.targetLanguage
        );

        let updatedEntry: WordBankEntry;
        if (existing) {
          const hasOcc =
            payload.occurrence &&
            existing.occurrences.some(
              (o) =>
                o.projectId === payload.occurrence!.projectId &&
                o.pageNumber === payload.occurrence!.pageNumber &&
                o.paragraphIndex === payload.occurrence!.paragraphIndex
            );
          updatedEntry = {
            ...existing,
            targetTerm: payload.targetTerm,
            readingOrPronunciation:
              payload.readingOrPronunciation || existing.readingOrPronunciation,
            partOfSpeech: payload.partOfSpeech || existing.partOfSpeech,
            note: payload.note || existing.note,
            confirmed: true,
            occurrences:
              payload.occurrence && !hasOcc
                ? [payload.occurrence, ...existing.occurrences]
                : existing.occurrences,
          };
          saveWordBankEntry(updatedEntry);
          return prev.map((w) => (w.id === existing.id ? updatedEntry : w));
        }

        updatedEntry = {
          id: `wb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sourceTerm: payload.sourceTerm,
          targetTerm: payload.targetTerm,
          sourceLanguage: payload.sourceLanguage,
          targetLanguage: payload.targetLanguage,
          readingOrPronunciation: payload.readingOrPronunciation,
          partOfSpeech: payload.partOfSpeech,
          note: payload.note,
          confirmed: true,
          createdAt: Date.now(),
          occurrences: payload.occurrence ? [payload.occurrence] : [],
        };
        saveWordBankEntry(updatedEntry);
        return [updatedEntry, ...prev];
      });
    },
    []
  );

  const handleUpdateWordBankEntry = useCallback(async (id: string, targetTerm: string) => {
    setWordBank((prev) =>
      prev.map((w) => {
        if (w.id !== id) return w;
        const updated = { ...w, targetTerm };
        saveWordBankEntry(updated);
        return updated;
      })
    );
  }, []);

  const handleDeleteWordBankEntry = useCallback(async (id: string) => {
    await deleteWordBankEntry(id);
    setWordBank((prev) => prev.filter((w) => w.id !== id));
  }, []);

  const handleJumpToLocation = useCallback(
    (projectId: string, pageNumber: number, paragraphIndex: number) => {
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;
      setActiveProjectId(projectId);
      setHighlightLocation({ projectId, pageNumber, paragraphIndex });
      setActiveTab("documents");
    },
    [projects]
  );

  const handleSaveReviewFlag = useCallback((flag: UncertaintyFlag) => {
    setReviewFlags((prev) => [flag, ...prev]);
    saveReviewFlag(flag);
  }, []);

  const handleResolveReviewFlag = useCallback(
    (flagId: string, resolvedTranslation?: string) => {
      setReviewFlags((prev) =>
        prev.map((f) => {
          if (f.id !== flagId) return f;
          const updated: UncertaintyFlag = {
            ...f,
            status: "resolved",
            resolvedAt: Date.now(),
            resolvedTranslation,
          };
          saveReviewFlag(updated);
          return updated;
        })
      );
    },
    []
  );

  const openFlagsCount = reviewFlags.filter((f) => f.status === "open").length;

  const breadcrumbLabel =
    activeTab === "documents"
      ? "Documentos, PDF Scan, Word e Mangás"
      : activeTab === "review"
      ? "Revisão Interativa e Glossário"
      : activeTab === "camera"
      ? "Câmera ao Vivo e Foto Traduzida"
      : "Banco de Palavras e Localizações";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/35 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Workspace Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-68 flex-col border-r border-slate-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Poliglota Studio
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Fechar menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3 border-b border-slate-200" aria-label="Modos de trabalho">
          <button
            type="button"
            onClick={() => {
              setActiveTab("documents");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "documents"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span>Documentos e Mangás</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("review");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "review"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <span className="flex items-center gap-3">
              <ClipboardCheck className="h-4 w-4 shrink-0" />
              <span>Revisão Interativa</span>
            </span>
            {openFlagsCount > 0 && (
              <span className="font-mono tabular-nums text-xs text-amber-700">
                {openFlagsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("camera");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "camera"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <Camera className="h-4 w-4 shrink-0" />
            <span>Câmera ao Vivo</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("wordbank");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "wordbank"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <span className="flex items-center gap-3">
              <BookMarked className="h-4 w-4 shrink-0" />
              <span>Banco de Palavras</span>
            </span>
            <span className="font-mono tabular-nums text-xs text-slate-500">
              {wordBank.length}
            </span>
          </button>
        </nav>

        {/* Project History */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          <div className="px-2 pt-1 text-xs font-medium text-slate-400">
            Traduções recentes
          </div>

          {projects.length === 0 ? (
            <p className="px-2 py-2 text-xs text-slate-400">
              Nenhum documento processado ainda.
            </p>
          ) : (
            <div className="space-y-1">
              {projects.map((proj) => {
                const isSelected = activeProjectId === proj.id && activeTab === "documents";
                return (
                  <div
                    key={proj.id}
                    className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs transition-colors ${
                      isSelected
                        ? "bg-slate-100 text-slate-900 font-medium"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveProjectId(proj.id);
                        setActiveTab("documents");
                        setMobileMenuOpen(false);
                      }}
                      className="flex-1 truncate text-left pr-2"
                    >
                      <div className="truncate">{proj.title}</div>
                      <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                        {proj.processedPages}/{proj.totalPages} pág. ·{" "}
                        {proj.targetLanguage.toUpperCase()}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(proj.id)}
                      className="rounded p-1 text-slate-400 opacity-0 group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 focus:opacity-100"
                      aria-label={`Excluir ${proj.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Supported Languages Footer */}
        <div className="border-t border-slate-200 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-700">Idiomas disponíveis</div>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            {TARGET_LANGUAGES.map((l) => l.label).join(" · ")}
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Abrir navegação"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="truncate text-sm font-medium text-slate-600">
              Estúdio <span className="mx-1.5 text-slate-300">/</span>
              <span className="text-slate-900">{breadcrumbLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeTab !== "camera" && (
              <button
                type="button"
                onClick={() => setActiveTab("camera")}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>Abrir câmera</span>
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {activeTab === "documents" && (
            <DocumentWorkspace
              projects={projects}
              activeProjectId={activeProjectId}
              highlightLocation={highlightLocation}
              wordBank={wordBank}
              onSelectProject={setActiveProjectId}
              onSaveProject={handleSaveProject}
              onInspectTerm={setInspectingTerm}
              onClearHighlight={() => setHighlightLocation(null)}
              onOpenReview={() => setActiveTab("review")}
            />
          )}

          {activeTab === "review" && (
            <TranslationReviewWorkspace
              projects={projects}
              activeProjectId={activeProjectId}
              wordBank={wordBank}
              reviewFlags={reviewFlags}
              onSelectProject={setActiveProjectId}
              onSaveProject={handleSaveProject}
              onSaveReviewFlag={handleSaveReviewFlag}
              onResolveReviewFlag={handleResolveReviewFlag}
              onSaveWordToBank={handleSaveWordToBank}
              onInspectTerm={setInspectingTerm}
              onGoToDocuments={() => setActiveTab("documents")}
            />
          )}

          {activeTab === "camera" && (
            <CameraTranslator wordBank={wordBank} onInspectTerm={setInspectingTerm} />
          )}

          {activeTab === "wordbank" && (
            <WordBankView
              entries={wordBank}
              onAddManualEntry={handleSaveWordToBank}
              onUpdateEntry={handleUpdateWordBankEntry}
              onDeleteEntry={handleDeleteWordBankEntry}
              onJumpToLocation={handleJumpToLocation}
            />
          )}
        </main>
      </div>

      {inspectingTerm && (
        <TermInspectorPanel
          term={inspectingTerm.term}
          initialTranslation={inspectingTerm.initialTranslation}
          contextSentence={inspectingTerm.contextSentence}
          sourceLanguage={inspectingTerm.sourceLanguage}
          targetLanguage={inspectingTerm.targetLanguage}
          occurrence={inspectingTerm.occurrence}
          onSaveWord={(payload) => handleSaveWordToBank(payload)}
          onClose={() => setInspectingTerm(null)}
        />
      )}
    </div>
  );
}
