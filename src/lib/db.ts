import type {
  TranslationProject,
  UncertaintyFlag,
  WordBankEntry,
} from "../types/translation";

const DB_NAME = "poliglota-studio-db";
const DB_VERSION = 2;
const PROJECTS_STORE = "projects";
const WORD_BANK_STORE = "wordBank";
const REVIEW_FLAGS_STORE = "reviewFlags";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(WORD_BANK_STORE)) {
        db.createObjectStore(WORD_BANK_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(REVIEW_FLAGS_STORE)) {
        const flagStore = db.createObjectStore(REVIEW_FLAGS_STORE, { keyPath: "id" });
        flagStore.createIndex("by_project", "projectId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getAllProjects(): Promise<TranslationProject[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECTS_STORE, "readonly");
      const store = tx.objectStore(PROJECTS_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as TranslationProject[]) || [];
        resolve(list.sort((a, b) => b.updatedAt - a.updatedAt));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveProject(project: TranslationProject): Promise<void> {
  try {
    const db = await openDatabase();
    // Avoid bloating IndexedDB with large data URLs for huge multi-hundred-page PDFs
    const sanitized: TranslationProject =
      project.totalPages > 15
        ? {
            ...project,
            pages: project.pages.map((p) => ({
              ...p,
              imageDataUrl: undefined,
            })),
          }
        : project;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PROJECTS_STORE, "readwrite");
      tx.objectStore(PROJECTS_STORE).put(sanitized);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage quota warnings without crashing active translation
  }
}

export async function deleteProjectById(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PROJECTS_STORE, "readwrite");
    tx.objectStore(PROJECTS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllWordBankEntries(): Promise<WordBankEntry[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(WORD_BANK_STORE, "readonly");
      const req = tx.objectStore(WORD_BANK_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result as WordBankEntry[]) || [];
        resolve(list.sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveWordBankEntry(entry: WordBankEntry): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(WORD_BANK_STORE, "readwrite");
    tx.objectStore(WORD_BANK_STORE).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteWordBankEntry(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(WORD_BANK_STORE, "readwrite");
    tx.objectStore(WORD_BANK_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllReviewFlags(): Promise<UncertaintyFlag[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(REVIEW_FLAGS_STORE, "readonly");
      const req = tx.objectStore(REVIEW_FLAGS_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result as UncertaintyFlag[]) || [];
        resolve(list.sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveReviewFlag(flag: UncertaintyFlag): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(REVIEW_FLAGS_STORE, "readwrite");
    tx.objectStore(REVIEW_FLAGS_STORE).put(flag);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteReviewFlag(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(REVIEW_FLAGS_STORE, "readwrite");
    tx.objectStore(REVIEW_FLAGS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

