"use client";

import { ActionButton, DialogActions, DialogHeading } from "../ui";
import { useAddForm, type AddModalProps } from "./use-add-form";
import { CatalogLookup } from "./catalog-lookup";
import { NewMediaIdentity } from "./new-media-identity";
import { NewMediaMetadata } from "./new-media-metadata";
import { NewMediaArtwork } from "./new-media-artwork";

export function AddModal(props: AddModalProps) {
  const {
    form,
    setForm,
    thumbnailUploading,
    saving,
    saveError,
    dialogRef,
    requestClose,
    submitForm,
    isVideo,
    lookup,
    identity,
    metadata,
    artwork,
  } = useAddForm(props);
  return (
    <div
      className="overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <fieldset
        ref={dialogRef}
        tabIndex={-1}
        disabled={saving}
        className="modal-card add-modal editor-dialog"
        data-media-type={form.mediaType}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-title"
        aria-busy={saving}
      >
        <DialogHeading
          eyebrow="添加到月下集"
          title="新的收藏"
          id="add-title"
          onClose={requestClose}
          disabled={saving || thumbnailUploading}
          closeLabel="关闭"
        />
        <CatalogLookup {...lookup} />
        <div className="form-divider">
          <span>也可以手动填写</span>
        </div>
        <div className="form-grid">
          <NewMediaIdentity {...identity} />
          <NewMediaMetadata {...metadata} />
          <NewMediaArtwork {...artwork} />
          <label className="wide">
            {isVideo ? "简介" : "备注"}
            <textarea
              value={form.note}
              onChange={(event) => setForm({ ...form, note: event.target.value })}
              placeholder={isVideo ? "视频描述" : "观看理由、角色或片段…"}
            />
          </label>
        </div>
        {saveError && (
          <p className="detail-save-error" role="alert">
            {saveError}
          </p>
        )}
        <DialogActions>
          <ActionButton onClick={requestClose} disabled={saving || thumbnailUploading}>
            取消
          </ActionButton>
          <ActionButton
            variant="primary"
            onClick={() => void submitForm()}
            disabled={saving || thumbnailUploading}
          >
            {thumbnailUploading ? "图片上传中…" : saving ? "保存中…" : saveError ? "重试保存" : "加入月下集"}
          </ActionButton>
        </DialogActions>
      </fieldset>
    </div>
  );
}
