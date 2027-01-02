import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function navigate(page: Page, name: string | RegExp) {
  const menu = button(page, "Abrir navegação");
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation").getByRole("button", { name }).click();
}

async function importText(page: Page, text: string) {
  await page.goto("/");
  await button(page, "Colar texto corrido").click();
  await page.getByPlaceholder(/^Cole aqui/).fill(text);
  await button(page, "Importar para tradução manual").click();
  await button(page, "Revisar tradução").click();
}

async function approveFirst(page: Page, translation: string) {
  await button(page, "Inserir tradução").first().click();
  await page.getByRole("textbox", { name: "Tradução do trecho" }).fill(translation);
  await button(page, "Salvar e aprovar").click();
  await expect(page.getByText(translation, { exact: true })).toBeVisible();
}

test("recupera rascunhos, preserva traduções e exporta apenas o que foi aprovado", async ({ page }) => {
  const errors: string[] = [];
  const removedCalls: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/api\/translate|generativelanguage\.googleapis/.test(request.url())) removedCalls.push(request.url());
  });

  await importText(page, "Primeiro parágrafo.\n\nSegundo parágrafo.");
  await button(page, "Inserir tradução").first().click();
  await page.getByRole("textbox", { name: "Tradução do trecho" }).fill("First paragraph.");
  await button(page, "Inserir tradução").last().click();
  await page.getByRole("textbox", { name: "Tradução do trecho" }).fill("Second paragraph.");
  await button(page, "Salvar rascunho").click();
  await expect(page.getByText("Second paragraph.", { exact: true })).toBeVisible();

  await page.reload();
  await button(page, "Revisar tradução").click();
  await button(page, "Inserir tradução").click();
  await expect(page.getByRole("textbox", { name: "Tradução do trecho" })).toHaveValue("First paragraph.");
  await button(page, "Salvar e aprovar").click();
  await expect(page.getByText("First paragraph.", { exact: true })).toBeVisible();

  await navigate(page, "Documentos e Mangás");
  await expect(page.getByText("1 de 2 trechos aprovados.")).toBeVisible();
  const approvedDownload = page.waitForEvent("download");
  await button(page, ".TXT").click();
  const approved = await readFile(await (await approvedDownload).path(), "utf8");
  expect(approved).toContain("First paragraph.");
  expect(approved).not.toContain("Second paragraph.");

  await page.getByRole("checkbox", { name: "Incluir traduções ainda não aprovadas" }).check();
  const draftDownload = page.waitForEvent("download");
  await button(page, ".TXT").click();
  expect(await readFile(await (await draftDownload).path(), "utf8")).toContain("Second paragraph.");
  expect(errors).toEqual([]);
  expect(removedCalls).toEqual([]);
});

test("informa uma falha no IndexedDB e permite salvar a mesma edição novamente", async ({ page }) => {
  await importText(page, "Trecho de teste.");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "projects") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Falha de cota simulada", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
  });

  await button(page, "Inserir tradução").click();
  await page.getByRole("textbox", { name: "Tradução do trecho" }).fill("Repeated save.");
  await button(page, "Salvar e aprovar").click();
  await expect(page.getByRole("alert")).toContainText("Falha ao gravar");
  await expect(page.getByRole("textbox", { name: "Tradução do trecho" })).toHaveValue("Repeated save.");
  await button(page, "Salvar e aprovar").click();
  await expect(page.getByRole("status")).toContainText("Dados salvos");
  await page.reload();
  await expect(page.getByText("Repeated save.", { exact: true })).toBeVisible();
});

test("mantém termos homógrafos separados por idioma de origem", async ({ page }) => {
  await page.goto("/");
  await navigate(page, /^Banco de Palavras/);

  for (const [language, target] of [["en", "presente"], ["es", "talento"]]) {
    await button(page, "Adicionar termo").click();
    await page.getByPlaceholder("Ex: 図書館").fill("don");
    await page.getByPlaceholder("Ex: Biblioteca").fill(target);
    await page.locator("form select").first().selectOption(language);
    await button(page, "Salvar termo").click();
    await expect(button(page, target)).toBeVisible();
  }

  await expect(page.getByRole("row").filter({ hasText: "Inglês" })).toContainText("presente");
  await expect(page.getByRole("row").filter({ hasText: "Espanhol" })).toContainText("talento");
});

test("mantém prévias do lote e restaura imagens de projetos antigos", async ({ page }) => {
  await page.goto("/");
  const png = await page.evaluate(() => {
    const image = document.createElement("canvas");
    image.width = 16;
    image.height = 16;
    image.getContext("2d")?.fillRect(1, 1, 6, 6);
    return image.toDataURL().split(",")[1];
  });
  const files = Array.from({ length: 16 }, (_, i) => ({
    name: `p${String(i + 1).padStart(2, "0")}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  }));

  await page.locator("input[type=file][accept*='image']").first().setInputFiles(files);
  await button(page, "Colar texto corrido").click();
  await page.getByRole("button", { name: /Lote de Mangá/ }).click();
  await expect.poll(() => page.locator("main img").first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await button(page, "Importar para tradução manual").click();
  await button(page, "Revisar tradução").click();
  await approveFirst(page, "Primeira página traduzida.");
  await page.reload();
  await button(page, "Revisar tradução").click();
  await expect(page.getByRole("img", { name: "Página 16", exact: true })).toBeVisible();

  // Recreate records written by the old version without image previews.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("poliglota-studio-db");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("projects", "readwrite");
      const store = tx.objectStore("projects");
      const read = store.getAll();
      read.onsuccess = () => {
        for (const project of read.result) {
          project.pages.forEach((item: { imageDataUrl?: string }) => { delete item.imageDataUrl; });
          store.put(project);
        }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));

  await page.reload();
  await page.getByText("Reanexar arquivo(s)", { exact: true }).waitFor();
  await page.locator("input[type=file][accept*='image']").setInputFiles([...files].reverse());
  await expect(page.getByText("Reanexar arquivo(s)", { exact: true })).toBeHidden();
  await button(page, "Revisar tradução").click();
  await expect(page.getByRole("img", { name: "Página 16", exact: true })).toBeVisible();
  await expect(page.getByText("Primeira página traduzida.", { exact: true })).toBeVisible();
});

test("desenha uma região de mangá e adiciona um trecho manual", async ({ page }) => {
  await page.goto("/");
  await button(page, "Testar com página de mangá (Japonês)").click();
  await expect(button(page, "Lote de Mangá (1 pág.)")).toBeVisible({ timeout: 20_000 });
  await button(page, "Importar para tradução manual").click();
  await button(page, "Revisar tradução").click();
  await button(page, "Marcar região").click();
  for (const label of ["Base (%)", "Direita (%)"]) await page.getByLabel(label, { exact: true }).fill("40");
  await button(page, "Salvar região").click();
  await expect(button(page, "Ajustar região")).toBeVisible();
  await button(page, "Adicionar região").click();
  for (const label of ["Base (%)", "Direita (%)"]) await page.getByLabel(label, { exact: true }).fill("60");
  await button(page, "Salvar região").click();
  await expect(button(page, "Inserir tradução")).toHaveCount(2);
});

test("exporta backup, restaura em outra instalação e recusa duplicatas", async ({ page, browser }) => {
  await importText(page, "Original do backup.");
  await approveFirst(page, "Backup translation.");
  await page.getByText("Backup", { exact: true }).click();
  const backupDownloaded = page.waitForEvent("download");
  await button(page, "Baixar cópia").click();
  const backup = await readFile(await (await backupDownloaded).path());

  const restored = await browser.newPage();
  try {
    await restored.goto("/");
    await restored.getByText("Backup", { exact: true }).click();
    const input = restored.getByLabel("Restaurar cópia");
    const file = { name: "backup.json", mimeType: "application/json", buffer: backup };
    await input.setInputFiles(file);
    await expect(restored.getByText("Backup translation.", { exact: true })).toBeVisible();
    await input.setInputFiles(file);
    await expect(restored.getByRole("alert")).toContainText("Nenhum dado foi substituído");
    await expect(restored.getByText("Backup translation.", { exact: true })).toHaveCount(1);
  } finally {
    await restored.close();
  }
});

test("importa PDF e Word e gera um PDF com texto pesquisável", async ({ page }) => {
  const { jsPDF } = await import("jspdf");
  const { Document, Packer, Paragraph } = await import("docx");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = new jsPDF();
  pdf.text("Original em PDF.", 15, 22);
  const docx = await Packer.toBuffer(new Document({
    sections: [{ children: [new Paragraph("Original em Word.")] }],
  }));

  await page.goto("/");
  const fileInput = page.locator("main input[type=file][accept*='pdf']");
  await fileInput.setInputFiles({
    name: "original.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf.output("arraybuffer")),
  });
  await button(page, "Importar para tradução manual").click();
  await expect(page.getByText("Original em PDF.", { exact: true })).toBeVisible();
  await button(page, "Revisar tradução").click();
  await approveFirst(page, "A searchable translation.");
  await navigate(page, "Documentos e Mangás");
  const exported = page.waitForEvent("download");
  await button(page, "Baixar PDF traduzido").click();
  const bytes = await readFile(await (await exported).path());
  const loaded = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: true });
  try {
    const pageOne = await (await loaded.promise).getPage(1);
    const content = await pageOne.getTextContent();
    expect(content.items.map((item) => "str" in item ? item.str : "").join(" ")).toContain("A searchable translation.");
  } finally {
    await loaded.destroy();
  }

  await button(page, "Novo arquivo").click();
  await fileInput.setInputFiles({
    name: "original.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docx,
  });
  await button(page, "Importar para tradução manual").click();
  await expect(page.getByText("Original em Word.", { exact: true })).toBeVisible();
});

test("acumula capturas da câmera em um único mangá na ordem das fotos", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Lote de Mangá/ }).click();
  const camera = page.getByLabel("Fotografar página");
  await expect(camera).toHaveAttribute("capture", "environment");
  const images = await page.evaluate(() => ["#0080ff", "#ff8000"].map((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 32, 32);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }));

  for (const encoded of images) {
    await camera.setInputFiles({ name: "camera.jpg", mimeType: "image/jpeg", buffer: Buffer.from(encoded, "base64") });
  }
  await expect(page.getByRole("button", { name: "Lote de Mangá (2 pág.)" })).toBeVisible();
  await button(page, "Importar para tradução manual").click();
  await button(page, "Revisar tradução").click();

  for (const [index, channel] of [[0, 2], [1, 0]]) {
    const image = page.getByRole("img", { name: `Página ${index + 1}`, exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement, channel) => {
      if (!img.complete || !img.naturalWidth) return 0;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[channel];
    }, channel)).toBeGreaterThan(220);
  }

  const pageFilter = page.getByRole("combobox", { name: "Filtrar por página" });
  for (const [pageNumber, translation] of [[1, "Primeiro balão."], [2, "Segundo balão."]] as const) {
    // Target the page explicitly instead of relying on the first edit button moving after an async save.
    await pageFilter.selectOption(String(pageNumber));
    await expect(page.getByRole("img", { name: `Página ${pageNumber}`, exact: true })).toBeVisible();
    await approveFirst(page, translation);
    await expect(page.getByRole("textbox", { name: "Tradução do trecho" })).toBeHidden();
    await expect(page.getByText("Aprovado", { exact: true })).toBeVisible();
  }
  await navigate(page, "Documentos e Mangás");
  await expect(page.getByText("2 de 2 trechos aprovados.")).toBeVisible();
  const exported = page.waitForEvent("download");
  await button(page, "Baixar PDF traduzido").click();
  const bytes = await readFile(await (await exported).path());
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loaded = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: true });
  try {
    const pdf = await loaded.promise;
    expect(pdf.numPages).toBe(2);
    for (const [pageNumber, translation] of [[1, "Primeiro balão."], [2, "Segundo balão."]] as const) {
      const content = await (await pdf.getPage(pageNumber)).getTextContent();
      expect(content.items.map((item) => "str" in item ? item.str : "").join(" ")).toContain(translation);
    }
  } finally {
    await loaded.destroy();
  }
});

test("preserva vão entre colunas, cobre texto em balão opaco e aplica qualidade alta/limpeza ampla", async ({ page }) => {
  await page.goto("/");

  // Create a synthetic 400x400 test page: left column black stroke, right column stacked manga bubbles (black & blue).
  const imageDataUrl = await page.evaluate(() => {
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = 400;
    srcCanvas.height = 400;
    const sctx = srcCanvas.getContext("2d")!;
    sctx.fillStyle = "#FFFFFF";
    sctx.fillRect(0, 0, 400, 400);
    sctx.fillStyle = "#000000";
    sctx.fillRect(30, 60, 120, 20);
    sctx.fillRect(210, 60, 120, 20);
    sctx.fillStyle = "#0080ff";
    sctx.fillRect(210, 160, 120, 20);
    return srcCanvas.toDataURL("image/png");
  });

  const now = Date.now();
  const backupPayload = {
    format: "poliglota-studio",
    version: 1,
    projects: [
      {
        id: "proj-layout-check",
        title: "Layout RPG",
        fileName: "pagina.png",
        fileSizeBytes: 1024,
        kind: "manga_image",
        totalPages: 1,
        processedPages: 1,
        sourceLanguage: "en",
        confirmedSourceLanguage: "en",
        targetLanguage: "pt",
        cadence: "balanced",
        startPage: 1,
        endPage: 1,
        status: "completed",
        createdAt: now,
        updatedAt: now,
        pages: [
          {
            pageNumber: 1,
            sourceFileName: "pagina.png",
            status: "done",
            extractionMode: "ocr_vision",
            imageDataUrl,
            segments: [
              {
                id: "col-left",
                pageNumber: 1,
                paragraphIndex: 1,
                lineRange: "1-2",
                regionType: "document_text",
                box2d: [100, 50, 300, 400], // y:40..120, x:20..160
                originalText: "Short RPG rule.",
                translatedText: "Esta é uma tradução bem mais longa em português para testar se o texto vaza para o vão entre colunas de um manual de RPG.",
                reviewStatus: "approved",
                keyTerms: [],
              },
              {
                id: "bubble-top",
                pageNumber: 1,
                paragraphIndex: 2,
                lineRange: "1",
                regionType: "dialogue_bubble",
                box2d: [100, 500, 300, 900], // y:40..120, x:200..360
                originalText: "Wait!",
                translatedText: "Espere! Uma frase propositalmente enorme que não pode invadir o balão logo abaixo em hipótese alguma.",
                reviewStatus: "approved",
                keyTerms: [],
              },
              {
                id: "bubble-bot",
                pageNumber: 1,
                paragraphIndex: 3,
                lineRange: "1",
                regionType: "dialogue_bubble",
                box2d: [350, 500, 550, 900], // y:140..220, x:200..360
                originalText: "What?",
                translatedText: "O quê?",
                reviewStatus: "approved",
                keyTerms: [],
              },
            ],
          },
        ],
      },
    ],
    wordBank: [],
    reviewFlags: [],
  };

  await page.getByText("Backup", { exact: true }).click();
  await page.getByLabel("Restaurar cópia").setInputFiles({
    name: "layout-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backupPayload)),
  });
  await expect(page.getByText("3 de 3 trechos aprovados.")).toBeVisible();

  // Select High quality & Wide erase margin and verify persistence across reload.
  await page.getByLabel("Qualidade da exportação visual").selectOption("high");
  await page.getByLabel("Margem de limpeza do texto original").selectOption("wide");
  await page.reload();
  await expect(page.getByLabel("Qualidade da exportação visual")).toHaveValue("high");
  await expect(page.getByLabel("Margem de limpeza do texto original")).toHaveValue("wide");

  // Export single page PNG and verify pixels: clean gutter between columns & opaque fill over original blue marker.
  const pngDownload = page.waitForEvent("download");
  await button(page, "Baixar página (.png)").click();
  const pngBytes = await readFile(await (await pngDownload).path());
  const pngDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;

  const pixelChecks = await page.evaluate(async (url) => {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);

    const gutter = ctx.getImageData(170, 30, 22, 100).data;
    let gutterDark = 0;
    for (let i = 0; i < gutter.length; i += 4) {
      if (gutter[i] < 200 || gutter[i + 1] < 200 || gutter[i + 2] < 200) gutterDark += 1;
    }

    const bot = ctx.getImageData(210, 160, 120, 20).data;
    let botBlue = 0;
    for (let i = 0; i < bot.length; i += 4) {
      if (bot[i + 2] > 200 && bot[i] < 80) botBlue += 1;
    }

    return { gutterDark, botBlue };
  }, pngDataUrl);

  expect(pixelChecks.gutterDark).toBe(0);
  expect(pixelChecks.botBlue).toBe(0);

  // Also verify PDF export completes cleanly with High quality + Wide erase margin.
  const pdfDownload = page.waitForEvent("download");
  await button(page, "Baixar PDF traduzido").click();
  expect((await (await pdfDownload).path())).toBeTruthy();
});


