export type InboxItemKind = 'bookmark' | 'text' | 'image' | 'music' | 'file'

export type InboxFiledTarget = 'bookmarks' | 'library'

export interface InboxItem {
    id: string
    kind: InboxItemKind
    title: string | null
    url: string | null
    content: string | null
    siteName: string | null
    faviconUrl: string | null
    previewImageUrl: string | null
    originalFilename: string | null
    mimeType: string | null
    sizeBytes: number | null
    fileUrl: string | null
    tags: string[]
    source: string
    isPinned: boolean
    isArchived: boolean
    filedTarget: InboxFiledTarget | null
    filedCategoryId: string | null
    filedCategoryName: string | null
    filedMediaFileId: string | null
    filedBookmarkId: string | null
    filedAt: string | null
    createdAt: string
    updatedAt: string
}

export interface InboxCounts {
    all: number
    bookmark: number
    music: number
    image: number
    text: number
    file: number
    archived: number
}

export interface InboxTokenInfo {
    token: string
    endpointPath: string
    updatedAt: string | null
}
