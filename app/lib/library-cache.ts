const sections = ["media", "devices", "preferences", "airing"] as const;
type Section = typeof sections[number];
type Versions = Record<Section | "scope", string>;
type Snapshot = { scope: string; version: string; data: unknown };
const database = "yuexiaji-library";
const store = "snapshots";
const logoutKey = "yuexiaji:logout";
const clearedKey = "yuexiaji:cache-cleared";
export const cacheChanged = "yuexiaji:cache-changed";
let connection: Promise<IDBDatabase> | undefined;
let generation = 0;
let clearing = false;

function openDatabase() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  }).catch(error => {
    connection = undefined;
    throw error;
  });
}

function readStoredSnapshot(snapshots: IDBObjectStore, key: Section) {
  return new Promise<Snapshot | undefined>((resolve, reject) => {
    const request = snapshots.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readSnapshot(key: Section) {
  try {
    const db = await openDatabase();
    return await readStoredSnapshot(db.transaction(store).objectStore(store), key);
  } catch { return undefined; }
}

// Measure only the serialized snapshots that this control can clear.
// Origin-wide storage estimates also include unrelated data and browser overhead.
export async function measureLibraryCache() {
  const db = await openDatabase();
  const snapshots = db.transaction(store).objectStore(store);
  const rows = await Promise.all(sections.map(key => readStoredSnapshot(snapshots, key)));
  return sections.map((key, index) => ({
    key,
    bytes: rows[index] === undefined ? 0 : new Blob([JSON.stringify(rows[index])]).size,
  }));
}

function invalidateSnapshots() {
  generation++;
  window.dispatchEvent(new Event(cacheChanged));
}

// Unlike sign-out, manual cleanup leaves the session and local preferences alone.
// Fence off late downloads and delayed saves from pages open before the clear.
export async function clearLibrarySnapshots() {
  if (clearing) throw new Error("正在清理缓存");
  clearing = true;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore(store).clear();
    });
    invalidateSnapshots();
    try { localStorage.setItem(clearedKey, String(Date.now())); } catch { /* cross-tab notice unavailable */ }
  } finally {
    clearing = false;
  }
}

export function removeLegacyCache() {
  for (const name of ["media", "device", "state"]) {
    try { localStorage.removeItem("yuexiaji:" + name + "-cache:v1"); } catch { /* disabled */ }
  }
}

export function clearLibraryCache() {
  removeLegacyCache();
  try {
    localStorage.removeItem("yuexiaji:avatar");
    localStorage.removeItem("yuexiaji:tag-preferences:v1");
    localStorage.setItem(logoutKey, String(Date.now()));
  } catch { /* disabled */ }
  try { indexedDB.deleteDatabase(database); } catch { /* disabled */ }
}

export function watchLogout(stop: () => void) {
  const exit = () => { stop(); window.location.replace("/login"); };
  const storage = (event: StorageEvent) => {
    if (event.key === logoutKey) exit();
    if (event.key === clearedKey) invalidateSnapshots();
  };
  const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
  window.addEventListener("storage", storage);
  window.addEventListener("pageshow", restore);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener("pageshow", restore);
  };
}

function navigationScope() {
  const entry = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  return entry?.serverTiming?.find(metric => metric.name === "library")?.description;
}

async function getVersions(signal: AbortSignal): Promise<Versions | null | "unauthorized"> {
  const response = await fetch("/api/library-versions", { cache: "no-store", signal });
  if (response.status === 401 || response.status === 403) {
    if (signal.aborted) return "unauthorized";
    clearLibraryCache();
    if (response.status === 401) window.location.replace("/login");
    else if (!location.search.includes("security=1")) window.location.replace("/?security=1&force=1");
    return "unauthorized";
  }
  if (!response.ok) return null;
  const versions: Versions = await response.json();
  return ["scope", "media", "devices", "preferences", "airing"].every(
    key => typeof versions?.[key as keyof Versions] === "string" && versions[key as keyof Versions]
  ) ? versions : null;
}

// Read versions before downloading any data. A concurrent write can cause
// an extra refresh next time, but cannot label old data with a newer token.
export class LibraryCache {
  private readonly generation = generation;
  private scope: string | undefined;
  private versions: Promise<Versions | null | "unauthorized">;
  private signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
    this.scope = navigationScope();
    const request = typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : signal;
    this.versions = getVersions(request).then(versions => {
      if (signal.aborted || versions === "unauthorized") return "unauthorized";
      if (versions && this.scope && this.scope !== versions.scope) {
        window.location.reload();
        return "unauthorized";
      }
      if (versions) this.scope = versions.scope;
      return versions;
    }).catch(() => null);
  }

  // Edits are display-only until a complete read gives the section a new version.
  async save(key: Section, data: unknown, version = "") {
    if (!this.scope || this.signal.aborted) return;
    try {
      const db = await openDatabase();
      if (this.signal.aborted || clearing || this.generation !== generation) return;
      const transaction = db.transaction(store, "readwrite");
      transaction.oncomplete = () => window.dispatchEvent(new Event(cacheChanged));
      transaction.objectStore(store).put({ scope: this.scope, version, data }, key);
    } catch { /* Quota, private mode and serialization errors never block cloud saves. */ }
  }

  async load<T>(key: Section, download: () => Promise<T>, display: (value: T, confirmed: boolean) => void) {
    const cached = readSnapshot(key);
    let timer: number | undefined;
    const timeout = new Promise<undefined>(resolve => { timer = window.setTimeout(() => resolve(undefined), 900); });
    const snapshot = await Promise.race([cached, timeout]);
    clearTimeout(timer);
    if (this.signal.aborted) return;
    let previewed = false;
    const show = (confirmed: boolean) => {
      if (!snapshot || !this.scope || snapshot.scope !== this.scope) return false;
      try {
        if (key === "preferences") {
          if (!snapshot.data || typeof snapshot.data !== "object" || Array.isArray(snapshot.data)) return false;
        } else if (!Array.isArray(snapshot.data) || !snapshot.data.every(row =>
          Number.isSafeInteger(row?.id) && (key === "devices" ? typeof row.name === "string" :
            typeof row.title === "string" && (key !== "media" || (row.revision && Array.isArray(row.tags) && Array.isArray(row.images))))
        )) return false;
        display(snapshot.data as T, confirmed);
        return true;
      } catch { return false; }
    };
    if (this.scope) previewed = show(false);
    const versions = await this.versions;
    if (this.signal.aborted) return;
    if (versions === "unauthorized") throw new Error("登录状态已变化");
    if (versions && snapshot?.version === versions[key] && show(true)) return;
    if (!previewed) show(false);
    const data = await download();
    if (this.signal.aborted) return;
    display(data, true);
    if (versions) void this.save(key, data, versions[key]);
  }
}
