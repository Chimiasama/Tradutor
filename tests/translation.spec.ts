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
