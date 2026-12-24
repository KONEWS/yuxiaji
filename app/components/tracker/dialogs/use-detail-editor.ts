import { protectUnsavedChanges, useDialogBehavior } from "../use-dialog-behavior";
import type { GalleryCheck } from "../../../lib/gallery-edit";
import { normalizeEditableProgress } from "../../../lib/media-progress";
import { useEffect, useImperativeHandle, type Ref, useRef, useState } from "react";
import { fetchSubjectDetail, highResCoverUrl } from "../../../lib/client/catalog";
import type { MediaStorageLink } from "../../../lib/client/media";
import { normalizeMediaSource } from "../../../lib/media-source";
import { mediaTags } from "../../../lib/organize-media";
import { mediaSettings, splitTags } from "../../../lib/tracker-data";
import {
  normalizeMediaMetadata,
  normalizeMediaSubtype,
  type SyncSettings,
  type SubtypeLabels,
} from "../../../lib/constants";
import {
  mediaImageUrl,
  normalizeMediaImages,
  type Anime,
  type BangumiDetail,
  type MediaImage,
} from "../../../lib/tracker-types";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import type { CoverPositionChange, FieldActivity, ImageUploader } from "./media-fields";
import { DETAIL_SOURCE_PROVIDERS, type DetailSourceProvider, primarySupplementalProvider } from "./detail-sources";

export type DetailDrawerProps = {
  onStorageChange: (id: number, links: MediaStorageLink[]) => void;
  item: Anime;
  collections: string[];
  close: () => void;
  save: (item: Anime, original?: Anime) => Promise<void>;
  remove: (id: number) => void;
  uploadImage: ImageUploader;
  imageUploading: boolean;
  visualSubtypeLabels?: SubtypeLabels;
  videoSubtypeLabels?: SubtypeLabels;
  syncSettings: SyncSettings;
  embedded?: boolean;
  viewerGuard?: Ref<() => boolean>;
  galleryCheck?: GalleryCheck;
  retryCheck?: () => void;
};

export function useDetailEditor({
  onStorageChange,
  viewerGuard,
  galleryCheck,
  retryCheck,
  embedded = false,
  item,
  collections,
  close,
  save,
  remove,
  uploadImage,
  imageUploading,
  visualSubtypeLabels,
  videoSubtypeLabels,
  syncSettings,
}: DetailDrawerProps) {
  const verifyBeforeWrite = embedded && galleryCheck?.status !== "ready";
  type ExternalDetail = BangumiDetail & {
    overview?: string;
    coverImage?: string;
    originalTitle?: string;
    genres?: string[];
    source?: string;
  };
  const [originalItem] = useState<Anime>(() => item);
  const [draft, setDraft] = useState<Anime>(() => item);
  const originalTags = mediaTags(originalItem);
  const initialTagText = originalTags.join("，");
  const [tagText, setTagText] = useState(initialTagText);
  const [subjectIdTouched, setSubjectIdTouched] = useState(false);
  const [vndbIdTouched, setVndbIdTouched] = useState(false);
  const [sourceIdsTouched, setSourceIdsTouched] = useState<Partial<Record<DetailSourceProvider, boolean>>>({});
  const [sourceIdDrafts, setSourceIdDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(item.metadata?.sources || {}).filter(([provider]) =>
        DETAIL_SOURCE_PROVIDERS.includes(provider as DetailSourceProvider),
      ),
    ),
  );
  const [sourceLinksOpen, setSourceLinksOpen] = useState(false);
  const [bangumi, setBangumi] = useState<BangumiDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(() =>
    Boolean(
      !["movie", "tv", "visual", "video"].includes(item.mediaType || "") &&
        (item.subjectId ||
          item.metadata?.vndbId ||
          DETAIL_SOURCE_PROVIDERS.some((provider) => item.metadata?.sources?.[provider])),
    ),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const saveInFlight = useRef(false);
  // Saved links are independent of the work, but unfinished fields still belong to this draft.
  const [imageActivity, setImageActivity] = useState<FieldActivity>("idle");
  const [storageActivity, setStorageActivity] = useState<FieldActivity>("idle");
  const busy = saving || imageUploading || imageActivity === "busy" || storageActivity === "busy";
  const unfinished =
    storageActivity === "draft"
      ? "请先保存或取消文件存储中的修改。"
      : imageActivity === "draft"
        ? "请先添加或清空管理图片中的地址。"
        : "";
  const blockWrite = busy || verifyBeforeWrite || !!unfinished;
  const dirty =
    !!unfinished ||
    JSON.stringify({ ...draft, storageLinks: undefined }) !==
      JSON.stringify({ ...originalItem, storageLinks: undefined }) ||
    tagText !== initialTagText ||
    JSON.stringify(sourceIdDrafts) !==
      JSON.stringify(
        Object.fromEntries(
          Object.entries(originalItem.metadata?.sources || {}).filter(([provider]) =>
            DETAIL_SOURCE_PROVIDERS.includes(provider as DetailSourceProvider),
          ),
        ),
      );
  const { dialogRef, requestClose, canClose } = useDialogBehavior({ close, dirty, busy });
  useImperativeHandle(viewerGuard, () => canClose, [canClose]);
  useEffect(() => {
    if (embedded && (dirty || busy)) return protectUnsavedChanges();
  }, [embedded, dirty, busy]);
  useEffect(() => {
    let active = true;
    if (["movie", "tv", "visual", "video"].includes(item.mediaType || ""))
      return () => {
        active = false;
      };
    const initialVndbId =
      item.metadata?.vndbId || (item.source === "vndb" && item.subjectId ? `v${item.subjectId}` : undefined);
    const initialProvider = primarySupplementalProvider(item);
    const initialExternalId = initialProvider ? item.metadata?.sources?.[initialProvider] || "" : "";
    const initialSubjectId = initialProvider || initialVndbId ? undefined : item.subjectId;
    if (!initialSubjectId && !initialVndbId && !initialExternalId) {
      return () => {
        active = false;
      };
    }
    fetchSubjectDetail<BangumiDetail>(
      initialSubjectId,
      undefined,
      item.mediaType || "anime",
      initialVndbId
        ? { provider: "vndb", externalId: initialVndbId }
        : initialProvider
          ? { provider: initialProvider, externalId: initialExternalId }
          : {},
    )
      .then((detail) => {
        if (active) setBangumi(detail);
      })
      .catch(() => {
        if (active) setBangumi(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [item]);
  const mediaType = draft.mediaType || "anime";
  const setting = mediaSettings[mediaType];
  const isMusic = mediaType === "music";
  const isVisual = mediaType === "visual";
  const isVideo = mediaType === "video";
  const isMovie = mediaType === "movie";
  const isFilm = mediaType === "movie" || mediaType === "tv";
  const isVndb = draft.source === "vndb" || Boolean(draft.metadata?.vndbId);
  const supplementalProvider = primarySupplementalProvider(draft);
  const sourceSyncSettings = syncSettings[isVndb ? "vndb" : "bangumi"];
  const cover =
    draft.image ||
    (isVideo || isMusic
      ? draft.thumbnail || ""
      : mediaType === "anime" && draft.subjectId && draft.source === "bangumi"
        ? highResCoverUrl(draft.jp || draft.title)
        : "");
  const galleryImages = normalizeMediaImages(draft.images, draft.thumbnail || "");
  const visualCover =
    mediaImageUrl(galleryImages.find((image) => image.isCover) || galleryImages[0]) || draft.thumbnail || "";
  const imageValue = isVisual ? visualCover : draft.image || "";
  const detailSubjectId = subjectIdTouched ? draft.subjectId : draft.subjectId || bangumi?.id;
  const detailVndbId = vndbIdTouched
    ? draft.metadata?.vndbId || ""
    : draft.metadata?.vndbId || bangumi?.externalId || "";
  const detailSupplementalId = supplementalProvider
    ? draft.metadata?.sources?.[supplementalProvider] || bangumi?.externalId || ""
    : "";
  const hasExternalMatch = isVndb
    ? Boolean(detailVndbId)
    : supplementalProvider
      ? Boolean(detailSupplementalId)
      : Boolean(detailSubjectId);
  const summaryOverride = draft.metadata?.overviewOverride === true;
  const summaryValue = summaryOverride
    ? draft.metadata?.overview || ""
    : draft.metadata?.overview || bangumi?.summary || "";
  const summaryPending =
    detailLoading &&
    Boolean(detailSubjectId || detailVndbId || detailSupplementalId) &&
    !summaryOverride &&
    !draft.metadata?.overview;
  const previewTags = tagText === initialTagText ? originalTags : splitTags(tagText);
  const setImageValue = (image: string) =>
    setDraft((current) => ({
      ...current,
      image,
      metadata: normalizeMediaMetadata({ ...current.metadata, ...defaultCoverFraming }),
    }));
  const setCoverPosition: CoverPositionChange = (
    coverPositionX,
    coverPositionY,
    coverZoom,
    coverOffsetX,
    coverOffsetY,
  ) =>
    setDraft((current) => ({
      ...current,
      metadata: normalizeMediaMetadata({
        ...current.metadata,
        coverPositionX,
        coverPositionY,
        coverZoom,
        coverOffsetX,
        coverOffsetY,
      }),
    }));
  const setGalleryImages = (images: MediaImage[]) =>
    setDraft((current) => {
      const normalized = normalizeMediaImages(images);
      return {
        ...current,
        images: normalized,
        thumbnail: mediaImageUrl(normalized.find((image) => image.isCover) || normalized[0]),
      };
    });
  const detachExternalMatch = (current: Anime): Anime => {
    const overviewIsManual = current.metadata?.overviewOverride === true;
    const sources = { ...(current.metadata?.sources || {}) };
    delete sources.bangumi;
    delete sources.vndb;
    return {
      ...current,
      subjectId: undefined,
      source: "manual",
      image: undefined,
      globalScore: undefined,
      next: undefined,
      metadata: normalizeMediaMetadata({
        ...current.metadata,
        sources,
        overview: overviewIsManual ? current.metadata?.overview || "" : "",
        overviewOverride: overviewIsManual,
        originalTitle: "",
        genres: [],
        provider: undefined,
        vndbId: "",
        vndbUrl: "",
        platforms: [],
        developers: [],
      }),
    };
  };
  const setSubjectId = (value: string) => {
    const normalized = value.replace(/\D/g, "").slice(0, 12);
    setSubjectIdTouched(true);
    setBangumi(null);
    setDetailLoading(false);
    setDraft((current) =>
      normalized
        ? (() => {
            const sources = { ...(current.metadata?.sources || {}) };
            delete sources.vndb;
            return {
              ...current,
              subjectId: Number(normalized),
              source: "bangumi",
              metadata: normalizeMediaMetadata({
                ...current.metadata,
                provider: undefined,
                vndbId: "",
                vndbUrl: "",
                sources: { ...sources, bangumi: String(Number(normalized)) },
              }),
            };
          })()
        : current.subjectId ||
            current.source === "bangumi" ||
            current.source === "vndb" ||
            current.metadata?.vndbId
          ? detachExternalMatch(current)
          : current,
    );
  };
  const setVndbId = (value: string) => {
    const normalized =
      (value.trim().match(/^(?:vndb\s*[:#]?\s*)?(v\d+)$/i) ||
        value.trim().match(/^(?:https?:\/\/)?(?:www\.)?vndb\.org\/(v\d+)$/i))?.[1]?.toLowerCase() || "";
    setVndbIdTouched(true);
    setBangumi(null);
    setDetailLoading(false);
    setDraft((current) =>
      normalized
        ? (() => {
            const sources = { ...(current.metadata?.sources || {}) };
            delete sources.bangumi;
            return {
              ...current,
              subjectId: Number(normalized.slice(1)),
              source: "vndb",
              metadata: normalizeMediaMetadata({
                ...current.metadata,
                vndbId: normalized,
                vndbUrl: `https://vndb.org/${normalized}`,
                provider: "vndb",
                sources: { ...sources, vndb: normalized },
              }),
            };
          })()
        : current.subjectId ||
            current.source === "bangumi" ||
            current.source === "vndb" ||
            current.metadata?.vndbId
          ? detachExternalMatch(current)
          : current,
    );
  };
  const setSourceId = (provider: DetailSourceProvider, value: string) => {
    const normalized = value.trim().slice(0, 240);
    setSourceIdsTouched((current) => ({ ...current, [provider]: true }));
    if (draft.source === provider) {
      setBangumi(null);
      setDetailLoading(false);
    }
    setSourceIdDrafts((current) => ({ ...current, [provider]: normalized }));
    setDraft((current) => {
      const sources = { ...(current.metadata?.sources || {}) };
      if (normalized) sources[provider] = normalized;
      else delete sources[provider];
      if (!normalized && current.source === provider) {
        const detached = detachExternalMatch(current);
        return { ...detached, metadata: normalizeMediaMetadata({ ...detached.metadata, sources }) };
      }
      return { ...current, metadata: normalizeMediaMetadata({ ...current.metadata, sources }) };
    });
  };
  const chooseImage = async (file?: File) => {
    if (!file) return;
    const url = await uploadImage(file);
    if (url) setImageValue(url);
  };
  const submit = async () => {
    if (saveInFlight.current || blockWrite) return;
    saveInFlight.current = true;
    setSaving(true);
    setSaveError("");
    try {
      let nextDraft = draft;
      const changedSupplementalProvider = DETAIL_SOURCE_PROVIDERS.find(
        (provider) => sourceIdsTouched[provider] && draft.source === provider && sourceIdDrafts[provider],
      );
      const externalIdChanged = subjectIdTouched || vndbIdTouched || Boolean(changedSupplementalProvider);
      if (externalIdChanged && !isVisual && !isVideo && !isFilm) {
        const targetVndbId = isVndb ? detailVndbId : "";
        const targetSupplementalId = changedSupplementalProvider
          ? sourceIdDrafts[changedSupplementalProvider] || ""
          : "";
        const targetSubjectId = isVndb || changedSupplementalProvider ? undefined : detailSubjectId;
        if (targetVndbId || targetSupplementalId || targetSubjectId) {
          setDetailLoading(true);
          const detail = await fetchSubjectDetail<ExternalDetail>(
            isVndb ? Number(targetVndbId.slice(1)) : targetSubjectId,
            undefined,
            mediaType,
            isVndb
              ? { provider: "vndb", externalId: targetVndbId }
              : changedSupplementalProvider
                ? { provider: changedSupplementalProvider, externalId: targetSupplementalId }
                : {},
          );
          const detailOverview = detail.overview || detail.summary || "";
          const detailTitle = sourceSyncSettings.title ? detail.title || draft.title : draft.title;
          const detailOriginalTitle = sourceSyncSettings.title
            ? detail.originalTitle || detail.jp || draft.jp
            : draft.jp;
          const detailImage = sourceSyncSettings.cover
            ? detail.image || detail.coverImage || ""
            : draft.image || "";
          const metadata = normalizeMediaMetadata({
            ...draft.metadata,
            ...(detail.metadata || {}),
            ...(detailImage !== (draft.image || "") ? defaultCoverFraming : {}),
            sources: {
              ...(draft.metadata?.sources || {}),
              ...(detail.metadata?.sources || {}),
              ...(changedSupplementalProvider
                ? { [changedSupplementalProvider]: detail.externalId || targetSupplementalId }
                : {}),
            },
            overview: sourceSyncSettings.overview ? detailOverview : draft.metadata?.overview || "",
            overviewOverride: sourceSyncSettings.overview ? false : draft.metadata?.overviewOverride,
            originalTitle: detailOriginalTitle,
            genres: detail.genres || detail.tags || [],
            ...(isVndb
              ? {
                  vndbId: detail.externalId || targetVndbId,
                  vndbUrl: `https://vndb.org/${detail.externalId || targetVndbId}`,
                  provider: "vndb",
                }
              : {
                  vndbId: "",
                  vndbUrl: "",
                  provider: undefined,
                }),
          });
          nextDraft = {
            ...draft,
            title: detailTitle,
            jp: detailOriginalTitle,
            image: detailImage,
            total: detail.total || draft.total,
            globalScore: sourceSyncSettings.score ? detail.score || 0 : draft.globalScore,
            subjectId: isVndb
              ? Number((detail.externalId || targetVndbId).slice(1))
              : changedSupplementalProvider
                ? undefined
                : targetSubjectId,
            source: isVndb ? "vndb" : changedSupplementalProvider || "bangumi",
            metadata,
          };
          setDraft(nextDraft);
          setBangumi(detail);
          setDetailLoading(false);
        }
      }
      const finalMediaType = nextDraft.mediaType || "anime";
      const finalIsVisual = finalMediaType === "visual";
      const finalIsVideo = finalMediaType === "video";
      const finalIsFilm = finalMediaType === "movie" || finalMediaType === "tv";
      const finalIsVndb = nextDraft.source === "vndb" || Boolean(nextDraft.metadata?.vndbId);
      const finalSubjectId = nextDraft.subjectId;
      const { total, progress } = normalizeEditableProgress(finalMediaType, nextDraft.total, nextDraft.progress);
      const metadata = normalizeMediaMetadata({
        ...nextDraft.metadata,
        sources: { ...(nextDraft.metadata?.sources || {}), ...sourceIdDrafts },
        ...(finalIsVndb && detailVndbId
          ? { vndbId: detailVndbId, vndbUrl: `https://vndb.org/${detailVndbId}`, provider: "vndb" }
          : {}),
        videoSource: finalIsVideo
          ? nextDraft.metadata?.videoSource || nextDraft.source || ""
          : nextDraft.metadata?.videoSource,
      });
      await save(
        {
          ...nextDraft,
          image: finalIsVisual ? undefined : nextDraft.image,
          subjectId:
            finalIsVisual || finalIsFilm || finalIsVideo
              ? undefined
              : finalIsVndb
                ? detailVndbId
                  ? Number(detailVndbId.slice(1))
                  : undefined
                : finalSubjectId,
          source: finalIsVideo
            ? "manual"
            : normalizeMediaSource(
                nextDraft.source,
                finalIsVisual || finalIsFilm
                  ? "manual"
                  : finalIsVndb
                    ? "vndb"
                    : finalSubjectId
                      ? "bangumi"
                      : "manual",
              ),
          videoSubtype: finalIsVideo ? normalizeMediaSubtype(nextDraft.videoSubtype) : "other",
          metadata,
          tags: previewTags,
          characterTags: [],
          progress,
          status: nextDraft.status === "wish" && progress > 0 ? "watching" : nextDraft.status,
          total,
          updatedAt: Date.now(),
        },
        originalItem,
      );
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存失败，草稿已保留，请重试");
    } finally {
      saveInFlight.current = false;
      setSaving(false);
      setDetailLoading(false);
    }
  };
  return {
    onStorageChange,
    galleryCheck,
    retryCheck,
    embedded,
    remove,
    uploadImage,
    imageUploading,
    verifyBeforeWrite,
    draft,
    setDraft,
    saving,
    saveError,
    setImageActivity,
    setStorageActivity,
    busy,
    unfinished,
    blockWrite,
    dialogRef,
    requestClose,
    mediaType,
    isVisual,
    galleryImages,
    setGalleryImages,
    submit,
    summary: {
      embedded,
      item,
      visualSubtypeLabels,
      draft,
      setDraft,
      bangumi,
      detailLoading,
      mediaType,
      setting,
      isMusic,
      isVisual,
      isVideo,
      isFilm,
      isVndb,
      supplementalProvider,
      cover,
      galleryImages,
      visualCover,
      hasExternalMatch,
      summaryValue,
      summaryPending,
    },
    identity: {
      embedded,
      imageUploading,
      draft,
      setDraft,
      imageActivity,
      mediaType,
      setting,
      isMusic,
      isVisual,
      isVideo,
      isMovie,
    },
    metadata: {
      embedded,
      visualSubtypeLabels,
      videoSubtypeLabels,
      draft,
      setDraft,
      mediaType,
      isMusic,
      isVisual,
      isVideo,
    },
    notes: {
      embedded,
      collections,
      imageUploading,
      draft,
      setDraft,
      tagText,
      setTagText,
      isVisual,
      isVideo,
      isFilm,
      isVndb,
      cover,
      imageValue,
      hasExternalMatch,
      summaryValue,
      summaryPending,
      previewTags,
      setImageValue,
      setCoverPosition,
      chooseImage,
    },
    sources: {
      draft,
      subjectIdTouched,
      sourceIdDrafts,
      sourceLinksOpen,
      setSourceLinksOpen,
      bangumi,
      mediaType,
      setting,
      isVisual,
      isVideo,
      isFilm,
      isVndb,
      supplementalProvider,
      detailSubjectId,
      detailVndbId,
      detailSupplementalId,
      setSubjectId,
      setVndbId,
      setSourceId,
    },
  };
}
