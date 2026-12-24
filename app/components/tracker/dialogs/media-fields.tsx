"use client";

import { ActionButton } from "../ui";
import { useEffect, useState, type ComponentProps } from "react";
import {
  MAX_GALLERY_IMAGES,
  mediaImageUrl,
  normalizeMediaImages,
  type MediaImage,
} from "../../../lib/tracker-types";
import { GalleryImage } from "../gallery-image";
import { CoverPositionEditor } from "../common";
import type { CoverFraming } from "../../../lib/cover-framing";

export type CoverPositionChange = ComponentProps<typeof CoverPositionEditor>["onChange"];

export function CoverField({
  value,
  previewValue,
  label,
  placeholder,
  previewAlt,
  inputId,
  uploading,
  framing,
  onChange,
  onUpload,
  onPositionChange,
}: {
  value: string;
  previewValue?: string;
  label: string;
  placeholder: string;
  previewAlt: string;
  inputId: string;
  uploading: boolean;
  framing?: CoverFraming;
  onChange: (value: string) => void;
  onUpload: (file?: File) => void | Promise<void>;
  onPositionChange: CoverPositionChange;
}) {
  const urlInputId = `${inputId}-url`;
  const preview = previewValue || value;
  return (
    <div className="wide detail-image-field">
      <label htmlFor={urlInputId}>{label}</label>
      <input
        id={urlInputId}
        type="url"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      <div className="detail-image-upload">
        <span className="file-picker">
          <input
            id={inputId}
            className="file-picker-input"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.currentTarget.value = "";
              void onUpload(file);
            }}
            disabled={uploading}
          />
          <ActionButton
            type="button"
            className="file-picker-button"
            onClick={() => document.getElementById(inputId)?.click()}
            disabled={uploading}
          >
            {uploading ? "上传中…" : "上传封面"}
          </ActionButton>
          <small>{preview ? "已选择图片" : "未选择文件"}</small>
        </span>
      </div>
      {preview && (
        <CoverPositionEditor
          src={preview}
          x={framing?.coverPositionX}
          y={framing?.coverPositionY}
          zoom={framing?.coverZoom}
          offsetX={framing?.coverOffsetX}
          offsetY={framing?.coverOffsetY}
          alt={previewAlt}
          onChange={onPositionChange}
        />
      )}
    </div>
  );
}

export type FieldActivity = "idle" | "draft" | "busy";

export type ImageUploader = (file?: File, purpose?: "gallery") => Promise<string | null>;

export function GalleryImagesField({
  images,
  inputId,
  uploading,
  onChange,
  uploadImage,
  onActivity,
}: {
  images: MediaImage[];
  inputId: string;
  uploading: boolean;
  onChange: (images: MediaImage[]) => void;
  uploadImage: ImageUploader;
  onActivity?: (activity: FieldActivity) => void;
}) {
  const [urlDraft, setUrlDraft] = useState("");
  const [capacityError, setCapacityError] = useState("");
  const [batchUploading, setBatchUploading] = useState(false);
  const hasAddress = !!urlDraft.trim();
  useEffect(() => {
    onActivity?.(batchUploading ? "busy" : hasAddress ? "draft" : "idle");
    return () => onActivity?.("idle");
  }, [batchUploading, hasAddress, onActivity]);
  const normalized = normalizeMediaImages(images);
  const busy = uploading || batchUploading;
  const pickerDisabled =
    busy || normalized.length >= MAX_GALLERY_IMAGES || (onActivity !== undefined && hasAddress);
  const commit = (next: MediaImage[]) => {
    setCapacityError("");
    const ordered = normalizeMediaImages(next.map((image, index) => ({ ...image, sortOrder: index })));
    onChange(ordered);
  };
  const appendUrls = (urls: string[]) => {
    const next = [
      ...normalized,
      ...urls
        .filter(Boolean)
        .map((url, index) => ({
          url,
          thumbnail: url,
          sortOrder: normalized.length + index,
          isCover: normalized.length === 0 && index === 0,
        })),
    ];
    commit(next);
  };
  const addUrl = () => {
    const url = urlDraft.trim();
    if (!url) return;
    appendUrls([url]);
    setUrlDraft("");
  };
  const uploadFiles = async (files: File[]) => {
    if (files.length + normalized.length > MAX_GALLERY_IMAGES) {
      setCapacityError(
        `最多保存 ${MAX_GALLERY_IMAGES} 张图片，还可添加 ${MAX_GALLERY_IMAGES - normalized.length} 张。本次未上传。`,
      );
      return;
    }
    setCapacityError("");
    setBatchUploading(true);
    const urls: string[] = [];
    try {
      for (const file of files) {
        const url = await uploadImage(file, "gallery");
        if (url) urls.push(url);
      }
      if (urls.length) appendUrls(urls);
    } finally {
      setBatchUploading(false);
    }
  };
  const setCover = (target: number) =>
    commit(normalized.map((image, index) => ({ ...image, isCover: index === target })));
  const remove = (target: number) => commit(normalized.filter((_, index) => index !== target));
  const move = (from: number, offset: number) => {
    const to = from + offset;
    if (to < 0 || to >= normalized.length) return;
    const next = normalized.map((image) => ({ ...image }));
    [next[from], next[to]] = [next[to], next[from]];
    commit(next);
  };
  return (
    <section className="wide gallery-images-field" aria-labelledby={`${inputId}-label`}>
      <div className="gallery-images-heading">
        <div>
          <b id={`${inputId}-label`}>画廊图片</b>
          <small>仅保存压缩缩略图，最多 {MAX_GALLERY_IMAGES} 张</small>
        </div>
        <span>{normalized.length} 张</span>
      </div>
      <span className="file-picker gallery-file-picker">
        <input
          id={inputId}
          className="file-picker-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.currentTarget.value = "";
            void uploadFiles(files);
          }}
          disabled={pickerDisabled}
        />
        <ActionButton
          type="button"
          className="file-picker-button"
          onClick={() => document.getElementById(inputId)?.click()}
          disabled={pickerDisabled}
        >
          {busy ? "上传中…" : "选择多张图片"}
        </ActionButton>
        <small>
          {normalized.length >= MAX_GALLERY_IMAGES
            ? "已达到图片数量上限"
            : normalized.length
              ? `已加入 ${normalized.length} 张，可继续添加`
              : "可一次选择多张 JPG、PNG 或 WebP"}
        </small>
      </span>
      {normalized.length > 0 ? (
        <div className="gallery-image-editor">
          {normalized.map((image, index) => {
            const src = mediaImageUrl(image);
            return (
              <article className={image.isCover ? "cover" : ""} key={`${image.id || "new"}:${src}`}>
                <div className="gallery-image-preview">
                  <GalleryImage
                    src={src}
                    alt={`画廊图片 ${index + 1}`}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                  />
                  {image.isCover && <span>封面</span>}
                </div>
                <div className="gallery-image-controls">
                  <button
                    type="button"
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                    aria-label={`将第 ${index + 1} 张前移`}
                    title="前移"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 1)}
                    disabled={index === normalized.length - 1}
                    aria-label={`将第 ${index + 1} 张后移`}
                    title="后移"
                  >
                    →
                  </button>
                  <button
                    type="button"
                    className="set-cover"
                    onClick={() => setCover(index)}
                    disabled={Boolean(image.isCover)}
                  >
                    {image.isCover ? "主图" : "设为主图"}
                  </button>
                  <button
                    type="button"
                    className="remove"
                    onClick={() => remove(index)}
                    aria-label={`移除第 ${index + 1} 张图片`}
                  >
                    删除
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="gallery-images-empty">还没有图片。上传多张图片后，第一张会作为条目封面。</p>
      )}
      {capacityError && <small role="alert">{capacityError}</small>}
      <div className="gallery-image-add-row">
        <input
          type="url"
          value={urlDraft}
          onChange={(event) => setUrlDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addUrl();
            }
          }}
          placeholder="粘贴一张图片地址"
          aria-label="画廊图片地址"
          disabled={busy || normalized.length >= MAX_GALLERY_IMAGES}
        />
        <button
          type="button"
          onClick={addUrl}
          disabled={busy || !urlDraft.trim() || normalized.length >= MAX_GALLERY_IMAGES}
        >
          添加地址
        </button>
      </div>
    </section>
  );
}
