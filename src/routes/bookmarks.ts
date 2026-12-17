import { Hono } from 'hono'
import type { db as defaultDb } from '../db'
import {
    createBookmark,
    deleteBookmark,
    listBookmarks,
    updateBookmark,
} from '../services/bookmarks'

type DbClient = typeof defaultDb

export interface CreateBookmarksAppOptions {
    fetchFn?: typeof fetch
    skipMetadataFetch?: boolean
}

function parseTags(raw: unknown): string[] {
    if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean)
    if (typeof raw === 'string') return raw.split(',').map((v) => v.trim()).filter(Boolean)
    return []
}

export function createBookmarksApp(db: DbClient, options: CreateBookmarksAppOptions = {}) {
    const app = new Hono()

    app.get('/', async (c) => {
        const q = c.req.query('q') || ''
        const tag = c.req.query('tag') || ''
        const folder = c.req.query('folder') || ''
        const favoritesOnly = c.req.query('favorites') === 'true'
        const archived = c.req.query('archived') === 'true'
        const rawLimit = Number(c.req.query('limit') || 300)
        const limit = Number.isFinite(rawLimit) ? rawLimit : 300
        const data = await listBookmarks(db, { q, tag, folder, favoritesOnly, archived, limit })
        return c.json(data)
    })

    app.post('/', async (c) => {
        try {
            const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
            const url = typeof body.url === 'string' ? body.url.trim() : ''
            if (!url) return c.json({ error: 'URL is required.' }, 400)

            const item = await createBookmark(db, {
                url,
                title: typeof body.title === 'string' ? body.title : null,
                description: typeof body.description === 'string' ? body.description : null,
                folder: typeof body.folder === 'string' ? body.folder : null,
                tags: parseTags(body.tags),
                isFavorite: Boolean(body.isFavorite),
                source: 'manual',
                fetchFn: options.fetchFn,
                skipMetadataFetch: options.skipMetadataFetch,
            })
            return c.json(item, 201)
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to create bookmark'
            return c.json({ error: message }, 500)
        }
    })

    app.patch('/:id', async (c) => {
        const body = await c.req.json().catch(() => ({})) as {
            title?: string
            url?: string
            description?: string | null
            folder?: string | null
            tags?: string[] | string
            isFavorite?: boolean
            isArchived?: boolean
        }
        const updated = await updateBookmark(db, c.req.param('id'), {
            title: body.title,
            url: body.url,
            description: body.description,
            folder: body.folder,
            tags: body.tags !== undefined ? parseTags(body.tags) : undefined,
            isFavorite: body.isFavorite,
            isArchived: body.isArchived,
        })
        if (!updated) return c.json({ error: 'Bookmark not found' }, 404)
        return c.json(updated)
    })

    app.delete('/:id', async (c) => {
        const deleted = await deleteBookmark(db, c.req.param('id'))
        if (!deleted) return c.json({ error: 'Bookmark not found' }, 404)
        return c.json({ deleted: true })
    })

    return app
}
