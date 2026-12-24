import { useDialogBehavior } from "../use-dialog-behavior";
import { useRef, useState } from "react";
import { mediaSettings } from "../../../lib/tracker-data";
import { normalizeMediaMetadata, type SubtypeLabels, type SubtypeMedia } from "../../../lib/constants";
import type { AddForm, SearchResult } from "../../../lib/tracker-types";
import { defaultCoverFraming } from "../../../lib/cover-framing";
import type { CoverPositionChange, ImageUploader } from "./media-fields";

export type AddModalProps = {
  query: string;
  setQuery: (value: string) => void;
  searching: boolean;
  searchError?: string;
  searchAttempted?: boolean;
  results: SearchResult[];
  choose: (result: SearchResult) => void | Promise<void>;
  form: AddForm;
  setForm: React.Dispatch<React.SetStateAction<AddForm>>;
  collections: string[];
  search: () => void;
  close: () => void;
  submit: () => Promise<void>;
  uploadImage: ImageUploader;
  thumbnailUploading: boolean;
  visualSubtypeLabels: SubtypeLabels;
  openSubtypeManager: (media: SubtypeMedia) => void;
  videoSubtypeLabels: SubtypeLabels;
};

export function useAddForm({
  query,
  setQuery,
  search,
  searching,
  searchError = "",
  searchAttempted = false,
  results,
  choose,
  form,
  setForm,
  collections,
  close,
  submit,
  uploadImage,
  thumbnailUploading,
  visualSubtypeLabels,
  videoSubtypeLabels,
  openSubtypeManager,
}: AddModalProps) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const saveInFlight = useRef(false);
  const [initialForm] = useState(() => JSON.stringify(form));
  const dirty =
    initialForm !== JSON.stringify(form) ||
    Boolean(form.title.trim() || form.note.trim() || form.image || form.thumbnail || form.images?.length);
  const { dialogRef, requestClose } = useDialogBehavior<HTMLFieldSetElement>({
    close,
    dirty,
    busy: saving || thumbnailUploading,
  });
  const submitForm = async () => {
    if (saveInFlight.current || thumbnailUploading) return;
    saveInFlight.current = true;
    setSaving(true);
    setSaveError("");
    try {
      await submit();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存失败，草稿已保留，请重试");
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };
  const setCoverPosition: CoverPositionChange = (
    coverPositionX,
    coverPositionY,
    coverZoom,
    coverOffsetX,
    coverOffsetY,
  ) => {
    setForm((current) => ({
      ...current,
      metadata: normalizeMediaMetadata({
        ...current.metadata,
        coverPositionX,
        coverPositionY,
        coverZoom,
        coverOffsetX,
        coverOffsetY,
      }),
    }));
  };
  const setCoverImage = (image: string) =>
    setForm((current) => ({
      ...current,
      image,
      metadata: normalizeMediaMetadata({ ...current.metadata, ...defaultCoverFraming }),
    }));
  const uploadCoverImage = async (file?: File) => {
    if (!file) return;
    const url = await uploadImage(file);
    if (url) setCoverImage(url);
  };
  const setting = mediaSettings[form.mediaType];
  const canSearchRemote = ["anime", "game", "light_novel", "manga", "music", "movie", "tv"].includes(
    form.mediaType,
  );
  const isMusic = form.mediaType === "music";
  const isVisual = form.mediaType === "visual";
  const isVideo = form.mediaType === "video";
  const isFilm = form.mediaType === "movie" || form.mediaType === "tv";
  return {
    form,
    setForm,
    thumbnailUploading,
    saving,
    saveError,
    dialogRef,
    requestClose,
    submitForm,
    isVideo,
    lookup: {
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
    },
    identity: { form, setForm, collections, setting, isMusic, isVisual, isVideo },
    metadata: { form, setForm, isMusic, isFilm },
    artwork: {
      form,
      setForm,
      uploadImage,
      thumbnailUploading,
      visualSubtypeLabels,
      videoSubtypeLabels,
      openSubtypeManager,
      setCoverPosition,
      setCoverImage,
      uploadCoverImage,
      isVisual,
      isVideo,
    },
  };
}
