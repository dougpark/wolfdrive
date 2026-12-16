import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { cdScanPhotos } from '../db/schema'
import {
    addPhotosToCdScan,
    analyzeAndSaveCdScan,
    deleteCdPhoto,
    deleteCdScan,
    getAlbumCdPhotos,
    getAlbumCdPhotosByTrackFileId,
    getCdScanDetail,
    linkCdScanToAlbum,
    listCdScans,
    listLocalAlbumsForLinking,
    listVisionModels,
    normalizeViewType,
    readCdPhotoBytes,
    rematchCdScan,
} from '../services/cdPhotoChecker'
import type { CdPhotoViewType } from '../types/cdCheck'

type DbClient = typeof defaultDb

export interface CreateCdCheckAppOptions {
    photosDir?: string
    ollamaBaseUrl?: string
    fetchFn?: typeof fetch
}

function isFileLike(value: unknown): value is File {
    return typeof value === 'object' && value !== null && typeof (value as File).arrayBuffer === 'function'
}

export function createCdCheckApp(db: DbClient, options: CreateCdCheckAppOptions = {}) {
    const app = new Hono()

    app.get('/models', async (c) => {
        const result = await listVisionModels(options.ollamaBaseUrl)
        return c.json(result)
    })

    app.get('/scans', async (c) => {
        const rawLimit = Number(c.req.query('limit') || 50)
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.round(rawLimit), 1), 200) : 50
        const scans = await listCdScans(db, limit)
        return c.json({ scans })
    })

    app.get('/scans/:id', async (c) => {
        const detail = await getCdScanDetail(db, c.req.param('id'))
        if (!detail) return c.json({ error: 'Scan not found' }, 404)
        return c.json(detail)
    })

    app.post('/analyze', async (c) => {
        try {
            const form = await c.req.formData()
            const rawFiles = form.getAll('photos')
            const singleFile = form.get('photo')
            const files: File[] = []
            for (const entry of rawFiles) {
                if (isFileLike(entry) && entry.size > 0) files.push(entry)
            }
            if (files.length === 0 && isFileLike(singleFile) && singleFile.size > 0) {
                files.push(singleFile)
            }

            if (files.length === 0) {
                return c.json({ error: 'Upload at least one CD photo (field "photos").' }, 400)
            }
            if (files.length > 6) {
                return c.json({ error: 'Upload at most 6 photos per scan.' }, 400)
            }

            const rawViewHints = form.getAll('viewTypes').map((v) => normalizeViewType(typeof v === 'string' ? v : ''))
            const model = typeof form.get('model') === 'string' ? String(form.get('model')).trim() : undefined
            const preferredAlbumIdRaw = form.get('albumId')
            const preferredAlbumId = typeof preferredAlbumIdRaw === 'string' && preferredAlbumIdRaw.trim()
                ? preferredAlbumIdRaw.trim()
                : null

            const photos = await Promise.all(
                files.map(async (f, i) => ({
                    bytes: Buffer.from(await f.arrayBuffer()),
                    filename: f.name || `cd-photo-${i + 1}.jpg`,
                    viewTypeHint: rawViewHints[i],
                })),
            )

            const detail = await analyzeAndSaveCdScan(db, {
                photos,
                model,
                preferredAlbumId,
                photosDir: options.photosDir,
                ollamaBaseUrl: options.ollamaBaseUrl,
                fetchFn: options.fetchFn,
            })

            return c.json(detail, 201)
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to analyze CD photo'
            console.error('[cd-check] analyze failed:', error)
            return c.json({ error: message }, 500)
        }
    })

    app.post('/scans/:id/rematch', async (c) => {
        const body = await c.req.json().catch(() => ({})) as {
            artist?: string | null
            albumTitle?: string | null
            linkedAlbumId?: string | null
            useMusicBrainz?: boolean
        }
        const detail = await rematchCdScan(db, c.req.param('id'), {
            artist: body.artist,
            albumTitle: body.albumTitle,
            linkedAlbumId: body.linkedAlbumId,
            useMusicBrainz: Boolean(body.useMusicBrainz),
            fetchFn: options.fetchFn,
        })
        if (!detail) return c.json({ error: 'Scan not found' }, 404)
        return c.json(detail)
    })

    app.patch('/scans/:id/link', async (c) => {
        const body = await c.req.json().catch(() => ({})) as { albumId?: string | null }
        const albumId = typeof body.albumId === 'string' && body.albumId.trim() ? body.albumId.trim() : null
        const detail = await linkCdScanToAlbum(db, c.req.param('id'), albumId)
        if (!detail) return c.json({ error: 'Scan not found' }, 404)
        return c.json(detail)
    })

    app.post('/scans/:id/photos', async (c) => {
        try {
            const form = await c.req.formData()
            const rawFiles = form.getAll('photos')
            const singleFile = form.get('photo')
            const files: File[] = []
            for (const entry of rawFiles) {
                if (isFileLike(entry) && entry.size > 0) files.push(entry)
            }
            if (files.length === 0 && isFileLike(singleFile) && singleFile.size > 0) {
                files.push(singleFile)
            }
            if (files.length === 0) {
                return c.json({ error: 'Upload at least one photo.' }, 400)
            }

            const viewTypeRaw = form.get('viewType')
            const defaultViewType: CdPhotoViewType = normalizeViewType(typeof viewTypeRaw === 'string' ? viewTypeRaw : 'unknown')
            const photos = await Promise.all(
                files.map(async (f, i) => ({
                    bytes: Buffer.from(await f.arrayBuffer()),
                    filename: f.name || `cd-extra-${i + 1}.jpg`,
                    viewType: defaultViewType,
                })),
            )

            const detail = await addPhotosToCdScan(db, c.req.param('id'), photos, options.photosDir)
            if (!detail) return c.json({ error: 'Scan not found' }, 404)
            return c.json(detail)
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to upload photo'
            return c.json({ error: message }, 500)
        }
    })

    app.patch('/photos/:photoId', async (c) => {
        const photoId = c.req.param('photoId')
        const body = await c.req.json().catch(() => ({})) as { viewType?: string }
        const viewType = normalizeViewType(body.viewType)
        const [existing] = await db.select().from(cdScanPhotos).where(eq(cdScanPhotos.id, photoId)).limit(1)
        if (!existing) return c.json({ error: 'Photo not found' }, 404)
        await db.update(cdScanPhotos).set({ viewType }).where(eq(cdScanPhotos.id, photoId))
        return c.json({ id: photoId, viewType })
    })

    app.delete('/photos/:photoId', async (c) => {
        const deleted = await deleteCdPhoto(db, c.req.param('photoId'), options.photosDir)
        if (!deleted) return c.json({ error: 'Photo not found' }, 404)
        return c.json({ deleted: true })
    })

    app.delete('/scans/:id', async (c) => {
        const deleted = await deleteCdScan(db, c.req.param('id'), options.photosDir)
        if (!deleted) return c.json({ error: 'Scan not found' }, 404)
        return c.json({ deleted: true })
    })

    app.get('/photos/:photoId/image', async (c) => {
        const result = await readCdPhotoBytes(db, c.req.param('photoId'), options.photosDir)
        if (!result) return c.json({ error: 'Photo not found' }, 404)
        return new Response(new Uint8Array(result.bytes), {
            headers: {
                'Content-Type': result.mimeType,
                'Cache-Control': 'public, max-age=31536000, immutable',
            },
        })
    })

    app.get('/albums', async (c) => {
        const q = c.req.query('q') || ''
        const albums = await listLocalAlbumsForLinking(db, q, 60)
        return c.json({ albums })
    })

    app.get('/albums/:albumId/photos', async (c) => {
        const result = await getAlbumCdPhotos(db, c.req.param('albumId'))
        return c.json(result)
    })

    app.get('/by-track/:fileId/photos', async (c) => {
        const result = await getAlbumCdPhotosByTrackFileId(db, c.req.param('fileId'))
        if (!result) return c.json({ error: 'Track not found' }, 404)
        return c.json(result)
    })

    return app
}
