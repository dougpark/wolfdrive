export interface Tag {
    id: string
    name: string
    color: string | null
}

export type CategoryRuleMatchType = 'extension' | 'mime_prefix' | 'path_contains'
export type CategorySource = 'manual' | 'folder' | 'rule'

export interface CategoryRule {
    id: string
    userId: string
    categoryId: string
    matchType: CategoryRuleMatchType
    pattern: string
    priority: number
    createdAt?: string | null
}

export interface CategorySummary {
    id: string
    name: string
    slug: string
    icon: string
}

export interface Category extends CategorySummary {
    parentId: string | null
    color: string | null
    defaultFilter: string | null
    sortOrder: number
    fileCount: number
    rules: CategoryRule[]
}

export type ProjectStatus = 'active' | 'paused' | 'completed' | 'archived'

export interface Project {
    tagId: string
    name: string
    slug: string
    description: string | null
    status: ProjectStatus
    dueDate: string | null
    customMetadata: Record<string, unknown> | null
    fileCount: number
    createdAt: string | null
    updatedAt: string | null
}

export interface Playlist {
    id: string
    name: string
    description: string | null
    isPublic: boolean
    trackCount: number
    totalDurationSec: number
    createdAt: string | null
    updatedAt: string | null
}

export interface PlaylistDetail extends Playlist {
    tracks: MediaFile[]
}

export interface MediaFile {
    id: string
    directoryId?: string
    filename: string
    relativePath: string
    extension: string
    mimeType: string
    mediaCategory: 'image' | 'video' | 'audio' | 'pdf' | 'epub' | 'document' | 'other'
    categoryId: string | null
    categorySource: CategorySource | null
    category?: CategorySummary | null
    /** User-assigned free-form tags. */
    tags?: Tag[]
    audioTitle?: string | null
    audioArtist?: string | null
    audioAlbumArtist?: string | null
    audioAlbum?: string | null
    audioTrackNumber?: number | null
    audioDiscNumber?: number | null
    audioYear?: number | null
    audioDurationSec?: number | null
    playCount?: number
    lastPlayedAt?: string | null
    replayGainTrackDb?: number | null
    sizeBytes: number
    mtimeMs: number
    isWritable?: boolean
}
