import { validTagAliasSnapshot } from "./tag-aliases.ts";
import { discardClientCache } from "./client-cache.ts";

const sections = ["media", "devices", "preferences", "airing"] as const;
type Section = typeof sections[number];
type Versions = Record<Section | "scope", string>;
type Snapshot = { scope: string; version: string; data: unknown };
const database = "yuexiaji-library";
const store = "snapshots";
const logoutKey = "yuexiaji:logout";
export const imageStores = ["previews", "displays"] as const;
export type ImageStore = typeof imageStores[number];
export type ClearTarget = ImageStore | "images" | "data" | "all";
export const galleryCleared = "yuexiaji:gallery-cleared";
export const galleryChanged = "yuexiaji:gallery-changed";
let imageScope: string | undefined;
export function galleryScope() { return imageScope; }

const clearedKey = "yuexiaji:cache-cleared";
export const cacheChanged = "yuexiaji:cache-changed";
let connection: Promise<IDBDatabase> | undefined;
let generation = 0;
let clearing = false;
let clearingData = false;

export function openDatabase() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) request.result.createObjectStore(store);
      for (const name of imageStores) {
        request.result.createObjectStore(name).createIndex("oldest", ["savedAt", "bytes"]);
      }
    };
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

// Never start collection reads on the login or password-change pages.
export function canPrepareLibrary() {
  return typeof window !== "undefined" && !!navigationScope() && !clearingData;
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

function invalidateSnapshots(target: ClearTarget) {
  if (target === "data" || target === "all") {
    generation++;
  }
  if (target !== "data") window.dispatchEvent(new CustomEvent(galleryCleared, { detail: target }));
  window.dispatchEvent(new Event(cacheChanged));
}

// Unlike sign-out, manual cleanup leaves the session and local preferences alone.
// Fence off late downloads and delayed saves from pages open before the clear.
export async function clearLibrarySnapshots(target: ClearTarget = "data") {
  if (clearing) throw new Error("正在清理缓存");
  clearing = true;
  clearingData = target === "all" || target === "data";
  try {
    const db = await openDatabase();
    const names: string[] = imageStores.filter(key => target === "all" || target === "images" || target === key);
    if (clearingData) names.push(store);
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(names, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      for (const name of names) {
        const records = transaction.objectStore(name);
        records.clear();
        // Reject downloads begun before this commit, including in another tab.
        if (name !== store) records.put({ epoch: crypto.randomUUID(), count: 0, bytes: 0 }, 0);
      }
    });
    invalidateSnapshots(target);
    try { localStorage.setItem(clearedKey, target + ":" + Date.now()); } catch { /* cross-tab notice unavailable */ }
  } finally {
    clearingData = false;
    clearing = false;
  }
}

export function removeLegacyCache() {
  for (const name of ["media", "device", "state"]) {
    try { localStorage.removeItem("yuexiaji:" + name + "-cache:v1"); } catch { /* disabled */ }
  }
}

export function clearLibraryCache() {
  imageScope = undefined;
  generation++;
  discardClientCache();
  removeLegacyCache();
  try {
    localStorage.removeItem("yuexiaji:avatar");
    localStorage.removeItem("yuexiaji:tag-preferences:v1");
    localStorage.setItem(logoutKey, String(Date.now()));
  } catch { /* disabled */ }
  try { indexedDB.deleteDatabase(database); } catch { /* disabled */ }
}

export function watchLogout(stop: () => void) {
  const exit = () => { imageScope = undefined; discardClientCache(); stop(); window.location.replace("/login"); };
  const storage = (event: StorageEvent) => {
    if (event.key === logoutKey) exit();
    if (event.key === clearedKey) {
      const target = event.newValue?.split(":")[0];
      invalidateSnapshots(target === "images" || target === "all" || target === "previews" || target === "displays" ? target : "data");
    }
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
  private readonly versions: Promise<Versions | null | "unauthorized">;
  private lastObserved?: Versions;
  private versionChecked = false;
  private signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
    this.scope = navigationScope();
    imageScope = this.scope;
    const request = typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : signal;
    this.versions = getVersions(request).catch(() => null).then(versions => {
      // Publish the scope and the completion flag in the same microtask.
      this.versionChecked = true;
      if (signal.aborted || versions === "unauthorized") return "unauthorized";
      if (versions && this.scope && this.scope !== versions.scope) {
        window.location.reload();
        return "unauthorized";
      }
      if (versions) imageScope = this.scope = versions.scope;
      return versions;
    });
  }

  async changedSinceLoad() {
    const baseline = await this.versions;
    if (baseline === "unauthorized" || this.signal.aborted) return false;
    const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([this.signal, AbortSignal.timeout(6000)]) : this.signal;
    const current = await getVersions(signal).catch(() => null);
    if (!current || current === "unauthorized" || this.signal.aborted) return false;
    const previous = this.lastObserved ?? baseline;
    const scope = previous?.scope ?? this.scope;
    if (scope && current.scope !== scope) {
      window.location.reload();
      return false;
    }
    // A focus check may prompt a refresh but cannot certify previously loaded data.
    // Keep the complete time bucket on snapshot versions, not in data-change notices.
    this.lastObserved = current;
    if (!previous) return true;
    return sections.some(key => key === "airing"
      ? current.airing.replace(/-\d+$/, "") !== previous.airing.replace(/-\d+$/, "")
      : current[key] !== previous[key]);
  }

  // Edits are display-only until a complete read gives the section a new version.
  async save(key: Section, data: unknown, version = "") {
    if (!this.scope || this.signal.aborted) return;
    try {
      const db = await openDatabase();
      if (this.signal.aborted || clearingData || this.generation !== generation) return;
      const transaction = db.transaction(store, "readwrite");
      transaction.oncomplete = () => window.dispatchEvent(new Event(cacheChanged));
      transaction.objectStore(store).put({ scope: this.scope, version, data }, key);
    } catch { /* Quota, private mode and serialization errors never block cloud saves. */ }
  }

  // Start reading while the home bundle hydrates. Each consumer gets one
  // disk read and at most one download. Only load() may display or save it.
  prepare<T>(key: Section, download: () => Promise<T>) {
    const cached = readSnapshot(key);
    let pending: Promise<T> | undefined;
    const request = () => pending ??= download();
    void Promise.all([cached, this.versions]).then(([row, versions]) => {
      if (!versions || versions === "unauthorized" || this.signal.aborted || this.generation !== generation) return;
      if (row?.scope === versions.scope && row.version === versions[key]) return;
      // The subscriber below handles any error, including one before mount.
      void request().catch(() => undefined);
    });
    return (display: (value: T, confirmed: boolean) => void, confirm?: (value: T) => void) =>
      this.load(key, request, display, cached, confirm);
  }

  async load<T>(
    key: Section,
    download: () => Promise<T>,
    display: (value: T, confirmed: boolean) => void,
    cached = readSnapshot(key),
    confirm?: (value: T) => void,
  ) {
    let timer: number | undefined;
    const timeout = new Promise<undefined>(resolve => { timer = window.setTimeout(() => resolve(undefined), 900); });
    const snapshot = await Promise.race([cached, timeout]);
    clearTimeout(timer);
    if (this.signal.aborted) return;
    const show = (confirmed: boolean) => {
      if (!snapshot || !this.scope || snapshot.scope !== this.scope || this.generation !== generation) return false;
      try {
        if (key === "preferences") {
          if (!validTagAliasSnapshot(snapshot.data)) return false;
        } else if (!Array.isArray(snapshot.data) || !snapshot.data.every(row =>
          Number.isSafeInteger(row?.id) && (key === "devices" ? typeof row.name === "string" :
            typeof row.title === "string" && (key !== "media" || (row.revision && Array.isArray(row.tags) && Array.isArray(row.images))))
        )) return false;
        display(snapshot.data as T, confirmed);
        return true;
      } catch { return false; }
    };
    // The navigation scope permits an early preview. If it matches, enable
    // writes without reapplying preferences or rebuilding the same indexes.
    const previewed = !this.versionChecked && show(false);
    const versions = await this.versions;
    if (this.signal.aborted) return;
    if (versions === "unauthorized") throw new Error("登录状态已变化");
    const matches = !!versions && snapshot?.version === versions[key] && this.generation === generation;
    const shown = previewed || show(matches);
    if (matches && shown) {
      confirm?.(snapshot.data as T);
      return;
    }
    const data = await download();
    if (this.signal.aborted) return;
    display(data, true);
    confirm?.(data);
    if (versions) void this.save(key, data, versions[key]);
  }
}
