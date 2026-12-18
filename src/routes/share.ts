import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { db as defaultDb } from '../db'
import {
    clearShareSession,
    createShareFileItem,
    createShareSession,
    createShareTextItem,
    DEFAULT_SHARE_DIR,
    DEFAULT_SHARE_MAX_FILE_BYTES,
    deleteShareItem,
    deleteShareSession,
    getShareItemFile,
    getShareSessionByIdOrSlug,
    isSafeInlineImageMime,
    listShareSessionItems,
    listShareSessions,
    renameShareSession,
    ShareBroadcaster,
    ShareError,
} from '../services/share'
import type { ShareSseEvent } from '../types/share'

type DbClient = typeof defaultDb

export interface CreateShareAppOptions {
    shareDir?: string
    maxFileBytes?: number
    broadcaster?: ShareBroadcaster
    heartbeatMs?: number
}

function contentDisposition(filename: string, disposition: 'inline' | 'attachment'): string {
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '')
    return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

function isFileLike(value: unknown): value is File {
    return typeof value === 'object' && value !== null && typeof (value as File).arrayBuffer === 'function'
}

export function createShareApp(db: DbClient, options: CreateShareAppOptions = {}) {
    const app = new Hono()
    const shareDir = options.shareDir ?? DEFAULT_SHARE_DIR
    const maxFileBytes = options.maxFileBytes ?? DEFAULT_SHARE_MAX_FILE_BYTES
    const broadcaster = options.broadcaster ?? new ShareBroadcaster()
    const heartbeatMs = options.heartbeatMs ?? 25_000

    app.get('/sessions', async (c) => {
        const result = await listShareSessions(db)
        return c.json(result)
    })

    app.post('/sessions', async (c) => {
        try {
            const body = await c.req.json<{ name?: unknown }>().catch(() => ({} as Record<string, unknown>))
            const name = typeof body.name === 'string' ? body.name : null
            const session = await createShareSession(db, { name })
            return c.json(session, 201)
        } catch (err) {
            if (err instanceof ShareError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to create session'
            return c.json({ error: message }, 500)
        }
    })

    app.patch('/sessions/:id', async (c) => {
        try {
            const body = await c.req.json<{ name?: unknown }>().catch(() => ({} as Record<string, unknown>))
            const name = typeof body.name === 'string' ? body.name : ''
            const updated = await renameShareSession(db, c.req.param('id'), name)
            if (!updated) return c.json({ error: 'Session not found' }, 404)
            broadcaster.publish(updated.id, { type: 'session_updated', session: updated })
            return c.json(updated)
        } catch (err) {
            if (err instanceof ShareError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to rename session'
            return c.json({ error: message }, 500)
        }
    })

    app.post('/sessions/:id/clear', async (c) => {
        const cleared = await clearShareSession(db, c.req.param('id'), shareDir)
        if (!cleared) return c.json({ error: 'Session not found' }, 404)
        broadcaster.publish(cleared.id, { type: 'session_cleared', sessionId: cleared.id })
        return c.json(cleared)
    })

    app.delete('/sessions/:id', async (c) => {
        try {
            const result = await deleteShareSession(db, c.req.param('id'), shareDir)
            if (!result.deleted) return c.json({ error: 'Session not found' }, 404)
            broadcaster.publish(result.sessionId, { type: 'session_deleted', sessionId: result.sessionId })
            return c.json({ deleted: true, sessionId: result.sessionId })
        } catch (err) {
            if (err instanceof ShareError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to delete session'
            return c.json({ error: message }, 500)
        }
    })

    app.get('/sessions/:idOrSlug/items', async (c) => {
        const result = await listShareSessionItems(db, c.req.param('idOrSlug'))
        if (!result) return c.json({ error: 'Session not found' }, 404)
        return c.json(result)
    })

    app.post('/sessions/:id/text', async (c) => {
        try {
            const body = await c.req.json<{ content?: unknown; senderLabel?: unknown }>().catch(() => ({} as Record<string, unknown>))
            const content = typeof body.content === 'string' ? body.content : ''
            const senderLabel = typeof body.senderLabel === 'string' ? body.senderLabel : null
            const item = await createShareTextItem(db, c.req.param('id'), { content, senderLabel })
            broadcaster.publish(item.sessionId, { type: 'item_added', sessionId: item.sessionId, item })
            return c.json(item, 201)
        } catch (err) {
            if (err instanceof ShareError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to share text'
            return c.json({ error: message }, 500)
        }
    })

    app.post('/sessions/:id/files', async (c) => {
        try {
            const form = await c.req.formData()
            const rawSender = form.get('senderLabel')
            const senderLabel = typeof rawSender === 'string' ? rawSender : null

            const files: File[] = []
            for (const [key, value] of form.entries()) {
                if ((key === 'file' || key === 'files') && isFileLike(value) && value.size > 0) {
                    files.push(value)
                }
            }
            if (files.length === 0) {
                for (const [, value] of form.entries()) {
                    if (isFileLike(value) && value.size > 0) {
                        files.push(value)
                    }
                }
            }
            if (files.length === 0) {
                return c.json({ error: 'No file provided' }, 400)
            }

            const sessionId = c.req.param('id')
            const createdItems = []
            for (const file of files) {
                const item = await createShareFileItem(db, sessionId, {
                    file,
                    senderLabel,
                    shareDir,
                    maxFileBytes,
                })
                broadcaster.publish(item.sessionId, { type: 'item_added', sessionId: item.sessionId, item })
                createdItems.push(item)
            }

            return c.json({ items: createdItems }, 201)
        } catch (err) {
            if (err instanceof ShareError) {
                return c.json({ error: err.message }, err.status as 400)
            }
            const message = err instanceof Error ? err.message : 'Failed to upload file'
            return c.json({ error: message }, 500)
        }
    })

    app.get('/items/:id/download', async (c) => {
        const info = await getShareItemFile(db, c.req.param('id'), shareDir)
        if (!info) return c.json({ error: 'File not found' }, 404)

        const wantsInline = c.req.query('inline') === '1' && isSafeInlineImageMime(info.mimeType)
        const disposition = wantsInline ? 'inline' : 'attachment'
        const bunFile = Bun.file(info.filePath)

        return new Response(bunFile, {
            headers: {
                'Content-Type': info.mimeType,
                'Content-Disposition': contentDisposition(info.originalFilename, disposition),
                'Content-Length': String(bunFile.size),
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': wantsInline ? 'private, max-age=3600' : 'no-store',
            },
        })
    })

    app.delete('/items/:id', async (c) => {
        const result = await deleteShareItem(db, c.req.param('id'), shareDir)
        if (!result.deleted || !result.sessionId) {
            return c.json({ error: 'Item not found' }, 404)
        }
        broadcaster.publish(result.sessionId, {
            type: 'item_deleted',
            sessionId: result.sessionId,
            itemId: result.itemId,
        })
        return c.json({ deleted: true, itemId: result.itemId })
    })

    app.get('/sessions/:idOrSlug/events', async (c) => {
        const session = await getShareSessionByIdOrSlug(db, c.req.param('idOrSlug'))
        if (!session) return c.json({ error: 'Session not found' }, 404)

        return streamSSE(c, async (stream) => {
            const sendEvent = async (event: ShareSseEvent) => {
                await stream.writeSSE({
                    event: event.type,
                    data: JSON.stringify(event),
                })
            }

            await sendEvent({ type: 'connected', sessionId: session.id })

            let closed = false
            const unsubscribe = broadcaster.subscribe(session.id, (event) => {
                if (closed) return
                void sendEvent(event).catch(() => {
                    closed = true
                })
            })

            const heartbeat = setInterval(() => {
                if (closed) return
                void stream.write(': ping\n\n').catch(() => {
                    closed = true
                })
            }, heartbeatMs)

            try {
                await new Promise<void>((resolvePromise) => {
                    stream.onAbort(() => {
                        closed = true
                        resolvePromise()
                    })
                })
            } finally {
                closed = true
                clearInterval(heartbeat)
                unsubscribe()
            }
        })
    })

    return app
}
