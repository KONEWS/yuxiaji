import { mediaMeta, mediaSettings } from "../../../lib/tracker-data";
import type { MediaType } from "../../../lib/tracker-types";
import { RoundedSelect } from "../common";
import type { useDetailEditor } from "./use-detail-editor";

export function DetailIdentityFields({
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
}: ReturnType<typeof useDetailEditor>["identity"]) {
  return (
    <>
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
    </>
  );
}
