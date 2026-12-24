import { normalizeMediaMetadata, normalizeMediaSubtype } from "../../../lib/constants";
import { RoundedSelect } from "../common";
import type { useDetailEditor } from "./use-detail-editor";

export function DetailTypeFields({
  embedded,
  visualSubtypeLabels,
  videoSubtypeLabels,
  draft,
  setDraft,
  mediaType,
  isMusic,
  isVisual,
  isVideo,
}: ReturnType<typeof useDetailEditor>["metadata"]) {
  return (
    <>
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
    </>
  );
}
