import { DETAIL_SOURCE_PROVIDERS, DETAIL_SOURCE_LABELS } from "../../../lib/client/detail-record";
import type { useDetailEditor } from "./use-detail-editor";

export function SourceBindings({
  draft,
  subjectIdTouched,
  sourceIdDrafts,
  sourceLinksOpen,
  setSourceLinksOpen,
  bangumi,
  mediaType,
  setting,
  isVisual,
  isVideo,
  isFilm,
  isVndb,
  supplementalProvider,
  detailSubjectId,
  detailVndbId,
  detailSupplementalId,
  setSubjectId,
  setVndbId,
  setSourceId,
}: ReturnType<typeof useDetailEditor>["sources"]) {
  return (
    <>
      {!isVisual && (
        <div className={`detail-source ${!isVideo && !isFilm ? "detail-source-editable" : ""}`}>
          <span>
            {isFilm
              ? `TMDB${draft.metadata?.tmdbId ? ` #${draft.metadata.tmdbId}` : ""}`
              : isVndb
                ? `VNDB${detailVndbId ? ` ${detailVndbId}` : ""}`
                : supplementalProvider
                  ? `${DETAIL_SOURCE_LABELS[supplementalProvider]}${detailSupplementalId ? ` ${detailSupplementalId}` : ""}`
                  : `${draft.source || setting.sources}`}
          </span>
          {!isVideo &&
            !isFilm &&
            (isVndb ? (
              <label className="detail-source-id">
                <span>VNDB ID</span>
                <input
                  aria-label="VNDB ID"
                  value={detailVndbId}
                  onChange={(event) => setVndbId(event.target.value)}
                  placeholder="例如 v11"
                />
              </label>
            ) : !supplementalProvider ? (
              <label className="detail-source-id">
                <span>Bangumi ID</span>
                <input
                  aria-label="Bangumi ID"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={subjectIdTouched ? (draft.subjectId ?? "") : (draft.subjectId ?? bangumi?.id ?? "")}
                  onChange={(event) => setSubjectId(event.target.value)}
                  placeholder="可选"
                />
              </label>
            ) : null)}
          {isFilm && draft.metadata?.tmdbId ? (
            <a
              href={`https://www.themoviedb.org/${mediaType}/${draft.metadata.tmdbId}`}
              target="_blank"
              rel="noreferrer"
            >
              查看 TMDB ↗
            </a>
          ) : isVndb && detailVndbId ? (
            <a href={`https://vndb.org/${detailVndbId}`} target="_blank" rel="noreferrer">
              查看 VNDB ↗
            </a>
          ) : supplementalProvider && detailSupplementalId ? (
            <a
              href={
                supplementalProvider === "anilist"
                  ? `https://anilist.co/${mediaType === "anime" ? "anime" : "manga"}/${detailSupplementalId}`
                  : supplementalProvider === "mangadex"
                    ? `https://mangadex.org/title/${detailSupplementalId}`
                    : supplementalProvider === "google_books"
                      ? `https://books.google.com/books?id=${encodeURIComponent(detailSupplementalId)}`
                      : supplementalProvider === "open_library"
                        ? `https://openlibrary.org/works/${encodeURIComponent(detailSupplementalId)}`
                        : `https://ndlsearch.ndl.go.jp/books/${encodeURIComponent(detailSupplementalId)}`
              }
              target="_blank"
              rel="noreferrer"
            >
              查看来源 ↗
            </a>
          ) : (
            detailSubjectId && (
              <a href={`https://bgm.tv/subject/${detailSubjectId}`} target="_blank" rel="noreferrer">
                查看 Bangumi ↗
              </a>
            )
          )}
        </div>
      )}
      {!isVisual && !isVideo && (
        <div className={`detail-source-links ${sourceLinksOpen ? "open" : "collapsed"}`}>
          <button
            type="button"
            className="detail-source-links-toggle"
            onClick={() => setSourceLinksOpen((current) => !current)}
            aria-expanded={sourceLinksOpen}
          >
            <span>关联来源 ID（可选）</span>
            <b className={sourceLinksOpen ? "up" : "down"} aria-hidden="true" />
          </button>
          {sourceLinksOpen && (
            <div className="detail-source-links-grid">
              {DETAIL_SOURCE_PROVIDERS.map((provider) => (
                <label key={provider}>
                  <span>{DETAIL_SOURCE_LABELS[provider]}</span>
                  <input
                    value={sourceIdDrafts[provider] || ""}
                    onChange={(event) => setSourceId(provider, event.target.value)}
                    placeholder="未绑定"
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
