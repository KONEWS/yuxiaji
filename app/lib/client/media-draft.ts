import { highResCoverUrl } from "./catalog.ts";
import { normalizeMediaMetadata, normalizeMediaSubtype } from "../constants.ts";
import { mediaSettings, splitTags } from "../tracker-data.ts";
import { normalizeMediaSource } from "../media-source.ts";
import { mediaImageUrl, normalizeMediaImages, type AddForm, type Anime } from "../tracker-types.ts";

export function emptyAddForm(): AddForm {
  return {
    title: "",
    jp: "",
    total: 12,
    status: "watching",
    note: "",
    image: "",
    thumbnail: "",
    images: [],
    mediaType: "anime",
    collection: "",
    tags: "",
    musicAlbum: "",
    musicArtist: "",
    lyricist: "",
    composer: "",
    source: "",
    animeSong: false,
    visualSubtype: "other",
    videoSubtype: "other",
    sourceUrl: "",
    pixivPid: "",
    author: "",
    twitterSource: "",
    characterTags: "",
    metadata: normalizeMediaMetadata(),
  };
}

export function mediaFromDraft(addForm: AddForm, id: number, now: number): Anime {
  const setting = mediaSettings[addForm.mediaType];
  const isMusic = addForm.mediaType === "music";
  const isVisual = addForm.mediaType === "visual";
  const isMovie = addForm.mediaType === "movie";
  const isVideo = addForm.mediaType === "video";
  const galleryImages = isVisual ? normalizeMediaImages(addForm.images, addForm.thumbnail.trim()) : [];
  const galleryCover = mediaImageUrl(galleryImages.find((image) => image.isCover) || galleryImages[0]);
  const metadata = normalizeMediaMetadata({
    ...addForm.metadata,
    ...(addForm.mediaType === "light_novel" && !addForm.metadata.bookKind ? { bookKind: "light_novel" } : {}),
    videoSource: isVideo ? addForm.source.trim() : addForm.metadata.videoSource,
  });
  const personalTags = splitTags([addForm.tags, addForm.characterTags].filter(Boolean).join("，"));
  return {
    id,
    title: addForm.title.trim(),
    jp: addForm.jp || "",
    note: addForm.note || "手动加入月下集",
    progress: 0,
    total:
      isMusic || isVisual || isMovie || isVideo ? 1 : addForm.total || (addForm.mediaType === "game" ? 100 : 12),
    status: addForm.status,
    kind: "coral",
    score: undefined,
    image: isVisual
      ? undefined
      : addForm.image.trim() ||
        (addForm.mediaType === "anime" && addForm.subjectId ? highResCoverUrl(addForm.jp || addForm.title) : ""),
    thumbnail: isVisual ? galleryCover : isVideo ? addForm.thumbnail.trim() : undefined,
    images: isVisual ? galleryImages : undefined,
    subjectId: isVisual || addForm.mediaType === "tv" || isMovie || isVideo ? undefined : addForm.subjectId,
    mediaType: addForm.mediaType,
    unit: setting.unit,
    globalScore: addForm.globalScore,
    source: isVideo ? "manual" : normalizeMediaSource(addForm.source, addForm.subjectId ? "bangumi" : "manual"),
    collection: addForm.collection || "",
    tags: personalTags,
    musicAlbum: isMusic ? addForm.musicAlbum.trim() : "",
    musicArtist: isMusic ? addForm.musicArtist.trim() : "",
    lyricist: isMusic ? addForm.lyricist.trim() : "",
    composer: isMusic ? addForm.composer.trim() : "",
    animeSong: isMusic && addForm.animeSong,
    visualSubtype: isVisual ? addForm.visualSubtype : "other",
    videoSubtype: isVideo ? normalizeMediaSubtype(addForm.videoSubtype) : "other",
    sourceUrl: isVisual || isVideo ? addForm.sourceUrl.trim() : "",
    pixivPid: isVisual ? addForm.pixivPid.trim() : "",
    author: isVisual ? addForm.author.trim() : "",
    twitterSource: isVisual ? addForm.twitterSource.trim() : "",
    characterTags: [],
    metadata,
    updatedAt: now,
  };
}
