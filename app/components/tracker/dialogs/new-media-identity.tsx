import { normalizeMediaMetadata } from "../../../lib/constants";
import { RoundedSelect } from "../common";
import type { useAddForm } from "./use-add-form";

export function NewMediaIdentity({
  form,
  setForm,
  collections,
  setting,
  isMusic,
  isVisual,
  isVideo,
}: ReturnType<typeof useAddForm>["identity"]) {
  return (
    <>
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
    </>
  );
}
