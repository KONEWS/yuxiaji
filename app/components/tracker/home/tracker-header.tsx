import { DEFAULT_AVATAR_INITIAL } from "../../../lib/constants";
import { useMediaQuery } from "../use-media-query";
import { SyncMenu } from "../lazy-dialogs";
import { MoonThemeButton } from "../theme";
import { LazyPanel } from "../lazy-panel";
import { ActionButton } from "../ui";
import type { Navigation } from "./use-library-navigation";
import type { DialogState } from "./use-dialog-state";
import type { MediaActions } from "./use-media-actions";
import type { SyncDialog } from "./use-sync-dialog";

type NavigationProps = {
  navigation: Navigation;
  dialogs: DialogState;
  openAdd: () => void;
};

function ViewTabs({
  className,
  navigation: { activeView, setActiveView },
}: Pick<NavigationProps, "navigation"> & { className: string }) {
  return (
    <nav className={className} aria-label="一级导航">
      <button className={activeView === "acg" ? "active" : ""} onClick={() => setActiveView("acg")}>
        ACGNM
      </button>
      <button className={activeView === "devices" ? "active" : ""} onClick={() => setActiveView("devices")}>
        藏品库
      </button>
    </nav>
  );
}

export function TrackerHeader({
  navigation,
  dialogs,
  sync,
  avatarUrl,
  openAdd,
}: NavigationProps & { sync: SyncDialog; avatarUrl: string }) {
  const { activeView, listQuery, setListQuery } = navigation;
  const { modal, setModal, closeSecondary } = dialogs;
  const { syncing, openSyncDialog } = sync;
  // The blurred header contains fixed descendants. On phones the menu must anchor to the viewport.
  const compact = useMediaQuery("(max-width: 680px)");
  const syncMenu = modal === "sync" && (
    <>
      <button className="popover-dismiss" onClick={() => closeSecondary()} aria-label="关闭同步菜单" />
      <LazyPanel close={() => closeSecondary()}>
        <SyncMenu close={() => closeSecondary()} syncing={syncing} open={openSyncDialog} />
      </LazyPanel>
    </>
  );
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <MoonThemeButton />
          <ViewTabs className="desktop-nav" navigation={navigation} />
          <label className="library-search" inert={modal === "settings"}>
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              name="collection-search"
              aria-label={activeView === "devices" ? "搜索藏品或编号" : "搜索收藏或编号"}
              autoComplete="off"
              value={listQuery}
              onChange={(event) => {
                // A password manager can update an unfocused field without a search interaction.
                if (event.currentTarget === document.activeElement) setListQuery(event.currentTarget.value);
              }}
              placeholder={activeView === "devices" ? "搜索藏品或编号" : "搜索收藏或编号"}
              title="输入 #123 查收藏，#D123 查藏品"
            />
          </label>
          <div className="header-actions">
            <button
              className="icon-button health-dot"
              onClick={() => setModal("connectivity")}
              aria-label="连通性检查"
            >
              <i />
            </button>
            <button
              className={`quiet-button sync-trigger ${modal === "sync" ? "open" : ""}`}
              onClick={() => (modal === "sync" ? closeSecondary() : setModal("sync"))}
              aria-expanded={modal === "sync"}
            >
              <span className="button-label">同步</span>
              <i className="sync-chevron" aria-hidden="true" />
            </button>
            <ActionButton variant="primary" className="add-trigger" onClick={openAdd}>
              <span className="plus-icon" aria-hidden="true">
                ＋
              </span>
              <span className="button-label">添加</span>
            </ActionButton>
            <button className="avatar" onClick={() => setModal("settings")} aria-label="打开偏好设置">
              {avatarUrl ? <img src={avatarUrl} alt="自定义头像" /> : DEFAULT_AVATAR_INITIAL}
            </button>
            {!compact && syncMenu}
          </div>
        </div>
      </header>
      {compact && syncMenu}
      <ViewTabs className="mobile-view-tabs" navigation={navigation} />
    </>
  );
}

export function MobileNavigation({
  navigation,
  dialogs: { setModal },
  openAdd,
  openCalendar,
}: NavigationProps & Pick<MediaActions, "openCalendar">) {
  const { activeView, setActiveView, setActiveStatus, setActiveMedia } = navigation;
  return (
    <nav className="mobile-nav">
      <button
        className={activeView === "acg" ? "active" : ""}
        onClick={() => {
          setActiveView("acg");
          setActiveStatus("watching");
          setActiveMedia("all");
        }}
      >
        <i>◇</i>
        <span>首页</span>
      </button>
      <button onClick={() => openCalendar()}>
        <i>◷</i>
        <span>日历</span>
      </button>
      <button className="mobile-nav-add" onClick={openAdd}>
        <i>＋</i>
        <span>添加</span>
      </button>
      <button onClick={() => setModal("sync")}>
        <i>↻</i>
        <span>同步</span>
      </button>
      <button onClick={() => setModal("settings")}>
        <i>○</i>
        <span>我的</span>
      </button>
    </nav>
  );
}
