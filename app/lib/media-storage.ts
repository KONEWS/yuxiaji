import { env } from "cloudflare:workers";

export function versionFromUrl(value: unknown) {
  if (typeof value !== "string") return null;
  // Only relative URLs emitted by our upload endpoint are eligible. An
  // external URL with the same path must never be interpreted as our object.
  if (!value.trim().startsWith("/api/media-assets?")) return null;
  try {
    const parsed = new URL(value, "https://local.invalid");
    if (parsed.pathname !== "/api/media-assets") return null;
    const version = parsed.searchParams.get("v")?.trim() || "";
    if (/^[0-9]{1,20}$/.test(version)) return Number(version) > 0 ? version : null;
    return /^[A-Za-z0-9_-]{16,96}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

async function userHash(userKey: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userKey));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Only inspect owned R2 objects; never fetch an external URL for deduplication. */
export async function mediaAssetExists(value: unknown, userKey: string) {
  const key = await mediaAssetObjectKey(value, userKey);
  return key ? Boolean(await env.BUCKET.head(key)) : false;
}

export async function mediaAssetObjectKey(value: unknown, userKey: string) {
  const version = versionFromUrl(value);
  return version ? `media-assets/${await userHash(userKey)}/gallery/${version}` : null;
}

// A derivative is never used as the source for a backup, edit or large viewer.
export function wallPreviewKey(key: string) {
  return `${key}.wall-v1.webp`;
}

export async function wallPreview(bucket: R2Bucket, images: ImagesBinding | undefined, key: string) {
  const preview = (payload: BodyInit) => new Response(payload, {
    headers: { "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": "image/webp" },
  });
  const derivative = await bucket.get(wallPreviewKey(key));
  if (derivative) return preview(derivative.body);
  const display = await bucket.get(key);
  const headers = new Headers();
  display?.writeHttpMetadata(headers);
  headers.set("Cache-Control", "private, no-store");
  if (!display) return new Response("Not found", { status: 404, headers });
  if (images && display.customMetadata?.wallPreview !== "provided") {
    const generated = await generateWallPreview(bucket, images, key, display.body);
    return generated ? preview(generated) : null;
  }
  return new Response(display.body, { headers });
}

// Reuse the display bytes before the upload returns, without reading them back from R2.
export async function storeUploadedWallPreview(bucket: R2Bucket, images: ImagesBinding | undefined, key: string, bytes: ArrayBuffer) {
  if (!images) return;
  try {
    await generateWallPreview(bucket, images, key, new Blob([bytes]).stream());
  } catch {
    // A preview is optional. The first wall request can retry a failed conversion.
  }
}

async function generateWallPreview(bucket: R2Bucket, images: ImagesBinding, key: string, source: ReadableStream) {
  const result = await images.input(source)
    .transform({ width: 512, height: 640, fit: "scale-down" })
    .output({ format: "image/webp", quality: 76 });
  const response = await result.response();
  if (!response.ok) return null;
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength) return null;
  await bucket.put(wallPreviewKey(key), bytes, { httpMetadata: { contentType: "image/webp" } }).catch(() => null);
  return bytes;
}

/** Delete a thumbnail previously uploaded through /api/media-assets. */
export async function deleteMediaAsset(value: unknown, userKey: string) {
  const version = versionFromUrl(value);
  if (!version) return false;
  try {
    const key = `media-assets/${await userHash(userKey)}/gallery/${version}`;
    await env.BUCKET.delete([key, wallPreviewKey(key)]);
    return true;
  } catch {
    // Storage cleanup is deliberately best-effort; the database mutation has
    // already succeeded and should not be rolled back for an R2 outage.
    return false;
  }
}

export function assetIdentity(value: unknown) {
  const media = versionFromUrl(value);
  if (media) return "media/" + media;
  if (typeof value !== "string" || !value.trim().startsWith("/api/device-assets?")) return null;
  const params = new URL(value, "https://local.invalid").searchParams;
  const purpose = params.get("purpose") || "receipt";
  if (purpose !== "receipt" && purpose !== "cover") return null;
  const version = versionFromUrl("/api/media-assets?" + params.toString());
  return version ? "device/" + purpose + "/" + version : null;
}

export async function removeOwnedAsset(value: string, user: string) {
  const key = assetIdentity(value);
  if (!key) return;
  if (key.startsWith("media/")) return deleteMediaAsset(value, user);
  await env.BUCKET.delete("device-assets/" + encodeURIComponent(user) + "/" + key.slice(7)).catch(() => undefined);
}
