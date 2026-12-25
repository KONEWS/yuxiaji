/** The browser and the Worker use the same image signatures and digest. */
const encoder = new TextEncoder();

export async function backupSha256(bytes: ArrayBuffer | Uint8Array | string) {
  const value = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  const hash = await crypto.subtle.digest("SHA-256", value as BufferSource);
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

export function detectImage(bytes: Uint8Array): string | null {
  const has = (sig: number[], offset = 0) => sig.every((value, index) => bytes[offset + index] === value);
  if (has([255, 216, 255])) return "image/jpeg";
  if (has([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (has([82, 73, 70, 70]) && has([87, 69, 66, 80], 8)) return "image/webp";
  if (has([71, 73, 70, 56, 55, 97]) || has([71, 73, 70, 56, 57, 97])) return "image/gif";
  return null;
}
