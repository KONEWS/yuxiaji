import type { BatchAccess } from "../../../lib/organize-media";
import type { TagPreferences, SubtypeLabels, SubtypeMedia } from "../../../lib/constants";
import type { TagAliases } from "../../../lib/tag-aliases";
import type {
  AiringSchedule,
  Anime,
  CalendarDay,
  CalendarEntry,
  LayoutMode,
  MediaTab,
  MediaType,
  SortMode,
  Status,
  TagEntry,
} from "../../../lib/tracker-types";
import type { NumberSearch } from "../common";
import type { GalleryEditor } from "../gallery-viewer";

export type MediaLibraryProps = {
  pageSignature: string;
  batch: BatchAccess;
  searchQuery: string;
  searchGroups: Map<MediaType, number>;
  ready: boolean;
  searching: boolean;
  clearSearch: () => void;
  numberSearch?: NumberSearch;
  anime: Anime[];
  visibleAnime: Anime[];
  collections: string[];
  activeStatus: Status | "all";
  setActiveStatus: (value: Status | "all") => void;
  statusCounts: Record<Status | "all", number>;
  activeMedia: MediaType | "all";
  setActiveMedia: (value: MediaType | "all") => void;
  includeStandaloneMedia: boolean;
  setIncludeStandaloneMedia: (value: boolean) => void;
  mediaOrder: MediaTab[];
  mediaDragIndex: { current: number | null };
  moveMediaTab: (index: number) => void;
  activeCollection: string;
  setActiveCollection: (value: string) => void;
  selectCollection: (value: string) => void;
  openCollectionManager: () => void;
  openAdd: () => void;
  openCollection: () => void;
  openSubtypeManager: (media: SubtypeMedia) => void;
  acgLayout: LayoutMode;
  setAcgLayout: (value: LayoutMode) => void;
  musicLayout: LayoutMode;
  setMusicLayout: (value: LayoutMode) => void;
  ratingScope: "all" | "personal" | "global";
  setRatingScope: (value: "all" | "personal" | "global") => void;
  scoreFloor: number;
  setScoreFloor: (value: number) => void;
  activeTags: string[];
  setActiveTags: React.Dispatch<React.SetStateAction<string[]>>;
  tagCounts: TagEntry[];
  setTagPreferences: React.Dispatch<React.SetStateAction<TagPreferences>>;
  aliasControls: {
    values: TagAliases;
    localOnly: boolean;
    invalidLocal: boolean;
    save?: (aliases: TagAliases, signal: AbortSignal) => Promise<void>;
  };
  hideDropped: boolean;
  setHideDropped: (value: boolean) => void;
  sortOptions: { value: SortMode; label: string }[];
  sortMode: SortMode;
  setSortMode: (value: SortMode) => void;
  musicAlbum: string;
  setMusicAlbum: (value: string) => void;
  musicArtist: string;
  setMusicArtist: (value: string) => void;
  musicLyricist: string;
  setMusicLyricist: (value: string) => void;
  animeSongsOnly: boolean;
  setAnimeSongsOnly: (value: boolean) => void;
  visualSubtype: string;
  setVisualSubtype: (value: string) => void;
  visualSubtypeLabels: SubtypeLabels;
  videoSubtype: string;
  setVideoSubtype: (value: string) => void;
  videoSubtypeLabels: SubtypeLabels;
  galleryEditor: GalleryEditor;
  onAdjust: (id: number, delta: number) => void;
  onDetails: (id: number) => void;
  onRate: (id: number, score: number) => void;
  onBatchDelete: (ids: number[]) => Promise<boolean>;
  titleMode: string;
  openCalendar: (day: CalendarDay) => void;
  toggleCalendarTracking: (item: CalendarEntry) => void;
  airingSchedules: AiringSchedule[];
  airingBySubjectId?: Map<number, AiringSchedule>;
};
