import { sqliteTable, text, integer, real, blob, index, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm'
import type { MonitoringMode, RunOutcome, ServiceHealth, StatusEventInput, StatusMetrics, StatusProgress } from '../types/status'
import type {
    DatePrecision,
    GenealogyAttachmentKind,
    GenealogyEventType,
    LivingStatus,
    ParentChildType,
    UnionStatus,
    UnionType,
} from '../types/genealogy'
import type {
    VoiceRecordingStatus,
    VoiceSpeakerMap,
    VoiceSpeakerStat,
    VoiceWorkflowStatus,
} from '../types/voice'
import type {
    CdExtractionResult,
    CdPhotoViewType,
    CdTracklistSource,
    CdTrackResult,
    CdVerdict,
} from '../types/cdCheck'
import type { InboxFiledTarget, InboxItemKind } from '../types/inbox'
import type { ShareItemKind } from '../types/share'
import type { HomepageLinkIcon } from '../types/homepage'

export const statusJobs = sqliteTable('status_jobs', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    mode: text('mode').$type<MonitoringMode>().notNull(),
    intervalSeconds: integer('interval_seconds'),
    anchorAt: integer('anchor_at'),
    graceSeconds: integer('grace_seconds').notNull().default(300),
    maxRuntimeSeconds: integer('max_runtime_seconds'),
    heartbeatSeconds: integer('heartbeat_seconds'),
    paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    tokenHash: text('token_hash').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at'),
    lastServiceHeartbeatAt: integer('last_service_heartbeat_at'),
    serviceHealth: text('service_health').$type<ServiceHealth>(),
    scheduleEpoch: integer('schedule_epoch').notNull().default(0),
    retiredMatches: integer('retired_matches').notNull().default(0),
}, (table) => [index('status_jobs_archived_idx').on(table.archived)])

export const statusRuns = sqliteTable('status_runs', {
    key: integer('key').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    jobId: text('job_id').notNull().references(() => statusJobs.id),
    firstReceivedAt: integer('first_received_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    lastHeartbeatAt: integer('last_heartbeat_at'),
    source: text('source'),
    outcome: text('outcome').$type<RunOutcome>().notNull().default('running'),
    exitCode: integer('exit_code'),
    rawStatus: text('raw_status'),
    lastSequence: integer('last_sequence').notNull().default(-1),
    terminalSequence: integer('terminal_sequence'),
    startSequence: integer('start_sequence'),
    scheduleEpoch: integer('schedule_epoch').notNull(),
    scheduleIndex: integer('schedule_index'),
    message: text('message'),
    progress: text('progress', { mode: 'json' }).$type<StatusProgress>(),
    metrics: text('metrics', { mode: 'json' }).$type<StatusMetrics>(),
}, (table) => [
    uniqueIndex('status_runs_job_run_idx').on(table.jobId, table.id),
    index('status_runs_job_start_idx').on(table.jobId, table.startedAt),
    index('status_runs_schedule_idx').on(table.jobId, table.scheduleEpoch, table.scheduleIndex),
])

export const statusEvents = sqliteTable('status_events', {
    key: integer('key').primaryKey({ autoIncrement: true }),
    jobId: text('job_id').notNull().references(() => statusJobs.id),
    eventId: text('event_id').notNull(),
    runId: text('run_id'),
    sequence: integer('sequence'),
    type: text('type').$type<StatusEventInput['type']>().notNull(),
    receivedAt: integer('received_at').notNull(),
    occurredAt: integer('occurred_at'),
    clockSkewMs: integer('clock_skew_ms'),
    payloadHash: text('payload_hash').notNull(),
    payload: text('payload', { mode: 'json' }).$type<StatusEventInput>(),
}, (table) => [
    uniqueIndex('status_events_job_event_idx').on(table.jobId, table.eventId),
    uniqueIndex('status_events_run_sequence_idx').on(table.jobId, table.runId, table.sequence),
    index('status_events_job_received_idx').on(table.jobId, table.receivedAt),
])

// 0. Core Media File Metadata
export const files = sqliteTable('files', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    path: text('path').notNull().unique(),
    size: integer('size').notNull(),
    mimeType: text('mime_type'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
});


// 1. User Identity & Settings Profile
export const users = sqliteTable('users', {
    id: text('id').primaryKey(), // e.g., 'usr_default'
    name: text('name').notNull(),
    email: text('email'),
    avatarUrl: text('avatar_url'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
})

// 2. User-defined dynamic categories
export const categories = sqliteTable('categories', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id').references((): AnySQLiteColumn => categories.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    icon: text('icon').notNull().default('folder'),
    color: text('color'),
    defaultFilter: text('default_filter'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('categories_user_slug_idx').on(table.userId, table.slug),
    index('categories_user_sort_idx').on(table.userId, table.sortOrder, table.name),
    index('categories_user_parent_idx').on(table.userId, table.parentId),
])

export type CategoryRuleMatchType = 'extension' | 'mime_prefix' | 'path_contains'
export type CategorySource = 'manual' | 'folder' | 'rule'

export const categoryRules = sqliteTable('category_rules', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    categoryId: text('category_id').notNull().references(() => categories.id, { onDelete: 'cascade' }),
    matchType: text('match_type').$type<CategoryRuleMatchType>().notNull(),
    pattern: text('pattern').notNull(), // normalized lowercase, e.g. 'epub', 'pdf', 'image/'
    priority: integer('priority').notNull().default(0),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('category_rules_user_match_pattern_idx').on(table.userId, table.matchType, table.pattern),
    index('category_rules_category_idx').on(table.categoryId),
    index('category_rules_user_priority_idx').on(table.userId, table.priority),
])

// 2b. Registered scan directories
export const mediaDirectories = sqliteTable('media_directories', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    label: text('label'), // Optional display name (e.g., "Family Photos")
    defaultCategoryId: text('default_category_id').references(() => categories.id, { onDelete: 'set null' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    lastScannedAt: text('last_scanned_at'),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('media_directories_user_id_idx').on(table.userId),
    index('media_directories_default_category_idx').on(table.defaultCategoryId),
])

// 3. Media Files Table
export const mediaFiles = sqliteTable('media_files', {
    id: text('id').primaryKey(),
    directoryId: text('directory_id').notNull().references(() => mediaDirectories.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    path: text('path').notNull().unique(), // Absolute filesystem path
    relativePath: text('relative_path').notNull(),
    filename: text('filename').notNull(),
    extension: text('extension').notNull(),
    mimeType: text('mime_type'),
    mediaCategory: text('media_category').notNull(), // 'image' | 'video' | 'audio' | 'pdf' | 'epub' | 'document' | 'other'
    categoryId: text('category_id').references(() => categories.id, { onDelete: 'set null' }),
    categorySource: text('category_source').$type<CategorySource>(),
    aiSummary: text('ai_summary'),
    aiTags: text('ai_tags', { mode: 'json' }).$type<string[]>(),
    aiModel: text('ai_model'),
    aiIndexedMtimeMs: integer('ai_indexed_mtime_ms'),
    audioTitle: text('audio_title'),
    audioArtist: text('audio_artist'),
    audioAlbumArtist: text('audio_album_artist'),
    audioAlbum: text('audio_album'),
    audioTrackNumber: integer('audio_track_number'),
    audioDiscNumber: integer('audio_disc_number'),
    audioYear: integer('audio_year'),
    audioDurationSec: real('audio_duration_sec'),
    playCount: integer('play_count').notNull().default(0),
    lastPlayedAt: text('last_played_at'),
    sizeBytes: integer('size_bytes').notNull(),
    mtimeMs: integer('mtime_ms').notNull(),
    indexedAt: text('indexed_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('media_files_user_mtime_idx').on(table.userId, table.mtimeMs),
    index('media_files_user_category_mtime_idx').on(table.userId, table.mediaCategory, table.mtimeMs),
    index('media_files_user_directory_category_idx').on(table.userId, table.directoryId, table.mediaCategory),
    index('media_files_user_cat_mtime_idx').on(table.userId, table.categoryId, table.mtimeMs),
    index('media_files_user_cat_filename_idx').on(table.userId, table.categoryId, table.filename),
    index('media_files_user_cat_size_idx').on(table.userId, table.categoryId, table.sizeBytes),
    // Sort support for the file browser columns (Name / Type / Size), filtered and unfiltered.
    index('media_files_user_filename_idx').on(table.userId, table.filename),
    index('media_files_user_extension_idx').on(table.userId, table.extension),
    index('media_files_user_size_idx').on(table.userId, table.sizeBytes),
    index('media_files_user_category_filename_idx').on(table.userId, table.mediaCategory, table.filename),
    index('media_files_user_category_extension_idx').on(table.userId, table.mediaCategory, table.extension),
    index('media_files_user_category_size_idx').on(table.userId, table.mediaCategory, table.sizeBytes),
    index('media_files_user_audio_album_idx').on(table.userId, table.audioAlbum),
    index('media_files_user_audio_artist_idx').on(table.userId, table.audioArtist),
    index('media_files_user_audio_album_artist_idx').on(table.userId, table.audioAlbumArtist),
    index('media_files_user_play_count_idx').on(table.userId, table.playCount),
    index('media_files_user_last_played_idx').on(table.userId, table.lastPlayedAt),
])

// 3b. User-defined tags (free-form, unbounded — unlike the fixed customCategories set)
export const tags = sqliteTable('tags', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(), // display casing, e.g. "Family Vacation"
    slug: text('slug').notNull(), // normalized lowercase/trimmed for case-insensitive uniqueness & lookups
    color: text('color'), // optional hex accent for chip rendering
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('tags_user_slug_idx').on(table.userId, table.slug),
    index('tags_user_id_idx').on(table.userId),
])

// Project metadata extends a tag without changing the file membership model.
export const projects = sqliteTable('projects', {
    tagId: text('tag_id').primaryKey().references(() => tags.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    description: text('description'),
    status: text('status').notNull().default('active'),
    dueDate: text('due_date'),
    customMetadata: text('custom_metadata', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('projects_user_status_idx').on(table.userId, table.status),
    index('projects_user_due_date_idx').on(table.userId, table.dueDate),
])

// 3c. File <-> Tag join. Composite unique index also covers "tags for file" lookups;
// the standalone tag_id index is what makes "files with tag X" filtering fast at 100k+ files.
export const fileTags = sqliteTable('file_tags', {
    fileId: text('file_id').notNull().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('file_tags_file_tag_idx').on(table.fileId, table.tagId),
    index('file_tags_tag_id_idx').on(table.tagId),
])

// 3d. User-created music playlists with explicit track ordering and duplicate prevention.
export const playlists = sqliteTable('playlists', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('playlists_user_name_idx').on(table.userId, table.name),
])

export const playlistTracks = sqliteTable('playlist_tracks', {
    id: text('id').primaryKey(),
    playlistId: text('playlist_id').notNull().references(() => playlists.id, { onDelete: 'cascade' }),
    fileId: text('file_id').notNull().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    addedAt: text('added_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('playlist_tracks_playlist_file_idx').on(table.playlistId, table.fileId),
    index('playlist_tracks_playlist_position_idx').on(table.playlistId, table.position),
])

// 3e. Listening history log (recorded from web player and OpenSubsonic scrobble pings)
export const playHistory = sqliteTable('play_history', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    fileId: text('file_id').notNull().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    playedAt: text('played_at').notNull(),
    source: text('source').notNull().default('web'),
}, (table) => [
    index('play_history_user_played_idx').on(table.userId, table.playedAt),
    index('play_history_file_idx').on(table.fileId),
])

// 3f. Multi-user OpenSubsonic accounts (each maps to a userId for isolated playlists, ratings, and history)
export const subsonicAccounts = sqliteTable('subsonic_accounts', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    username: text('username').notNull(),
    password: text('password').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('subsonic_accounts_username_idx').on(table.username),
    index('subsonic_accounts_user_id_idx').on(table.userId),
])

// 3g. Rich audio profiles for Radio DJ similarity, ReplayGain, cover-art tracking, and future acoustic features
export const audioProfiles = sqliteTable('audio_profiles', {
    fileId: text('file_id').primaryKey().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    genres: text('genres', { mode: 'json' }).$type<string[]>(),
    mbArtistId: text('mb_artist_id'),
    mbReleaseId: text('mb_release_id'),
    hasEmbeddedArt: integer('has_embedded_art', { mode: 'boolean' }),
    hasFolderArt: integer('has_folder_art', { mode: 'boolean' }),
    replayGainTrackDb: real('replay_gain_track_db'),
    replayGainAlbumDb: real('replay_gain_album_db'),
    replayGainTrackPeak: real('replay_gain_track_peak'),
    replayGainAlbumPeak: real('replay_gain_album_peak'),
    moodSummary: text('mood_summary'),
    embedding: blob('embedding', { mode: 'buffer' }),
    embeddingDim: integer('embedding_dim'),
    llmModel: text('llm_model'),
    embeddingModel: text('embedding_model'),
    // Acoustic features for Phase 3 (bpm is raw BPM e.g. 60-180; energy/brightness/danceability are 0.0-1.0)
    bpm: real('bpm'),
    energy: real('energy'),
    brightness: real('brightness'),
    danceability: real('danceability'),
    // Vocal / Instrumental classification for Phase 7.1 (vocalScore 0.0=instrumental .. 1.0=vocals)
    vocalScore: real('vocal_score'),
    isInstrumental: integer('is_instrumental', { mode: 'boolean' }),
    vocalModel: text('vocal_model'),
    vocalAnalyzedAt: text('vocal_analyzed_at'),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('audio_profiles_mb_artist_idx').on(table.mbArtistId),
    index('audio_profiles_art_idx').on(table.hasEmbeddedArt, table.hasFolderArt),
    index('audio_profiles_instrumental_idx').on(table.isInstrumental),
])

export type LyricsStatus = 'found' | 'instrumental' | 'not_found' | 'error'
export type LyricsSource = 'sidecar' | 'embedded' | 'lrclib'

// 3g-2. Cached song lyrics from local sidecars, embedded tags, or LRCLIB (Phase 7.1)
export const trackLyrics = sqliteTable('track_lyrics', {
    fileId: text('file_id').primaryKey().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    status: text('status').$type<LyricsStatus>().notNull(),
    source: text('source').$type<LyricsSource>(),
    plainLyrics: text('plain_lyrics'),
    syncedLyrics: text('synced_lyrics'),
    lrclibId: integer('lrclib_id'),
    errorMessage: text('error_message'),
    fetchedAt: text('fetched_at').notNull(),
}, (table) => [
    index('track_lyrics_status_idx').on(table.status),
])

// 3h. MusicBrainz artist relationship graph (Phase 4)
export const artistRelations = sqliteTable('artist_relations', {
    id: text('id').primaryKey(),
    sourceMbid: text('source_mbid').notNull(),
    targetMbid: text('target_mbid').notNull(),
    targetName: text('target_name'),
    relationType: text('relation_type').notNull(),
    weight: real('weight').notNull(),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('artist_relations_edge_idx').on(table.sourceMbid, table.targetMbid, table.relationType),
    index('artist_relations_source_idx').on(table.sourceMbid),
    index('artist_relations_target_idx').on(table.targetMbid),
])

export const artistMbSync = sqliteTable('artist_mb_sync', {
    mbArtistId: text('mb_artist_id').primaryKey(),
    artistName: text('artist_name'),
    relationCount: integer('relation_count').notNull().default(0),
    genres: text('genres', { mode: 'json' }).$type<string[]>(),
    syncedAt: text('synced_at').notNull(),
})

// 3i. Content-addressed artwork store & entity artwork links (Phase 5a+)
export const artworkBlobs = sqliteTable('artwork_blobs', {
    hash: text('hash').primaryKey(), // SHA-256 hex of raw image bytes
    mimeType: text('mime_type').notNull(),
    ext: text('ext').notNull(), // jpg, png, webp, gif
    width: integer('width'),
    height: integer('height'),
    byteSize: integer('byte_size').notNull(),
    source: text('source').notNull(), // embedded | folder | coverartarchive | itunes | fanart | ai | upload | mosaic
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
})

export const entityArtwork = sqliteTable('entity_artwork', {
    id: text('id').primaryKey(), // `${entityType}:${entityId}:${role}`
    entityType: text('entity_type').notNull(), // track | album | artist | playlist
    entityId: text('entity_id').notNull(),
    role: text('role').notNull().default('cover'), // cover | portrait | banner | back | disc
    blobHash: text('blob_hash').notNull().references(() => artworkBlobs.hash, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    isLocked: integer('is_locked', { mode: 'boolean' }).notNull().default(false),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('entity_artwork_entity_role_idx').on(table.entityType, table.entityId, table.role),
    index('entity_artwork_blob_idx').on(table.blobHash),
    index('entity_artwork_type_idx').on(table.entityType),
])

// Tracks online artwork lookup attempts so unfindable albums aren't re-queried
// on every run and can be targeted directly by Phase 5.5 AI cover generation.
export const artworkLookupLog = sqliteTable('artwork_lookup_log', {
    id: text('id').primaryKey(), // `${entityType}:${entityId}`
    entityType: text('entity_type').notNull(), // album | artist
    entityId: text('entity_id').notNull(),
    displayName: text('display_name').notNull(),
    status: text('status').notNull(), // found | not_found | error
    source: text('source'), // coverartarchive | itunes | deezer | ai | null
    errorMessage: text('error_message'),
    attemptedAt: text('attempted_at').notNull(),
}, (table) => [
    index('artwork_lookup_status_idx').on(table.entityType, table.status),
])

// Provenance & search metadata for AI-generated album covers (Phase 5.5)
export const artworkAiMeta = sqliteTable('artwork_ai_meta', {
    blobHash: text('blob_hash').primaryKey().references(() => artworkBlobs.hash, { onDelete: 'cascade' }),
    albumId: text('album_id').notNull(),
    artist: text('artist').notNull(),
    album: text('album').notNull(),
    prompt: text('prompt').notNull(),
    style: text('style'),
    llmModel: text('llm_model'),
    imageModel: text('image_model'),
    seed: integer('seed'),
    createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('artwork_ai_meta_album_idx').on(table.albumId),
    index('artwork_ai_meta_artist_idx').on(table.artist),
])

export type AlbumCompletionStatus =
    | 'incomplete'
    | 'needs_review'
    | 'complete'
    | 'dismissed'
    | 'unmatched'
    | 'error'

export interface CanonicalReleaseTrack {
    discNumber: number
    trackNumber: number
    position: string
    title: string
    durationSec: number | null
    recordingMbid: string | null
}

export interface ReleaseEditionCandidate {
    mbReleaseId: string
    mbReleaseGroupId: string | null
    title: string
    artist: string
    date: string | null
    country: string | null
    format: string | null
    trackCount: number
    status: string | null
    disambiguation: string | null
    score: number
}

// 3j. Music Album Completion tracking & cached MusicBrainz edition tracklists (Phase 6)
export const albumCompletions = sqliteTable('album_completions', {
    id: text('id').primaryKey(), // `${userId}:${albumId}`
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    albumId: text('album_id').notNull(),
    artist: text('artist').notNull(),
    album: text('album').notNull(),
    status: text('status').$type<AlbumCompletionStatus>().notNull(),
    matchConfidence: real('match_confidence'),
    matchMethod: text('match_method'), // mb_release_id | search | manual | null
    mbReleaseId: text('mb_release_id'),
    mbReleaseGroupId: text('mb_release_group_id'),
    editionTitle: text('edition_title'),
    editionCountry: text('edition_country'),
    editionDate: text('edition_date'),
    editionFormat: text('edition_format'),
    editionDisambiguation: text('edition_disambiguation'),
    canonicalTracks: text('canonical_tracks', { mode: 'json' }).$type<CanonicalReleaseTrack[]>(),
    manualOwnedKeys: text('manual_owned_keys', { mode: 'json' }).$type<string[]>(),
    candidateReleases: text('candidate_releases', { mode: 'json' }).$type<ReleaseEditionCandidate[]>(),
    isDismissed: integer('is_dismissed', { mode: 'boolean' }).notNull().default(false),
    errorMessage: text('error_message'),
    checkedAt: text('checked_at').notNull(),
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('album_completions_user_album_idx').on(table.userId, table.albumId),
    index('album_completions_user_status_idx').on(table.userId, table.status),
])

// app_settings table for storing application-wide settings, such as ignore patterns, scan intervals, etc.
export const appSettings = sqliteTable('app_settings', {
    key: text('key').primaryKey(), // e.g., 'ignore_patterns'
    value: text('value').notNull(), // JSON string blob
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
})

// 4. eBook Reader State (per user, per file)
export const readingState = sqliteTable('reading_state', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    fileId: text('file_id').notNull().references(() => mediaFiles.id, { onDelete: 'cascade' }),
    cfi: text('cfi'), // epub.js Canonical Fragment Identifier for the last read position
    farthestCfi: text('farthest_cfi'), // High-water mark: the furthest CFI ever reached
    fontSize: integer('font_size').notNull().default(15),
    totalChars: integer('total_chars'), // Book text length from epub.js locations; computed once, immutable per file
    percentRead: integer('percent_read'), // Last known reading progress 0–100, computed client-side via epub.js locations
    updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('reading_state_user_file_idx').on(table.userId, table.fileId),
])

// Research targets are imported independently of later claims and source records.
export const researchAddresses = sqliteTable('research_addresses', {
    id: text('id').primaryKey(),
    address: text('address').notNull(),
    shortAddress: text('short_address').notNull(),
    importedResident1: text('imported_resident_1'),
    importedResident2: text('imported_resident_2'),
    actualYearBuilt: integer('actual_year_built'),
    yearBuiltSourceId: text('year_built_source_id').references(() => researchSources.id, { onDelete: 'set null' }),
    importSource: text('import_source').notNull().default('research_export.csv'),
    importedAt: text('imported_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('research_addresses_short_address_idx').on(table.shortAddress),
    index('research_addresses_address_idx').on(table.address),
])

// Sources retain citation details so later OCR, owner, and event claims stay traceable.
export const researchSources = sqliteTable('research_sources', {
    id: text('id').primaryKey(),
    sourceType: text('source_type').notNull(),
    name: text('name').notNull(),
    url: text('url'),
    citation: text('citation'),
    externalId: text('external_id'),
    retrievedAt: text('retrieved_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('research_sources_type_idx').on(table.sourceType),
])

export const researchPropertyOwners = sqliteTable('research_property_owners', {
    id: text('id').primaryKey(),
    addressId: text('address_id').notNull().references(() => researchAddresses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id').references(() => researchSources.id, { onDelete: 'set null' }),
    ownerName: text('owner_name').notNull(),
    startDate: text('start_date'),
    endDate: text('end_date'),
    recordedDeedDate: text('recorded_deed_date'),
    parcelId: text('parcel_id'),
    deedReference: text('deed_reference'),
    appraisalYear: integer('appraisal_year'),
    supplementNumber: integer('supplement_number'),
    supplementAction: text('supplement_action'),
    legalDescription: text('legal_description'),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('research_property_owners_address_idx').on(table.addressId),
    index('research_property_owners_name_idx').on(table.ownerName),
])

export const researchDeeds = sqliteTable('research_deeds', {
    id: text('id').primaryKey(),
    addressId: text('address_id').notNull().references(() => researchAddresses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id').notNull().references(() => researchSources.id),
    sourceDeedId: text('source_deed_id').notNull(),
    parcelId: text('parcel_id').notNull(),
    deedDate: text('deed_date'),
    rawDeedDate: text('raw_deed_date'),
    deedType: text('deed_type'),
    description: text('description'),
    grantor: text('grantor'),
    grantee: text('grantee'),
    book: text('book'),
    volume: text('volume'),
    page: text('page'),
    instrumentNumber: text('instrument_number'),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('research_deeds_address_source_deed_idx').on(table.addressId, table.sourceDeedId),
    index('research_deeds_grantee_idx').on(table.grantee),
    index('research_deeds_grantor_idx').on(table.grantor),
])

export const researchDeedLookups = sqliteTable('research_deed_lookups', {
    addressId: text('address_id').primaryKey().references(() => researchAddresses.id, { onDelete: 'cascade' }),
    parcelId: text('parcel_id').notNull(),
    sourceId: text('source_id').notNull().references(() => researchSources.id),
    retrievedAt: text('retrieved_at').notNull(),
    deedCount: integer('deed_count').notNull(),
})

export const researchEvents = sqliteTable('research_events', {
    id: text('id').primaryKey(),
    addressId: text('address_id').notNull().references(() => researchAddresses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id').references(() => researchSources.id, { onDelete: 'set null' }),
    eventDate: text('event_date'),
    eventType: text('event_type').notNull().default('general'),
    title: text('title'),
    summary: text('summary'),
    excerpt: text('excerpt'),
    rawText: text('raw_text'),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    extractionData: text('extraction_data', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('research_events_address_idx').on(table.addressId),
    index('research_events_type_idx').on(table.eventType),
    index('research_events_date_idx').on(table.eventDate),
])

export const genealogyPeople = sqliteTable('genealogy_people', {
    id: text('id').primaryKey(),
    externalKey: text('external_key'),
    displayName: text('display_name').notNull(),
    givenName: text('given_name'),
    middleName: text('middle_name'),
    surname: text('surname'),
    maidenName: text('maiden_name'),
    nickname: text('nickname'),
    birthDate: text('birth_date'),
    birthDatePrecision: text('birth_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    birthYear: integer('birth_year'),
    deathDate: text('death_date'),
    deathDatePrecision: text('death_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    deathYear: integer('death_year'),
    livingStatus: text('living_status').$type<LivingStatus>().notNull().default('unknown'),
    primaryLocation: text('primary_location'),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('genealogy_people_external_key_idx').on(table.externalKey),
    index('genealogy_people_surname_idx').on(table.surname),
    index('genealogy_people_birth_year_idx').on(table.birthYear),
])

export const genealogyUnions = sqliteTable('genealogy_unions', {
    id: text('id').primaryKey(),
    externalKey: text('external_key'),
    partnerAId: text('partner_a_id').notNull().references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    partnerBId: text('partner_b_id').notNull().references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    unionType: text('union_type').$type<UnionType>().notNull().default('marriage'),
    status: text('status').$type<UnionStatus>().notNull().default('unknown'),
    startDate: text('start_date'),
    startDatePrecision: text('start_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    startYear: integer('start_year'),
    endDate: text('end_date'),
    endDatePrecision: text('end_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    endYear: integer('end_year'),
    location: text('location'),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('genealogy_unions_external_key_idx').on(table.externalKey),
    index('genealogy_unions_partner_a_idx').on(table.partnerAId),
    index('genealogy_unions_partner_b_idx').on(table.partnerBId),
])

export const genealogyParentChild = sqliteTable('genealogy_parent_child', {
    id: text('id').primaryKey(),
    parentId: text('parent_id').notNull().references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    childId: text('child_id').notNull().references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    unionId: text('union_id').references(() => genealogyUnions.id, { onDelete: 'set null' }),
    relationshipType: text('relationship_type').$type<ParentChildType>().notNull().default('biological'),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('genealogy_parent_child_pair_idx').on(table.parentId, table.childId),
    index('genealogy_parent_child_parent_idx').on(table.parentId),
    index('genealogy_parent_child_child_idx').on(table.childId),
])

export const genealogyEvents = sqliteTable('genealogy_events', {
    id: text('id').primaryKey(),
    personId: text('person_id').references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    unionId: text('union_id').references(() => genealogyUnions.id, { onDelete: 'cascade' }),
    eventType: text('event_type').$type<GenealogyEventType>().notNull().default('other'),
    title: text('title').notNull(),
    eventDate: text('event_date'),
    eventDatePrecision: text('event_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    eventYear: integer('event_year'),
    location: text('location'),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('genealogy_events_person_idx').on(table.personId),
    index('genealogy_events_union_idx').on(table.unionId),
    index('genealogy_events_year_idx').on(table.eventYear),
])

export const genealogyStories = sqliteTable('genealogy_stories', {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    bodyMd: text('body_md').notNull().default(''),
    eventDate: text('event_date'),
    eventDatePrecision: text('event_date_precision').$type<DatePrecision>().notNull().default('unknown'),
    eventYear: integer('event_year'),
    isDraft: integer('is_draft', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('genealogy_stories_slug_idx').on(table.slug),
    index('genealogy_stories_year_idx').on(table.eventYear),
])

export const genealogyStoryPeople = sqliteTable('genealogy_story_people', {
    storyId: text('story_id').notNull().references(() => genealogyStories.id, { onDelete: 'cascade' }),
    personId: text('person_id').notNull().references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('genealogy_story_people_pair_idx').on(table.storyId, table.personId),
    index('genealogy_story_people_person_idx').on(table.personId),
])

export const genealogyAttachments = sqliteTable('genealogy_attachments', {
    id: text('id').primaryKey(),
    storyId: text('story_id').references(() => genealogyStories.id, { onDelete: 'cascade' }),
    personId: text('person_id').references(() => genealogyPeople.id, { onDelete: 'cascade' }),
    originalFilename: text('original_filename').notNull(),
    storedFilename: text('stored_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    kind: text('kind').$type<GenealogyAttachmentKind>().notNull().default('other'),
    caption: text('caption'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('genealogy_attachments_story_idx').on(table.storyId),
    index('genealogy_attachments_person_idx').on(table.personId),
])

export const voiceRecordings = sqliteTable('voice_recordings', {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    filename: text('filename').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    fileMtimeMs: integer('file_mtime_ms').notNull().default(0),
    durationSec: real('duration_sec'),
    status: text('status').$type<VoiceRecordingStatus>().notNull().default('unprocessed'),
    workflowStatus: text('workflow_status').$type<VoiceWorkflowStatus>().notNull().default('new'),
    engine: text('engine'),
    diarizeModel: text('diarize_model'),
    markdownRelPath: text('markdown_rel_path'),
    segmentsRelPath: text('segments_rel_path'),
    storyRelPath: text('story_rel_path'),
    speakersJson: text('speakers_json', { mode: 'json' }).$type<VoiceSpeakerStat[] | null>(),
    speakerMapJson: text('speaker_map_json', { mode: 'json' }).$type<VoiceSpeakerMap | null>(),
    extractedMetadataJson: text('extracted_metadata_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    genealogyStoryId: text('genealogy_story_id').references(() => genealogyStories.id, { onDelete: 'set null' }),
    errorMessage: text('error_message'),
    transcribedAt: text('transcribed_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('voice_recordings_filename_idx').on(table.filename),
    uniqueIndex('voice_recordings_slug_idx').on(table.slug),
    index('voice_recordings_status_idx').on(table.status),
    index('voice_recordings_workflow_status_idx').on(table.workflowStatus),
])

export const cdScans = sqliteTable('cd_scans', {
    id: text('id').primaryKey(),
    artist: text('artist'),
    albumTitle: text('album_title'),
    year: text('year'),
    label: text('label'),
    catalogNumber: text('catalog_number'),
    barcode: text('barcode'),
    modelUsed: text('model_used'),
    verdict: text('verdict').$type<CdVerdict>().notNull().default('unknown'),
    verdictReason: text('verdict_reason'),
    totalTracks: integer('total_tracks').notNull().default(0),
    ownedOnAlbumCount: integer('owned_on_album_count').notNull().default(0),
    ownedByArtistCount: integer('owned_by_artist_count').notNull().default(0),
    ownedOtherArtistCount: integer('owned_other_artist_count').notNull().default(0),
    missingCount: integer('missing_count').notNull().default(0),
    linkedAlbumId: text('linked_album_id'),
    linkedAlbumName: text('linked_album_name'),
    linkedAlbumArtist: text('linked_album_artist'),
    mbReleaseId: text('mb_release_id'),
    tracklistSource: text('tracklist_source').$type<CdTracklistSource>().notNull().default('photo'),
    extractionJson: text('extraction_json', { mode: 'json' }).$type<CdExtractionResult | null>(),
    tracksJson: text('tracks_json', { mode: 'json' }).$type<CdTrackResult[] | null>(),
    notes: text('notes'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('cd_scans_linked_album_idx').on(table.linkedAlbumId),
    index('cd_scans_created_at_idx').on(table.createdAt),
])

export const cdScanPhotos = sqliteTable('cd_scan_photos', {
    id: text('id').primaryKey(),
    scanId: text('scan_id').notNull().references(() => cdScans.id, { onDelete: 'cascade' }),
    linkedAlbumId: text('linked_album_id'),
    viewType: text('view_type').$type<CdPhotoViewType>().notNull().default('unknown'),
    originalFilename: text('original_filename').notNull(),
    storedFilename: text('stored_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('cd_scan_photos_scan_idx').on(table.scanId),
    index('cd_scan_photos_linked_album_idx').on(table.linkedAlbumId),
])

export const inboxItems = sqliteTable('inbox_items', {
    id: text('id').primaryKey(),
    kind: text('kind').$type<InboxItemKind>().notNull().default('bookmark'),
    title: text('title'),
    url: text('url'),
    content: text('content'),
    siteName: text('site_name'),
    faviconUrl: text('favicon_url'),
    previewImageUrl: text('preview_image_url'),
    storedFilename: text('stored_filename'),
    originalFilename: text('original_filename'),
    mimeType: text('mime_type'),
    sizeBytes: integer('size_bytes'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    source: text('source').notNull().default('ios-shortcut'),
    isPinned: integer('is_pinned', { mode: 'boolean' }).notNull().default(false),
    isArchived: integer('is_archived', { mode: 'boolean' }).notNull().default(false),
    filedTarget: text('filed_target').$type<InboxFiledTarget | null>(),
    filedCategoryId: text('filed_category_id'),
    filedCategoryName: text('filed_category_name'),
    filedMediaFileId: text('filed_media_file_id'),
    filedBookmarkId: text('filed_bookmark_id'),
    filedAt: text('filed_at'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('inbox_items_kind_idx').on(table.kind),
    index('inbox_items_archived_idx').on(table.isArchived),
    index('inbox_items_created_at_idx').on(table.createdAt),
])

export const bookmarks = sqliteTable('bookmarks', {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    description: text('description'),
    siteName: text('site_name'),
    faviconUrl: text('favicon_url'),
    previewImageUrl: text('preview_image_url'),
    folder: text('folder'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    isFavorite: integer('is_favorite', { mode: 'boolean' }).notNull().default(false),
    isArchived: integer('is_archived', { mode: 'boolean' }).notNull().default(false),
    source: text('source').notNull().default('inbox'),
    inboxItemId: text('inbox_item_id'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('bookmarks_url_idx').on(table.url),
    index('bookmarks_folder_idx').on(table.folder),
    index('bookmarks_archived_idx').on(table.isArchived),
    index('bookmarks_created_at_idx').on(table.createdAt),
])

export const shareSessions = sqliteTable('share_sessions', {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    uniqueIndex('share_sessions_slug_idx').on(table.slug),
    index('share_sessions_updated_at_idx').on(table.updatedAt),
])

export const shareItems = sqliteTable('share_items', {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull().references(() => shareSessions.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ShareItemKind>().notNull(),
    content: text('content'),
    originalFilename: text('original_filename'),
    storedFilename: text('stored_filename'),
    mimeType: text('mime_type'),
    sizeBytes: integer('size_bytes'),
    senderLabel: text('sender_label'),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('share_items_session_created_idx').on(table.sessionId, table.createdAt),
])

export const homepageLinks = sqliteTable('homepage_links', {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    description: text('description'),
    category: text('category').notNull().default('Homelab'),
    icon: text('icon').$type<HomepageLinkIcon>().notNull().default('link'),
    openInNewTab: integer('open_in_new_tab', { mode: 'boolean' }).notNull().default(true),
    isPinned: integer('is_pinned', { mode: 'boolean' }).notNull().default(false),
    isVisible: integer('is_visible', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
    index('homepage_links_sort_order_idx').on(table.sortOrder),
])

// 3. Example: User-bound eBook Progress
// export const ebookProgress = sqliteTable('ebook_progress', {
//     id: text('id').primaryKey(),
//     userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
//     fileHash: text('file_hash').notNull(),
//     cfiLocation: text('cfi_location').notNull(), // EPUB location marker
//     percentage: integer('percentage').notNull().default(0),
//     updatedAt: text('updated_at').default(sql`CURRENT_TIMESTAMP`),
// })

// 4. Example: Custom Playlists / Albums
// export const playlists = sqliteTable('playlists', {
//     id: text('id').primaryKey(),
//     userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
//     name: text('name').notNull(),
//     mediaType: text('media_type').notNull(), // 'audio' | 'video' | 'photo'
//     createdAt: text('created_at').default(sql`CURRENT_TIMESTAMP`),
// })