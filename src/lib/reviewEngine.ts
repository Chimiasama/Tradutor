import type {
  GlossaryTermRecord,
  ReviewStatus,
  SourceCoordinate,
  TranslatedPage,
  TranslatedSegment,
  TranslationProject,
  UncertaintyFlag,
  UncertaintyReason,
  WordBankEntry,
} from "../types/translation";

export function parseLineRange(lineRange: string): { lineStart: number; lineEnd: number } {
  const cleaned = (lineRange || "1").trim();
  const match = cleaned.match(/^(\d+)(?:\s*[-–]\s*(\d+))?/);
  if (!match) return { lineStart: 1, lineEnd: 1 };
  const lineStart = Math.max(1, Number(match[1]) || 1);
  const lineEnd = Math.max(lineStart, Number(match[2] || match[1]) || lineStart);
  return { lineStart, lineEnd };
}

export function buildSegmentCoordinate(
  projectId: string,
  segment: TranslatedSegment
): SourceCoordinate {
  if (segment.coordinate) return segment.coordinate;
  const { lineStart, lineEnd } = parseLineRange(segment.lineRange);
  return {
    projectId,
    pageNumber: segment.pageNumber,
    paragraphIndex: segment.paragraphIndex,
    lineRange: segment.lineRange || `${lineStart}`,
    lineStart,
    lineEnd,
    box2d: segment.box2d,
  };
}

export function getEffectiveReviewStatus(segment: TranslatedSegment): ReviewStatus {
  if (segment.reviewStatus) return segment.reviewStatus;
  if (segment.keyTerms?.some((k) => k.uncertain)) return "flagged_uncertain";
  return "unreviewed";
}

export function getDisplayTranslation(segment: TranslatedSegment): string {
  return segment.editedTranslation !== undefined ? segment.editedTranslation : segment.translatedText;
}

export function flagSegmentUncertainty(
  project: TranslationProject,
  segment: TranslatedSegment,
  payload: {
    reason: UncertaintyReason;
    flaggedTerm?: string;
    note: string;
  }
): { updatedProject: TranslationProject; flag: UncertaintyFlag } {
  const coordinate = buildSegmentCoordinate(project.id, segment);
  const flag: UncertaintyFlag = {
    id: `flag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    projectId: project.id,
    segmentId: segment.id,
    coordinate,
    reason: payload.reason,
    flaggedTerm: payload.flaggedTerm?.trim() || undefined,
    note: payload.note.trim() || "Marcado para revisão humana.",
    status: "open",
    createdAt: Date.now(),
  };

  const updatedProject: TranslationProject = {
    ...project,
    updatedAt: Date.now(),
    pages: project.pages.map((page) => {
      if (page.pageNumber !== segment.pageNumber) return page;
      return {
        ...page,
        segments: page.segments.map((seg) =>
          seg.id === segment.id
            ? {
                ...seg,
                coordinate,
                reviewStatus: "flagged_uncertain",
                uncertaintyNote: flag.note,
                reviewedAt: Date.now(),
              }
            : seg
        ),
      };
    }),
  };

  return { updatedProject, flag };
}

export function updateSegmentReview(
  project: TranslationProject,
  segmentId: string,
  pageNumber: number,
  updates: {
    reviewStatus: ReviewStatus;
    editedTranslation?: string;
    uncertaintyNote?: string;
  }
): TranslationProject {
  return {
    ...project,
    updatedAt: Date.now(),
    pages: project.pages.map((page) => {
      if (page.pageNumber !== pageNumber) return page;
      return {
        ...page,
        segments: page.segments.map((seg) => {
          if (seg.id !== segmentId) return seg;
          return {
            ...seg,
            coordinate: buildSegmentCoordinate(project.id, seg),
            reviewStatus: updates.reviewStatus,
            editedTranslation:
              updates.editedTranslation !== undefined
                ? updates.editedTranslation
                : seg.editedTranslation,
            uncertaintyNote:
              updates.uncertaintyNote !== undefined ? updates.uncertaintyNote : seg.uncertaintyNote,
            reviewedAt: Date.now(),
          };
        }),
      };
    }),
  };
}

export function confirmLanguageForProject(
  project: TranslationProject,
  confirmedCode: string,
  confirmedName: string,
  pageNumber?: number
): TranslationProject {
  return {
    ...project,
    confirmedSourceLanguage: confirmedCode,
    pendingLanguageCheck:
      project.pendingLanguageCheck &&
      (!pageNumber || project.pendingLanguageCheck.pageNumber === pageNumber)
        ? undefined
        : project.pendingLanguageCheck,
    status: project.status === "awaiting_language" ? "paused" : project.status,
    updatedAt: Date.now(),
    pages: project.pages.map((page) => {
      if (pageNumber && page.pageNumber !== pageNumber) return page;
      return {
        ...page,
        languageConfirmedByUser: true,
        detectedLanguage: page.detectedLanguage
          ? {
              ...page.detectedLanguage,
              code: confirmedCode,
              name: confirmedName,
              confidence: 1,
              needsConfirmation: false,
            }
          : {
              code: confirmedCode,
              name: confirmedName,
              confidence: 1,
              needsConfirmation: false,
              alternativeCandidates: [],
            },
      };
    }),
  };
}

export function deriveLocalGlossaryFromProject(
  project: TranslationProject,
  wordBank: WordBankEntry[]
): GlossaryTermRecord[] {
  const map = new Map<string, GlossaryTermRecord>();
  const sourceFallback = project.confirmedSourceLanguage || project.sourceLanguage;

  for (const page of project.pages) {
    if (page.status !== "done") continue;
    const pageSourceLang = page.detectedLanguage?.code || sourceFallback;

    for (const seg of page.segments) {
      const coordinate = buildSegmentCoordinate(project.id, seg);
      const snippet = seg.originalText.slice(0, 120);

      for (const kt of seg.keyTerms || []) {
        const key = `${kt.sourceTerm.trim().toLowerCase()}::${project.targetLanguage}`;
        if (!kt.sourceTerm.trim()) continue;

        const existing = map.get(key);
        const inBank = wordBank.some(
          (w) =>
            w.sourceTerm.toLowerCase() === kt.sourceTerm.trim().toLowerCase() &&
            w.targetLanguage === project.targetLanguage
        );

        if (existing) {
          const alreadyHasCoord = existing.coordinates.some((c) => c.segmentId === seg.id);
          if (!alreadyHasCoord) {
            existing.coordinates.push({ segmentId: seg.id, coordinate, snippet });
            existing.frequency += 1;
          }
          if (kt.uncertain) existing.uncertain = true;
          if (!existing.note && kt.note) existing.note = kt.note;
          existing.savedInWordBank = existing.savedInWordBank || inBank;
        } else {
          map.set(key, {
            id: `gl-${key}`,
            sourceTerm: kt.sourceTerm.trim(),
            targetTerm: kt.translatedTerm.trim(),
            sourceLanguage: pageSourceLang,
            targetLanguage: project.targetLanguage,
            note: kt.note,
            uncertain: Boolean(kt.uncertain),
            frequency: 1,
            savedInWordBank: inBank,
            coordinates: [{ segmentId: seg.id, coordinate, snippet }],
          });
        }
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.uncertain !== b.uncertain) return a.uncertain ? -1 : 1;
    return b.frequency - a.frequency;
  });
}

export function mergeAiGlossaryTerms(
  localItems: GlossaryTermRecord[],
  aiTerms: Array<{
    sourceTerm: string;
    targetTerm: string;
    readingOrPronunciation?: string;
    partOfSpeech?: string;
    note?: string;
    uncertain: boolean;
    segmentIds: string[];
  }>,
  project: TranslationProject,
  wordBank: WordBankEntry[]
): GlossaryTermRecord[] {
  const map = new Map<string, GlossaryTermRecord>();
  for (const item of localItems) {
    map.set(`${item.sourceTerm.toLowerCase()}::${item.targetLanguage}`, { ...item });
  }

  const segmentIndex = new Map<string, { seg: TranslatedSegment; page: TranslatedPage }>();
  for (const page of project.pages) {
    for (const seg of page.segments) {
      segmentIndex.set(seg.id, { seg, page });
    }
  }

  for (const ai of aiTerms) {
    const sourceTerm = ai.sourceTerm.trim();
    if (!sourceTerm) continue;
    const key = `${sourceTerm.toLowerCase()}::${project.targetLanguage}`;
    const inBank = wordBank.some(
      (w) =>
        w.sourceTerm.toLowerCase() === sourceTerm.toLowerCase() &&
        w.targetLanguage === project.targetLanguage
    );

    const coords: GlossaryTermRecord["coordinates"] = [];
    for (const segId of ai.segmentIds || []) {
      const hit = segmentIndex.get(segId);
      if (hit) {
        coords.push({
          segmentId: segId,
          coordinate: buildSegmentCoordinate(project.id, hit.seg),
          snippet: hit.seg.originalText.slice(0, 120),
        });
      }
    }

    const existing = map.get(key);
    if (existing) {
      existing.readingOrPronunciation =
        ai.readingOrPronunciation || existing.readingOrPronunciation;
      existing.partOfSpeech = ai.partOfSpeech || existing.partOfSpeech;
      existing.note = ai.note || existing.note;
      existing.uncertain = existing.uncertain || ai.uncertain;
      existing.savedInWordBank = existing.savedInWordBank || inBank;
      for (const c of coords) {
        if (!existing.coordinates.some((ec) => ec.segmentId === c.segmentId)) {
          existing.coordinates.push(c);
          existing.frequency += 1;
        }
      }
    } else {
      map.set(key, {
        id: `gl-ai-${key}`,
        sourceTerm,
        targetTerm: ai.targetTerm.trim(),
        sourceLanguage: project.confirmedSourceLanguage || project.sourceLanguage,
        targetLanguage: project.targetLanguage,
        readingOrPronunciation: ai.readingOrPronunciation || undefined,
        partOfSpeech: ai.partOfSpeech || undefined,
        note: ai.note || undefined,
        uncertain: Boolean(ai.uncertain),
        frequency: Math.max(1, coords.length),
        savedInWordBank: inBank,
        coordinates: coords,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.uncertain !== b.uncertain) return a.uncertain ? -1 : 1;
    return b.frequency - a.frequency;
  });
}

export function searchGlossaryItems(
  items: GlossaryTermRecord[],
  query: string,
  filter: "all" | "uncertain" | "saved"
): GlossaryTermRecord[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "uncertain" && !item.uncertain) return false;
    if (filter === "saved" && !item.savedInWordBank) return false;
    if (!q) return true;

    const coordText = item.coordinates
      .map(
        (c) =>
          `p${c.coordinate.pageNumber} pag ${c.coordinate.pageNumber} parag ${c.coordinate.paragraphIndex} l${c.coordinate.lineRange}`
      )
      .join(" ")
      .toLowerCase();

    return (
      item.sourceTerm.toLowerCase().includes(q) ||
      item.targetTerm.toLowerCase().includes(q) ||
      (item.readingOrPronunciation && item.readingOrPronunciation.toLowerCase().includes(q)) ||
      (item.note && item.note.toLowerCase().includes(q)) ||
      coordText.includes(q)
    );
  });
}
