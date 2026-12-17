import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { bookmarks } from '../db/schema'
import type { BookmarkCounts, BookmarkItem } from '../types/bookmarks'
import { fetchUrlMetadata } from './inbox'

type DbClient = typeof defaultDb

function mapBookmarkRow(row: typeof bookmarks.$inferSelect): BookmarkItem {
    return {
        id: row.id,
        title: row.title,
        url: row.url,
        description: row.description ?? null,
        siteName: row.siteName ?? null,
        faviconUrl: row.faviconUrl ?? null,
        previewImageUrl: row.previewImageUrl ?? null,
        folder: row.folder ?? null,
        tags: Array.isArray(row.tags) ? row.tags : [],
        isFavorite: Boolean(row.isFavorite),
        isArchived: Boolean(row.isArchived),
        source: row.source || 'manual',
        inboxItemId: row.inboxItemId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

export interface CreateBookmarkInput {
    url: string
    title?: string | null
    description?: string | null
    siteName?: string | null
    faviconUrl?: string | null
    previewImageUrl?: string | null
    folder?: string | null
    tags?: string[]
    isFavorite?: boolean
    source?: string
    inboxItemId?: string | null
    skipMetadataFetch?: boolean
    fetchFn?: typeof fetch
}

export async function createBookmark(db: DbClient, input: CreateBookmarkInput): Promise<BookmarkItem> {
    const url = input.url.trim()
    if (!url) throw new Error('URL is required.')

    let title = input.title?.trim() || null
    let description = input.description?.trim() || null
    let siteName = input.siteName?.trim() || null
    let faviconUrl = input.faviconUrl?.trim() || null
    let previewImageUrl = input.previewImageUrl?.trim() || null

    if (!input.skipMetadataFetch && (!title || !siteName)) {
        const meta = await fetchUrlMetadata(url, input.fetchFn)
        if (!title && meta.title) title = meta.title
        if (!description && meta.description) description = meta.description
        if (!siteName && meta.siteName) siteName = meta.siteName
        if (!faviconUrl && meta.faviconUrl) faviconUrl = meta.faviconUrl
        if (!previewImageUrl && meta.previewImageUrl) previewImageUrl = meta.previewImageUrl
    }

    if (!siteName) {
        try {
            siteName = new URL(url).hostname.replace(/^www\./, '')
        } catch {
            siteName = null
        }
    }

    const cleanedTags = Array.from(
        new Set(
            (input.tags || [])
                .map((t) => t.trim().toLowerCase())
                .filter(Boolean),
        ),
    )

    const id = randomUUID()
    const now = new Date().toISOString()

    await db.insert(bookmarks).values({
        id,
        title: title || url,
        url,
        description,
        siteName,
        faviconUrl,
        previewImageUrl,
        folder: input.folder?.trim() || null,
        tags: cleanedTags,
        isFavorite: Boolean(input.isFavorite),
        isArchived: false,
        source: input.source?.trim() || 'manual',
        inboxItemId: input.inboxItemId ?? null,
        createdAt: now,
        updatedAt: now,
    })

    const [row] = await db.select().from(bookmarks).where(eq(bookmarks.id, id)).limit(1)
    if (!row) throw new Error('Failed to load created bookmark.')
    return mapBookmarkRow(row)
}

export async function listBookmarks(
    db: DbClient,
    filters: {
        q?: string
        tag?: string
        folder?: string
        favoritesOnly?: boolean
        archived?: boolean
        limit?: number
    } = {},
): Promise<{
    bookmarks: BookmarkItem[]
    counts: BookmarkCounts
    tags: Array<{ tag: string; count: number }>
    folders: Array<{ folder: string; count: number }>
}> {
    const allRows = await db
        .select()
        .from(bookmarks)
        .orderBy(desc(bookmarks.isFavorite), desc(bookmarks.createdAt))

    const counts: BookmarkCounts = { all: 0, favorites: 0, archived: 0 }
    const tagCounts = new Map<string, number>()
    const folderCounts = new Map<string, number>()

    for (const r of allRows) {
        if (r.isArchived) {
            counts.archived++
            continue
        }
        counts.all++
        if (r.isFavorite) counts.favorites++
        if (r.folder) {
            folderCounts.set(r.folder, (folderCounts.get(r.folder) || 0) + 1)
        }
        for (const t of Array.isArray(r.tags) ? r.tags : []) {
            tagCounts.set(t, (tagCounts.get(t) || 0) + 1)
        }
    }

    const wantArchived = Boolean(filters.archived)
    const wantFavorites = Boolean(filters.favoritesOnly)
    const tagFilter = filters.tag?.trim().toLowerCase() || ''
    const folderFilter = filters.folder?.trim() || ''
    const q = filters.q?.trim().toLowerCase() || ''
    const limit = Math.min(Math.max(filters.limit ?? 300, 1), 1000)

    const filtered = allRows
        .filter((r) => Boolean(r.isArchived) === wantArchived)
        .filter((r) => (!wantFavorites ? true : Boolean(r.isFavorite)))
        .filter((r) => (!folderFilter ? true : (r.folder || '') === folderFilter))
        .filter((r) => (!tagFilter ? true : (Array.isArray(r.tags) && r.tags.includes(tagFilter))))
        .filter((r) => {
            if (!q) return true
            const hay = [
                r.title,
                r.url,
                r.description || '',
                r.siteName || '',
                r.folder || '',
                ...(Array.isArray(r.tags) ? r.tags : []),
            ]
                .join(' ')
                .toLowerCase()
            return hay.includes(q)
        })
        .slice(0, limit)
        .map(mapBookmarkRow)

    const sortedTags = Array.from(tagCounts.entries())
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))

    const sortedFolders = Array.from(folderCounts.entries())
        .map(([folder, count]) => ({ folder, count }))
        .sort((a, b) => a.folder.localeCompare(b.folder))

    return {
        bookmarks: filtered,
        counts,
        tags: sortedTags,
        folders: sortedFolders,
    }
}

export async function updateBookmark(
    db: DbClient,
    id: string,
    updates: {
        title?: string
        url?: string
        description?: string | null
        folder?: string | null
        tags?: string[]
        isFavorite?: boolean
        isArchived?: boolean
    },
): Promise<BookmarkItem | null> {
    const [existing] = await db.select().from(bookmarks).where(eq(bookmarks.id, id)).limit(1)
    if (!existing) return null

    const patch: Partial<typeof bookmarks.$inferInsert> = {
        updatedAt: new Date().toISOString(),
    }
    if (updates.title !== undefined && updates.title.trim()) patch.title = updates.title.trim()
    if (updates.url !== undefined && updates.url.trim()) patch.url = updates.url.trim()
    if (updates.description !== undefined) patch.description = updates.description?.trim() || null
    if (updates.folder !== undefined) patch.folder = updates.folder?.trim() || null
    if (updates.tags !== undefined) {
        patch.tags = Array.from(new Set(updates.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
    }
    if (updates.isFavorite !== undefined) patch.isFavorite = Boolean(updates.isFavorite)
    if (updates.isArchived !== undefined) patch.isArchived = Boolean(updates.isArchived)

    await db.update(bookmarks).set(patch).where(eq(bookmarks.id, id))
    const [updated] = await db.select().from(bookmarks).where(eq(bookmarks.id, id)).limit(1)
    return updated ? mapBookmarkRow(updated) : null
}

export async function deleteBookmark(db: DbClient, id: string): Promise<boolean> {
    const [existing] = await db.select().from(bookmarks).where(eq(bookmarks.id, id)).limit(1)
    if (!existing) return false
    await db.delete(bookmarks).where(eq(bookmarks.id, id))
    return true
}
