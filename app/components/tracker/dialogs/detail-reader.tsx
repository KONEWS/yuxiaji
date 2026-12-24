import {
  DETAIL_SOURCE_LABELS,
  DETAIL_SOURCE_PROVIDERS,
  supplementalSourceUrl,
} from "../../../lib/client/detail-record";
import { mediaTags } from "../../../lib/organize-media";
import { statusLabels } from "../../../lib/tracker-data";
import type { useDetailEditor } from "./use-detail-editor";
import { DetailHero } from "./detail-summary";
import { StorageSummary, webLink } from "../storage-summary";

type Summary = ReturnType<typeof useDetailEditor>["summary"];

function Sources({ data }: { data: Summary }) {
  const { draft, mediaType, isFilm, isVndb, supplementalProvider } = data;
  const ids = draft.metadata?.sources || {};
  const links = new Map<string, string>();
  const bangumi = ids.bangumi || (!isFilm && !isVndb && !supplementalProvider && draft.subjectId);
  const vndb = draft.metadata?.vndbId || ids.vndb || (draft.source === "vndb" && draft.subjectId && `v${draft.subjectId}`);
  const tmdb = draft.metadata?.tmdbId || ids.tmdb;
  if (bangumi) links.set(`https://bgm.tv/subject/${encodeURIComponent(bangumi)}`, `Bangumi #${bangumi}`);
  if (vndb) links.set(`https://vndb.org/${encodeURIComponent(vndb)}`, `VNDB ${vndb}`);
  if (tmdb && isFilm) links.set(`https://www.themoviedb.org/${mediaType}/${encodeURIComponent(tmdb)}`, `TMDB #${tmdb}`);
  for (const provider of DETAIL_SOURCE_PROVIDERS) {
    const id = ids[provider];
    if (id) links.set(supplementalSourceUrl(provider, id, mediaType), `${DETAIL_SOURCE_LABELS[provider]} ${id}`);
  }
  if (draft.pixivPid) links.set(`https://www.pixiv.net/artworks/${encodeURIComponent(draft.pixivPid)}`, `Pixiv #${draft.pixivPid}`);
  for (const input of [draft.sourceUrl, draft.twitterSource, draft.metadata?.videoSource]) {
    const url = webLink(input);
    if (url && !links.has(url.href)) links.set(url.href, url.hostname);
  }
  if (!links.size) return draft.source === "local" ? "本地录入" : "手动录入";
  return <div className="reader-sources">
    {[...links].map(([url, label]) => <a href={url} key={url} target="_blank" rel="noreferrer">{label} ↗</a>)}
  </div>;
}

function progressText({ draft, isVisual, galleryImages, isMusic, isVideo, mediaType, setting }: Summary) {
  if (isVisual) return `共 ${galleryImages.length} 张图片`;
  if (isVideo || isMusic) return draft.duration || draft.metadata?.duration || "无进度记录";
  if (mediaType === "movie") return statusLabels[draft.status];
  if (mediaType === "game") return `${draft.progress}%`;
  return `${draft.progress} / ${draft.total || "?"} ${setting.unit}`;
}

export function DetailReader({ data }: { data: Summary }) {
  const { draft, mediaType, bangumi, summaryPending, summaryValue, isVisual, isMusic } = data;
  const meta = draft.metadata;
  const tags = mediaTags(draft);
  const series = [...new Set([draft.collection, draft.musicAlbum].filter(Boolean))].join(" · ");
  const credits = [
    [bangumi?.date || meta?.year, meta?.region, meta?.runtime && `${meta.runtime} 分钟`,
      draft.platform || meta?.platform || bangumi?.platform, meta?.platforms?.join("、")].filter(Boolean).join(" · "),
    meta?.director && `导演　${meta.director}`,
    meta?.actors?.length ? `主演　${meta.actors.join("、")}` : "",
    meta?.developers?.length ? `开发　${meta.developers.join("、")}` : "",
    draft.musicArtist && `演唱　${draft.musicArtist}`,
    draft.lyricist && `作词　${draft.lyricist}`,
    draft.composer && `作曲　${draft.composer}`,
    (draft.creator || meta?.creator) && `创作者　${draft.creator || meta?.creator}`,
    meta?.genres?.join(" · ") || bangumi?.tags?.slice(0, 6).join(" · "),
  ].filter(Boolean);

  return (
    <div className="detail-reader" data-media-type={mediaType}>
      <DetailHero data={data} reading />
      <dl className="reader-facts">
        <dt>来源</dt><dd><Sources data={data} /></dd>
        <dt>{isMusic ? "系列 / 专辑" : "系列"}</dt>
        <dd>{series || <span className="reader-empty">未加入合集</span>}</dd>
        <dt>标签</dt>
        <dd className="reader-tags">
          {!tags.length && <span className="reader-empty">暂无标签</span>}
          {tags.slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}
          {tags.length > 3 && (
            <details>
              <summary>另有 {tags.length - 3} 个</summary>
              <div className="reader-tags">{tags.slice(3).map(tag => <span key={tag}>{tag}</span>)}</div>
            </details>
          )}
        </dd>
        <dt>进度</dt><dd>{progressText(data)}{draft.next && ` · ${draft.next}`}</dd>
        <dt>存储</dt><dd><StorageSummary links={draft.storageLinks} /></dd>
      </dl>
      <section>
        <h4>私人备注</h4>
        <p>{draft.note || <span className="reader-empty">暂无备注</span>}</p>
      </section>
      {(!isVisual || summaryValue) && (
        <section>
          <h4>作品简介</h4>
          <p aria-busy={summaryPending}>{summaryPending ? "正在读取详细资料…" :
            summaryValue || <span className="reader-empty">暂无简介</span>}</p>
        </section>
      )}
      {!!credits.length && <section><h4>作品信息</h4><p>{credits.join("\n")}</p></section>}
    </div>
  );
}
