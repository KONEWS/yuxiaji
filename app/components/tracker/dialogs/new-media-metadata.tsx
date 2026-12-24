import type { useAddForm } from "./use-add-form";

export function NewMediaMetadata({ form, setForm, isMusic, isFilm }: ReturnType<typeof useAddForm>["metadata"]) {
  return (
    <>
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
    </>
  );
}
