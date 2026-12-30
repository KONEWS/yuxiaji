/**
 * Reserve before Agent authentication. Recent 401s (including those recorded
 * by the previous Worker) and in-flight requests share the same three limits.
 * The common success path never updates sqlite_sequence or the audit index.
 */
export async function reserveAgentRequest(db: D1Database, request: Request, now = Date.now()) {
  const address = request.headers.get("cf-connecting-ip") || "local";
  const ip = address.slice(0, 64);
  const username = address.slice(0, 80);
  const id = crypto.randomUUID();
  const since = now - 900_000;
  const [, slot] = await db.batch([
    // Also reclaim reservations left behind by interrupted Workers.
    db.prepare("DELETE FROM agent_request_slots WHERE created_at < ?").bind(since),
    db.prepare(`INSERT INTO agent_request_slots(created_at, request_id, ip, username)
      SELECT ?, ?, ?, ? WHERE (
        SELECT count(*) FILTER (WHERE ip=?) < 40
           AND count(*) FILTER (WHERE ip=? AND username=?) < 10
           AND count(*) FILTER (WHERE username=?) < 100
        FROM (
          SELECT ip, username FROM admin_auth_logs WHERE event='attempt_agent' AND created_at>=?
          UNION ALL
          SELECT ip, username FROM agent_request_slots WHERE created_at>=?
        )
      ) RETURNING request_id`).bind(now, id, ip, username, ip, ip, username, username, since, since),
  ]);
  if (!slot.results.length) return null;

  return async (failedAuthentication: boolean) => {
    const release = db.prepare("DELETE FROM agent_request_slots WHERE created_at=? AND request_id=?").bind(now, id);
    if (!failedAuthentication) {
      await release.run();
      return;
    }
    // Transfer a failure in one transaction. A failed batch keeps the slot
    // occupied until expiry. A repeated completion cannot duplicate the log.
    await db.batch([
      db.prepare(`INSERT INTO admin_auth_logs(event, username, ip, created_at)
        SELECT 'attempt_agent', username, ip, created_at FROM agent_request_slots
        WHERE created_at=? AND request_id=?`).bind(now, id),
      release,
    ]);
  };
}
