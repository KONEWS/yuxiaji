import { and, count, eq, gte, inArray, lte, lt, sum } from "drizzle-orm";
import { getDb } from "../../db";
import { agentOperations as operations } from "../../db/schema";
import type { AgentName } from "./agent-auth";

const agents = ["nova", "hikari", "codex", "chatgpt"] as const satisfies readonly AgentName[];
const thresholds = { count: 1000, bytes: 1024 ** 3 };

/** Only the authenticated settings page reads these reminders. Never gate uploads on them. */
export async function readUploadUsage(user: string, now = new Date()) {
  const offset = 8 * 60 * 60 * 1000;
  const beijing = new Date(now.getTime() + offset);
  const start = new Date(Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth(), 1) - offset);
  const rows = await getDb().select({
    agent: operations.agent,
    count: count(),
    displayBytes: sum(operations.uploadDisplayBytes).mapWith(Number),
    previewBytes: sum(operations.uploadPreviewBytes).mapWith(Number),
  }).from(operations).where(and(
    eq(operations.userKey, user),
    gte(operations.uploadConfirmedAt, start), lte(operations.uploadConfirmedAt, now),
    eq(operations.action, "upload"), inArray(operations.resource, ["gallery_asset", "music_cover"]),
    gte(operations.statusCode, 200), lt(operations.statusCode, 300),
    inArray(operations.agent, agents),
  )).groupBy(operations.agent);
  const byAgent = agents.map(agent => {
    const { count, displayBytes, previewBytes } = rows.find(row => row.agent === agent)
      ?? { count: 0, displayBytes: 0, previewBytes: 0 };
    const bytes = displayBytes + previewBytes;
    return { agent, count, displayBytes, previewBytes, bytes,
      countWarning: count >= thresholds.count, bytesWarning: bytes >= thresholds.bytes };
  });
  const total = byAgent.reduce((sum, row) => ({
    count: sum.count + row.count, bytes: sum.bytes + row.bytes,
  }), { count: 0, bytes: 0 });
  return { month: beijing.toISOString().slice(0, 7), thresholds, byAgent, total };
}

export type UploadUsage = Awaited<ReturnType<typeof readUploadUsage>>;
