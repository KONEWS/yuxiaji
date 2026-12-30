// Keep the predicates and ordering aligned with agent_operations_redact_idx.
const eligible = `FROM agent_operations WHERE redact_after <= ? AND status_code BETWEEN 200 AND 499
      AND action <> 'upload' AND retry_safe=0 ORDER BY redact_after, id`;
export const hasDueReceiptSql = `SELECT 1 ${eligible} LIMIT 1`;
const due = `SELECT id ${eligible} LIMIT 100`;

export const receiptExpirySql = [
  `SELECT user_key, deletion_snapshot FROM agent_operations
      WHERE id IN (${due}) AND deletion_snapshot IS NOT NULL`,
  `UPDATE agent_operations
      SET deletion_snapshot=NULL, response_json='{"code":"receipt_expired","retryable":false}', redact_after=NULL
      WHERE id IN (${due})`,
] as const;

export async function redactDueReceipts(db: D1Database, now: number) {
  // Most ticks have nothing due. Only use this index probe to skip an empty
  // tick, never to choose the rows or assets for a later transaction.
  const check = await db.prepare(hasDueReceiptSql).bind(now).all<D1Result>();
  if (!check.success) throw new Error("无法检查到期回执");
  if (!check.results.length) return [];

  // Re-evaluate both statements at the same cutoff in one transaction. A
  // concurrent restore or another cron may have won since the probe.
  const [expired] = await db.batch<{ user_key: string; deletion_snapshot: string }>(
    receiptExpirySql.map(query => db.prepare(query).bind(now)),
  );
  return expired.results;
}
