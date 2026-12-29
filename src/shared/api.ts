export type Lang = 'cs' | 'en';
export type Kind = 'movie' | 'tv';

/** Every reason the server can refuse something with. The page has a sentence for each of them. */
export type ErrorCode =
  | 'invalid'
  | 'not-found'
  | 'signed-out'
  | 'admin-only'
  | 'foreign-origin'
  | 'too-many-attempts'
  | 'internal'
  | 'setup-done'
  | 'setup-code-wrong'
  | 'login-wrong'
  | 'jellyfin-not-admin'
  | 'jellyfin-url'
  | 'jellyfin-unreachable'
  | 'jellyfin-error'
  | 'tmdb-key'
  | 'tmdb-unreachable'
  | 'tmdb-error'
  | 'source-unreachable'
  | 'source-timeout'
  | 'source-status'
  | 'source-not-xml'
  | 'source-key'
  | 'source-refused'
  | 'source-no-torrents'
  | 'source-key-again'
  | 'source-limit'
  | 'source-challenge'
  | 'source-login'
  | 'source-login-missing'
  | 'source-nothing'
  | 'source-local-address'
  | 'rules-invalid'
  | 'rules-unsupported'
  | 'rules-other-site'
  | 'rules-unreachable'
  | 'tracker-address'
  | 'release-gone'
  | 'torrent-gone'
  | 'torrent-invalid'
  | 'torrent-foreign'
  | 'torrent-added'
  | 'torrent-local-address'
  | 'qbittorrent-missing'
  | 'qbittorrent-url'
  | 'qbittorrent-unreachable'
  | 'qbittorrent-login'
  | 'qbittorrent-banned'
  | 'qbittorrent-error'
  | 'qbittorrent-refused'
  | 'library-missing'
  | 'library-folder'
  | 'library-readonly'
  | 'library-links'
  | 'library-same'
  | 'library-outside'
  | 'import-not-ready'
  | 'import-file-missing'
  | 'import-no-video'
  | 'import-archive'
  | 'import-unclear'
  | 'import-exists'
  | 'import-covers-more'
  | 'import-choice'
  | 'import-write'
  | 'prowlarr-url'
  | 'prowlarr-unreachable'
  | 'prowlarr-key'
  | 'prowlarr-error'
  | 'opensubtitles-missing'
  | 'opensubtitles-login'
  | 'opensubtitles-key'
  | 'opensubtitles-unreachable'
  | 'opensubtitles-error'
  | 'opensubtitles-busy'
  | 'opensubtitles-limit'
  | 'subtitles-bad'
  | 'subtitles-video';

export interface ApiError {
  code: ErrorCode;
  /** A short detail for the sentence, for example an HTTP status. */
  detail?: string;
}

export interface Me {
  id: string;
  name: string;
  isAdmin: boolean;
}

export interface TitleCard {
  kind: Kind;
  id: number;
  title: string;
  originalTitle: string;
  year: number | null;
  poster: string | null;
  rating: number | null;
  /** Null when Jellyfin could not be asked. */
  inLibrary: boolean | null;
  /** Somebody sent it to qBittorrent. A series counts from its first episode. */
  download: DownloadStage | null;
}

export interface TitlePage {
  page: number;
  pages: number;
  items: TitleCard[];
}

export interface SeasonSummary {
  number: number;
  name: string;
  episodes: number;
  year: number | null;
  /** How many episodes are in Jellyfin. Null when it could not be asked. */
  owned: number | null;
  /** Of the whole season, single episodes have their own. */
  download: DownloadStage | null;
}

export interface TitleDetail extends TitleCard {
  overview: string;
  backdrop: string | null;
  genres: string[];
  runtimeMinutes: number | null;
  /** Director of a film, creators of a series. */
  authors: string[];
  cast: { name: string; role: string; photo: string | null }[];
  imdbId: string | null;
  tvdbId: number | null;
  seasons: SeasonSummary[];
}

export interface Episode {
  number: number;
  title: string;
  overview: string;
  airDate: string | null;
  runtimeMinutes: number | null;
  owned: boolean | null;
  download: DownloadStage | null;
}

/** A site is read directly, by a file with rules for it. */
export type SourceType = 'torznab' | 'rss' | 'site';

export interface SiteField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'checkbox' | 'select';
  options: { value: string; label: string }[];
  /** Always empty for a password, see hasValue. A checkbox has "true" or "false". */
  value: string;
  hasValue: boolean;
  isRequired: boolean;
}

/** What a file with rules says about its site. */
export interface SiteInfo {
  title: string;
  links: string[];
  fields: SiteField[];
  isPrivate: boolean;
  /** The rules themselves say that the site stops robots. */
  hasChallenge: boolean;
}

/** What a test of a source found out. */
export interface SourceAbilities {
  /** The name the source gives itself. */
  title: string;
  search: boolean;
  movieSearch: boolean;
  tvSearch: boolean;
  /** Search by these numbers instead of by name, for example imdbid. */
  movieIds: string[];
  tvIds: string[];
  /** Torrents in the answer to the test. */
  found: number;
}

export interface Source {
  id: number;
  name: string;
  type: SourceType;
  /** An RSS address often has a secret in it, so only its host is shown. */
  address: string;
  hasKey: boolean;
  enabled: boolean;
  abilities: SourceAbilities | null;
  checkedAt: number | null;
  error: ApiError | null;
  /** Only for a site. */
  site: (SiteInfo & { link: string; rulesUrl: string }) | null;
}

export interface Connections {
  jellyfin: { url: string; name: string; version: string | null; ok: boolean };
  tmdb: { ok: boolean };
  /** Null until somebody sets it up. */
  qbittorrent: { url: string; name: string; version: string | null; error: ApiError | null } | null;
  /** Whether Stackr asks public trackers itself. They see the address of the server then. */
  verifyPeers: boolean;
  /** Added to a magnet link when a public site gives only a hash. Empty until somebody fills them in. */
  trackers: string[];
  /** Null until somebody sets the folders. */
  library: (LibraryFolders & { error: ApiError | null }) | null;
  /** Where qBittorrent saves by default, to fill in the form. */
  defaultSavePath: string | null;
  /** Null until somebody sets it up. The error is from the last time Stackr needed it. */
  opensubtitles: ({ name: string; error: ApiError | null } & SubtitleOptions) | null;
}

export interface SubtitleOptions {
  /** Every one of them that is missing. */
  languages: string[];
  /** Whether Stackr looks for them itself after an import. */
  auto: boolean;
  /** Not when the video already speaks that language. */
  skipSpoken: boolean;
}

/** Languages that subtitles can be looked for in. */
export const SUBTITLE_LANGUAGES = ['cs', 'sk', 'en', 'de', 'pl', 'fr', 'es', 'it', 'hu', 'uk', 'ru', 'pt', 'nl', 'sv', 'no', 'da', 'fi', 'tr', 'ro', 'ja', 'ko', 'zh', 'hi'];

export interface SubtitleOffer {
  fileId: number;
  language: string;
  release: string;
  /** Made for exactly this file. */
  exact: boolean;
  /** For the same kind of release, so the timing likely fits. */
  sameOrigin: boolean;
  hearingImpaired: boolean;
  foreignOnly: boolean;
  machine: boolean;
  downloads: number;
}

export interface SubtitleOffers {
  /** All versions of the title in the library, from its folder. */
  videos: string[];
  /** The one that the rest is about. */
  video: string;
  /** Languages it already has. */
  present: string[];
  offers: SubtitleOffer[];
}

export interface FetchedSubtitle {
  path: string;
  language: string;
  /** 'none' when Stackr gave up. */
  state: 'waiting' | 'added' | 'none';
}

export interface LibraryFolders {
  movies: string;
  series: string;
  /** The folder with downloads the way qBittorrent sees it. */
  downloadsThere: string;
  /** The same folder the way Stackr sees it. */
  downloadsHere: string;
  /** Copy when a hardlink isn't possible. It takes the space twice. */
  copy: boolean;
}

export interface ProwlarrImport {
  added: { name: string; enabled: boolean; error: ApiError | null }[];
  /** Those that Stackr already has. */
  skipped: string[];
}

export type Resolution = '2160p' | '1080p' | '720p' | '576p' | '480p';
export type Origin = 'Remux' | 'BluRay' | 'WEB-DL' | 'WEBRip' | 'HDTV' | 'DVD' | 'TV' | 'CAM' | 'Telesync' | 'Telecine' | 'Screener';
export type ReleaseWarning = 'other-title' | 'other-episode' | 'unclear-episode' | 'too-small' | 'cam' | 'no-seeders';

export interface Peers {
  seeders: number | null;
  leechers: number | null;
  /** The trackers said it just now. Otherwise it is what the source remembers. */
  verified: boolean;
}

/** One torrent in the choice. What is inside is only read from the name. */
export interface Release {
  /** Its address stays on the server, because it can have a key in it. */
  id: string;
  sourceId: number;
  name: string;
  size: number | null;
  publishedAt: number | null;
  peers: Peers;
  isPrivate: boolean;
  resolution: Resolution | null;
  origin: Origin | null;
  codec: string | null;
  hdr: string[];
  audio: string | null;
  /** Codes, or 'multi'. Empty when the name says nothing. */
  languages: string[];
  subtitles: string[];
  seasons: number[];
  episodes: number[];
  complete: boolean;
  episodeCount: number | null;
  warnings: ReleaseWarning[];
}

/** The search answers with one of these on every line, as they come. */
export type SearchEvent =
  | { type: 'sources'; sources: { id: number; name: string }[] }
  | { type: 'releases'; sourceId: number; releases: Release[]; error: ApiError | null }
  | { type: 'peers'; id: string; peers: Peers };

/** What the torrent itself says, before it is sent. */
export interface ReleaseCheck {
  peers: Peers;
  /** Null when only a magnet link is known, or the source has a private torrent that is fetched only for a download. */
  files: { path: string; size: number }[] | null;
  size: number | null;
  /** Languages of the subtitles that lie next to the video. */
  subtitleFiles: string[];
}

export type DownloadStage = 'downloading' | 'done';
export type DownloadState = 'waiting' | 'downloading' | 'stalled' | 'paused' | 'done' | 'error' | 'missing' | 'foreign' | 'unknown';

export interface Download {
  id: number;
  kind: Kind;
  titleId: number;
  title: string;
  year: number | null;
  poster: string | null;
  seasons: number[];
  /** Empty means whole seasons. */
  episodes: number[];
  complete: boolean;
  release: string;
  source: string;
  size: number | null;
  addedBy: string;
  addedAt: number;
  finishedAt: number | null;
  /** 'unknown' while qBittorrent doesn't answer. */
  state: DownloadState;
  /** From 0 to 1. */
  progress: number | null;
  /** Bytes for a second. */
  speed: number | null;
  secondsLeft: number | null;
  seeders: number | null;
  /** Null until it is downloaded, or while no folders are set. */
  import: DownloadImport | null;
}

export type ImportState = 'waiting' | 'running' | 'done' | 'choose' | 'failed';

export interface DownloadImport {
  state: ImportState;
  error: ApiError | null;
  files: ImportedFile[];
  /** Languages that the name promised and the files don't have. */
  missing: string[];
  /** Subtitles that Stackr looks for or has added. */
  fetched: FetchedSubtitle[];
}

export interface ImportedFile {
  /** From the folder of the library. */
  path: string;
  season: number | null;
  episodes: number[];
  /** Read from the file itself, 'und' for a track without a language. Null when the format can't be read. */
  audio: string[] | null;
  /** Inside the file and next to it. */
  subtitles: string[] | null;
}

export interface ImportChoice {
  path: string;
  season: number | null;
  episodes: number[];
}

/** What is in a download, for picking by hand. */
export interface ImportOptions {
  files: (ImportChoice & { size: number; existing: string | null })[];
  seasons: { number: number; episodes: number }[];
}

export interface DownloadList {
  downloads: Download[];
  /** Why the live numbers are missing. */
  error: ApiError | null;
  /** Why missing subtitles aren't being added. */
  subtitlesError: ApiError | null;
}
