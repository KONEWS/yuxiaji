import type { Anime } from "./tracker-types";

export const issues = ["无存储关联", "仅关联或未验证", "存疑或失败", "验证超过 90 天", "图数不符", "缺来源", "疑似重复"] as const;
export type Issue = typeof issues[number];

const catalogIds = ["bangumi", "tmdb", "vndb", "anilist", "mangadex", "ndl", "google_books", "open_library"];

function hasCatalogSource({ subjectId, metadata }: Anime) {
  return Boolean(subjectId || metadata?.tmdbId || metadata?.vndbId?.trim() ||
    catalogIds.some(provider => metadata?.sources?.[provider]?.trim()) ||
    metadata?.identifiers?.isbn10?.trim() || metadata?.identifiers?.isbn13?.trim());
}

function audioHash(value?: string) {
  return typeof value === "string" && /^[a-f\d]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

function hasLocalAudioSource(item: Anime) {
  return item.mediaType === "music" && item.source === "local" && audioHash(item.metadata?.identifiers?.audioFileSha256) &&
    item.storageLinks?.some(link => link.provider === "local" && link.state === "verified" && link.path?.trim());
}

function positiveInteger(value?: string) {
  return typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

function musicLabel(value = "") {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

// A release can share a page and cover across tracks. Only compare actual audio.
function musicKeys(item: Anime) {
  const { audioFileSha256, audioPcmSha256, audioSampleRate, audioChannels } = item.metadata?.identifiers ?? {};
  const file = audioHash(audioFileSha256);
  const pcm = audioHash(audioPcmSha256);
  const keys = file ? ["file:" + file] : [];
  // Raw s32le PCM omits rate and channel count. Keep the full edition labels
  // when comparing different encodings, including TV edits and reissues.
  if (pcm && positiveInteger(audioSampleRate) && positiveInteger(audioChannels)) {
    keys.push("pcm:" + JSON.stringify([pcm, audioSampleRate, audioChannels, musicLabel(item.title), musicLabel(item.musicAlbum)]));
  }
  return keys;
}

export function archiveReview(items: Anime[], now: number) {
  const bySource = new Map<string, Set<number>>();
  const groups = new Map<number, Set<number>>();
  for (const item of items) {
    const keys = item.mediaType === "music" ? musicKeys(item) : [
      item.pixivPid?.trim() && "pid:" + item.pixivPid.trim(),
      ...[item.sourceUrl, item.twitterSource, ...(item.images ?? []).map(image => image.sourceUrl)].flatMap(value => value?.split(/\r?\n/).map(url => url.trim()).filter(Boolean).map(url => "url:" + url) ?? []),
      ...(item.images ?? []).map(image => image.imageHash && "hash:" + image.imageHash.toLowerCase()),
    ];
    for (const key of keys) if (key) {
      const ids = bySource.get(key) ?? new Set<number>();
      ids.add(item.id);
      bySource.set(key, ids);
    }
  }
  for (const ids of bySource.values()) if (ids.size > 1) for (const id of ids) {
    const others = groups.get(id) ?? new Set<number>();
    ids.forEach(other => { if (id !== other) others.add(other); });
    groups.set(id, others);
  }
  return items.map(item => {
    const links = item.storageLinks ?? [];
    const verified = links.filter(link => link.state === "verified");
    const dates = verified.map(link => Number(link.verifiedAt)).filter(time => time > 0);
    const latest = dates.length ? Math.max(...dates) : null;
    const count = item.mediaType === "visual" ? item.images?.length || Number(Boolean(item.thumbnail)) : null;
    const flags: Issue[] = [];
    if (!links.length) flags.push("无存储关联");
    else if (!latest && links.some(link => !link.state || link.state === "linked" || link.state === "verified")) flags.push("仅关联或未验证");
    if (links.some(link => link.state === "uncertain" || link.state === "failed")) flags.push("存疑或失败");
    if (latest && now - latest > 90 * 86400000) flags.push("验证超过 90 天");
    if (count !== null && links.some(link => link.objectCount != null && link.objectCount !== count)) flags.push("图数不符");
    if (!item.sourceUrl?.trim() && !item.twitterSource?.trim() && !item.pixivPid?.trim() && !hasCatalogSource(item) && !hasLocalAudioSource(item) &&
        !item.images?.some(image => image.sourceUrl?.trim())) flags.push("缺来源");
    const related = [...(groups.get(item.id) ?? [])];
    if (related.length) flags.push("疑似重复");
    return { id: item.id, title: item.title, flags, related, latest, count, objects: links.map(link => link.objectCount ?? null) };
  });
}
