"use client";

import { ActionButton, DialogActions, DialogHeading } from "../ui";
import { useDialogBehavior } from "../use-dialog-behavior";
import { useRef, useState } from "react";
import { mediaMeta, mediaSettings } from "../../../lib/tracker-data";
import {
  normalizeMediaMetadata,
  normalizeMediaSubtype,
  type SubtypeLabels,
  type SubtypeMedia,
} from "../../../lib/constants";
import {
  mediaImageUrl,
  normalizeMediaImages,
  type AddForm,
  type MediaType,
  type SearchResult,
} from "../../../lib/tracker-types";
import { RoundedSelect } from "../common";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import { type CoverPositionChange, type ImageUploader, CoverField, GalleryImagesField } from "./media-fields";
import { providerLabel } from "./provider-label";

export function AddModal({
  query,
  setQuery,
  search,
  searching,
  searchError = "",
  searchAttempted = false,
  results,
  choose,
  form,
  setForm,
  collections,
  close,
  submit,
  uploadImage,
  thumbnailUploading,
  visualSubtypeLabels,
  videoSubtypeLabels,
  openSubtypeManager,
}: {
  query: string;
  setQuery: (value: string) => void;
  searching: boolean;
  searchError?: string;
  searchAttempted?: boolean;
  results: SearchResult[];
  choose: (result: SearchResult) => void | Promise<void>;
  form: AddForm;
  setForm: React.Dispatch<React.SetStateAction<AddForm>>;
  collections: string[];
  search: () => void;
  close: () => void;
  submit: () => Promise<void>;
  uploadImage: ImageUploader;
  thumbnailUploading: boolean;
  visualSubtypeLabels: SubtypeLabels;
  openSubtypeManager: (media: SubtypeMedia) => void;
  videoSubtypeLabels: SubtypeLabels;
}) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const saveInFlight = useRef(false);
  const [initialForm] = useState(() => JSON.stringify(form));
  const dirty =
    initialForm !== JSON.stringify(form) ||
    Boolean(form.title.trim() || form.note.trim() || form.image || form.thumbnail || form.images?.length);
  const { dialogRef, requestClose } = useDialogBehavior<HTMLFieldSetElement>({
    close,
    dirty,
    busy: saving || thumbnailUploading,
  });
  const submitForm = async () => {
    if (saveInFlight.current || thumbnailUploading) return;
    saveInFlight.current = true;
    setSaving(true);
    setSaveError("");
    try {
      await submit();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存失败，草稿已保留，请重试");
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };
  const setCoverPosition: CoverPositionChange = (
    coverPositionX,
    coverPositionY,
    coverZoom,
    coverOffsetX,
    coverOffsetY,
  ) => {
    setForm((current) => ({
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
  };
  const setCoverImage = (image: string) =>
    setForm((current) => ({
      ...current,
      image,
      metadata: normalizeMediaMetadata({ ...current.metadata, ...defaultCoverFraming }),
    }));
  const uploadCoverImage = async (file?: File) => {
    if (!file) return;
    const url = await uploadImage(file);
    if (url) setCoverImage(url);
  };
  const setting = mediaSettings[form.mediaType];
  const canSearchRemote = ["anime", "game", "light_novel", "manga", "music", "movie", "tv"].includes(
    form.mediaType,
  );
  const isMusic = form.mediaType === "music";
  const isVisual = form.mediaType === "visual";
  const isVideo = form.mediaType === "video";
  const isFilm = form.mediaType === "movie" || form.mediaType === "tv";
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <fieldset
        ref={dialogRef}
        tabIndex={-1}
        disabled={saving}
        className="modal-card add-modal editor-dialog"
        data-media-type={form.mediaType}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-title"
        aria-busy={saving}
      >
        <DialogHeading
          eyebrow="添加到月下集"
          title="新的收藏"
          id="add-title"
          onClose={requestClose}
          disabled={saving || thumbnailUploading}
          closeLabel="关闭"
        />
        <div className="media-type-picker">
          {mediaMeta
            .filter(([id]) => id !== "all")
            .map(([id, label, icon]) => (
              <button
                key={id}
                className={form.mediaType === id ? "active" : ""}
                onClick={() => {
                  const nextType = id as MediaType;
                  const nextFilm = nextType === "movie" || nextType === "tv";
                  setForm({
                    ...form,
                    mediaType: nextType,
                    total:
                      nextType === "game"
                        ? 100
                        : nextType === "movie" || nextType === "music" || nextType === "video"
                          ? 1
                          : form.total === 100
                            ? 12
                            : form.total,
                    subjectId: undefined,
                    image: "",
                    thumbnail: "",
                    images: [],
                    globalScore: nextFilm ? form.globalScore : undefined,
                    metadata:
                      nextFilm || nextType === "video"
                        ? normalizeMediaMetadata({ ...form.metadata, ...defaultCoverFraming })
                        : normalizeMediaMetadata(),
                  });
                  setQuery("");
                }}
              >
                <i>{icon}</i>
                {label}
              </button>
            ))}
        </div>
        <div className="source-suggestion">
          <span>推荐数据源</span>
          <b>{setting.sources}</b>
        </div>
        {canSearchRemote && (
          <>
            <label>
              搜索{" "}
              {isFilm
                ? "TMDB"
                : form.mediaType === "game"
                  ? "Bangumi + VNDB"
                  : form.mediaType === "manga"
                    ? "Bangumi + AniList + MangaDex"
                    : form.mediaType === "light_novel"
                      ? "Bangumi + AniList + NDL + 图书目录"
                      : "Bangumi"}{" "}
              全库
            </label>
            <div className="add-search">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    search();
                  }
                }}
                placeholder={
                  isFilm
                    ? "输入片名或关键词"
                    : form.mediaType === "game"
                      ? "输入 Bangumi ID、VNDB ID、作品名或关键词"
                      : "输入 Bangumi ID、作品名或关键词"
                }
              />
              <button type="button" onClick={search}>
                搜索
              </button>
            </div>
            <p className="search-help">
              {isFilm
                ? "电影和电视剧通过 TMDB 获取海报、简介、评分与演职员信息。"
                : form.mediaType === "game"
                  ? "游戏由 Bangumi 提供常规条目，VNDB 补充视觉小说与 galgame；输入 v123 可直达 VNDB。"
                  : form.mediaType === "manga"
                    ? "漫画同时查询 Bangumi、AniList 与 MangaDex，选择结果后会保存对应来源 ID。"
                    : form.mediaType === "light_novel"
                      ? "书籍同时查询 Bangumi、AniList、NDL、Google Books 与 Open Library；可选择轻小说或普通书籍。"
                      : "输入纯数字 Bangumi ID（例如 123456）可直接获取详情；也支持作品名搜索。"}
            </p>
          </>
        )}
        {isFilm && <p className="search-help">影视条目由月下集手动记录，以下信息会保存在扩展元数据中。</p>}
        {isVisual && (
          <p className="search-help">
            画廊只保存缩略图和元数据，不保存原图；原始图片最大 20 MB，浏览器会压缩为不超过 5 MB 的缩略图。
          </p>
        )}
        {isVideo && (
          <p className="search-help">视频只保存标题、图片地址和元数据，不上传视频文件、不提供在线播放。</p>
        )}
        {canSearchRemote && (searching || searchError || searchAttempted || results.length > 0) && (
          <div className="lookup-results" aria-live="polite">
            {searching ? (
              <p>搜索中…</p>
            ) : searchError ? (
              <div className="lookup-message" role="alert">
                <p>{searchError}</p>
                <ActionButton onClick={search}>重试搜索</ActionButton>
              </div>
            ) : results.length === 0 ? (
              <p>没有找到匹配的作品，可以换个关键词或手动填写。</p>
            ) : (
              results.slice(0, 12).map((result) => (
                <button
                  className="search-result"
                  key={`${result.source}:${result.externalId || result.id}`}
                  onClick={() => {
                    void choose(result);
                  }}
                >
                  {result.image ? (
                    <img src={result.image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                  ) : (
                    <i>无图</i>
                  )}
                  <span>
                    <b>{result.title}</b>
                    <small>
                      {providerLabel(result.source)}
                      {result.jp ? ` · ${result.jp}` : ""}
                      {result.date ? ` · ${result.date.slice(0, 4)}年` : ""}
                    </small>
                  </span>
                  <em>选择</em>
                </button>
              ))
            )}
          </div>
        )}
        <div className="form-divider">
          <span>也可以手动填写</span>
        </div>
        <div className="form-grid">
          <label className="wide">
            {isMusic ? "单曲名称" : "收藏名称"}
            <input
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder={isMusic ? "例如：晴る" : "作品名称"}
            />
          </label>
          <label className="wide">
            原名 / 外文名
            <input
              value={form.jp}
              onChange={(event) => setForm({ ...form, jp: event.target.value })}
              placeholder="可选"
            />
          </label>
          {!isMusic && !isVisual && (
            <label>
              总进度（{setting.unit}）
              <input
                type="number"
                min="1"
                max={form.mediaType === "game" ? 100 : undefined}
                value={form.total}
                onChange={(event) => setForm({ ...form, total: Number(event.target.value) })}
              />
            </label>
          )}
          {form.mediaType === "light_novel" && (
            <label>
              书籍类型
              <RoundedSelect
                value={form.metadata.bookKind || "light_novel"}
                onChange={(value) =>
                  setForm({ ...form, metadata: normalizeMediaMetadata({ ...form.metadata, bookKind: value }) })
                }
                options={[
                  { value: "light_novel", label: "轻小说" },
                  { value: "book", label: "普通书籍" },
                ]}
                ariaLabel="书籍类型"
              />
            </label>
          )}
          {!isMusic && !isVisual && !isVideo && (
            <label>
              状态
              <RoundedSelect
                value={form.status}
                onChange={(value) => setForm({ ...form, status: value })}
                options={[
                  { value: "watching", label: "进行中" },
                  { value: "wish", label: "未开始 / 未开播" },
                  { value: "finished", label: "已完成" },
                  { value: "library", label: "搁置" },
                  { value: "dropped", label: "抛弃" },
                ]}
                ariaLabel="状态"
              />
            </label>
          )}
          <label className="wide">
            所属合集
            <RoundedSelect
              value={form.collection}
              onChange={(value) => setForm({ ...form, collection: value })}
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
              value={form.tags}
              onChange={(event) => setForm({ ...form, tags: event.target.value })}
              placeholder="用逗号分隔，例如：热血，周更，想二刷"
            />
          </label>
          {isFilm && (
            <>
              <label>
                导演
                <input
                  value={form.metadata.director}
                  onChange={(event) =>
                    setForm({ ...form, metadata: { ...form.metadata, director: event.target.value } })
                  }
                />
              </label>
              <label>
                演员
                <input
                  value={form.metadata.actors.join("，")}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      metadata: {
                        ...form.metadata,
                        actors: event.target.value
                          .split(/[,，、\s]+/)
                          .map((actor) => actor.trim())
                          .filter(Boolean),
                      },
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
                  value={form.metadata.year || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      metadata: { ...form.metadata, year: Number(event.target.value) || undefined },
                    })
                  }
                />
              </label>
              <label>
                地区
                <input
                  value={form.metadata.region}
                  onChange={(event) =>
                    setForm({ ...form, metadata: { ...form.metadata, region: event.target.value } })
                  }
                />
              </label>
              <label>
                季数
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={form.metadata.seasons || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      metadata: { ...form.metadata, seasons: Number(event.target.value) || undefined },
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
                  value={form.metadata.episodes || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      metadata: { ...form.metadata, episodes: Number(event.target.value) || undefined },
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
                  value={form.musicAlbum}
                  onChange={(event) => setForm({ ...form, musicAlbum: event.target.value })}
                  placeholder="单曲所属专辑"
                />
              </label>
              <label>
                歌手
                <input
                  value={form.musicArtist}
                  onChange={(event) => setForm({ ...form, musicArtist: event.target.value })}
                  placeholder="演唱者"
                />
              </label>
              <label>
                作词
                <input
                  value={form.lyricist}
                  onChange={(event) => setForm({ ...form, lyricist: event.target.value })}
                  placeholder="作词人"
                />
              </label>
              <label>
                作曲
                <input
                  value={form.composer}
                  onChange={(event) => setForm({ ...form, composer: event.target.value })}
                  placeholder="作曲人"
                />
              </label>
              <label>
                年份
                <input
                  type="number"
                  min="1800"
                  max="3000"
                  value={form.metadata.year || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      metadata: { ...form.metadata, year: Number(event.target.value) || undefined },
                    })
                  }
                  placeholder="发行年份"
                />
              </label>
              <label className="wide">
                来源信息
                <input
                  value={form.source}
                  onChange={(event) => setForm({ ...form, source: event.target.value })}
                  placeholder="例如：个人录入、实体唱片"
                />
              </label>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={form.animeSong}
                  onChange={(event) => setForm({ ...form, animeSong: event.target.checked })}
                />
                动漫歌曲
              </label>
            </>
          )}
          {isVideo && (
            <>
              <CoverField
                value={form.image}
                previewValue={form.image || form.thumbnail}
                label="封面图片"
                placeholder="粘贴封面图片地址"
                previewAlt="视频封面预览"
                inputId="add-video-cover-input"
                uploading={thumbnailUploading}
                framing={form.metadata}
                onChange={setCoverImage}
                onPositionChange={setCoverPosition}
                onUpload={uploadCoverImage}
              />
              <label>
                缩略图
                <input
                  type="url"
                  value={form.thumbnail}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      thumbnail: event.target.value,
                      metadata: form.image
                        ? form.metadata
                        : normalizeMediaMetadata({ ...form.metadata, ...defaultCoverFraming }),
                    })
                  }
                  placeholder="粘贴缩略图地址（可选）"
                />
              </label>
              <label>
                来源信息
                <input
                  value={form.source}
                  onChange={(event) => setForm({ ...form, source: event.target.value })}
                  placeholder="例如：YouTube、个人收藏"
                />
              </label>
              <label>
                来源链接
                <input
                  type="url"
                  value={form.sourceUrl}
                  onChange={(event) => setForm({ ...form, sourceUrl: event.target.value })}
                  placeholder="视频页面或原始来源链接"
                />
              </label>
              <label>
                平台
                <input
                  value={form.metadata.platform || ""}
                  onChange={(event) =>
                    setForm({ ...form, metadata: { ...form.metadata, platform: event.target.value } })
                  }
                  placeholder="例如：YouTube、Bilibili"
                />
              </label>
              <label>
                创作者
                <input
                  value={form.metadata.creator || ""}
                  onChange={(event) =>
                    setForm({ ...form, metadata: { ...form.metadata, creator: event.target.value } })
                  }
                  placeholder="作者或频道"
                />
              </label>
              <label>
                时长
                <input
                  value={form.metadata.duration || ""}
                  onChange={(event) =>
                    setForm({ ...form, metadata: { ...form.metadata, duration: event.target.value } })
                  }
                  placeholder="例如：03:42"
                />
              </label>
              <label>
                视频子分类
                <div className="inline-field">
                  <RoundedSelect
                    value={form.videoSubtype}
                    onChange={(value) => setForm({ ...form, videoSubtype: normalizeMediaSubtype(value) })}
                    options={Object.entries(videoSubtypeLabels).map(([id, label]) => ({ value: id, label }))}
                    ariaLabel="视频子分类"
                  />
                  <button
                    type="button"
                    className="inline-manage-button"
                    onClick={() => openSubtypeManager("video")}
                  >
                    管理
                  </button>
                </div>
              </label>
            </>
          )}
          {isVisual ? (
            <>
              <GalleryImagesField
                images={normalizeMediaImages(form.images, form.thumbnail)}
                inputId="add-gallery-images-input"
                uploading={thumbnailUploading}
                uploadImage={uploadImage}
                onChange={(images) =>
                  setForm((current) => {
                    const normalized = normalizeMediaImages(images);
                    return {
                      ...current,
                      images: normalized,
                      thumbnail: mediaImageUrl(normalized.find((image) => image.isCover) || normalized[0]),
                    };
                  })
                }
              />
              <label>
                画廊子类型
                <div className="inline-field">
                  <RoundedSelect
                    value={form.visualSubtype}
                    onChange={(value) => setForm({ ...form, visualSubtype: normalizeMediaSubtype(value) })}
                    options={Object.entries(visualSubtypeLabels).map(([id, label]) => ({ value: id, label }))}
                    ariaLabel="画廊子类型"
                  />
                  <button
                    type="button"
                    className="inline-manage-button"
                    onClick={() => openSubtypeManager("visual")}
                  >
                    管理
                  </button>
                </div>
              </label>
              <label>
                作者
                <input
                  value={form.author}
                  onChange={(event) => setForm({ ...form, author: event.target.value })}
                  placeholder="作者名"
                />
              </label>
              <label>
                Pixiv PID
                <input
                  value={form.pixivPid}
                  onChange={(event) => setForm({ ...form, pixivPid: event.target.value })}
                  placeholder="可选"
                />
              </label>
              <label>
                Twitter / X 来源
                <input
                  value={form.twitterSource}
                  onChange={(event) => setForm({ ...form, twitterSource: event.target.value })}
                  placeholder="可选链接"
                />
              </label>
              <label className="wide">
                来源链接
                <input
                  type="url"
                  value={form.sourceUrl}
                  onChange={(event) => setForm({ ...form, sourceUrl: event.target.value })}
                  placeholder="Pixiv、个人站点或其他来源"
                />
              </label>
            </>
          ) : (
            !isVideo && (
              <CoverField
                value={form.image}
                label="封面图片"
                placeholder="搜索选择后会自动填入，也可粘贴图片地址"
                previewAlt="封面预览"
                inputId="add-media-cover-input"
                uploading={thumbnailUploading}
                framing={form.metadata}
                onChange={setCoverImage}
                onPositionChange={setCoverPosition}
                onUpload={uploadCoverImage}
              />
            )
          )}
          <label className="wide">
            {isVideo ? "简介" : "备注"}
            <textarea
              value={form.note}
              onChange={(event) => setForm({ ...form, note: event.target.value })}
              placeholder={isVideo ? "视频描述" : "观看理由、角色或片段…"}
            />
          </label>
        </div>
        {saveError && (
          <p className="detail-save-error" role="alert">
            {saveError}
          </p>
        )}
        <DialogActions>
          <ActionButton onClick={requestClose} disabled={saving || thumbnailUploading}>
            取消
          </ActionButton>
          <ActionButton
            variant="primary"
            onClick={() => void submitForm()}
            disabled={saving || thumbnailUploading}
          >
            {thumbnailUploading ? "图片上传中…" : saving ? "保存中…" : saveError ? "重试保存" : "加入月下集"}
          </ActionButton>
        </DialogActions>
      </fieldset>
    </div>
  );
}
