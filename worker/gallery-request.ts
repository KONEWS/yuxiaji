// The route enforces file sizes separately. Leave room for form fields and
// multipart boundaries, matching the framework limit in next.config.ts.
const galleryBodyLimit = 21 * 1024 * 1024;

export async function galleryBodyTooLarge(request: Request) {
  const length = request.headers.get("content-length");
  if (length !== null && /^\d+$/.test(length)) return Number(length) > galleryBodyLimit;
  if (!request.body) return false;

  // Chunked requests have no declared length. Count a bounded copy before
  // dispatch so the multipart parser can still read the original stream.
  const reader = request.clone().body!.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      bytes += chunk.value.byteLength;
      if (bytes > galleryBodyLimit) {
        await Promise.allSettled([reader.cancel(), request.body.cancel()]);
        return true;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
