import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { parseFile } from 'music-metadata'
import { artworkBlobs, audioProfiles, entityArtwork, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { isGenericAlbumArtist, parsePathAudioFallback } from './audioMetadata'

type DbClient = typeof defaultDb

export type ArtworkSource =
    | 'embedded'
    | 'folder'
    | 'coverartarchive'
    | 'itunes'
    | 'deezer'
    | 'fanart'
    | 'ai'
    | 'upload'
    | 'mosaic'

export type ArtworkEntityType = 'track' | 'album' | 'artist' | 'playlist'
export type ArtworkRole = 'cover' | 'portrait' | 'banner' | 'back' | 'disc'

export const DEFAULT_ARTWORK_DIR = process.env.ARTWORK_DIR || './data/artwork'
export const SIZE_BUCKETS = [128, 256, 512, 1024] as const
export type SizeBucket = (typeof SIZE_BUCKETS)[number]

const PREWARM_BUCKETS: readonly SizeBucket[] = [256, 512]
const FOLDER_ART_PRIORITY = [
    'cover.jpg',
    'cover.jpeg',
    'cover.png',
    'cover.webp',
    'folder.jpg',
    'folder.jpeg',
    'folder.png',
    'folder.webp',
    'front.jpg',
    'front.jpeg',
    'front.png',
    'front.webp',
    'album.jpg',
    'album.jpeg',
    'album.png',
] as const

export interface ArtworkJobStatus {
    running: boolean
    phase: 'idle' | 'extracting' | 'prewarming' | 'completed' | 'cancelled' | 'error'
    totalTracks: number
    processedTracks: number
    extractedTracks: number
    skippedTracks: number
    missingTracks: number
    uniqueBlobsCreated: number
    thumbnailsWarmed: number
    currentTrack: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface ArtworkStats {
    uniqueBlobs: number
    totalBlobBytes: number
    cachedTracks: number
    cachedAlbums: number
    cachedArtists: number
    cachedPlaylists: number
}

export interface TrackArtInput {
    id: string
    path: string
    relativePath: string
    filename: string
    audioArtist?: string | null
    audioAlbumArtist?: string | null
    audioAlbum?: string | null
}

export interface ServeArtOptions {
    size?: number | null
    ifNoneMatch?: string | null
    role?: ArtworkRole
}

function stableEntityId(prefix: string, key: string): string {
    const hash = createHash('sha256').update(key.toLowerCase()).digest('hex').slice(0, 16)
    return `${prefix}_${hash}`
}

/**
 * Mirrors OpenSubsonic's album & artist ID computation so entity_artwork rows
 * match `al_*` and `ar_*` IDs requested by Amperfy and other Subsonic clients.
 */
export function computeTrackEntityIds(track: Pick<
    TrackArtInput,
    'relativePath' | 'filename' | 'audioArtist' | 'audioAlbumArtist' | 'audioAlbum'
>): { albumId: string; artistId: string } {
    const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(track.relativePath, track.filename)
    const artist = track.audioArtist?.trim() || track.audioAlbumArtist?.trim() || fallbackArtist || 'Unknown Artist'
    const album = track.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
    const rawAlbumArtist = track.audioAlbumArtist?.trim() || ''
    const specificAlbumArtist = !isGenericAlbumArtist(rawAlbumArtist) ? rawAlbumArtist : ''
    const albumKey = specificAlbumArtist ? `${specificAlbumArtist}::${album}` : `album::${album}`
    return {
        albumId: stableEntityId('al', albumKey),
        artistId: stableEntityId('ar', artist),
    }
}

export function normalizeSizeBucket(requestedSize?: number | null): SizeBucket | null {
    if (requestedSize === null || requestedSize === undefined || !Number.isFinite(requestedSize)) {
        return null
    }
    const clamped = Math.trunc(requestedSize)
    if (clamped <= 0) return null
    for (const bucket of SIZE_BUCKETS) {
        if (clamped <= bucket) return bucket
    }
    return null
}

export function detectImageMime(bytes: Uint8Array, fallbackMime?: string | null): { mimeType: string; ext: string } {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return { mimeType: 'image/jpeg', ext: 'jpg' }
    }
    if (
        bytes.length >= 8
        && bytes[0] === 0x89
        && bytes[1] === 0x50
        && bytes[2] === 0x4e
        && bytes[3] === 0x47
    ) {
        return { mimeType: 'image/png', ext: 'png' }
    }
    if (
        bytes.length >= 12
        && bytes[0] === 0x52
        && bytes[1] === 0x49
        && bytes[2] === 0x46
        && bytes[3] === 0x46
        && bytes[8] === 0x57
        && bytes[9] === 0x45
        && bytes[10] === 0x42
        && bytes[11] === 0x50
    ) {
        return { mimeType: 'image/webp', ext: 'webp' }
    }
    if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
        return { mimeType: 'image/gif', ext: 'gif' }
    }

    const lower = (fallbackMime || '').trim().toLowerCase()
    if (lower === 'image/png' || lower === 'png') return { mimeType: 'image/png', ext: 'png' }
    if (lower === 'image/webp' || lower === 'webp') return { mimeType: 'image/webp', ext: 'webp' }
    if (lower === 'image/gif' || lower === 'gif') return { mimeType: 'image/gif', ext: 'gif' }
    return { mimeType: 'image/jpeg', ext: 'jpg' }
}

/**
 * Lightweight header parser for PNG, JPEG, GIF, and WebP dimensions.
 * Avoids spawning a subprocess per image during library extraction.
 */
export function parseImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
    // PNG: IHDR width/height at bytes 16..24 (big-endian uint32)
    if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const width = view.getUint32(16, false)
        const height = view.getUint32(20, false)
        if (width > 0 && height > 0) return { width, height }
    }

    // GIF: logical screen width/height at bytes 6..10 (little-endian uint16)
    if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const width = view.getUint16(6, true)
        const height = view.getUint16(8, true)
        if (width > 0 && height > 0) return { width, height }
    }

    // JPEG: scan SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15 markers
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        let offset = 2
        while (offset + 4 <= bytes.length) {
            if (bytes[offset] !== 0xff) {
                offset += 1
                continue
            }
            while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
            if (offset >= bytes.length) break
            const marker = bytes[offset]!
            offset += 1
            if (marker === 0xd9 || marker === 0xda) break // EOI or SOS
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue // standalone markers
            if (offset + 2 > bytes.length) break
            const segmentLen = (bytes[offset]! << 8) | bytes[offset + 1]!
            if (segmentLen < 2 || offset + segmentLen > bytes.length) break
            const isSof = (marker >= 0xc0 && marker <= 0xc3)
                || (marker >= 0xc5 && marker <= 0xc7)
                || (marker >= 0xc9 && marker <= 0xcb)
                || (marker >= 0xcd && marker <= 0xcf)
            if (isSof && segmentLen >= 7) {
                const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!
                const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!
                if (width > 0 && height > 0) return { width, height }
            }
            offset += segmentLen
        }
    }

    // WebP: VP8X / VP8 / VP8L chunks
    if (
        bytes.length >= 30
        && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
        const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
        if (chunk === 'VP8X' && bytes.length >= 30) {
            const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
            const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
            if (width > 0 && height > 0) return { width, height }
        } else if (chunk === 'VP8 ' && bytes.length >= 30) {
            const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff
            const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff
            if (width > 0 && height > 0) return { width, height }
        } else if (chunk === 'VP8L' && bytes.length >= 25) {
            const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)
            const width = (bits & 0x3fff) + 1
            const height = ((bits >> 14) & 0x3fff) + 1
            if (width > 0 && height > 0) return { width, height }
        }
    }

    return null
}

function findFolderArtFile(albumDir: string): string | null {
    try {
        const entries = readdirSync(albumDir)
        const byLower = new Map<string, string>()
        for (const name of entries) {
            byLower.set(name.toLowerCase(), name)
        }
        for (const candidate of FOLDER_ART_PRIORITY) {
            const actual = byLower.get(candidate)
            if (actual) return join(albumDir, actual)
        }
    } catch {
        return null
    }
    return null
}

function mimeFromFilePath(filePath: string): string {
    const ext = extname(filePath).toLowerCase()
    if (ext === '.png') return 'image/png'
    if (ext === '.webp') return 'image/webp'
    if (ext === '.gif') return 'image/gif'
    return 'image/jpeg'
}

export function createArtworkManager(
    db: DbClient,
    options: {
        userId?: string
        artworkDir?: string
        ffmpegPath?: string
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const artworkDir = options.artworkDir ?? DEFAULT_ARTWORK_DIR
    const origDir = join(artworkDir, 'orig')
    const cacheDir = join(artworkDir, 'cache')
    const ffmpegBin = options.ffmpegPath ?? 'ffmpeg'

    mkdirSync(origDir, { recursive: true })
    mkdirSync(cacheDir, { recursive: true })

    const inFlightResizes = new Map<string, Promise<string | null>>()
    let abortController: AbortController | null = null

    const status: ArtworkJobStatus = {
        running: false,
        phase: 'idle',
        totalTracks: 0,
        processedTracks: 0,
        extractedTracks: 0,
        skippedTracks: 0,
        missingTracks: 0,
        uniqueBlobsCreated: 0,
        thumbnailsWarmed: 0,
        currentTrack: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function origPathFor(hash: string, ext: string): string {
        return join(origDir, hash.slice(0, 2), `${hash}.${ext}`)
    }

    function cachePathFor(hash: string, size: SizeBucket): string {
        return join(cacheDir, `${hash}_${size}.jpg`)
    }

    function atomicWrite(targetPath: string, data: Uint8Array): void {
        mkdirSync(dirname(targetPath), { recursive: true })
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
        try {
            writeFileSync(tmpPath, data)
            renameSync(tmpPath, targetPath)
        } catch (err) {
            try {
                if (existsSync(tmpPath)) unlinkSync(tmpPath)
            } catch {
                // ignore cleanup failure
            }
            throw err
        }
    }

    async function storeBlob(
        rawBytes: Uint8Array | Buffer,
        hintMime: string | null | undefined,
        source: ArtworkSource,
    ): Promise<{ hash: string; mimeType: string; ext: string; width: number | null; height: number | null; created: boolean }> {
        const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes)
        const hash = createHash('sha256').update(bytes).digest('hex')
        const { mimeType, ext } = detectImageMime(bytes, hintMime)
        const targetPath = origPathFor(hash, ext)

        const [existing] = await db
            .select()
            .from(artworkBlobs)
            .where(eq(artworkBlobs.hash, hash))
            .limit(1)

        if (existing) {
            const existingPath = origPathFor(existing.hash, existing.ext)
            if (!existsSync(existingPath)) {
                atomicWrite(existingPath, bytes)
            }
            return {
                hash: existing.hash,
                mimeType: existing.mimeType,
                ext: existing.ext,
                width: existing.width ?? null,
                height: existing.height ?? null,
                created: false,
            }
        }

        atomicWrite(targetPath, bytes)
        const dims = parseImageDimensions(bytes)

        await db
            .insert(artworkBlobs)
            .values({
                hash,
                mimeType,
                ext,
                width: dims?.width ?? null,
                height: dims?.height ?? null,
                byteSize: bytes.byteLength,
                source,
            })
            .onConflictDoNothing()

        return {
            hash,
            mimeType,
            ext,
            width: dims?.width ?? null,
            height: dims?.height ?? null,
            created: true,
        }
    }

    async function linkEntityArtwork(
        entityType: ArtworkEntityType,
        entityId: string,
        blobHash: string,
        source: ArtworkSource,
        opts: {
            role?: ArtworkRole
            respectLock?: boolean
            overwriteExisting?: boolean
            isLocked?: boolean
        } = {},
    ): Promise<boolean> {
        const role: ArtworkRole = opts.role ?? 'cover'
        const respectLock = opts.respectLock ?? true
        const overwriteExisting = opts.overwriteExisting ?? true
        const id = `${entityType}:${entityId}:${role}`

        const [existing] = await db
            .select()
            .from(entityArtwork)
            .where(eq(entityArtwork.id, id))
            .limit(1)

        if (existing) {
            if (respectLock && existing.isLocked) return false
            if (!overwriteExisting) return false
            if (existing.blobHash === blobHash && existing.source === source && opts.isLocked === undefined) {
                return false
            }
            await db
                .update(entityArtwork)
                .set({
                    blobHash,
                    source,
                    isLocked: opts.isLocked ?? existing.isLocked,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(entityArtwork.id, id))
            return true
        }

        await db
            .insert(entityArtwork)
            .values({
                id,
                entityType,
                entityId,
                role,
                blobHash,
                source,
                isLocked: opts.isLocked ?? false,
                updatedAt: new Date().toISOString(),
            })
            .onConflictDoNothing()
        return true
    }

    async function resizeWithFfmpeg(origPath: string, hash: string, size: SizeBucket): Promise<string | null> {
        const targetPath = cachePathFor(hash, size)
        if (existsSync(targetPath)) return targetPath

        const key = `${hash}_${size}`
        const pending = inFlightResizes.get(key)
        if (pending) return pending

        const work = (async (): Promise<string | null> => {
            const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp.jpg`
            try {
                const proc = Bun.spawn(
                    [
                        ffmpegBin,
                        '-v', 'error',
                        '-y',
                        '-i', origPath,
                        '-vf', `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease`,
                        '-frames:v', '1',
                        '-q:v', '3',
                        tmpPath,
                    ],
                    {
                        stdout: 'ignore',
                        stderr: 'pipe',
                    },
                )
                const exitCode = await proc.exited
                if (exitCode !== 0 || !existsSync(tmpPath)) {
                    try {
                        if (existsSync(tmpPath)) unlinkSync(tmpPath)
                    } catch {
                        // ignore
                    }
                    return null
                }
                renameSync(tmpPath, targetPath)
                return targetPath
            } catch {
                try {
                    if (existsSync(tmpPath)) unlinkSync(tmpPath)
                } catch {
                    // ignore
                }
                return null
            } finally {
                inFlightResizes.delete(key)
            }
        })()

        inFlightResizes.set(key, work)
        return work
    }

    async function serveBlob(
        blob: typeof artworkBlobs.$inferSelect,
        opts: ServeArtOptions = {},
    ): Promise<Response | null> {
        const origPath = origPathFor(blob.hash, blob.ext)
        if (!existsSync(origPath)) return null

        const requestedBucket = normalizeSizeBucket(opts.size)
        const shouldResize = requestedBucket !== null
            && !(blob.width && blob.height && Math.max(blob.width, blob.height) <= requestedBucket)

        if (shouldResize && requestedBucket !== null) {
            const resizedEtag = `"${blob.hash}-${requestedBucket}"`
            const cachedPath = cachePathFor(blob.hash, requestedBucket)
            if (opts.ifNoneMatch && opts.ifNoneMatch.trim() === resizedEtag && existsSync(cachedPath)) {
                return new Response(null, {
                    status: 304,
                    headers: {
                        ETag: resizedEtag,
                        'Cache-Control': 'private, max-age=604800',
                    },
                })
            }

            const resizedPath = await resizeWithFfmpeg(origPath, blob.hash, requestedBucket)
            if (resizedPath && existsSync(resizedPath)) {
                if (opts.ifNoneMatch && opts.ifNoneMatch.trim() === resizedEtag) {
                    return new Response(null, {
                        status: 304,
                        headers: {
                            ETag: resizedEtag,
                            'Cache-Control': 'private, max-age=604800',
                        },
                    })
                }
                const resizedFile = Bun.file(resizedPath)
                if (await resizedFile.exists()) {
                    return new Response(resizedFile, {
                        headers: {
                            'Content-Type': 'image/jpeg',
                            ETag: resizedEtag,
                            'Cache-Control': 'private, max-age=604800',
                        },
                    })
                }
            }
        }

        const origEtag = `"${blob.hash}-orig"`
        if (opts.ifNoneMatch && opts.ifNoneMatch.trim() === origEtag) {
            return new Response(null, {
                status: 304,
                headers: {
                    ETag: origEtag,
                    'Cache-Control': 'private, max-age=604800',
                },
            })
        }

        const file = Bun.file(origPath)
        if (!(await file.exists())) return null

        return new Response(file, {
            headers: {
                'Content-Type': blob.mimeType,
                ETag: origEtag,
                'Cache-Control': 'private, max-age=604800',
            },
        })
    }

    async function getEntityBlob(
        entityType: ArtworkEntityType,
        entityId: string,
        role: ArtworkRole = 'cover',
    ): Promise<typeof artworkBlobs.$inferSelect | null> {
        const [row] = await db
            .select({ blob: artworkBlobs })
            .from(entityArtwork)
            .innerJoin(artworkBlobs, eq(entityArtwork.blobHash, artworkBlobs.hash))
            .where(and(
                eq(entityArtwork.entityType, entityType),
                eq(entityArtwork.entityId, entityId),
                eq(entityArtwork.role, role),
            ))
            .limit(1)
        return row?.blob ?? null
    }

    async function serveEntityArt(
        entityType: ArtworkEntityType,
        entityId: string,
        opts: ServeArtOptions = {},
    ): Promise<Response | null> {
        const blob = await getEntityBlob(entityType, entityId, opts.role ?? 'cover')
        if (!blob) return null
        return serveBlob(blob, opts)
    }

    async function extractLocalArtForTrack(
        track: TrackArtInput,
        opts: {
            force?: boolean
            folderCache?: Map<string, { hash: string; created: boolean } | null>
        } = {},
    ): Promise<{
        blobHash: string | null
        source: 'embedded' | 'folder' | null
        created: boolean
    }> {
        let blobHash: string | null = null
        let source: 'embedded' | 'folder' | null = null
        let created = false

        // 1. Try embedded artwork from the audio file
        try {
            const parsed = await parseFile(track.path, { duration: false, skipCovers: false })
            const picture = parsed.common.picture?.[0]
            if (picture && picture.data && picture.data.length > 0) {
                const stored = await storeBlob(picture.data, picture.format, 'embedded')
                blobHash = stored.hash
                source = 'embedded'
                created = stored.created
            }
        } catch {
            // Fall through to folder sidecar check
        }

        // 2. Fall back to a folder cover image sitting alongside the track
        if (!blobHash) {
            const albumDir = dirname(track.path)
            if (opts.folderCache?.has(albumDir)) {
                const cached = opts.folderCache.get(albumDir)
                if (cached) {
                    blobHash = cached.hash
                    source = 'folder'
                }
            } else {
                const folderFile = findFolderArtFile(albumDir)
                if (folderFile) {
                    try {
                        const raw = new Uint8Array(await Bun.file(folderFile).arrayBuffer())
                        if (raw.byteLength > 0) {
                            const stored = await storeBlob(raw, mimeFromFilePath(folderFile), 'folder')
                            blobHash = stored.hash
                            source = 'folder'
                            created = stored.created
                            opts.folderCache?.set(albumDir, { hash: stored.hash, created: stored.created })
                        } else {
                            opts.folderCache?.set(albumDir, null)
                        }
                    } catch {
                        opts.folderCache?.set(albumDir, null)
                    }
                } else {
                    opts.folderCache?.set(albumDir, null)
                }
            }
        }

        if (!blobHash || !source) {
            return { blobHash: null, source: null, created: false }
        }

        const { albumId, artistId } = computeTrackEntityIds(track)
        await linkEntityArtwork('track', track.id, blobHash, source, {
            role: 'cover',
            respectLock: true,
            overwriteExisting: true,
        })
        await linkEntityArtwork('album', albumId, blobHash, source, {
            role: 'cover',
            respectLock: true,
            overwriteExisting: Boolean(opts.force),
        })
        await linkEntityArtwork('artist', artistId, blobHash, source, {
            role: 'cover',
            respectLock: true,
            overwriteExisting: false,
        })

        // Keep audio_profiles art flags in sync if a profile row already exists
        await db
            .update(audioProfiles)
            .set({
                ...(source === 'embedded' ? { hasEmbeddedArt: true } : { hasFolderArt: true }),
                updatedAt: new Date().toISOString(),
            })
            .where(eq(audioProfiles.fileId, track.id))

        return { blobHash, source, created }
    }

    async function serveOrExtractTrackArt(
        track: TrackArtInput,
        opts: ServeArtOptions = {},
    ): Promise<Response | null> {
        // 1. Direct track cache hit
        const trackRes = await serveEntityArt('track', track.id, opts)
        if (trackRes) return trackRes

        // 2. Album-level cache hit (e.g. album art already extracted or fetched)
        const { albumId } = computeTrackEntityIds(track)
        const albumRes = await serveEntityArt('album', albumId, opts)
        if (albumRes) return albumRes

        // 3. Extract on demand from embedded tags / folder sidecar, cache, and serve
        const extracted = await extractLocalArtForTrack(track)
        if (!extracted.blobHash) return null
        return serveEntityArt('track', track.id, opts)
    }

    async function getStats(): Promise<ArtworkStats> {
        const [blobAgg, entityRows] = await Promise.all([
            db
                .select({
                    count: sql<number>`count(*)`,
                    totalBytes: sql<number>`coalesce(sum(${artworkBlobs.byteSize}), 0)`,
                })
                .from(artworkBlobs),
            db
                .select({
                    entityType: entityArtwork.entityType,
                    count: sql<number>`count(*)`,
                })
                .from(entityArtwork)
                .groupBy(entityArtwork.entityType),
        ])

        const byType = new Map(entityRows.map((r) => [r.entityType, Number(r.count ?? 0)]))
        return {
            uniqueBlobs: Number(blobAgg[0]?.count ?? 0),
            totalBlobBytes: Number(blobAgg[0]?.totalBytes ?? 0),
            cachedTracks: byType.get('track') ?? 0,
            cachedAlbums: byType.get('album') ?? 0,
            cachedArtists: byType.get('artist') ?? 0,
            cachedPlaylists: byType.get('playlist') ?? 0,
        }
    }

    function getStatus(): ArtworkJobStatus {
        return { ...status }
    }

    function cancel(): ArtworkJobStatus {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort()
        }
        return getStatus()
    }

    async function runExtraction(opts: { force: boolean; prewarmThumbnails: boolean }, signal: AbortSignal) {
        try {
            const tracks = await db
                .select({
                    id: mediaFiles.id,
                    path: mediaFiles.path,
                    relativePath: mediaFiles.relativePath,
                    filename: mediaFiles.filename,
                    audioArtist: mediaFiles.audioArtist,
                    audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    audioAlbum: mediaFiles.audioAlbum,
                })
                .from(mediaFiles)
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

            const existingTrackLinks = new Set(
                (await db
                    .select({ entityId: entityArtwork.entityId })
                    .from(entityArtwork)
                    .where(and(eq(entityArtwork.entityType, 'track'), eq(entityArtwork.role, 'cover')))
                ).map((r) => r.entityId),
            )

            status.totalTracks = tracks.length
            status.phase = 'extracting'

            const folderCache = new Map<string, { hash: string; created: boolean } | null>()
            const touchedHashes = new Set<string>()

            for (const track of tracks) {
                if (signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }

                status.currentTrack = track.relativePath || track.filename

                if (!opts.force && existingTrackLinks.has(track.id)) {
                    status.skippedTracks += 1
                    status.processedTracks += 1
                    continue
                }

                const result = await extractLocalArtForTrack(track, {
                    force: opts.force,
                    folderCache,
                })

                if (result.blobHash) {
                    status.extractedTracks += 1
                    if (result.created) status.uniqueBlobsCreated += 1
                    touchedHashes.add(result.blobHash)
                } else {
                    status.missingTracks += 1
                }
                status.processedTracks += 1
            }

            if (opts.prewarmThumbnails && !signal.aborted) {
                status.phase = 'prewarming'
                status.currentTrack = null

                const blobs = await db.select().from(artworkBlobs)
                for (const blob of blobs) {
                    if (signal.aborted) {
                        status.phase = 'cancelled'
                        return
                    }
                    const origPath = origPathFor(blob.hash, blob.ext)
                    if (!existsSync(origPath)) continue

                    for (const bucket of PREWARM_BUCKETS) {
                        if (signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                        if (blob.width && blob.height && Math.max(blob.width, blob.height) <= bucket) {
                            continue
                        }
                        if (existsSync(cachePathFor(blob.hash, bucket))) continue
                        const resized = await resizeWithFfmpeg(origPath, blob.hash, bucket)
                        if (resized) status.thumbnailsWarmed += 1
                    }
                }
            }

            status.phase = 'completed'
        } catch (err) {
            status.phase = 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
        } finally {
            status.running = false
            status.currentTrack = null
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(opts: { force?: boolean; prewarmThumbnails?: boolean } = {}): { started: boolean; status: ArtworkJobStatus } {
        if (status.running) {
            return { started: false, status: getStatus() }
        }

        abortController = new AbortController()
        status.running = true
        status.phase = 'extracting'
        status.totalTracks = 0
        status.processedTracks = 0
        status.extractedTracks = 0
        status.skippedTracks = 0
        status.missingTracks = 0
        status.uniqueBlobsCreated = 0
        status.thumbnailsWarmed = 0
        status.currentTrack = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null

        void runExtraction(
            {
                force: Boolean(opts.force),
                prewarmThumbnails: opts.prewarmThumbnails ?? true,
            },
            abortController.signal,
        )

        return { started: true, status: getStatus() }
    }

    async function unlinkEntityArtwork(
        entityType: ArtworkEntityType,
        entityId: string,
        opts: { role?: ArtworkRole; onlySource?: ArtworkSource } = {},
    ): Promise<void> {
        const role: ArtworkRole = opts.role ?? 'cover'
        const conditions = [
            eq(entityArtwork.entityType, entityType),
            eq(entityArtwork.entityId, entityId),
            eq(entityArtwork.role, role),
        ]
        if (opts.onlySource) {
            conditions.push(eq(entityArtwork.source, opts.onlySource))
        }
        await db.delete(entityArtwork).where(and(...conditions))
    }

    async function prewarmBlobThumbnails(
        hash: string,
        ext: string,
        width: number | null,
        height: number | null,
        signal?: AbortSignal,
    ): Promise<number> {
        const origPath = origPathFor(hash, ext)
        if (!existsSync(origPath)) return 0
        let warmed = 0
        for (const bucket of PREWARM_BUCKETS) {
            if (signal?.aborted) break
            if (width && height && Math.max(width, height) <= bucket) continue
            if (existsSync(cachePathFor(hash, bucket))) continue
            const resized = await resizeWithFfmpeg(origPath, hash, bucket)
            if (resized) warmed += 1
        }
        return warmed
    }

    return {
        artworkDir,
        origPathFor,
        cachePathFor,
        storeBlob,
        linkEntityArtwork,
        unlinkEntityArtwork,
        getEntityBlob,
        serveEntityArt,
        extractLocalArtForTrack,
        serveOrExtractTrackArt,
        prewarmBlobThumbnails,
        getStats,
        getStatus,
        start,
        cancel,
        runSync: async (opts: { force?: boolean; prewarmThumbnails?: boolean } = {}) => {
            const controller = new AbortController()
            status.running = true
            status.totalTracks = 0
            status.processedTracks = 0
            status.extractedTracks = 0
            status.skippedTracks = 0
            status.missingTracks = 0
            status.uniqueBlobsCreated = 0
            status.thumbnailsWarmed = 0
            status.startedAt = new Date().toISOString()
            status.finishedAt = null
            status.lastError = null
            await runExtraction(
                {
                    force: Boolean(opts.force),
                    prewarmThumbnails: opts.prewarmThumbnails ?? true,
                },
                controller.signal,
            )
            return getStatus()
        },
    }
}

export type ArtworkManager = ReturnType<typeof createArtworkManager>
