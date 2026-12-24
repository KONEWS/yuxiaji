import { useEffect, useRef, useState } from "react";
import { fetchSubjectDetail, highResCoverUrl, searchRemoteAnime } from "../../../lib/client/catalog";
import { normalizeMediaMetadata } from "../../../lib/constants";
import { collectionNumber } from "../../../lib/collection-number";
import type { AddForm, SearchResult } from "../../../lib/tracker-types";
import { mediaFromDraft, emptyAddForm } from "../../../lib/client/media-draft";
import type { Notify } from "./use-toast";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

function parseBangumiSubjectId(value: string) {
  const input = value.trim();
  const match =
    input.match(/^(?:bangumi|bgm)\s*[:#]?\s*(\d+)$/i) ||
    input.match(/(?:bgm|bangumi)\.tv\/subject\/(\d+)/i) ||
    input.match(/^(\d+)$/);
  const id = match ? Number(match[1]) : NaN;
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

function parseVndbId(value: string) {
  const input = value.trim();
  const match = input.match(/^(?:vndb\s*[:#]?\s*)?(v\d+)$/i) || input.match(/(?:vndb\.org\/)(v\d+)/i);
  return match ? match[1].toLowerCase() : undefined;
}

function detailToSearchResult(
  detail: SearchResult & {
    summary?: string;
    overview?: string;
    rating?: number;
    score?: number;
    coverImage?: string;
    image?: string;
    originalTitle?: string;
    metadata?: ReturnType<typeof normalizeMediaMetadata>;
  },
) {
  return {
    id: detail.id,
    title: detail.title,
    jp: detail.originalTitle || detail.jp || "",
    originalTitle: detail.originalTitle || detail.jp || "",
    total: detail.total || 0,
    date: detail.date || "",
    year: detail.year,
    source: detail.source || "bangumi",
    externalId: detail.externalId,
    image: detail.coverImage || detail.image || "",
    coverImage: detail.coverImage || detail.image || "",
    overview: detail.overview || detail.summary || "",
    rating: detail.rating || detail.score || 0,
    genres: detail.genres || [],
    metadata: detail.metadata,
  } satisfies SearchResult;
}

export function useAddMedia(dialogs: DialogState, { persistAnime }: MediaWrites, setToast: Notify) {
  const { modal, closingModal, closeSecondary } = dialogs;
  const [query, setQuery] = useState("");
  const [searchVersion, setSearchVersion] = useState(0);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchAttempted, setSearchAttempted] = useState(false);
  const addDraftId = useRef<number | null>(null);
  const selectedDetailRequest = useRef<AbortController | null>(null);
  const [addForm, setAddForm] = useState<AddForm>(emptyAddForm);
  useEffect(() => {
    const bangumiId = !["movie", "tv"].includes(addForm.mediaType) ? parseBangumiSubjectId(query) : undefined;
    const vndbId = addForm.mediaType === "game" ? parseVndbId(query) : undefined;
    if (
      modal !== "add" ||
      (!bangumiId && query.trim().length < 2) ||
      !["anime", "game", "light_novel", "manga", "music", "movie", "tv"].includes(addForm.mediaType)
    )
      return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        setSearching(true);
        setSearchError("");
        setSearchAttempted(false);
        const request =
          vndbId && !bangumiId
            ? fetchSubjectDetail<SearchResult>(undefined, undefined, "game", {
                provider: "vndb",
                externalId: vndbId,
                signal: controller.signal,
              }).then((detail) => [detailToSearchResult(detail)])
            : bangumiId
              ? fetchSubjectDetail<SearchResult>(bangumiId, undefined, addForm.mediaType, {
                  signal: controller.signal,
                }).then((detail) => [detailToSearchResult(detail)])
              : searchRemoteAnime<SearchResult>(query.trim(), addForm.mediaType, controller.signal);
        void request
          .then((results) => {
            if (active) setSearchResults(results);
          })
          .catch((error) => {
            if (active) {
              setSearchResults([]);
              setSearchError(error instanceof Error ? error.message : "搜索服务暂不可用，请重试或手动填写。");
            }
          })
          .finally(() => {
            if (active) {
              setSearching(false);
              setSearchAttempted(true);
            }
          });
      },
      bangumiId || vndbId ? 0 : 320,
    );
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, searchVersion, addForm.mediaType, modal]);

  useEffect(
    () => () => {
      selectedDetailRequest.current?.abort();
      selectedDetailRequest.current = null;
    },
    [modal, addForm.mediaType],
  );
  const chooseSearch = async (result: SearchResult) => {
    selectedDetailRequest.current?.abort();
    const controller = new AbortController();
    selectedDetailRequest.current = controller;
    const mediaType = addForm.mediaType;
    const isTmdb = result.source === "tmdb" && (mediaType === "movie" || mediaType === "tv");
    const isVndb = result.source === "vndb" && mediaType === "game";
    const isBangumi = result.source === "bangumi";
    const provider = result.source as
      | "bangumi"
      | "vndb"
      | "tmdb"
      | "anilist"
      | "mangadex"
      | "google_books"
      | "open_library"
      | "ndl";
    const selectedId = result.tmdbId || result.id;
    const externalId =
      result.externalId ||
      result.metadata?.sources?.[result.source] ||
      (isBangumi ? String(result.id) : isTmdb ? undefined : String(result.id));
    setAddForm((form) => ({
      ...form,
      title: result.title,
      jp: result.originalTitle || result.jp,
      total: result.total || (form.mediaType === "game" ? 100 : form.mediaType === "movie" ? 1 : 12),
      image:
        result.coverImage ||
        result.image ||
        (form.mediaType === "anime" ? highResCoverUrl(result.jp || result.title) : ""),
      note: form.note,
      globalScore: result.rating && result.rating > 0 ? result.rating : form.globalScore,
      source: isTmdb ? "manual" : provider,
      subjectId: isBangumi ? result.id : undefined,
      metadata: normalizeMediaMetadata({
        ...form.metadata,
        ...(result.metadata || {}),
        sources: {
          ...(form.metadata.sources || {}),
          ...(result.metadata?.sources || {}),
          ...(externalId ? { [provider]: externalId } : {}),
        },
        overview: result.overview || result.metadata?.overview || form.metadata.overview,
        overviewOverride: false,
        ...(isTmdb
          ? {
              tmdbId: selectedId,
              backdropImage: result.backdropImage,
              originalTitle: result.originalTitle,
              genres: result.genres,
              year: result.year,
              provider: "tmdb",
            }
          : isVndb
            ? {
                vndbId: result.externalId || result.metadata?.vndbId,
                vndbUrl: result.externalId ? `https://vndb.org/${result.externalId}` : result.metadata?.vndbUrl,
                provider: "vndb",
              }
            : {}),
      }),
    }));
    setQuery("");
    setSearchError("");
    setSearchAttempted(false);
    setSearching(false);
    setSearchResults([]);
    if (isBangumi === false && !isTmdb && !isVndb && !externalId) return;
    try {
      const detail = await fetchSubjectDetail<
        SearchResult & { summary?: string; score?: number; metadata?: AddForm["metadata"] }
      >(
        selectedId,
        undefined,
        mediaType,
        isTmdb
          ? { provider: "tmdb", externalId: String(selectedId), signal: controller.signal }
          : isBangumi
            ? { signal: controller.signal }
            : { provider, externalId, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setAddForm((form) =>
        form.mediaType === mediaType
          ? {
              ...form,
              title: detail.title || form.title,
              jp: detail.originalTitle || detail.jp || form.jp,
              total: detail.total || form.total,
              image: detail.coverImage || detail.image || form.image,
              note: form.note,
              globalScore:
                detail.rating && detail.rating > 0
                  ? detail.rating
                  : detail.score && detail.score > 0
                    ? detail.score
                    : form.globalScore,
              metadata: normalizeMediaMetadata({
                ...form.metadata,
                ...(detail.metadata || {}),
                sources: {
                  ...(form.metadata.sources || {}),
                  ...(detail.metadata?.sources || {}),
                  ...(externalId ? { [provider]: externalId } : {}),
                },
                overview: detail.overview || detail.summary || form.metadata.overview,
                overviewOverride: false,
                ...(isVndb
                  ? {
                      vndbId: detail.externalId || result.externalId || result.metadata?.vndbId,
                      vndbUrl: result.externalId
                        ? `https://vndb.org/${result.externalId}`
                        : result.metadata?.vndbUrl,
                      provider: "vndb",
                    }
                  : isTmdb
                    ? {
                        tmdbId: detail.tmdbId || selectedId,
                        backdropImage: detail.backdropImage,
                        originalTitle: detail.originalTitle || detail.jp,
                        genres: detail.genres,
                        provider: "tmdb",
                      }
                    : {}),
              }),
            }
          : form,
      );
    } catch {
      if (!controller.signal.aborted) setToast(`${provider} 详情读取失败，已保留搜索结果`);
    }
  };

  const triggerSearch = () => {
    const isDirectId =
      !["movie", "tv"].includes(addForm.mediaType) &&
      Boolean(parseBangumiSubjectId(query) || (addForm.mediaType === "game" && parseVndbId(query)));
    if (query.trim().length < 2 && !isDirectId) {
      setToast("请输入 Bangumi/VNDB ID 或至少两个字再搜索");
      return;
    }
    setSearchVersion((version) => version + 1);
  };

  const addAnime = async (now: number) => {
    if (closingModal) return;
    if (!addForm.title.trim()) throw new Error("请填写收藏名称");
    addDraftId.current ||= now;
    const newItem = mediaFromDraft(addForm, addDraftId.current, now);
    const { id: savedId } = await persistAnime(newItem);
    addDraftId.current = null;
    closeSecondary();
    setAddForm(emptyAddForm());
    setQuery("");
    const message =
      newItem.mediaType === "music"
        ? "单曲已加入月下集"
        : newItem.mediaType === "visual"
          ? "视觉收藏已加入画廊"
          : newItem.mediaType === "video"
            ? "视频已加入月下集"
            : "已加入月下集";
    setToast(savedId ? `${message} · ${collectionNumber(savedId)}` : message);
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    setSearchError("");
    setSearchAttempted(false);
    setSearchResults([]);
    setSearching(false);
  };

  return {
    query,
    setQuery: changeQuery,
    search: triggerSearch,
    searching,
    searchError,
    searchAttempted,
    results: searchResults,
    choose: chooseSearch,
    form: addForm,
    setForm: setAddForm,
    submit: () => addAnime(Date.now()),
  };
}
