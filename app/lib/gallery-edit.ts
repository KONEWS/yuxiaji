import type { Anime } from "./tracker-types";

export type GalleryCheck =
  | { status: "checking" }
  | { status: "ready"; latest: Anime }
  | { status: "changed"; latest: Anime; message: string }
  | { status: "error"; message: string };

export type GalleryLoader = (id: number, signal: AbortSignal) => Promise<Anime | undefined>;

// Keep the work draft and its original revision intact. The fresh record
// supplies independently saved links and the details shown after cancel.
export async function checkGalleryEdit(item: Anime, load: GalleryLoader, signal: AbortSignal): Promise<GalleryCheck | undefined> {
  if (signal.aborted) return;
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 12000);
  try {
    const latest = await load(item.id, request.signal);
    if (signal.aborted) return;
    if (request.signal.aborted) return { status: "error", message: "版本核对超时，草稿已保留。" };
    if (!latest || latest.id !== item.id || !latest.revision) {
      return { status: "error", message: "未能确认作品版本，草稿已保留。" };
    }
    if (latest.mediaType !== "visual" || latest.revision !== item.revision) {
      return {
        status: "changed", latest,
        message: latest.mediaType !== "visual"
          ? "作品类型已变化，请复制需要保留的修改后退出编辑。"
          : "作品已更新，请先复制需要保留的修改，再取消并重新编辑。",
      };
    }
    return { status: "ready", latest };
  } catch (error) {
    if (signal.aborted) return;
    return {
      status: "error",
      message: request.signal.aborted ? "版本核对超时，草稿已保留。"
        : error instanceof Error ? error.message : "暂时无法核对最新版本。",
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
