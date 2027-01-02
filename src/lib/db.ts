import type {
  TranslationProject,
  UncertaintyFlag,
  WordBankEntry,
} from "../types/translation";

const DB_NAME = "poliglota-studio-db";
const DB_VERSION = 2;
const PROJECTS = "projects";
const WORD_BANK = "wordBank";
const FLAGS = "reviewFlags";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECTS)) {
        db.createObjectStore(PROJECTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(WORD_BANK)) {
        db.createObjectStore(WORD_BANK, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(FLAGS)) {
        const store = db.createObjectStore(FLAGS, { keyPath: "id" });
        store.createIndex("by_project", "projectId", { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });

  return dbPromise;
}

async function transact<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  execute: (tx: IDBTransaction) => T
): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.onabort = () => reject(tx.error ?? new Error("A gravação foi interrompida."));
    try {
      const result = execute(tx);
      tx.oncomplete = () => resolve(result);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

async function readAll<T>(store: string): Promise<T[]> {
  const request = await transact(store, "readonly", (tx) => tx.objectStore(store).getAll());
  return request.result;
}

export async function getAllProjects(): Promise<TranslationProject[]> {
  return (await readAll<TranslationProject>(PROJECTS)).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(project: TranslationProject): Promise<void> {
  await transact(PROJECTS, "readwrite", (tx) => tx.objectStore(PROJECTS).put(project));
}

export async function saveProjectAndReviewFlags(
  project: TranslationProject,
  flags: UncertaintyFlag[]
): Promise<void> {
  await transact([PROJECTS, FLAGS], "readwrite", (tx) => {
    tx.objectStore(PROJECTS).put(project);
    for (const flag of flags) tx.objectStore(FLAGS).put(flag);
  });
}

export async function deleteProjectById(id: string): Promise<void> {
  await transact([PROJECTS, FLAGS], "readwrite", (tx) => {
    tx.objectStore(PROJECTS).delete(id);
    const request = tx.objectStore(FLAGS).index("by_project").openCursor(id);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
  });
}

export async function getAllWordBankEntries(): Promise<WordBankEntry[]> {
  return (await readAll<WordBankEntry>(WORD_BANK)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveWordBankEntry(entry: WordBankEntry): Promise<void> {
  await transact(WORD_BANK, "readwrite", (tx) => tx.objectStore(WORD_BANK).put(entry));
}

export async function deleteWordBankEntry(id: string): Promise<void> {
  await transact(WORD_BANK, "readwrite", (tx) => tx.objectStore(WORD_BANK).delete(id));
}

export async function getAllReviewFlags(): Promise<UncertaintyFlag[]> {
  return (await readAll<UncertaintyFlag>(FLAGS)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function restoreLibrary(data: {
  projects: TranslationProject[];
  wordBank: WordBankEntry[];
  reviewFlags: UncertaintyFlag[];
}): Promise<void> {
  await transact([PROJECTS, WORD_BANK, FLAGS], "readwrite", (tx) => {
    // add() aborts the entire restore on duplicate IDs, preserving existing work.
    for (const project of data.projects) tx.objectStore(PROJECTS).add(project);
    for (const entry of data.wordBank) tx.objectStore(WORD_BANK).add(entry);
    for (const flag of data.reviewFlags) tx.objectStore(FLAGS).add(flag);
  });
}
