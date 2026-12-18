import { Hono, type Context } from 'hono'
import type { db as defaultDb } from '../db'
import {
    createInboxItem,
    deleteInboxItem,
    extractBearerToken,
    fileInboxItem,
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
    inboxLibraryDir?: string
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

    // Raw binary upload (e.g., iOS Shortcuts Request Body = "File" sending image/jpeg, image/png, application/pdf, etc.)
    const isExplicitBinaryCt =
        ct.startsWith('image/') ||
        ct.startsWith('audio/') ||
        ct.startsWith('video/') ||
        ct.includes('application/pdf') ||
        ct.includes('application/octet-stream')

    const rawBytes = Buffer.from(await c.req.arrayBuffer())
    const detected = detectRawBinaryMagic(rawBytes)

    if ((isExplicitBinaryCt || detected) && rawBytes.byteLength > 0) {
        const mimeType = detected?.mimeType || ct.split(';')[0]?.trim() || 'application/octet-stream'
        const ext = detected?.ext || extFromMime(mimeType)
        const dispName = extractDispositionFilename(c.req.header('content-disposition'))
        const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)
        const prefix = mimeType.startsWith('image/') ? 'photo' : 'file'
        const fallbackFilename = `${prefix}-${stamp}${ext}`
        return {
            title: dispName ? dispName.replace(/\.[^.]+$/, '') : `${prefix === 'photo' ? 'Photo' : 'File'} ${stamp}`,
            url: null,
            content: null,
            tags: [],
            source: 'ios-shortcut',
            file: {
                bytes: rawBytes,
                filename: dispName || fallbackFilename,
                mimeType,
            },
        }
    }

    // Raw text/plain fallback (super forgiving for Apple Shortcuts)
    const rawText = rawBytes.toString('utf8').trim()
    return {
        title: null,
        url: null,
        content: rawText || null,
        tags: [],
        source: 'ios-shortcut',
        file: null,
    }
}

function detectRawBinaryMagic(bytes: Buffer): { mimeType: string; ext: string } | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return { mimeType: 'image/jpeg', ext: '.jpg' }
    }
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return { mimeType: 'image/png', ext: '.png' }
    }
    if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
        return { mimeType: 'image/gif', ext: '.gif' }
    }
    if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
        return { mimeType: 'image/webp', ext: '.webp' }
    }
    if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
        const brand = bytes.subarray(8, 12).toString('ascii').toLowerCase()
        if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) {
            return { mimeType: 'image/heic', ext: '.heic' }
        }
    }
    if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
        return { mimeType: 'application/pdf', ext: '.pdf' }
    }
    return null
}

function extFromMime(mime: string): string {
    if (mime === 'image/jpeg') return '.jpg'
    if (mime === 'image/png') return '.png'
    if (mime === 'image/webp') return '.webp'
    if (mime === 'image/gif') return '.gif'
    if (mime === 'image/heic' || mime === 'image/heif') return '.heic'
    if (mime === 'application/pdf') return '.pdf'
    return '.bin'
}

function extractDispositionFilename(header: string | undefined): string | null {
    if (!header) return null
    const m = header.match(/filename="?([^";]+)"?/i)
    return m?.[1]?.trim() || null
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

    app.post('/items/:id/file', async (c) => {
        try {
            const body = await c.req.json().catch(() => ({})) as {
                target?: 'bookmarks' | 'library'
                categoryId?: string | null
                folder?: string | null
                title?: string | null
                tags?: string[] | string
                asMarkdown?: boolean
            }
            const target = body.target === 'bookmarks' ? 'bookmarks' : 'library'
            const tags = body.tags !== undefined ? parseTagsInput(body.tags) : undefined
            const result = await fileInboxItem(db, c.req.param('id'), {
                target,
                categoryId: body.categoryId ?? null,
                folder: body.folder ?? null,
                title: body.title,
                tags,
                asMarkdown: body.asMarkdown,
                inboxDir: options.inboxDir,
                inboxLibraryDir: options.inboxLibraryDir,
            })
            if (!result) return c.json({ error: 'Item not found' }, 404)
            return c.json(result)
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to file item'
            return c.json({ error: message }, 400)
        }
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
