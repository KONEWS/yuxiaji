import { normalizeMediaMetadata } from "../../../lib/constants";
import { RoundedSelect } from "../common";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import { CoverField } from "./media-fields";
import type { useDetailEditor } from "./use-detail-editor";

export function DetailNotes({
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
  imageField,
}: ReturnType<typeof useDetailEditor>["notes"] & { imageField: React.ReactNode }) {
  return (
    <>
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
            onChange={(event) => setDraft({ ...draft, globalScore: Number(event.target.value) || undefined })}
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
        <textarea value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
      </label>
    </>
  );
}
