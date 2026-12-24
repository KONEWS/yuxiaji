import {
  DeviceModal,
  DeviceSubCategoryModal,
  ReceiptModal,
  AddModal,
  CalendarModal,
  CollectionManagerModal,
  CollectionModal,
  CompletionModal,
  DetailDrawer,
  SubtypeModal,
  ConnectivityModal,
  SyncModal,
} from "../lazy-dialogs";
import { SettingsModal } from "../settings-modal";
import { LazyPanel, PanelNotice } from "../lazy-panel";
import type { Notify } from "./use-toast";
import type { LibraryData } from "./use-library-data";
import type { DialogState } from "./use-dialog-state";
import type { MediaWrites } from "./use-media-writes";
import type { MediaActions } from "./use-media-actions";
import type { DeviceEditor } from "./use-device-editor";
import type { SyncDialog } from "./use-sync-dialog";
import type { MediaOrganization } from "./use-media-organization";
import type { DetailNavigation } from "./use-detail-navigation";
import { useAddMedia } from "./use-add-media";

type TrackerDialogProps = {
  library: LibraryData;
  dialogs: DialogState;
  media: MediaWrites;
  actions: MediaActions;
  organization: MediaOrganization;
  editor: DeviceEditor;
  sync: SyncDialog;
  details: DetailNavigation;
  setToast: Notify;
};

export function TrackerDialogs({
  library,
  dialogs,
  media,
  actions,
  organization,
  editor,
  sync,
  details,
  setToast,
}: TrackerDialogProps) {
  const { anime, preferences, airingSchedules, refreshAiringSchedules } = library;
  const {
    editor: { collections, visualSubtypeLabels, videoSubtypeLabels },
    deviceCategories,
    deviceSubCategories,
    deviceCategoryLabels,
    settings,
  } = preferences;
  const { modal, deviceForm, setDeviceForm, receiptPreview, completionId, detailId, closeSecondary } = dialogs;
  const {
    collectionName,
    setCollectionName,
    createCollection,
    saveCollections,
    openSubtypeManager,
    subtypeMedia,
    closeSubtypeManager,
    saveSubtypeLabels,
  } = organization;
  const add = useAddMedia(dialogs, media, setToast);
  const close = () => closeSecondary();
  const detailItem = modal === "detail" ? anime.find((item) => item.id === detailId) : undefined;
  return (
    <>
      {modal === "settings" && (
        <SettingsModal
          {...settings}
          initialSecurityOpen={dialogs.securityAutoOpen}
          onSecurityClosed={dialogs.onSecurityClosed}
          close={close}
        />
      )}
      <LazyPanel
        key={modal || sync.target || "idle"}
        close={() => {
          sync.reset();
          close();
        }}
      >
        {modal === "add" && (
          <AddModal
            {...add}
            {...media.imageUpload}
            collections={collections}
            close={close}
            visualSubtypeLabels={visualSubtypeLabels}
            openSubtypeManager={openSubtypeManager}
            videoSubtypeLabels={videoSubtypeLabels}
          />
        )}
        {modal === "collection" && (
          <CollectionModal
            name={collectionName}
            setName={setCollectionName}
            close={close}
            submit={createCollection}
          />
        )}
        {modal === "collection_manager" && (
          <CollectionManagerModal collections={collections} close={close} save={saveCollections} />
        )}
        {sync.target && <SyncModal target={sync.target} {...sync.dialog} />}
        {modal === "connectivity" && <ConnectivityModal close={close} />}
        {modal === "calendar" && (
          <CalendarModal
            initialDay={actions.calendarDay}
            close={close}
            titleMode={settings.titleMode}
            anime={anime}
            airingSchedules={airingSchedules}
            toggle={actions.toggleCalendarTracking}
            refreshSchedules={refreshAiringSchedules}
          />
        )}
        {modal === "complete" && completionId !== null && (
          <CompletionModal
            item={anime.find((item) => item.id === completionId)}
            close={close}
            confirm={actions.confirmCompletion}
          />
        )}
        {details.opening && (
          <PanelNotice
            close={details.closeOpening}
            message={details.opening.error || "正在读取收藏详情…"}
            failed={Boolean(details.opening.error)}
            retry={() => { if (details.opening) details.openDetails(details.opening.id, true); }}
          />
        )}
        {!details.opening && detailItem && (
          <DetailDrawer
            {...media.detailEditor}
            {...preferences.editor}
            viewerGuard={details.detailGuard}
            key={detailItem.id}
            item={detailItem}
            close={() => {
              media.discardDetailEdits(detailItem.id);
              close();
            }}
          />
        )}
        {subtypeMedia && (
          <SubtypeModal
            media={subtypeMedia}
            labels={subtypeMedia === "visual" ? visualSubtypeLabels : videoSubtypeLabels}
            close={closeSubtypeManager}
            save={saveSubtypeLabels}
          />
        )}
        {modal === "device" && deviceForm && (
          <DeviceModal
            form={deviceForm}
            setForm={setDeviceForm}
            device={editor.deviceDraft}
            categories={deviceCategories}
            subCategories={deviceSubCategories}
            close={close}
            submit={editor.submitDevice}
          />
        )}
        {modal === "device_categories" && (
          <DeviceSubCategoryModal
            value={deviceSubCategories}
            categoryLabels={deviceCategoryLabels}
            initialCategory={editor.deviceCategoryManagerTab}
            close={close}
            toast={setToast}
            save={editor.saveCategories}
          />
        )}
        {modal === "receipt" && receiptPreview && <ReceiptModal device={receiptPreview} close={close} />}
      </LazyPanel>
    </>
  );
}
