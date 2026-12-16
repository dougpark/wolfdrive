import { Hono, type Context } from 'hono'
import type { db as defaultDb } from '../db'
import {
    createInboxItem,
    deleteInboxItem,
    extractBearerToken,
    getOrCreateInboxToken,
    listInboxItems,
    readInboxItemFile,
    regenerateInboxToken,
    updateInboxItem,
    verifyInboxToken,
} from '../services/inbox'

type DbClient = typeof defaultDb

export interface CreateInboxAppOptions {
    inboxDir?: string
    fetchFn?: typeof fetch
    skipMetadataFetch?: boolean
}

function isFileLike(value: unknown): value is File {
    return typeof value === 'object' && value !== null && typeof (value as File).arrayBuffer === 'function'
}

function parseTagsInput(raw: unknown): string[] {
    if (Array.isArray(raw)) {
        return raw.map((v) => String(v).trim()).filter(Boolean)
    }
    if (typeof raw === 'string') {
        return raw
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
    }
    return []
}

async function parseIncomingShareRequest(c: Context) {
    const ct = (c.req.header('content-type') || '').toLowerCase()

    if (ct.includes('multipart/form-data')) {
        const form = await c.req.formData()
        const str = (key: string): string | null => {
            const v = form.get(key)
            return typeof v === 'string' && v.trim() ? v.trim() : null
        }

        let uploadedFile: { bytes: Buffer; filename: string; mimeType?: string | null } | null = null
        for (const key of ['file', 'image', 'photo', 'media', 'attachment', 'item']) {
            const entry = form.get(key)
            if (isFileLike(entry) && entry.size > 0) {
                uploadedFile = {
                    bytes: Buffer.from(await entry.arrayBuffer()),
                    filename: entry.name || 'shared-file',
                    mimeType: entry.type || null,
                }
                break
            }
        }
        // Fallback: check any FormData field that happens to be a File
        if (!uploadedFile) {
            for (const [, val] of form.entries()) {
                if (isFileLike(val) && val.size > 0) {
                    uploadedFile = {
                        bytes: Buffer.from(await val.arrayBuffer()),
                        filename: val.name || 'shared-file',
                        mimeType: val.type || null,
                    }
                    break
                }
            }
        }

        return {
            title: str('title') || str('name'),
            url: str('url') || str('link'),
            content: str('content') || str('text') || str('note') || str('item'),
            tags: parseTagsInput(str('tags')),
            source: str('source') || 'ios-shortcut',
            file: uploadedFile,
        }
    }

    if (ct.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(await c.req.text())
        const str = (key: string): string | null => {
            const v = params.get(key)
            return v && v.trim() ? v.trim() : null
        }

        return {
            title: str('title') || str('name'),
            url: str('url') || str('link'),
            content: str('content') || str('text') || str('note') || str('item'),
            tags: parseTagsInput(str('tags')),
            source: str('source') || 'ios-shortcut',
            file: null,
        }
    }

    if (ct.includes('application/json')) {
        const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
        const str = (key: string): string | null =>
            typeof body[key] === 'string' && (body[key] as string).trim() ? (body[key] as string).trim() : null

        return {
            title: str('title') || str('name'),
            url: str('url') || str('link'),
            content: str('content') || str('text') || str('note') || str('item'),
            tags: parseTagsInput(body.tags),
            source: str('source') || 'ios-shortcut',
            file: null,
        }
    }

    // Raw text/plain or urlencoded fallback (super forgiving for Apple Shortcuts)
    const rawText = (await c.req.text()).trim()
    return {
        title: null,
        url: null,
        content: rawText || null,
        tags: [],
        source: 'ios-shortcut',
        file: null,
    }
}

export function createInboxApp(db: DbClient, options: CreateInboxAppOptions = {}) {
    const app = new Hono()

    // Token-authenticated Share Sheet ingestion endpoint (POST /api/inbox or /api/inbox/share)
    const handleShareIngest = async (c: Context) => {
        const provided = extractBearerToken(
            c.req.header('authorization'),
            c.req.header('x-inbox-token'),
        )
        const ok = await verifyInboxToken(db, provided)
        if (!ok) {
            return c.json({ error: 'Unauthorized: missing or invalid Bearer token.' }, 401)
        }

        try {
            const parsed = await parseIncomingShareRequest(c)
            if (!parsed.url && !parsed.content && !parsed.title && !parsed.file) {
                return c.json({ error: 'Empty payload: send a url, text, or file.' }, 400)
            }

            const item = await createInboxItem(db, {
                ...parsed,
                inboxDir: options.inboxDir,
                fetchFn: options.fetchFn,
                skipMetadataFetch: options.skipMetadataFetch,
            })

            const label = item.title || item.url || item.kind
            return c.json(
                {
                    ok: true,
                    message: `Saved ${item.kind}: ${label}`,
                    item,
                },
                201,
            )
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to save shared item'
            console.error('[inbox] share ingest failed:', err)
            return c.json({ error: message }, 500)
        }
    }

    app.post('/', handleShareIngest)
    app.post('/share', handleShareIngest)

    // Web UI endpoints (local / tailnet WolfDrive dashboard)
    app.get('/items', async (c) => {
        const kind = c.req.query('kind') || 'all'
        const archived = c.req.query('archived') === 'true'
        const q = c.req.query('q') || ''
        const rawLimit = Number(c.req.query('limit') || 200)
        const limit = Number.isFinite(rawLimit) ? rawLimit : 200
        const result = await listInboxItems(db, { kind, archived, q, limit })
        return c.json(result)
    })

    app.post('/items', async (c) => {
        try {
            const parsed = await parseIncomingShareRequest(c)
            if (!parsed.url && !parsed.content && !parsed.title && !parsed.file) {
                return c.json({ error: 'Provide a URL, text note, or file.' }, 400)
            }
            const item = await createInboxItem(db, {
                ...parsed,
                source: 'web',
                inboxDir: options.inboxDir,
                fetchFn: options.fetchFn,
                skipMetadataFetch: options.skipMetadataFetch,
            })
            return c.json(item, 201)
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to create inbox item'
            return c.json({ error: message }, 500)
        }
    })

    app.patch('/items/:id', async (c) => {
        const body = await c.req.json().catch(() => ({})) as {
            title?: string | null
            url?: string | null
            content?: string | null
            tags?: string[]
            isPinned?: boolean
            isArchived?: boolean
        }
        const updated = await updateInboxItem(db, c.req.param('id'), body)
        if (!updated) return c.json({ error: 'Item not found' }, 404)
        return c.json(updated)
    })

    app.delete('/items/:id', async (c) => {
        const deleted = await deleteInboxItem(db, c.req.param('id'), options.inboxDir)
        if (!deleted) return c.json({ error: 'Item not found' }, 404)
        return c.json({ deleted: true })
    })

    app.get('/items/:id/file', async (c) => {
        const result = await readInboxItemFile(db, c.req.param('id'), options.inboxDir)
        if (!result) return c.json({ error: 'File not found' }, 404)
        return new Response(new Uint8Array(result.bytes), {
            headers: {
                'Content-Type': result.mimeType,
                'Content-Disposition': `inline; filename="${result.filename.replace(/"/g, '')}"`,
                'Cache-Control': 'public, max-age=31536000, immutable',
            },
        })
    })

    app.get('/token', async (c) => {
        const info = await getOrCreateInboxToken(db)
        return c.json(info)
    })

    app.post('/token/regenerate', async (c) => {
        const info = await regenerateInboxToken(db)
        return c.json(info)
    })

    return app
}
