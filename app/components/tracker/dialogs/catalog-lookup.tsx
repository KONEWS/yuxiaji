import { ActionButton } from "../ui";
import { mediaMeta } from "../../../lib/tracker-data";
import { normalizeMediaMetadata } from "../../../lib/constants";
import type { MediaType } from "../../../lib/tracker-types";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import { providerLabel } from "./provider-label";
import type { useAddForm } from "./use-add-form";

export function CatalogLookup({
  query,
  setQuery,
  search,
  searching,
  searchError,
  searchAttempted,
  results,
  choose,
  form,
  setForm,
  setting,
  canSearchRemote,
  isVisual,
  isVideo,
  isFilm,
}: ReturnType<typeof useAddForm>["lookup"]) {
  return (
    <>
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
    </>
  );
}
