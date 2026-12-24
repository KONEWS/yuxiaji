// Synthetic, threshold-sized receipts without uploading gigabytes of test data.
export async function seedUploadUsage(db, owner) {
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  const start = Date.parse(month + "-01T00:00:00+08:00");
  const add = (agent, count, displayKiB, previewKiB) => db.prepare(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO agent_operations(user_key,agent,idempotency_key,resource,action,status_code,
        upload_display_bytes,upload_preview_bytes,upload_confirmed_at,created_at)
    SELECT ?,?,'usage-' || i,?,'upload',?,?,?, ?,1 FROM n`)
    .bind(count, owner, agent, agent === "chatgpt" ? "music_cover" : "gallery_asset",
      agent === "chatgpt" ? 200 : 201, displayKiB * 1024, previewKiB * 1024, start);
  await db.batch([
    add("nova", 1000, 480, 32), add("hikari", 256, 3968, 128),
    add("codex", 48, 608, 32), add("chatgpt", 8, 256, 0),
  ]);
  return { month, start };
}
