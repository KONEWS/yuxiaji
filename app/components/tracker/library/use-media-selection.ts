import { useCallback, useMemo, useState } from "react";
import type { MediaLibraryProps } from "./library-props";

export function useMediaSelection(props: MediaLibraryProps) {
  const [selecting, setSelectionMode] = useState(false);
  const selectionMode = selecting && !props.numberSearch;
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const selectionScope = selectionMode
    ? JSON.stringify([
        props.searchQuery,
        props.activeMedia,
        props.includeStandaloneMedia,
        props.activeStatus,
        props.activeCollection,
        props.activeTags,
        props.ratingScope,
        props.scoreFloor,
        props.hideDropped,
        props.musicAlbum,
        props.musicArtist,
        props.musicLyricist,
        props.animeSongsOnly,
        props.visualSubtype,
        props.videoSubtype,
      ])
    : "";
  const selectedVisibleIds = useMemo(
    () =>
      selectedIds.size ? props.visibleAnime.filter((item) => selectedIds.has(item.id)).map((item) => item.id) : [],
    [props.visibleAnime, selectedIds],
  );
  const allVisibleSelected =
    props.visibleAnime.length > 0 && selectedVisibleIds.length === props.visibleAnime.length;
  const toggleSelection = useCallback(
    (id: number) =>
      setSelectedIds((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );
  const toggleSelectAll = () =>
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) props.visibleAnime.forEach((item) => next.delete(item.id));
      else props.visibleAnime.forEach((item) => next.add(item.id));
      return next;
    });
  const toggleSelectionMode = () => {
    setSelectionMode((current) => !current);
    setSelectedIds(new Set());
  };

  const deleteSelected = async () => {
    if (!selectedVisibleIds.length) return;
    const deleted = await props.onBatchDelete(selectedVisibleIds);
    if (deleted) {
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  };
  return {
    selectionMode,
    selectedIds,
    selectionScope,
    selectedVisibleIds,
    allVisibleSelected,
    toggleSelection,
    toggleSelectionMode,
    toggleSelectAll,
    deleteSelected,
  };
}
