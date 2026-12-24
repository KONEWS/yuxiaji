"use client";

import { ActionButton } from "../ui";
import { Rating } from "../common";
import { GalleryImagesField } from "./media-fields";
import { StorageLinksField } from "./storage-links";
import { useDetailEditor, type DetailDrawerProps } from "./use-detail-editor";
import { DetailSummary } from "./detail-summary";
import { DetailIdentityFields } from "./detail-identity";
import { DetailTypeFields } from "./detail-type-fields";
import { DetailNotes } from "./detail-notes";
import { SourceBindings } from "./source-bindings";

export function DetailDrawer(props: DetailDrawerProps) {
  const {
    onStorageChange,
    galleryCheck,
    retryCheck,
    embedded,
    remove,
    uploadImage,
    imageUploading,
    verifyBeforeWrite,
    draft,
    setDraft,
    saving,
    saveError,
    setImageActivity,
    setStorageActivity,
    busy,
    unfinished,
    blockWrite,
    dialogRef,
    requestClose,
    mediaType,
    isVisual,
    galleryImages,
    setGalleryImages,
    submit,
    summary,
    identity,
    metadata,
    notes,
    sources,
  } = useDetailEditor(props);
  const imageField = isVisual && (
    <GalleryImagesField
      images={galleryImages}
      inputId="detail-gallery-images-input"
      uploading={imageUploading}
      uploadImage={uploadImage}
      onChange={setGalleryImages}
      onActivity={embedded ? setImageActivity : undefined}
    />
  );
  // Storage changes do not advance the work revision. Initialize the links
  // from the verified response before unlocking this field, keeping the work draft mounted.
  const storageField = (
    <StorageLinksField
      key={verifyBeforeWrite ? "locked" : "active"}
      mediaId={draft.id}
      initialLinks={galleryCheck?.status === "ready" ? galleryCheck.latest.storageLinks : draft.storageLinks}
      onActivity={setStorageActivity}
      onChange={(storageLinks) => {
        setDraft((current) => ({ ...current, storageLinks }));
        onStorageChange(draft.id, storageLinks);
      }}
    />
  );
  const saveButton = (
    <ActionButton
      variant="primary"
      onClick={() => {
        void submit();
      }}
      disabled={blockWrite}
      title={galleryCheck?.status === "checking" ? "核对版本后即可保存" : undefined}
    >
      {imageUploading ? "上传中…" : saving ? "保存中…" : saveError ? "重试保存" : embedded ? "保存" : "保存修改"}
    </ActionButton>
  );
  const errorNotice = saveError && (
    <p className="detail-save-error" role="alert">
      {saveError}
    </p>
  );
  return (
    <div
      className={embedded ? "photo-edit-layer" : "overlay detail-overlay"}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <aside
        ref={dialogRef}
        tabIndex={-1}
        className={embedded ? "photo-edit-dialog" : "detail-drawer"}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : true}
        aria-labelledby="detail-title"
        aria-busy={busy}
      >
        {embedded ? (
          <header className="photo-heading">
            <h2 id="detail-title">编辑作品</h2>
            <button type="button" className="photo-cancel" onClick={requestClose} disabled={busy}>
              取消
            </button>
            {saveButton}
          </header>
        ) : (
          <header>
            <h2 id="detail-title">{isVisual ? "编辑画廊作品" : "收藏详情"}</h2>
            <button onClick={requestClose} disabled={saving || imageUploading} aria-label="关闭详情">
              ×
            </button>
          </header>
        )}
        {embedded && errorNotice}
        {unfinished && (
          <p className="photo-edit-hint" role="status">
            {unfinished}
          </p>
        )}
        {galleryCheck && "message" in galleryCheck && (
          <p className="detail-save-error" role="alert">
            {galleryCheck.message}
            {galleryCheck.status === "error" && (
              <button type="button" onClick={retryCheck}>
                重新核对
              </button>
            )}
          </p>
        )}
        <fieldset
          className={embedded ? "photo-edit-content editor-fields" : "detail-content editor-fields"}
          data-media-type={mediaType}
          disabled={saving}
        >
          <DetailSummary {...summary} />
          <section className="detail-form">
            <DetailIdentityFields {...identity} />
            <DetailTypeFields {...metadata} />
            <DetailNotes {...notes} imageField={imageField} />
          </section>
          <SourceBindings {...sources} />
          {embedded && !isVisual && (
            <Rating score={draft.score} onRate={(score) => setDraft({ ...draft, score })} />
          )}
          {embedded && isVisual && (
            <details className="photo-manage">
              <summary>管理图片 · {galleryImages.length} 张</summary>
              <fieldset className="photo-write-controls" disabled={verifyBeforeWrite || busy}>
                {imageField}
              </fieldset>
            </details>
          )}
          {embedded ? (
            <fieldset className="photo-write-controls" disabled={verifyBeforeWrite || busy}>
              {storageField}
            </fieldset>
          ) : (
            storageField
          )}
          <footer>
            <ActionButton
              variant="danger"
              onClick={() => {
                if (window.confirm(`确定移除《${draft.title}》吗？`)) remove(draft.id);
              }}
              disabled={blockWrite}
            >
              移除条目
            </ActionButton>
            {!embedded && (
              <>
                {errorNotice}
                {saveButton}
              </>
            )}
          </footer>
        </fieldset>
      </aside>
    </div>
  );
}
