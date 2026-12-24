import { normalizeMediaMetadata, normalizeMediaSubtype } from "../../../lib/constants";
import { mediaImageUrl, normalizeMediaImages } from "../../../lib/tracker-types";
import { RoundedSelect } from "../common";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import { CoverField, GalleryImagesField } from "./media-fields";
import type { useAddForm } from "./use-add-form";

export function NewMediaArtwork({
  form,
  setForm,
  uploadImage,
  thumbnailUploading,
  visualSubtypeLabels,
  videoSubtypeLabels,
  openSubtypeManager,
  setCoverPosition,
  setCoverImage,
  uploadCoverImage,
  isVisual,
  isVideo,
}: ReturnType<typeof useAddForm>["artwork"]) {
  return (
    <>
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
              <button type="button" className="inline-manage-button" onClick={() => openSubtypeManager("video")}>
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
              <button type="button" className="inline-manage-button" onClick={() => openSubtypeManager("visual")}>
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
    </>
  );
}
