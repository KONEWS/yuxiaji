export type TagAliases = Record<string, string>;
export type TagAliasSnapshot = { tagAliases: TagAliases | null; tagAliasesRevision: string };
export const MAX_TAG_ALIASES = 300;
export const MAX_ALIAS_LENGTH = 80;

export function validAliasName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ALIAS_LENGTH && value === value.trim();
}

// Store pairs, not arbitrary property names. Even "__proto__" and "token" are
// ordinary tag text, never object setters or credential fields in a backup.
export function parseTagAliasPairs(value: unknown): TagAliases | undefined {
  if (!Array.isArray(value) || value.length > MAX_TAG_ALIASES) return;
  const entries = new Map<string, string>();
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2) return;
    const [raw, label] = pair;
    if (!validAliasName(raw) || !validAliasName(label) || raw === label || entries.has(raw)) return;
    entries.set(raw, label);
  }
  return Object.fromEntries(entries);
}

export function parseTagAliases(value: unknown): TagAliases | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  return parseTagAliasPairs(Object.entries(value));
}

export function readStoredTagAliases(stored: string | null) {
  if (stored === null) return null;
  try { return parseTagAliasPairs(JSON.parse(stored)); } catch { return undefined; }
}

export function validTagAliasSnapshot(value: unknown): value is TagAliasSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Partial<TagAliasSnapshot>;
  return typeof snapshot.tagAliasesRevision === "string" && /^[a-f0-9]{64}$/.test(snapshot.tagAliasesRevision)
    && (snapshot.tagAliases === null || Boolean(parseTagAliases(snapshot.tagAliases)));
}

export function changeTagAliases(current: TagAliases, rawTags: string[], label: string): TagAliases {
  const aliases = new Map(Object.entries(current));
  for (const tag of rawTags) {
    if (tag === label) aliases.delete(tag);
    else aliases.set(tag, label);
  }
  return Object.fromEntries(aliases);
}
