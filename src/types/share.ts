export type ShareItemKind = 'text' | 'file'

export interface ShareSessionSummary {
    id: string
    slug: string
    name: string
    isDefault: boolean
    itemCount: number
    fileCount: number
    totalBytes: number
    createdAt: string
    updatedAt: string
}

export interface ShareItem {
    id: string
    sessionId: string
    kind: ShareItemKind
    content: string | null
    originalFilename: string | null
    mimeType: string | null
    sizeBytes: number | null
    senderLabel: string | null
    downloadUrl: string | null
    previewUrl: string | null
    createdAt: string
}

export interface ShareStorageSummary {
    totalBytes: number
    totalFiles: number
    totalItems: number
    sessionCount: number
}

export interface ShareSessionsResponse {
    sessions: ShareSessionSummary[]
    storage: ShareStorageSummary
}

export interface ShareSessionItemsResponse {
    session: ShareSessionSummary
    items: ShareItem[]
}

export type ShareSseEvent =
    | { type: 'connected'; sessionId: string }
    | { type: 'item_added'; sessionId: string; item: ShareItem }
    | { type: 'item_deleted'; sessionId: string; itemId: string }
    | { type: 'session_cleared'; sessionId: string }
    | { type: 'session_updated'; session: ShareSessionSummary }
    | { type: 'session_deleted'; sessionId: string }
