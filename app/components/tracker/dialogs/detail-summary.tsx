import { mediaMeta, statusLabels } from "../../../lib/tracker-data";
import { GalleryImage } from "../gallery-image";
import { CollectionNumber, CoverImage, Rating } from "../common";
import { DETAIL_SOURCE_LABELS } from "../../../lib/client/detail-record";
import type { useDetailEditor } from "./use-detail-editor";

type Summary = ReturnType<typeof useDetailEditor>["summary"];

export function DetailHero({ data, reading = false }: { data: Summary; reading?: boolean }) {
  const {
    item, visualSubtypeLabels, draft, mediaType, isMusic, isVisual, isVideo, cover,
    galleryImages, visualCover, bangumi,
  } = data;
  const externalScore = bangumi?.score || draft.globalScore;
  return (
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
        {reading && !isVisual && (
          <div className="reader-scores">
            <span>个人评分 <b>{draft.score || "未评分"}</b></span>
            {!!externalScore && !isVideo && <span>站外评分 <b>{externalScore.toFixed(1)}</b></span>}
          </div>
        )}
        {!reading && draft.next && (
          <div className="detail-next">
            <b>{draft.next}</b>
            <small>更新提醒已开启</small>
          </div>
        )}
      </div>
    </section>
  );
}

export function DetailSummary(data: Summary) {
  const {
    embedded, draft, setDraft, bangumi, detailLoading, setting, isMusic, isVisual, isVideo, isFilm, isVndb,
    supplementalProvider, hasExternalMatch, summaryValue, summaryPending,
  } = data;
  return (
    <>
      {!embedded && (
        <>
          <DetailHero data={data} />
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
    </>
  );
}
