// Keep the predicates and ordering aligned with agent_operations_redact_idx.
// Both statements must select the same batch at the same cutoff.
const due = `SELECT id FROM agent_operations WHERE redact_after <= ? AND status_code BETWEEN 200 AND 499
      AND action <> 'upload' AND retry_safe=0 ORDER BY redact_after, id LIMIT 100`;

export const receiptExpirySql = [
  `SELECT user_key, deletion_snapshot FROM agent_operations
      WHERE id IN (${due}) AND deletion_snapshot IS NOT NULL`,
  `UPDATE agent_operations
      SET deletion_snapshot=NULL, response_json='{"code":"receipt_expired","retryable":false}', redact_after=NULL
      WHERE id IN (${due})`,
] as const;
