import React, { useEffect, useState } from "react";
import { BookMarked, Check, Loader2, X } from "lucide-react";
import { getLanguageLabel, type TermLookupResult, type WordOccurrence } from "../types/translation";

interface TermInspectorPanelProps {
  term: string;
  initialTranslation?: string;
  contextSentence: string;
  sourceLanguage: string;
  targetLanguage: string;
  occurrence: WordOccurrence;
  onSaveWord: (payload: {
    sourceTerm: string;
    targetTerm: string;
    sourceLanguage: string;
    targetLanguage: string;
    readingOrPronunciation?: string;
    partOfSpeech?: string;
    note?: string;
    occurrence: WordOccurrence;
  }) => void;
  onClose: () => void;
}

export const TermInspectorPanel: React.FC<TermInspectorPanelProps> = ({
  term,
  initialTranslation = "",
  contextSentence,
  sourceLanguage,
  targetLanguage,
  occurrence,
  onSaveWord,
  onClose,
}) => {
  const [sourceTerm, setSourceTerm] = useState(term);
  const [targetTerm, setTargetTerm] = useState(initialTranslation);
  const [note, setNote] = useState("");
  const [lookup, setLookup] = useState<TermLookupResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSourceTerm(term);
    setTargetTerm(initialTranslation);
    setLookup(null);
    setError(null);

    async function fetchAlternatives() {
      setLoading(true);
      try {
        const res = await fetch("/api/translate/term", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            term,
            contextSentence,
            sourceLanguage,
            targetLanguage,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erro ao consultar termo.");
        if (!active) return;
        setLookup(data as TermLookupResult);
        if (!initialTranslation && data.primaryTranslation) {
          setTargetTerm(data.primaryTranslation);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Não foi possível consultar alternativas.");
      } finally {
        if (active) setLoading(false);
      }
    }

    fetchAlternatives();
    return () => {
      active = false;
    };
  }, [term, initialTranslation, contextSentence, sourceLanguage, targetLanguage]);

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceTerm.trim() || !targetTerm.trim()) return;
    onSaveWord({
      sourceTerm: sourceTerm.trim(),
      targetTerm: targetTerm.trim(),
      sourceLanguage: lookup?.detectedSourceCode || sourceLanguage,
      targetLanguage,
      readingOrPronunciation: lookup?.readingOrPronunciation || undefined,
      partOfSpeech: lookup?.partOfSpeech || undefined,
      note: note.trim() || lookup?.explanation || undefined,
      occurrence,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="term-inspector-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h3 id="term-inspector-title" className="text-base font-semibold text-slate-900">
              Confirmar termo no Banco de Palavras
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
              Pág. {occurrence.pageNumber} · Parág. {occurrence.paragraphIndex} · Linhas {occurrence.lineRange}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-indigo-600"
            aria-label="Fechar inspetor"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="space-y-4 p-5">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600">
            <span className="font-medium text-slate-700">Trecho: </span>
            {contextSentence}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Termo original ({getLanguageLabel(lookup?.detectedSourceCode || sourceLanguage)})
              </label>
              <input
                type="text"
                value={sourceTerm}
                onChange={(e) => setSourceTerm(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Tradução confirmada ({getLanguageLabel(targetLanguage)})
              </label>
              <input
                type="text"
                value={targetTerm}
                onChange={(e) => setTargetTerm(e.target.value)}
                placeholder="Digite a tradução preferida"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                required
              />
            </div>
          </div>

          {loading && (
            <div className="flex items-center gap-2 py-2 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
              <span>Consultando variações de tradução e leitura...</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {lookup && (
            <div className="space-y-2.5 border-t border-slate-100 pt-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                {lookup.partOfSpeech && <span>{lookup.partOfSpeech}</span>}
                {lookup.readingOrPronunciation && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-700">{lookup.readingOrPronunciation}</span>
                  </>
                )}
              </div>

              {lookup.explanation && (
                <p className="text-xs leading-relaxed text-slate-600">{lookup.explanation}</p>
              )}

              {lookup.alternatives && lookup.alternatives.length > 0 && (
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-slate-600">
                    Opções alternativas (clique para aplicar):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {[lookup.primaryTranslation, ...lookup.alternatives]
                      .filter((v, i, arr) => v && arr.indexOf(v) === i)
                      .map((alt) => (
                        <button
                          key={alt}
                          type="button"
                          onClick={() => setTargetTerm(alt)}
                          className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                            targetTerm === alt
                              ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          {alt}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Observação opcional
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ex: Usar este termo em todos os capítulos"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
            >
              <BookMarked className="h-4 w-4" />
              <span>Confirmar no banco</span>
              <Check className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
