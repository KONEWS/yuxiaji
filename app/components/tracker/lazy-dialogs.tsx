"use client";

import { lazy } from "react";

export const DeviceModal = lazy(() =>
  import("./device-modals").then((module) => ({ default: module.DeviceModal })),
);
export const DeviceSubCategoryModal = lazy(() =>
  import("./device-modals").then((module) => ({ default: module.DeviceSubCategoryModal })),
);
export const ReceiptModal = lazy(() =>
  import("./device-modals").then((module) => ({ default: module.ReceiptModal })),
);
export const AddModal = lazy(() => import("./dialogs/add-modal").then((module) => ({ default: module.AddModal })));
export const CalendarModal = lazy(() =>
  import("./dialogs/calendar-modal").then((module) => ({ default: module.CalendarModal })),
);
export const CollectionManagerModal = lazy(() =>
  import("./dialogs/collection-dialogs").then((module) => ({ default: module.CollectionManagerModal })),
);
export const CollectionModal = lazy(() =>
  import("./dialogs/collection-dialogs").then((module) => ({ default: module.CollectionModal })),
);
export const CompletionModal = lazy(() =>
  import("./dialogs/completion-modal").then((module) => ({ default: module.CompletionModal })),
);
export const DetailDrawer = lazy(() =>
  import("./dialogs/detail-drawer").then((module) => ({ default: module.DetailDrawer })),
);
export const SubtypeModal = lazy(() =>
  import("./dialogs/collection-dialogs").then((module) => ({ default: module.SubtypeModal })),
);
export const ConnectivityModal = lazy(() =>
  import("./integration-modals").then((module) => ({ default: module.ConnectivityModal })),
);
export const SyncMenu = lazy(() =>
  import("./integration-modals").then((module) => ({ default: module.SyncMenu })),
);
export const SyncModal = lazy(() =>
  import("./integration-modals").then((module) => ({ default: module.SyncModal })),
);
export const TagManagerModal = lazy(() =>
  import("./dialogs/tag-manager").then((module) => ({ default: module.TagManagerModal })),
);
