import type { userDevices } from "../../db/schema";
import { deviceWriteFields, parseTags } from "./device-fields";

export function sanitizeDevice(body: Record<string, unknown>) {
  const fields = deviceWriteFields(body);
  return { ...fields, tags: JSON.stringify(fields.tags), updatedAt: new Date() };
}

export function presentDevice(row: typeof userDevices.$inferSelect) {
  return { ...row, tags: parseTags(row.tags) };
}
