export interface BookmarkItem {
    id: string
    title: string
    url: string
    description: string | null
    siteName: string | null
    faviconUrl: string | null
    previewImageUrl: string | null
    folder: string | null
    tags: string[]
    isFavorite: boolean
    isArchived: boolean
    source: string
    inboxItemId: string | null
    createdAt: string
    updatedAt: string
}

export interface BookmarkCounts {
    all: number
    favorites: number
    archived: number
}
