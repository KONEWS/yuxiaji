import { sql } from "drizzle-orm";

// Callers pass one nonempty, deduplicated batch of at most 90 IDs. Keeping
// VALUES on the left of CROSS JOIN drives a child index lookup per ID.
// IN can build a temporary index or scan all of the owner's images per batch.
export function requestedMediaIds(ids: number[]) {
  return sql`(VALUES ${sql.join(ids.map(id => sql`(${id})`), sql`, `)}) AS requested`;
}
