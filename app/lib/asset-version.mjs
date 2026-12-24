// Used by the Worker, the gallery and the offline inventory. A legacy
// numeric version is an object key, so a leading zero must survive validation.
/** @param {string | null | undefined} value */
export function assetVersion(value) {
  const version = value?.trim() || "";
  if (/^[0-9]{1,20}$/.test(version)) return /[1-9]/.test(version) ? version : null;
  return /^[A-Za-z0-9_-]{16,96}$/.test(version) ? version : null;
}

// A note can contain several Markdown links and punctuation immediately
// after a version. Never interpret adjacent prose as part of the object ID.
/** @param {string} text */
export function* assetMentions(text) {
  for (const [link] of text.matchAll(/\/api\/(?:media|device)-assets\b(?:\?[A-Za-z0-9_%&=+.-]*)?/g)) {
    yield link.replace(/\.+$/, "");
  }
}
