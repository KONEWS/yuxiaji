"use client";

import { loadPanel } from "./lazy-panel";

export const DeviceModal = loadPanel(async () => ({ default: (await import("./device-modals")).DeviceModal }));
export const DeviceSubCategoryModal = loadPanel(async () => ({ default: (await import("./device-modals")).DeviceSubCategoryModal }));
export const ReceiptModal = loadPanel(async () => ({ default: (await import("./device-modals")).ReceiptModal }));
export const AddModal = loadPanel(async () => ({ default: (await import("./dialogs/add-modal")).AddModal }));
export const CalendarModal = loadPanel(async () => ({ default: (await import("./dialogs/calendar-modal")).CalendarModal }));
export const CollectionManagerModal = loadPanel(async () => ({ default: (await import("./dialogs/collection-dialogs")).CollectionManagerModal }));
export const CollectionModal = loadPanel(async () => ({ default: (await import("./dialogs/collection-dialogs")).CollectionModal }));
export const CompletionModal = loadPanel(async () => ({ default: (await import("./dialogs/completion-modal")).CompletionModal }));
export const DetailDrawer = loadPanel(async () => ({ default: (await import("./dialogs/detail-drawer")).DetailDrawer }));
export const SubtypeModal = loadPanel(async () => ({ default: (await import("./dialogs/collection-dialogs")).SubtypeModal }));
export const ConnectivityModal = loadPanel(async () => ({ default: (await import("./integration-modals")).ConnectivityModal }));
export const SyncMenu = loadPanel(async () => ({ default: (await import("./integration-modals")).SyncMenu }));
export const SyncModal = loadPanel(async () => ({ default: (await import("./integration-modals")).SyncModal }));
export const TagManagerModal = loadPanel(async () => ({ default: (await import("./dialogs/tag-manager")).TagManagerModal }));
