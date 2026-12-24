// Offline only. No credentials, network access, object names in output or deletion mode.
import { assetMentions, assetVersion } from "../app/lib/asset-version.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [, , database, inventory, user] = process.argv;
if (!database || !inventory || !user) throw new Error("需要离线 SQLite 文件、R2 对象键清单 JSON 和用户域");
const db = new DatabaseSync(database, { readOnly: true });
const media = "media-assets/" + createHash("sha256").update(user).digest("hex") + "/gallery/";
const devices = "device-assets/" + encodeURIComponent(user) + "/";
const live = new Set();
const counts = { references: 0, restored: 0, invalid: 0, objects: 0, candidates: 0, missing: 0 };
const queries = [
  "SELECT image,thumbnail,metadata,note FROM user_subjects",
  "SELECT thumbnail FROM user_subject_images",
  "SELECT cover_image,receipt_image,review FROM user_devices",
  "SELECT url,path,note FROM media_storage_links",
];
function recordReference(value) {
  const url = new URL(value, "https://local.invalid");
  const version = assetVersion(url.searchParams.get("v"));
  const purpose = url.searchParams.get("purpose") || "receipt";
  const prefix = url.pathname === "/api/media-assets" ? media :
    url.pathname === "/api/device-assets" && ["cover", "receipt"].includes(purpose) ? devices + purpose + "/" : null;
  if (!prefix || !version) { counts.invalid++; return; }
  live.add(prefix + version);
  counts.references++;
  if (url.searchParams.has("ref")) counts.restored++;
}
for (const query of queries) for (const row of db.prepare(query + " WHERE user_key=?").iterate(user)) {
  for (const [field, raw] of Object.entries(row)) {
    let value = raw;
    if (field === "metadata") {
      // A damaged document may still describe a live backdrop. Never treat a
      // parse failure as evidence that the object has no references.
      let metadata;
      try { metadata = JSON.parse(raw); } catch { counts.invalid++; continue; }
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) { counts.invalid++; continue; }
      value = metadata.backdropImage;
    }
    if (value == null) continue;
    if (typeof value !== "string") { counts.invalid++; continue; }
    if (["note", "review", "url", "path"].includes(field)) {
      // Notes may embed several links in prose or Markdown. Count even a
      // possible local reference conservatively, without fetching the URL.
      for (const link of assetMentions(value)) recordReference(link);
    } else if (value.trim().startsWith("/api/")) recordReference(value.trim());
  }
}
// Receipts were added after the first offline exports. Count every retained
// snapshot until it has actually been consumed or redacted by the Worker.
if (db.prepare("PRAGMA table_info(agent_operations)").all().some(column => column.name === "deletion_snapshot")) {
  const rows = db.prepare("SELECT deletion_snapshot AS snapshot FROM agent_operations WHERE user_key=? AND deletion_snapshot IS NOT NULL");
  for (const { snapshot } of rows.iterate(user)) {
    try {
      const value = JSON.parse(snapshot);
      if (!value || typeof value !== "object") { counts.invalid++; continue; }
      for (const link of assetMentions(JSON.stringify(value))) recordReference(link);
    } catch { counts.invalid++; }
  }
}
db.close();
function inventoryKeys(path) {
  let data;
  try { data = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("无法读取离线对象清单，请核对 JSON 文件"); }
  if (!Array.isArray(data) || data.some(key => typeof key !== "string" || !key.trim())) {
    throw new Error("离线对象清单必须是对象键字符串数组");
  }
  return new Set(data);
}
const keys = inventoryKeys(inventory);
for (const key of keys) {
  if (!key.startsWith(media) && !key.startsWith(devices)) continue;
  counts.objects++;
  if (!live.has(key.replace(/\.wall-v1\.webp$/, ""))) counts.candidates++;
}
for (const key of live) if (!keys.has(key)) counts.missing++;
// Unknown live references make the candidate count unsafe to interpret.
if (counts.invalid) counts.candidates = null;
// Require at least one real, referenced object common to both snapshots.
// An empty intersection cannot distinguish a clean bucket from a wrong user.
if (counts.missing === live.size) {
  counts.candidates = null;
  counts.warning = "未找到数据库和对象清单共有的本站图片，请核对用户域及两份离线副本";
}
console.log(JSON.stringify(counts));
