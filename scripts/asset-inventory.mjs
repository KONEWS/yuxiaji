// Offline only. No credentials, network access, object names in output or deletion mode.
import { assetVersion } from "../app/lib/asset-version.mjs";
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
  "SELECT image,thumbnail,json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.backdropImage') FROM user_subjects",
  "SELECT thumbnail FROM user_subject_images", "SELECT cover_image,receipt_image FROM user_devices",
];
for (const query of queries) for (const row of db.prepare(query + " WHERE user_key=?").iterate(user)) {
  for (const value of Object.values(row)) {
    if (typeof value !== "string" || !value.trim().startsWith("/api/")) continue;
    const url = new URL(value.trim(), "https://local.invalid");
    const version = assetVersion(url.searchParams.get("v"));
    const purpose = url.searchParams.get("purpose") || "receipt";
    const prefix = url.pathname === "/api/media-assets" ? media :
      url.pathname === "/api/device-assets" && ["cover", "receipt"].includes(purpose) ? devices + purpose + "/" : null;
    if (!prefix || !version) { counts.invalid++; continue; }
    live.add(prefix + version);
    counts.references++;
    if (url.searchParams.has("ref")) counts.restored++;
  }
}
db.close();
const keys = new Set(JSON.parse(readFileSync(inventory, "utf8")));
for (const key of keys) {
  if (!key.startsWith(media) && !key.startsWith(devices)) continue;
  counts.objects++;
  if (!live.has(key.replace(/\.wall-v1\.webp$/, ""))) counts.candidates++;
}
for (const key of live) if (!keys.has(key)) counts.missing++;
// Unknown live references make the candidate count unsafe to interpret.
if (counts.invalid) counts.candidates = null;
console.log(JSON.stringify(counts));
