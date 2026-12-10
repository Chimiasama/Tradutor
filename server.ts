import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = "gemini-4-hydrogen";

const LANGUAGE_LABELS: Record<string, string> = {
  auto: "Detectar automaticamente",
  en: "Inglês (English)",
  ja: "Japonês (日本語)",
  es: "Espanhol (Español)",
  ru: "Russo (Русский)",
  zh: "Chinês Mandarim (中文 普通话)",
  ko: "Coreano (한국어)",
  pt: "Português",
};

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY não configurada no servidor.");
    (err as Error & { statusCode?: number }).statusCode = 500;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      if (status === 400 || status === 401 || status === 403 || status === 404) {
        throw err;
      }
      if (attempt < maxRetries) {
        const delayMs = 600 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

function formatApiError(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const status = e?.statusCode || e?.status || 500;
  const rawMessage = e?.message || "Erro interno ao processar tradução.";

  if (status === 403 || rawMessage.includes("PERMISSION_DENIED") || rawMessage.includes("API_KEY_INVALID")) {
    return {
      status: 403,
      message: "Chave da API Gemini ausente ou inválida. Verifique sua chave em Settings > Secrets.",
    };
  }
  if (status === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message: "Limite de requisições atingido temporariamente. Reduza o ritmo da fila ou tente novamente em instantes.",
    };
  }
  return { status, message: rawMessage };
}

function buildGlossaryPrompt(glossary?: Array<{ sourceTerm: string; targetTerm: string }>): string {
  if (!glossary || glossary.length === 0) return "";
  const items = glossary
    .slice(0, 80)
    .map((g) => `- "${g.sourceTerm}" => "${g.targetTerm}"`)
    .join("\n");
  return `\n\nBANCO DE PALAVRAS CONFIRMADO PELO USUÁRIO (respeite estritamente estas traduções quando os termos aparecerem):\n${items}`;
}

const app = express();
app.use(express.json({ limit: "25mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/translate/text", async (req, res) => {
  try {
    const {
      paragraphs,
      pageNumber = 1,
      sourceLanguage = "auto",
      targetLanguage = "en",
      glossary = [],
      contextHint = "",
    } = req.body as {
      paragraphs: Array<{ paragraphIndex: number; text: string; lineRange?: string }>;
      pageNumber?: number;
      sourceLanguage?: string;
      targetLanguage?: string;
      glossary?: Array<{ sourceTerm: string; targetTerm: string }>;
      contextHint?: string;
    };

    if (!Array.isArray(paragraphs) || paragraphs.length === 0) {
      res.status(400).json({ error: "Nenhum parágrafo enviado para tradução." });
      return;
    }

    const ai = getAiClient();
    const targetLabel = LANGUAGE_LABELS[targetLanguage] || targetLanguage;
    const sourceInstruction =
      sourceLanguage === "auto"
        ? "Detecte automaticamente o idioma de origem. Se houver dúvida real (texto curto, ambíguo, mistura de kanjis chineses/japoneses ou baixa confiança < 0.85), defina needsConfirmation = true e liste candidatos alternativos."
        : `O idioma de origem informado pelo usuário é: ${LANGUAGE_LABELS[sourceLanguage] || sourceLanguage}. Ainda assim, valide se corresponde ao texto.`;

    const glossarySection = buildGlossaryPrompt(glossary);
    const contextSection = contextHint ? `\nCONTEXTO DA PÁGINA ANTERIOR: ${contextHint}` : "";

    const prompt = `Você é um tradutor editorial de precisão multilíngue.
Traduza os parágrafos da Página ${pageNumber} para o idioma de destino: ${targetLabel}.
${sourceInstruction}${contextSection}${glossarySection}

Regras:
1. Preserve o sentido, o tom e a fidelidade terminológica de cada parágrafo.
2. Mantenha o mesmo paragraphIndex e informe lineRange (ex: "1-3" ou "4-6") estimado por quebras de linha.
3. Para cada parágrafo, extraia de 1 a 4 keyTerms (termos importantes, nomes próprios, termos técnicos ou expressões que possam gerar dúvida) com tradução sugerida, e marque uncertain = true quando houver ambiguidade lexical que mereça confirmação do usuário.
4. Gere pageSummary em português com até 1 frase curta resumindo o assunto desta página para manter continuidade nas próximas páginas.

PARÁGRAFOS DE ENTRADA:
${JSON.stringify(paragraphs)}`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedLanguage: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING, description: "Código ISO-639-1 (en, ja, es, ru, zh, ko, pt, etc.)" },
                  name: { type: Type.STRING, description: "Nome do idioma em português" },
                  confidence: { type: Type.NUMBER, description: "Confiança entre 0 e 1" },
                  needsConfirmation: { type: Type.BOOLEAN },
                  alternativeCandidates: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        code: { type: Type.STRING },
                        name: { type: Type.STRING },
                        confidence: { type: Type.NUMBER },
                      },
                      required: ["code", "name", "confidence"],
                    },
                  },
                },
                required: ["code", "name", "confidence", "needsConfirmation", "alternativeCandidates"],
              },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    paragraphIndex: { type: Type.INTEGER },
                    lineRange: { type: Type.STRING },
                    originalText: { type: Type.STRING },
                    translatedText: { type: Type.STRING },
                    keyTerms: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          sourceTerm: { type: Type.STRING },
                          translatedTerm: { type: Type.STRING },
                          uncertain: { type: Type.BOOLEAN },
                          note: { type: Type.STRING },
                        },
                        required: ["sourceTerm", "translatedTerm", "uncertain"],
                      },
                    },
                  },
                  required: ["paragraphIndex", "lineRange", "originalText", "translatedText", "keyTerms"],
                },
              },
              pageSummary: { type: Type.STRING },
            },
            required: ["detectedLanguage", "segments", "pageSummary"],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? "{}").trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post("/api/translate/image", async (req, res) => {
  try {
    const {
      imageBase64,
      mimeType = "image/jpeg",
      pageNumber = 1,
      mode = "scan_document",
      sourceLanguage = "auto",
      targetLanguage = "en",
      readingDirection = "rtl_manga",
      contextHint = "",
      glossary = [],
    } = req.body as {
      imageBase64: string;
      mimeType?: string;
      pageNumber?: number;
      mode?: "scan_document" | "manga" | "camera";
      sourceLanguage?: string;
      targetLanguage?: string;
      readingDirection?: "rtl_manga" | "ltr_comic";
      contextHint?: string;
      glossary?: Array<{ sourceTerm: string; targetTerm: string }>;
    };

    if (!imageBase64) {
      res.status(400).json({ error: "Imagem não fornecida." });
      return;
    }

    const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, "");
    const ai = getAiClient();
    const targetLabel = LANGUAGE_LABELS[targetLanguage] || targetLanguage;
    const glossarySection = buildGlossaryPrompt(glossary);
    const contextSection = contextHint ? `\nCONTEXTO DA PÁGINA ANTERIOR: ${contextHint}` : "";

    const mangaDirectionInstruction =
      readingDirection === "ltr_comic"
        ? "Esta imagem é uma página de WEBTOON, MANHWA ou HQ ocidental. Leia os quadros e balões estritamente da ESQUERDA para a DIREITA e de CIMA para BAIXO, numerando readingOrder (1, 2, 3...) e paragraphIndex nessa exata ordem."
        : "Esta imagem é uma página de MANGÁ tradicional. Leia os quadros e balões estritamente da DIREITA para a ESQUERDA e de CIMA para BAIXO, numerando readingOrder (1, 2, 3...) e paragraphIndex nessa exata ordem.";

    const modeHint =
      mode === "manga"
        ? `${mangaDirectionInstruction} Inclua caixas de narração e onomatopeias (sfx) relevantes. Mantenha traduções naturais e concisas para caber nos balões.`
        : mode === "camera"
        ? "Esta imagem foi capturada pela câmera ao vivo. Identifique placas, menus, páginas de livros, balões de mangá ou textos impressos visíveis e traduza cada bloco com sua caixa delimitadora precisa."
        : "Esta imagem é uma página escaneada de documento (PDF scan / foto de texto). Faça OCR completo de todos os parágrafos, títulos e legendas na ordem de leitura.";

    const sourceInstruction =
      sourceLanguage === "auto"
        ? "Detecte o idioma presente na imagem. Se houver dúvida (< 0.85) ou caracteres ambíguos, marque needsConfirmation = true e forneça candidatos alternativos."
        : `Idioma de origem informado: ${LANGUAGE_LABELS[sourceLanguage] || sourceLanguage}.`;

    const prompt = `Você é um motor de OCR visual + tradução de alta precisão.
${modeHint}
Idioma de destino: ${targetLabel}.
${sourceInstruction}${contextSection}${glossarySection}

Para cada bloco de texto encontrado na Página ${pageNumber}:
- Informe box2d no formato [ymin, xmin, ymax, xmax] normalizado de 0 a 1000.
- Informe paragraphIndex (1, 2, 3...) e lineRange (ex: "1-2") seguindo rigorosamente a ordem de leitura.
- Informe readingOrder (1, 2, 3...) na sequência exata de leitura.
- Classifique regionType como: dialogue_bubble, narration_box, sfx, heading, paragraph, caption ou sign.
- Retorne originalText (exatamente como transcrito via OCR) e translatedText (traduzido para ${targetLabel}).
- Extraia keyTerms importantes ou ambíguos para o banco de palavras.
- Gere pageSummary em português com até 1 frase curta resumindo a cena/diálogo desta página para manter continuidade nas páginas seguintes.
- Se não houver texto legível na imagem, retorne containsText = false e regions = [].`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              containsText: { type: Type.BOOLEAN },
              detectedLanguage: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING },
                  name: { type: Type.STRING },
                  confidence: { type: Type.NUMBER },
                  needsConfirmation: { type: Type.BOOLEAN },
                  alternativeCandidates: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        code: { type: Type.STRING },
                        name: { type: Type.STRING },
                        confidence: { type: Type.NUMBER },
                      },
                      required: ["code", "name", "confidence"],
                    },
                  },
                },
                required: ["code", "name", "confidence", "needsConfirmation", "alternativeCandidates"],
              },
              regions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    regionIndex: { type: Type.INTEGER },
                    paragraphIndex: { type: Type.INTEGER },
                    lineRange: { type: Type.STRING },
                    readingOrder: { type: Type.INTEGER },
                    regionType: { type: Type.STRING },
                    box2d: {
                      type: Type.ARRAY,
                      items: { type: Type.INTEGER },
                      description: "[ymin, xmin, ymax, xmax] em escala 0..1000",
                    },
                    originalText: { type: Type.STRING },
                    translatedText: { type: Type.STRING },
                    keyTerms: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          sourceTerm: { type: Type.STRING },
                          translatedTerm: { type: Type.STRING },
                          uncertain: { type: Type.BOOLEAN },
                          note: { type: Type.STRING },
                        },
                        required: ["sourceTerm", "translatedTerm", "uncertain"],
                      },
                    },
                  },
                  required: [
                    "regionIndex",
                    "paragraphIndex",
                    "lineRange",
                    "readingOrder",
                    "regionType",
                    "box2d",
                    "originalText",
                    "translatedText",
                    "keyTerms",
                  ],
                },
              },
              pageSummary: { type: Type.STRING },
            },
            required: ["containsText", "detectedLanguage", "regions", "pageSummary"],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? "{}").trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post("/api/translate/term", async (req, res) => {
  try {
    const {
      term,
      contextSentence = "",
      sourceLanguage = "auto",
      targetLanguage = "en",
    } = req.body as {
      term: string;
      contextSentence?: string;
      sourceLanguage?: string;
      targetLanguage?: string;
    };

    if (!term || !term.trim()) {
      res.status(400).json({ error: "Termo não informado." });
      return;
    }

    const ai = getAiClient();
    const targetLabel = LANGUAGE_LABELS[targetLanguage] || targetLanguage;
    const sourceLabel = sourceLanguage === "auto" ? "detectado automaticamente" : LANGUAGE_LABELS[sourceLanguage] || sourceLanguage;

    const prompt = `Analise o termo "${term.trim()}" (idioma de origem: ${sourceLabel}) dentro do contexto: "${contextSentence}".
Forneça a tradução principal para ${targetLabel}, até 4 alternativas de tradução dependendo do contexto, leitura/pronúncia (romaji, pinyin, romanização ou IPA se útil), classe gramatical e uma explicação curta em português para ajudar o usuário a confirmar e salvar no Banco de Palavras.`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedSourceCode: { type: Type.STRING },
              primaryTranslation: { type: Type.STRING },
              alternatives: { type: Type.ARRAY, items: { type: Type.STRING } },
              readingOrPronunciation: { type: Type.STRING },
              partOfSpeech: { type: Type.STRING },
              explanation: { type: Type.STRING },
            },
            required: [
              "detectedSourceCode",
              "primaryTranslation",
              "alternatives",
              "readingOrPronunciation",
              "partOfSpeech",
              "explanation",
            ],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? "{}").trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post("/api/translate/glossary-extract", async (req, res) => {
  try {
    const {
      segments,
      sourceLanguage = "auto",
      targetLanguage = "en",
    } = req.body as {
      segments: Array<{
        segmentId: string;
        pageNumber: number;
        paragraphIndex: number;
        lineRange: string;
        originalText: string;
        translatedText: string;
      }>;
      sourceLanguage?: string;
      targetLanguage?: string;
    };

    if (!Array.isArray(segments) || segments.length === 0) {
      res.status(400).json({ error: "Nenhum trecho traduzido disponível para gerar glossário." });
      return;
    }

    const ai = getAiClient();
    const targetLabel = LANGUAGE_LABELS[targetLanguage] || targetLanguage;
    const sourceLabel =
      sourceLanguage === "auto"
        ? "detectado automaticamente"
        : LANGUAGE_LABELS[sourceLanguage] || sourceLanguage;

    // Limit payload size safely for large multi-hundred-page projects by batching top segments
    const batch = segments.slice(0, 60);

    const prompt = `Analise os trechos traduzidos abaixo (origem: ${sourceLabel} → destino: ${targetLabel}) e gere um glossário terminológico estruturado.
Extraia os termos mais relevantes (nomes próprios, termos técnicos, vocabulário recorrente, expressões idiomáticas e termos ambíguos).
Para cada termo retorne:
- sourceTerm: termo exato no idioma original
- targetTerm: tradução padronizada para ${targetLabel}
- readingOrPronunciation: leitura/romanização (se aplicável, ou string vazia)
- partOfSpeech: classe gramatical em português
- note: breve explicação contextual em português
- uncertain: true se houver ambiguidade de sentido que mereça revisão humana
- segmentIds: lista com os segmentId onde o termo aparece nos trechos fornecidos

TRECHOS:
${JSON.stringify(batch)}`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              terms: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sourceTerm: { type: Type.STRING },
                    targetTerm: { type: Type.STRING },
                    readingOrPronunciation: { type: Type.STRING },
                    partOfSpeech: { type: Type.STRING },
                    note: { type: Type.STRING },
                    uncertain: { type: Type.BOOLEAN },
                    segmentIds: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: [
                    "sourceTerm",
                    "targetTerm",
                    "readingOrPronunciation",
                    "partOfSpeech",
                    "note",
                    "uncertain",
                    "segmentIds",
                  ],
                },
              },
            },
            required: ["terms"],
          },
        },
      })
    );

    const parsed = JSON.parse((response.text ?? "{\"terms\":[]}").trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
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
    app.get("/{*path}", (_req, res) => {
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
