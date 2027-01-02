export interface CloudFolder {
  id: string;
  name: string;
  parentId?: string;
  fileCount?: number;
  lastOpTime?: string;
}

export interface CloudFile {
  id: string;
  name: string;
  size: number;
  mediaType?: number;
  md5?: string;
  lastOpTime?: string;
  createDate?: string;
  thumbUrl?: string; // 天翼云盘自动生成的预览图（视频截帧 / 图片缩略图），无需登录即可访问
  smallThumbUrl?: string;
}

export interface LibraryRoot {
  id: string;
  name: string;
  path: string;
}

export interface Actor {
  name: string;
  originalName?: string;
  role?: string;
  birthday?: string;
  bio?: string;
  works?: string[];
  thumb?: string; // http(s) 地址
  thumbFileId?: string; // 云盘里 .actors/ 下的图片
}

export type ShowCategory = 'variety' | 'movie' | 'drama' | 'anime' | 'documentary' | 'other';
export type ShowCategoryFilter = 'all' | ShowCategory;
export type CategorySortMode = 'recent' | 'rating' | 'episodes';

export interface ShowCategoryOverride {
  category: ShowCategory;
  updatedAt: number;
}

export interface ShowMeta {
  title?: string;
  originalTitle?: string;
  mediaType?: 'movie' | 'tvshow';
  plot?: string;
  rating?: number;
  ratingSource?: string; // douban / imdb / tmdb
  premiered?: string;
  year?: string;
  genres: string[];
  studio?: string;
  actors: Actor[];
}

export interface Episode {
  fileId: string;
  fileName: string;
  title: string; // 去掉节目名、日期、字幕后缀后的标题
  date?: string; // YYYY-MM-DD
  addedAt?: number; // 云盘创建/上传时间戳（毫秒），用于「最近上新」排序
  size: number;
  duration?: number; // 视频总时长（秒），来自 durations.json 或本地元数据探测
  thumbUrl?: string; // 云盘自动截帧
  coverFileId?: string; // 同名 jpg/png/webp
  nfoFileId?: string;
  subtitleFileId?: string;
  plot?: string;
}

export interface Season {
  key: string; // 文件夹 id；无季文件夹时为 'root'
  label: string; // 第 1 季 / 2022 / 全部
  sortKey: number;
  folderId?: string;
  folderSig?: string; // `${folderId}|${lastOpTime}|${fileCount}`，用于增量跳过未变动的历史年份目录
  hasNestedSubfolders?: boolean; // 目录内含更深层子目录（如 1080P/）时不做浅层跳过
  episodes: Episode[];
}

export interface ShowScanSignature {
  nfoSig?: string;
  durationsSig?: string;
  actorsSig?: string;
}

export interface ShowData {
  root: LibraryRoot;
  meta: ShowMeta;
  posterFileId?: string;
  fanartFileId?: string;
  logoFileId?: string;
  fallbackImage?: string; // 第一集截帧
  seasons: Season[];
  episodeCount: number;
  scannedAt: number;
  scanSig?: ShowScanSignature;
}

export interface PlaybackProgress {
  fileId: string;
  rootId: string;
  seasonKey: string;
  position: number;
  duration: number;
  updatedAt: number;
  finished?: boolean;
}

export type DisplayMode = 'auto' | 'phone' | 'tv';
export type ThemeMode = 'system' | 'light' | 'dark';
export type SubtitleSize = 'small' | 'medium' | 'large';
export type DecodeMode = 'auto' | 'enhanced';

export interface CinemaPrefs {
  displayMode: DisplayMode;
  themeMode?: ThemeMode;
  episodeSortDesc: boolean;
  autoNext: boolean;
  subtitleSize?: SubtitleSize;
  decodeMode?: DecodeMode;
  openingSplashEnabled?: boolean;
  openingSplashSound?: boolean;
}

export interface PortableCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expiresUnix?: number;
}

export interface CloudSessionMeta {
  loggedInAt: number;
  expiresAt: number;
  lastVerifiedAt: number;
  estimated?: boolean;
  syncedAt?: number;
  syncedFromDevice?: string;
}

export interface CinemaSyncConfig {
  repo: string;
  token: string;
  updatedAt: number;
}

export interface CinemaAuthSession {
  username: string;
  usernameKey: string;
  passwordSalt: string;
  passwordHash: string;
  loggedInAt: number;
  lastSyncedAt: number | null;
  remoteSha: string | null;
}

export interface EpisodeMoment {
  id: string;
  fileId: string;
  rootId: string;
  seasonKey: string;
  timeSec: number;
  text: string;
  tag?: string;
  author: string;
  authorKey: string;
  createdAt: number;
  deleted?: boolean;
}

export interface EpisodeReview {
  fileId: string;
  rootId: string;
  seasonKey: string;
  author: string;
  authorKey: string;
  rating: number; // 0 = cleared, 1..5
  tags: string[];
  note?: string;
  updatedAt: number;
}

export type TvChannelId = 'all_hot' | 'monitoring' | 'prank' | 'god_picks' | 'random_mix';

export type MascotOutfitId =
  | 'vip'
  | 'foodie'
  | 'guest'
  | 'detective'
  | 'director'
  | 'nightowl'
  | 'grandmaster';

export interface PlaylistEpisodeRef {
  rootId: string;
  seasonKey: string;
  fileId: string;
  addedAt?: number;
}

export interface FamilyPlaylist {
  id: string;
  name: string;
  emoji: string;
  description?: string;
  items: PlaylistEpisodeRef[];
  createdBy: string;
  createdByKey: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface MemberMascotProfile {
  usernameKey: string;
  equippedOutfitId: MascotOutfitId;
  updatedAt: number;
}

export interface FamilySocialData {
  schemaVersion: 1;
  updatedAt: number;
  moments: EpisodeMoment[];
  reviews: Record<string, EpisodeReview>; // key = `${authorKey}:${fileId}`
  playlists?: FamilyPlaylist[];
  profiles?: Record<string, MemberMascotProfile>; // key = usernameKey
  categoryOverrides?: Record<string, ShowCategoryOverride>; // key = rootId
}

export interface FamilyMemberProgress {
  username: string;
  usernameKey: string;
  updatedAt: number;
  progress: Record<string, PlaybackProgress>;
}

export type Route =
  | { name: 'home' }
  | { name: 'library' }
  | { name: 'mine' }
  | { name: 'settings' }
  | { name: 'show'; rootId: string }
  | {
      name: 'player';
      rootId: string;
      seasonKey: string;
      fileId: string;
      startAt?: number;
      tvChannelId?: TvChannelId;
      playlistTitle?: string;
      playlistItems?: PlaylistEpisodeRef[];
    };
