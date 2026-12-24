"use client";

import { customBackgroundUrl } from "./lib/client/preferences";
import { AddModal, DeviceModal } from "./components/tracker/lazy-dialogs";
import { DeviceLibrary } from "./components/tracker/device-library";
import { CoverImage } from "./components/tracker/common";
import { MediaLibrary } from "./components/tracker/media-library";
import { TrackerHeader, MobileNavigation } from "./components/tracker/home/tracker-header";
import { LibraryNotices, LibrarySummary } from "./components/tracker/home/library-status";
import { TrackerDialogs } from "./components/tracker/home/tracker-dialogs";
import { useDetailNavigation } from "./components/tracker/home/use-detail-navigation";
import { useDeviceEditor } from "./components/tracker/home/use-device-editor";
import { useDialogState } from "./components/tracker/home/use-dialog-state";
import { useLibraryData } from "./components/tracker/home/use-library-data";
import { useLibraryFilters } from "./components/tracker/home/use-library-filters";
import { useMediaActions } from "./components/tracker/home/use-media-actions";
import { useMediaOrganization } from "./components/tracker/home/use-media-organization";
import { useMediaWrites } from "./components/tracker/home/use-media-writes";
import { useSyncDialog } from "./components/tracker/home/use-sync-dialog";
import { useToast } from "./components/tracker/home/use-toast";

export const dynamic = "force-dynamic";

export default function Home() {
  const { toast, setToast } = useToast();
  const dialogs = useDialogState();
  const library = useLibraryData(setToast);
  const filters = useLibraryFilters(library);
  const { navigation, numberSearch, searchingLibrary } = filters;
  const media = useMediaWrites(library, dialogs, setToast);
  const details = useDetailNavigation(navigation, dialogs, media, setToast);
  const actions = useMediaActions(library, dialogs, media, navigation, setToast);
  const organization = useMediaOrganization(library, dialogs, media, filters, setToast);
  const editor = useDeviceEditor(library, dialogs, filters, setToast);
  const sync = useSyncDialog(library, dialogs, media, setToast);

  const { modal, closingModal, setModal } = dialogs;
  const { preferences, anime, devices, stateLoaded, mediaLoadError, devicesLoaded, deviceLoadError } = library;
  const {
    backgroundVersion,
    avatarUrl,
    appearance: { font, softness, primaryColor, accentColor, backgroundTransform },
  } = preferences;
  const {
    activeView,
    locationReady,
    activeStatus,
    setActiveStatus,
    setActiveMedia,
    includeStandaloneMedia,
    setIncludeStandaloneMedia,
    activeCollection,
    setActiveCollection,
    setSortMode,
    listQuery,
    setListQuery,
  } = navigation;
  const openAdd = () => {
    if (activeView === "devices") {
      DeviceModal.preload();
      editor.controls.openEditor(null);
    } else {
      AddModal.preload();
      setModal("add");
    }
  };
  return (
    <main
      className={`app-shell font-${font} theme-yuehua ${closingModal ? "secondary-closing" : ""}`}
      style={
        { "--softness": softness / 100, "--primary": primaryColor, "--accent": accentColor } as React.CSSProperties
      }
    >
      {backgroundVersion > 0 && (
        <div
          className="custom-background"
          aria-hidden="true"
          data-mirror-x={backgroundTransform.mirrorX}
          data-mirror-y={backgroundTransform.mirrorY}
        >
          <CoverImage
            key={backgroundVersion}
            src={customBackgroundUrl(backgroundVersion)}
            alt=""
            placeholder=""
            className="background-picture"
            framing={backgroundTransform}
            eager
          />
        </div>
      )}
      <TrackerHeader
        navigation={navigation}
        dialogs={dialogs}
        sync={sync}
        avatarUrl={avatarUrl}
        openAdd={openAdd}
      />
      <div className="page-wrap">
        <LibraryNotices library={library} filters={filters} media={media} modal={modal} />
        <LibrarySummary filters={filters} />
        {activeView === "acg" ? (
          <MediaLibrary
            {...filters.media}
            {...preferences.mediaDisplay}
            ready={locationReady && stateLoaded && !mediaLoadError}
            numberSearch={numberSearch}
            searching={searchingLibrary}
            searchQuery={listQuery}
            clearSearch={() => setListQuery("")}
            batch={media.batch}
            galleryEditor={media.galleryEditor}
            onBatchDelete={media.deleteSelectedAnime}
            anime={anime}
            collections={preferences.collections}
            activeStatus={activeStatus}
            setActiveStatus={setActiveStatus}
            setActiveMedia={setActiveMedia}
            includeStandaloneMedia={includeStandaloneMedia}
            setIncludeStandaloneMedia={setIncludeStandaloneMedia}
            activeCollection={activeCollection}
            setActiveCollection={setActiveCollection}
            selectCollection={setActiveCollection}
            setSortMode={setSortMode}
            openCollectionManager={() => setModal("collection_manager")}
            openAdd={openAdd}
            openCollection={() => setModal("collection")}
            openSubtypeManager={organization.openSubtypeManager}
            onAdjust={actions.onAdjust}
            onRate={actions.onRate}
            onDetails={details.openDetails}
            openCalendar={actions.openCalendar}
            toggleCalendarTracking={actions.toggleCalendarTracking}
            airingSchedules={library.airingSchedules}
            airingBySubjectId={library.airingBySubjectId}
          />
        ) : (
          <DeviceLibrary
            {...filters.devices}
            {...preferences.deviceDisplay}
            {...editor.controls}
            numberSearch={numberSearch}
            ready={locationReady && devicesLoaded && !deviceLoadError}
            searching={searchingLibrary}
            deviceCount={devices.length}
          />
        )}
      </div>
      <MobileNavigation
        navigation={navigation}
        dialogs={dialogs}
        openAdd={openAdd}
        openCalendar={actions.openCalendar}
      />
      <TrackerDialogs
        library={library}
        dialogs={dialogs}
        media={media}
        actions={actions}
        organization={organization}
        editor={editor}
        sync={sync}
        details={details}
        setToast={setToast}
      />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
