"use client";

import { ActionButton } from "../ui";
import { protectUnsavedChanges, useDialogBehavior } from "../use-dialog-behavior";
import type { GalleryCheck } from "../../../lib/gallery-edit";
import { normalizeEditableProgress } from "../../../lib/media-progress";
import { useEffect, useImperativeHandle, type Ref, useRef, useState } from "react";
import { fetchSubjectDetail, highResCoverUrl } from "../../../lib/client/catalog";
import { type MediaStorageLink } from "../../../lib/client/media";
import { normalizeMediaSource } from "../../../lib/media-source";
import { mediaTags } from "../../../lib/organize-media";
import { mediaMeta, mediaSettings, statusLabels, splitTags } from "../../../lib/tracker-data";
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
  type MediaType,
} from "../../../lib/tracker-types";
import { GalleryImage } from "../gallery-image";
import { CollectionNumber, CoverImage, Rating, RoundedSelect } from "../common";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import {
  type CoverPositionChange,
  type FieldActivity,
  type ImageUploader,
  CoverField,
  GalleryImagesField,
} from "./media-fields";
import { StorageLinksField } from "./storage-links";

const DETAIL_SOURCE_PROVIDERS = ["anilist", "mangadex", "ndl", "google_books", "open_library"] as const;
type DetailSourceProvider = (typeof DETAIL_SOURCE_PROVIDERS)[number];
const DETAIL_SOURCE_LABELS: Record<DetailSourceProvider, string> = {
  anilist: "AniList",
  mangadex: "MangaDex",
  ndl: "NDL",
  google_books: "Google Books",
  open_library: "Open Library",
};

function primarySupplementalProvider(
  item: Pick<Anime, "source" | "subjectId" | "metadata">,
): DetailSourceProvider | undefined {
  const explicit = DETAIL_SOURCE_PROVIDERS.find(
    (provider) => item.source === provider && item.metadata?.sources?.[provider],
  );
  if (explicit) return explicit;
  const hasPrimarySource =
    (item.source === "bangumi" && Boolean(item.subjectId)) ||
    (item.source === "vndb" && Boolean(item.metadata?.vndbId || item.subjectId));
  return hasPrimarySource
    ? undefined
    : DETAIL_SOURCE_PROVIDERS.find((provider) => item.metadata?.sources?.[provider]);
}

type DetailDrawerProps = {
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

export function DetailDrawer({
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
  const imageField = isVisual && (
    <GalleryImagesField
      images={galleryImages}
      inputId="detail-gallery-images-input"
      uploading={imageUploading}
      uploadImage={uploadImage}
      onChange={setGalleryImages}
      onActivity={embedded ? setImageActivity : undefined}
    />
  );
  // Storage changes do not advance the work revision. Initialize the links
  // from the verified response before unlocking this field, keeping the work draft mounted.
  const storageField = (
    <StorageLinksField
      key={verifyBeforeWrite ? "locked" : "active"}
      mediaId={draft.id}
      initialLinks={galleryCheck?.status === "ready" ? galleryCheck.latest.storageLinks : draft.storageLinks}
      onActivity={setStorageActivity}
      onChange={(storageLinks) => {
        setDraft((current) => ({ ...current, storageLinks }));
        onStorageChange(draft.id, storageLinks);
      }}
    />
  );
  const saveButton = (
    <ActionButton
      variant="primary"
      onClick={() => {
        void submit();
      }}
      disabled={blockWrite}
      title={galleryCheck?.status === "checking" ? "核对版本后即可保存" : undefined}
    >
      {imageUploading ? "上传中…" : saving ? "保存中…" : saveError ? "重试保存" : embedded ? "保存" : "保存修改"}
    </ActionButton>
  );
  const errorNotice = saveError && (
    <p className="detail-save-error" role="alert">
      {saveError}
    </p>
  );
  return (
    <div
      className={embedded ? "photo-edit-layer" : "overlay detail-overlay"}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <aside
        ref={dialogRef}
        tabIndex={-1}
        className={embedded ? "photo-edit-dialog" : "detail-drawer"}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : true}
        aria-labelledby="detail-title"
        aria-busy={busy}
      >
        {embedded ? (
          <header className="photo-heading">
            <h2 id="detail-title">编辑作品</h2>
            <button type="button" className="photo-cancel" onClick={requestClose} disabled={busy}>
              取消
            </button>
            {saveButton}
          </header>
        ) : (
          <header>
            <h2 id="detail-title">{isVisual ? "编辑画廊作品" : "收藏详情"}</h2>
            <button onClick={requestClose} disabled={saving || imageUploading} aria-label="关闭详情">
              ×
            </button>
          </header>
        )}
        {embedded && errorNotice}
        {unfinished && (
          <p className="photo-edit-hint" role="status">
            {unfinished}
          </p>
        )}
        {galleryCheck && "message" in galleryCheck && (
          <p className="detail-save-error" role="alert">
            {galleryCheck.message}
            {galleryCheck.status === "error" && (
              <button type="button" onClick={retryCheck}>
                重新核对
              </button>
            )}
          </p>
        )}
        <fieldset
          className={embedded ? "photo-edit-content editor-fields" : "detail-content editor-fields"}
          data-media-type={mediaType}
          disabled={saving}
        >
          {!embedded && (
            <>
              <section className="detail-hero">
                <div className={isVisual ? "detail-gallery-cover" : "detail-cover-frame"}>
                  {isVisual && visualCover ? (
                    <GalleryImage
                      className="detail-cover gallery-detail-cover"
                      src={visualCover}
                      alt={`${draft.title}封面`}
                      style={{ objectFit: "contain" }}
                    />
                  ) : (
                    <CoverImage
                      key={cover}
                      className="detail-cover"
                      src={isVisual ? "" : cover}
                      alt={`${draft.title}封面`}
                      placeholder={draft.title.slice(0, 2)}
                      framing={draft.metadata || {}}
                    />
                  )}
                  <CollectionNumber id={item.id} onCover />
                  {isVisual && galleryImages.length > 1 && (
                    <span className="gallery-cover-count">共 {galleryImages.length} 张</span>
                  )}
                </div>
                <div>
                  {!isMusic && !isVisual && !isVideo && (
                    <span className="detail-status">{statusLabels[draft.status]}</span>
                  )}
                  <span className={`detail-media media-${mediaType}`}>
                    {isVisual
                      ? visualSubtypeLabels?.[draft.visualSubtype || "other"] || "画廊"
                      : mediaMeta.find(([id]) => id === mediaType)?.[1]}
                  </span>
                  <h3>{draft.title}</h3>
                  {isVisual && draft.author && <p>{draft.author}</p>}
                  {draft.jp && <p>{draft.jp}</p>}
                  {draft.next && (
                    <div className="detail-next">
                      <b>{draft.next}</b>
                      <small>更新提醒已开启</small>
                    </div>
                  )}
                </div>
              </section>
              {!isVisual && (
                <section className="detail-personal-rating">
                  <div>
                    <b>个人评分</b>
                    <span>你的收藏优先显示这一项</span>
                  </div>
                  <Rating score={draft.score} onRate={(score) => setDraft({ ...draft, score })} />
                </section>
              )}
              <div className="detail-divider" />
            </>
          )}
          {!isVisual && (
            <>
              <section className="detail-bangumi">
                <div className="detail-bangumi-head">
                  <div>
                    <span>
                      {isVideo
                        ? "月下集视频"
                        : isFilm
                          ? "TMDB"
                          : !hasExternalMatch
                            ? "手动条目"
                            : isVndb
                              ? "VNDB"
                              : supplementalProvider
                                ? DETAIL_SOURCE_LABELS[supplementalProvider]
                                : "Bangumi"}
                    </span>
                    {!isVideo &&
                      (detailLoading && hasExternalMatch ? (
                        <b>读取中…</b>
                      ) : bangumi?.score ? (
                        <b>
                          {bangumi.score.toFixed(1)}
                          <small> / 10</small>
                        </b>
                      ) : draft.globalScore ? (
                        <b>
                          {draft.globalScore.toFixed(1)}
                          <small> / 10</small>
                        </b>
                      ) : (
                        <b>暂无评分</b>
                      ))}
                  </div>
                  {bangumi && !isVideo && (
                    <p>
                      {isFilm ? (
                        [
                          bangumi.date,
                          bangumi.platform,
                          bangumi.metadata?.region,
                          bangumi.metadata?.runtime ? `${bangumi.metadata.runtime} 分钟` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      ) : (
                        <>
                          {bangumi.ratingTotal.toLocaleString()} 人评分
                          {bangumi.rank ? ` · 排名 #${bangumi.rank}` : ""}
                          <br />
                          {[
                            bangumi.date,
                            bangumi.platform,
                            bangumi.total && !isMusic ? `${bangumi.total} ${setting.unit}` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </>
                      )}
                    </p>
                  )}
                </div>
                <div className="detail-summary">
                  <b>作品简介</b>
                  <p>{summaryPending ? "正在读取详细资料…" : summaryValue || "暂时没有可用简介。"}</p>
                </div>
                {bangumi?.tags.length ? (
                  <div className="detail-tags">
                    <small>
                      {isFilm
                        ? "TMDB 类型"
                        : isVndb
                          ? "VNDB 标签"
                          : supplementalProvider
                            ? `${DETAIL_SOURCE_LABELS[supplementalProvider]} 标签`
                            : "Bangumi 标签"}
                    </small>
                    {bangumi.tags.slice(0, 6).map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </div>
                ) : null}
              </section>
              <div className="detail-divider" />
            </>
          )}
          <section className="detail-form">
            <label className="wide">
              中文标题
              <input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            </label>
            {isVisual && (
              <label>
                作者
                <input
                  value={draft.author || ""}
                  onChange={(event) => setDraft({ ...draft, author: event.target.value })}
                />
              </label>
            )}
            <label className="wide">
              原名 / 外文名
              <input value={draft.jp} onChange={(event) => setDraft({ ...draft, jp: event.target.value })} />
            </label>
            <label inert={embedded && (imageActivity !== "idle" || imageUploading)}>
              媒体类型
              <RoundedSelect
                closeOnScroll={!embedded}
                value={mediaType}
                onChange={(next) =>
                  setDraft({
                    ...draft,
                    mediaType: next,
                    unit: mediaSettings[next].unit,
                    source:
                      next === "movie" || next === "tv"
                        ? "manual"
                        : draft.source === "vndb" && next === "game"
                          ? "vndb"
                          : draft.subjectId
                            ? "bangumi"
                            : "manual",
                  })
                }
                options={mediaMeta
                  .filter(([id]) => id !== "all")
                  .map(([id, label]) => ({ value: id as MediaType, label }))}
                ariaLabel="媒体类型"
              />
            </label>
            {!isMusic && !isVisual && !isVideo && (
              <label>
                状态
                <RoundedSelect
                  value={draft.status}
                  onChange={(value) => setDraft({ ...draft, status: value })}
                  options={[
                    { value: "watching", label: "进行中" },
                    { value: "wish", label: "未开始" },
                    { value: "finished", label: "已完成" },
                    { value: "library", label: "搁置" },
                    { value: "dropped", label: "抛弃" },
                  ]}
                  ariaLabel="状态"
                />
              </label>
            )}
            {!isMusic && !isVisual && !isMovie && !isVideo && (
              <>
                <label>
                  当前进度（{setting.unit}）
                  <input
                    type="number"
                    min="0"
                    max={draft.total}
                    value={draft.progress}
                    onChange={(event) => setDraft({ ...draft, progress: Number(event.target.value) })}
                  />
                </label>
                <label>
                  总进度（{setting.unit}）
                  <input
                    type="number"
                    min="1"
                    value={draft.total}
                    onChange={(event) => setDraft({ ...draft, total: Number(event.target.value) })}
                  />
                </label>
              </>
            )}
            {mediaType === "light_novel" && (
              <label>
                书籍类型
                <RoundedSelect
                  value={draft.metadata?.bookKind || "light_novel"}
                  onChange={(value) =>
                    setDraft({
                      ...draft,
                      metadata: normalizeMediaMetadata({ ...draft.metadata, bookKind: value }),
                    })
                  }
                  options={[
                    { value: "light_novel", label: "轻小说" },
                    { value: "book", label: "普通书籍" },
                  ]}
                  ariaLabel="书籍类型"
                />
              </label>
            )}
            {(mediaType === "movie" || mediaType === "tv") && (
              <>
                <label>
                  导演
                  <input
                    value={draft.metadata?.director || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, director: event.target.value }),
                      })
                    }
                  />
                </label>
                <label>
                  演员
                  <input
                    value={(draft.metadata?.actors || []).join("，")}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, actors: event.target.value }),
                      })
                    }
                    placeholder="用逗号分隔"
                  />
                </label>
                <label>
                  年份
                  <input
                    type="number"
                    min="1800"
                    max="3000"
                    value={draft.metadata?.year || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({
                          ...draft.metadata,
                          year: Number(event.target.value) || undefined,
                        }),
                      })
                    }
                  />
                </label>
                <label>
                  地区
                  <input
                    value={draft.metadata?.region || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, region: event.target.value }),
                      })
                    }
                  />
                </label>
                <label>
                  季数
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={draft.metadata?.seasons || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({
                          ...draft.metadata,
                          seasons: Number(event.target.value) || undefined,
                        }),
                      })
                    }
                  />
                </label>
                <label>
                  集数
                  <input
                    type="number"
                    min="1"
                    max="10000"
                    value={draft.metadata?.episodes || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({
                          ...draft.metadata,
                          episodes: Number(event.target.value) || undefined,
                        }),
                      })
                    }
                  />
                </label>
              </>
            )}
            {isMusic && (
              <>
                <label>
                  专辑
                  <input
                    value={draft.musicAlbum || ""}
                    onChange={(event) => setDraft({ ...draft, musicAlbum: event.target.value })}
                  />
                </label>
                <label>
                  歌手
                  <input
                    value={draft.musicArtist || ""}
                    onChange={(event) => setDraft({ ...draft, musicArtist: event.target.value })}
                  />
                </label>
                <label>
                  作词
                  <input
                    value={draft.lyricist || ""}
                    onChange={(event) => setDraft({ ...draft, lyricist: event.target.value })}
                  />
                </label>
                <label>
                  作曲
                  <input
                    value={draft.composer || ""}
                    onChange={(event) => setDraft({ ...draft, composer: event.target.value })}
                  />
                </label>
                <label>
                  年份
                  <input
                    type="number"
                    min="1800"
                    max="3000"
                    value={draft.metadata?.year || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({
                          ...draft.metadata,
                          year: Number(event.target.value) || undefined,
                        }),
                      })
                    }
                  />
                </label>
                <label className="wide">
                  来源信息
                  <input
                    value={draft.source || ""}
                    onChange={(event) => setDraft({ ...draft, source: event.target.value })}
                    placeholder="例如：个人录入、实体唱片"
                  />
                </label>
                <label className="check-field">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.animeSong)}
                    onChange={(event) => setDraft({ ...draft, animeSong: event.target.checked })}
                  />
                  动漫歌曲
                </label>
              </>
            )}
            {isVisual && (
              <>
                <label>
                  画廊子类型
                  <RoundedSelect
                    closeOnScroll={!embedded}
                    value={draft.visualSubtype || "other"}
                    onChange={(value) => setDraft({ ...draft, visualSubtype: normalizeMediaSubtype(value) })}
                    options={Object.entries(visualSubtypeLabels || {}).map(([id, label]) => ({
                      value: id,
                      label,
                    }))}
                    ariaLabel="画廊子类型"
                  />
                </label>
                <label>
                  Pixiv PID
                  <input
                    value={draft.pixivPid || ""}
                    onChange={(event) => setDraft({ ...draft, pixivPid: event.target.value })}
                  />
                </label>
                <label>
                  Twitter / X 来源
                  <input
                    value={draft.twitterSource || ""}
                    onChange={(event) => setDraft({ ...draft, twitterSource: event.target.value })}
                  />
                </label>
                <label className="wide">
                  来源链接
                  <input
                    type="url"
                    value={draft.sourceUrl || ""}
                    onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })}
                  />
                </label>
              </>
            )}
            {isVideo && (
              <>
                <label>
                  平台
                  <input
                    value={draft.metadata?.platform || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, platform: event.target.value }),
                      })
                    }
                  />
                </label>
                <label>
                  创作者
                  <input
                    value={draft.metadata?.creator || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, creator: event.target.value }),
                      })
                    }
                  />
                </label>
                <label>
                  时长
                  <input
                    value={draft.metadata?.duration || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, duration: event.target.value }),
                      })
                    }
                    placeholder="例如：03:42"
                  />
                </label>
                <label>
                  视频子分类
                  <RoundedSelect
                    value={draft.videoSubtype || "other"}
                    onChange={(value) => setDraft({ ...draft, videoSubtype: normalizeMediaSubtype(value) })}
                    options={Object.entries(videoSubtypeLabels || {}).map(([id, label]) => ({
                      value: id,
                      label: String(label),
                    }))}
                    ariaLabel="视频子分类"
                  />
                </label>
                <label>
                  来源信息
                  <input
                    value={draft.metadata?.videoSource || ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        metadata: normalizeMediaMetadata({ ...draft.metadata, videoSource: event.target.value }),
                      })
                    }
                  />
                </label>
                <label>
                  来源链接
                  <input
                    type="url"
                    value={draft.sourceUrl || ""}
                    onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })}
                  />
                </label>
              </>
            )}
            {isVisual ? (
              embedded ? null : (
                imageField
              )
            ) : (
              <>
                <CoverField
                  value={imageValue}
                  previewValue={cover}
                  label="封面图片"
                  placeholder="粘贴图片地址"
                  previewAlt="封面预览"
                  inputId="detail-image-input"
                  uploading={imageUploading}
                  framing={draft.metadata}
                  onChange={setImageValue}
                  onUpload={chooseImage}
                  onPositionChange={setCoverPosition}
                />
                {isVideo && (
                  <label className="wide">
                    缩略图
                    <input
                      type="url"
                      value={draft.thumbnail || ""}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          thumbnail: event.target.value,
                          metadata: draft.image
                            ? draft.metadata
                            : normalizeMediaMetadata({ ...draft.metadata, ...defaultCoverFraming }),
                        })
                      }
                      placeholder="粘贴缩略图地址（可选）"
                    />
                  </label>
                )}
              </>
            )}
            {!isVisual && !isVideo && (
              <label>
                {isFilm ? "TMDB 评分" : isVndb ? "VNDB 评分" : hasExternalMatch ? "Bangumi 评分" : "外部评分"}
                <input
                  type="number"
                  min="0"
                  max="10"
                  step="0.1"
                  value={draft.globalScore || ""}
                  onChange={(event) =>
                    setDraft({ ...draft, globalScore: Number(event.target.value) || undefined })
                  }
                  placeholder="0 - 10"
                />
              </label>
            )}
            <label>
              所属合集
              <RoundedSelect
                closeOnScroll={!embedded}
                value={draft.collection || ""}
                onChange={(value) => setDraft({ ...draft, collection: value })}
                options={[
                  { value: "", label: "不加入合集" },
                  ...collections.map((name) => ({ value: name, label: name })),
                ]}
                ariaLabel="所属合集"
              />
            </label>
            <label className="wide">
              标签
              <input
                value={tagText}
                onChange={(event) => setTagText(event.target.value)}
                placeholder="用逗号分隔，例如：热血，周更，想二刷"
              />
              {previewTags.length > 0 && (
                <span className="tag-editor-preview">
                  {previewTags.map((tag) => (
                    <em key={tag}>#{tag}</em>
                  ))}
                </span>
              )}
            </label>
            <label className="wide">
              作品简介
              <textarea
                value={summaryValue}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    metadata: normalizeMediaMetadata({
                      ...draft.metadata,
                      overview: event.target.value,
                      overviewOverride: true,
                    }),
                  })
                }
                placeholder={summaryPending ? "正在读取详细资料…" : "可自定义、修改或清空作品简介"}
              />
            </label>
            <label className="wide">
              私人备注
              <textarea
                value={draft.note}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
              />
            </label>
          </section>
          {!isVisual && (
            <div className={`detail-source ${!isVideo && !isFilm ? "detail-source-editable" : ""}`}>
              <span>
                {isFilm
                  ? `TMDB${draft.metadata?.tmdbId ? ` #${draft.metadata.tmdbId}` : ""}`
                  : isVndb
                    ? `VNDB${detailVndbId ? ` ${detailVndbId}` : ""}`
                    : supplementalProvider
                      ? `${DETAIL_SOURCE_LABELS[supplementalProvider]}${detailSupplementalId ? ` ${detailSupplementalId}` : ""}`
                      : `${draft.source || setting.sources}`}
              </span>
              {!isVideo &&
                !isFilm &&
                (isVndb ? (
                  <label className="detail-source-id">
                    <span>VNDB ID</span>
                    <input
                      aria-label="VNDB ID"
                      value={detailVndbId}
                      onChange={(event) => setVndbId(event.target.value)}
                      placeholder="例如 v11"
                    />
                  </label>
                ) : !supplementalProvider ? (
                  <label className="detail-source-id">
                    <span>Bangumi ID</span>
                    <input
                      aria-label="Bangumi ID"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={subjectIdTouched ? (draft.subjectId ?? "") : (draft.subjectId ?? bangumi?.id ?? "")}
                      onChange={(event) => setSubjectId(event.target.value)}
                      placeholder="可选"
                    />
                  </label>
                ) : null)}
              {isFilm && draft.metadata?.tmdbId ? (
                <a
                  href={`https://www.themoviedb.org/${mediaType}/${draft.metadata.tmdbId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  查看 TMDB ↗
                </a>
              ) : isVndb && detailVndbId ? (
                <a href={`https://vndb.org/${detailVndbId}`} target="_blank" rel="noreferrer">
                  查看 VNDB ↗
                </a>
              ) : supplementalProvider && detailSupplementalId ? (
                <a
                  href={
                    supplementalProvider === "anilist"
                      ? `https://anilist.co/${mediaType === "anime" ? "anime" : "manga"}/${detailSupplementalId}`
                      : supplementalProvider === "mangadex"
                        ? `https://mangadex.org/title/${detailSupplementalId}`
                        : supplementalProvider === "google_books"
                          ? `https://books.google.com/books?id=${encodeURIComponent(detailSupplementalId)}`
                          : supplementalProvider === "open_library"
                            ? `https://openlibrary.org/works/${encodeURIComponent(detailSupplementalId)}`
                            : `https://ndlsearch.ndl.go.jp/books/${encodeURIComponent(detailSupplementalId)}`
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  查看来源 ↗
                </a>
              ) : (
                detailSubjectId && (
                  <a href={`https://bgm.tv/subject/${detailSubjectId}`} target="_blank" rel="noreferrer">
                    查看 Bangumi ↗
                  </a>
                )
              )}
            </div>
          )}
          {!isVisual && !isVideo && (
            <div className={`detail-source-links ${sourceLinksOpen ? "open" : "collapsed"}`}>
              <button
                type="button"
                className="detail-source-links-toggle"
                onClick={() => setSourceLinksOpen((current) => !current)}
                aria-expanded={sourceLinksOpen}
              >
                <span>关联来源 ID（可选）</span>
                <b className={sourceLinksOpen ? "up" : "down"} aria-hidden="true" />
              </button>
              {sourceLinksOpen && (
                <div className="detail-source-links-grid">
                  {DETAIL_SOURCE_PROVIDERS.map((provider) => (
                    <label key={provider}>
                      <span>{DETAIL_SOURCE_LABELS[provider]}</span>
                      <input
                        value={sourceIdDrafts[provider] || ""}
                        onChange={(event) => setSourceId(provider, event.target.value)}
                        placeholder="未绑定"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          {embedded && !isVisual && (
            <Rating score={draft.score} onRate={(score) => setDraft({ ...draft, score })} />
          )}
          {embedded && isVisual && (
            <details className="photo-manage">
              <summary>管理图片 · {galleryImages.length} 张</summary>
              <fieldset className="photo-write-controls" disabled={verifyBeforeWrite || busy}>
                {imageField}
              </fieldset>
            </details>
          )}
          {embedded ? (
            <fieldset className="photo-write-controls" disabled={verifyBeforeWrite || busy}>
              {storageField}
            </fieldset>
          ) : (
            storageField
          )}
          <footer>
            <ActionButton
              variant="danger"
              onClick={() => {
                if (window.confirm(`确定移除《${draft.title}》吗？`)) remove(draft.id);
              }}
              disabled={blockWrite}
            >
              移除条目
            </ActionButton>
            {!embedded && (
              <>
                {errorNotice}
                {saveButton}
              </>
            )}
          </footer>
        </fieldset>
      </aside>
    </div>
  );
}
