import React, { useState } from "react";
import { BookMarked, Check, X } from "lucide-react";
import { getLanguageLabel, type WordOccurrence } from "../types/translation";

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
  }) => Promise<boolean>;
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
  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceTerm.trim() || !targetTerm.trim()) return;
    const saved = await onSaveWord({
      sourceTerm: sourceTerm.trim(),
      targetTerm: targetTerm.trim(),
      sourceLanguage: sourceLanguage,
      targetLanguage,
      note: note.trim() || undefined,
      occurrence,
    });
    if (saved) onClose();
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
                Termo original ({getLanguageLabel(sourceLanguage)})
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
