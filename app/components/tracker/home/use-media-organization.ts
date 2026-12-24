import { useState } from "react";
import {
  normalizeVideoSubtypeLabels,
  normalizeVisualSubtypeLabels,
  type SubtypeLabels,
  type SubtypeMedia,
} from "../../../lib/constants";
import type { Anime } from "../../../lib/tracker-types";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { LibraryFilters } from "./use-library-filters";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";

export type MediaOrganization = ReturnType<typeof useMediaOrganization>;

export function useMediaOrganization(
  library: LibraryData,
  dialogs: DialogState,
  { saveInBackground }: MediaWrites,
  filters: LibraryFilters,
  setToast: Notify,
) {
  const { anime, setAnime, preferences } = library;
  const { collections, setCollections, setVisualSubtypeLabels, setVideoSubtypeLabels } = preferences;
  const { modal, setModal, closeSecondary } = dialogs;
  const {
    media: { setVisualSubtype, setVideoSubtype },
    navigation: { activeCollection, setActiveCollection },
  } = filters;
  const [returnToAdd, setReturnToAdd] = useState(false);
  const [collectionName, setCollectionName] = useState("");

  const subtypeMedia: SubtypeMedia | null = modal === "visual_subtypes" ? "visual" : modal === "video_subtypes" ? "video" : null;
  const openSubtypeManager = (media: SubtypeMedia) => {
    setReturnToAdd(modal === "add");
    setModal(media === "visual" ? "visual_subtypes" : "video_subtypes");
  };
  const closeSubtypeManager = () =>
    closeSecondary(() => {
      if (returnToAdd) setModal("add");
    });
  const saveSubtypes = (media: SubtypeMedia, labels: SubtypeLabels, updatedAt: number) => {
    const isGallery = media === "visual";
    const field = isGallery ? "visualSubtype" : "videoSubtype";
    const next = isGallery ? normalizeVisualSubtypeLabels(labels) : normalizeVideoSubtypeLabels(labels);
    const setLabels = isGallery ? setVisualSubtypeLabels : setVideoSubtypeLabels;
    const setFilter = isGallery ? setVisualSubtype : setVideoSubtype;
    setLabels(next);
    setFilter((current) => (Object.hasOwn(next, current) ? current : "all"));

    const reclassify = (item: Anime) => {
      const subtype = item[field];
      return item.mediaType === media && subtype && !Object.hasOwn(next, subtype)
        ? { ...item, [field]: "other", updatedAt }
        : item;
    };
    setAnime((items) => items.map(reclassify));
    for (const item of anime) {
      const updated = reclassify(item);
      if (updated !== item) saveInBackground(updated);
    }
    closeSubtypeManager();
    setToast(isGallery ? "画廊子类型已保存" : "视频子分类已保存");
  };

  const createCollection = () => {
    const name = collectionName.trim();
    if (!name) {
      setToast("请输入合集名称");
      return;
    }
    if (collections.includes(name)) {
      setToast("这个合集已经存在");
      return;
    }
    setCollections((items) => [...items, name]);
    setActiveCollection(name);
    setCollectionName("");
    closeSecondary();
    setToast(`已创建合集「${name}」`);
  };
  const saveCollections = (next: string[]) => {
    const removed = new Set(collections.filter((name) => !next.includes(name)));
    setCollections(next);
    if (removed.size) {
      const affected = anime.filter((item) => item.collection && removed.has(item.collection));
      setAnime((items) =>
        items.map((item) =>
          item.collection && removed.has(item.collection)
            ? { ...item, collection: "", updatedAt: Date.now() }
            : item,
        ),
      );
      affected.forEach((item) => {
        saveInBackground({ ...item, collection: "", updatedAt: Date.now() });
      });
    }
    if (activeCollection !== "all" && !next.includes(activeCollection)) setActiveCollection("all");
    closeSecondary();
    setToast("合集顺序已保存");
  };

  return {
    collectionName,
    setCollectionName,
    createCollection,
    saveCollections,
    subtypeMedia,
    openSubtypeManager,
    closeSubtypeManager,
    saveSubtypeLabels: (labels: SubtypeLabels) => {
      if (subtypeMedia) saveSubtypes(subtypeMedia, labels, Date.now());
    },
  };
}
