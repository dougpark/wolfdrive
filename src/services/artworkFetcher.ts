import { and, desc, eq, sql } from 'drizzle-orm'
import { artworkLookupLog, audioProfiles, entityArtwork, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { isGenericAlbumArtist, parsePathAudioFallback } from './audioMetadata'
import {
    computeTrackEntityIds,
    type ArtworkManager,
    type ArtworkSource,
} from './artworkStore'

type DbClient = typeof defaultDb

const USER_AGENT = 'WolfDrive/1.0 (https://github.com/dougpark/wolfdrive)'
const DEFAULT_REQUEST_DELAY_MS = 350
const DEFAULT_MB_DELAY_MS = 1200
const MIN_IMAGE_BYTES = 1024

export interface ArtworkFetchJobStatus {
    running: boolean
    phase: 'idle' | 'fetching_albums' | 'fetching_artists' | 'completed' | 'cancelled' | 'error'
    totalAlbums: number
    processedAlbums: number
    foundAlbums: number
    notFoundAlbums: number
    failedAlbums: number
    skippedAlbums: number
    totalArtists: number
    processedArtists: number
    foundArtists: number
    bySource: {
        coverartarchive: number
        itunes: number
        deezer: number
    }
    currentItem: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface ArtworkLookupStats {
    albumsFound: number
    albumsNotFound: number
    albumsError: number
    artistsFound: number
    artistsNotFound: number
    bySource: {
        coverartarchive: number
        itunes: number
        deezer: number
    }
}

export interface UnfindableAlbum {
    albumId: string
    displayName: string
    status: string
    errorMessage: string | null
    attemptedAt: string
}

interface AlbumTarget {
    albumId: string
    artistId: string
    artist: string
    album: string
    mbReleaseId: string | null
    trackIds: string[]
}

interface ArtistTarget {
    artistId: string
    artist: string
}

interface DownloadedImage {
    bytes: Uint8Array
    mimeType: string
    source: 'coverartarchive' | 'itunes' | 'deezer'
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve()
            return
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        const onAbort = () => {
            clearTimeout(timer)
            resolve()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

/**
 * Strips common rip/edition suffixes like "(Disc 1)", "[FLAC]", "(Remastered 2011)",
 * "(Deluxe Edition)" so online catalog searches match eclectic releases.
 */
export function cleanSearchTitle(raw: string): string {
    return raw
        .replace(/\[[^\]]*(?:flac|mp3|320|v0|cd\d*|disc\s*\d+|remaster|deluxe|bonus|vinyl|web|rip|edition)[^\]]*\]/gi, ' ')
        .replace(/\([^)]*(?:disc\s*\d+|cd\s*\d+|remaster\w*|deluxe|bonus\s+track|expanded|anniversary|special\s+edition|explicit|clean)[^)]*\)/gi, ' ')
        .replace(/\b(?:disc|cd)\s*\d+\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

export function normalizeForMatch(raw: string): string {
    return cleanSearchTitle(raw)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/['’`]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/^the\s+/, '')
        .trim()
}

function tokenize(normalized: string): string[] {
    return normalized.split(/\s+/).filter((t) => t.length > 0)
}

/**
 * Returns a 0..1 similarity score combining exact equality, prefix containment,
 * and token overlap so short subtitles or parentheticals don't cause false misses.
 */
export function matchScore(expectedRaw: string, candidateRaw: string): number {
    const a = normalizeForMatch(expectedRaw)
    const b = normalizeForMatch(candidateRaw)
    if (!a || !b) return 0
    if (a === b) return 1.0
    if (b.startsWith(a) || a.startsWith(b)) {
        const minLen = Math.min(a.length, b.length)
        const maxLen = Math.max(a.length, b.length)
        if (minLen >= 4) return 0.75 + 0.2 * (minLen / maxLen)
    }
    const tokensA = tokenize(a)
    const tokensB = new Set(tokenize(b))
    if (tokensA.length === 0 || tokensB.size === 0) return 0
    let overlap = 0
    for (const token of tokensA) {
        if (tokensB.has(token)) overlap += 1
    }
    const recall = overlap / tokensA.length
    const precision = overlap / tokensB.size
    if (overlap === 0) return 0
    return (2 * recall * precision) / (recall + precision)
}

export function isAlbumCandidateMatch(
    expectedArtist: string,
    expectedAlbum: string,
    candidateArtist: string,
    candidateAlbum: string,
): { matched: boolean; score: number } {
    const albumScore = matchScore(expectedAlbum, candidateAlbum)
    const genericArtist = isGenericAlbumArtist(expectedArtist)
    if (genericArtist) {
        return { matched: albumScore >= 0.72, score: albumScore }
    }
    const artistScore = matchScore(expectedArtist, candidateArtist)
    const combined = albumScore * 0.65 + artistScore * 0.35
    const matched = (albumScore >= 0.6 && artistScore >= 0.5)
        || (albumScore >= 0.85 && artistScore >= 0.35)
    return { matched, score: combined }
}

function isValidImageContent(contentType: string | null, bytes: Uint8Array): boolean {
    if (bytes.byteLength < MIN_IMAGE_BYTES) return false
    const ct = (contentType || '').toLowerCase()
    if (ct.startsWith('image/')) return true
    // Magic byte fallback in case a CDN omits Content-Type
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    const isWebp = bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45
    return isJpeg || isPng || isWebp
}

export function createArtworkFetcher(
    db: DbClient,
    artwork: ArtworkManager,
    options: {
        userId?: string
        fetchImpl?: typeof fetch
        requestDelayMs?: number
        mbDelayMs?: number
    } = {},
) {
    const userId = options.userId ?? 'usr_default'
    const fetchFn = options.fetchImpl ?? fetch
    const requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS
    const mbDelayMs = options.mbDelayMs ?? DEFAULT_MB_DELAY_MS
    let lastMbCallAt = 0
    let abortController: AbortController | null = null

    const status: ArtworkFetchJobStatus = {
        running: false,
        phase: 'idle',
        totalAlbums: 0,
        processedAlbums: 0,
        foundAlbums: 0,
        notFoundAlbums: 0,
        failedAlbums: 0,
        skippedAlbums: 0,
        totalArtists: 0,
        processedArtists: 0,
        foundArtists: 0,
        bySource: { coverartarchive: 0, itunes: 0, deezer: 0 },
        currentItem: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    async function fetchWithHeaders(
        url: string,
        signal?: AbortSignal,
        accept = 'application/json',
    ): Promise<Response | null> {
        try {
            const res = await fetchFn(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    Accept: accept,
                },
                redirect: 'follow',
                signal,
            })
            return res
        } catch {
            return null
        }
    }

    async function downloadImage(
        url: string,
        source: 'coverartarchive' | 'itunes' | 'deezer',
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        const res = await fetchWithHeaders(url, signal, 'image/*,*/*;q=0.8')
        if (!res || !res.ok) return null
        const buf = new Uint8Array(await res.arrayBuffer())
        const contentType = res.headers.get('content-type')
        if (!isValidImageContent(contentType, buf)) return null
        const mimeType = contentType?.split(';')[0]?.trim().toLowerCase() || 'image/jpeg'
        return { bytes: buf, mimeType, source }
    }

    async function fetchFromCoverArtArchive(
        kind: 'release' | 'release-group',
        mbid: string,
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        const cleanMbid = mbid.trim()
        if (!cleanMbid) return null
        const preferred = await downloadImage(
            `https://coverartarchive.org/${kind}/${encodeURIComponent(cleanMbid)}/front-1200`,
            'coverartarchive',
            signal,
        )
        if (preferred) return preferred
        return downloadImage(
            `https://coverartarchive.org/${kind}/${encodeURIComponent(cleanMbid)}/front`,
            'coverartarchive',
            signal,
        )
    }

    async function fetchAlbumFromItunes(
        artist: string,
        album: string,
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        const cleanAlbum = cleanSearchTitle(album)
        if (!cleanAlbum || cleanAlbum.toLowerCase() === 'unknown album') return null
        const generic = isGenericAlbumArtist(artist)
        const term = generic ? cleanAlbum : `${artist} ${cleanAlbum}`
        const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=10`
        const res = await fetchWithHeaders(url, signal)
        if (!res || !res.ok) return null

        const data = await res.json().catch(() => null) as {
            results?: {
                artistName?: string
                collectionName?: string
                artworkUrl100?: string
            }[]
        } | null
        const results = data?.results ?? []
        let best: { url: string; score: number } | null = null

        for (const item of results) {
            if (!item.artworkUrl100 || !item.collectionName) continue
            const check = isAlbumCandidateMatch(artist, album, item.artistName || '', item.collectionName)
            if (check.matched && (!best || check.score > best.score)) {
                best = { url: item.artworkUrl100, score: check.score }
            }
        }
        if (!best) return null

        const hiRes = best.url.replace(/\/\d+x\d+bb\./i, '/1000x1000bb.')
        const img = await downloadImage(hiRes, 'itunes', signal)
        if (img) return img
        const medRes = best.url.replace(/\/\d+x\d+bb\./i, '/600x600bb.')
        return downloadImage(medRes, 'itunes', signal)
    }

    async function fetchAlbumFromDeezer(
        artist: string,
        album: string,
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        const cleanAlbum = cleanSearchTitle(album)
        if (!cleanAlbum || cleanAlbum.toLowerCase() === 'unknown album') return null
        const generic = isGenericAlbumArtist(artist)
        const query = generic ? cleanAlbum : `${artist} ${cleanAlbum}`
        const url = `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=10`
        const res = await fetchWithHeaders(url, signal)
        if (!res || !res.ok) return null

        const data = await res.json().catch(() => null) as {
            data?: {
                title?: string
                cover_xl?: string
                cover_big?: string
                artist?: { name?: string }
            }[]
        } | null
        const results = data?.data ?? []
        let best: { urls: string[]; score: number } | null = null

        for (const item of results) {
            if (!item.title) continue
            const urls = [item.cover_xl, item.cover_big].filter((u): u is string => Boolean(u))
            if (urls.length === 0) continue
            const check = isAlbumCandidateMatch(artist, album, item.artist?.name || '', item.title)
            if (check.matched && (!best || check.score > best.score)) {
                best = { urls, score: check.score }
            }
        }
        if (!best) return null

        for (const imgUrl of best.urls) {
            const img = await downloadImage(imgUrl, 'deezer', signal)
            if (img) return img
        }
        return null
    }

    async function fetchAlbumFromMusicBrainzSearch(
        artist: string,
        album: string,
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        const cleanAlbum = cleanSearchTitle(album)
        if (!cleanAlbum || cleanAlbum.toLowerCase() === 'unknown album') return null

        const waitMs = mbDelayMs - (Date.now() - lastMbCallAt)
        if (waitMs > 0) await abortableSleep(waitMs, signal)
        if (signal?.aborted) return null
        lastMbCallAt = Date.now()

        const escapeLucene = (s: string) => s.replace(/["\\]/g, ' ').trim()
        const generic = isGenericAlbumArtist(artist)
        const query = generic
            ? `releasegroup:"${escapeLucene(cleanAlbum)}"`
            : `releasegroup:"${escapeLucene(cleanAlbum)}" AND artist:"${escapeLucene(artist)}"`

        const url = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=5`
        const res = await fetchWithHeaders(url, signal)
        if (!res || !res.ok) return null

        const data = await res.json().catch(() => null) as {
            'release-groups'?: {
                id?: string
                title?: string
                'artist-credit'?: { name?: string }[]
            }[]
        } | null

        const groups = data?.['release-groups'] ?? []
        const matchedIds: { id: string; score: number }[] = []

        for (const rg of groups) {
            if (!rg.id || !rg.title) continue
            const candidateArtist = (rg['artist-credit'] ?? []).map((c) => c.name || '').join(' ').trim()
            const check = isAlbumCandidateMatch(artist, album, candidateArtist, rg.title)
            if (check.matched) {
                matchedIds.push({ id: rg.id, score: check.score })
            }
        }

        matchedIds.sort((a, b) => b.score - a.score)
        for (const candidate of matchedIds.slice(0, 2)) {
            if (signal?.aborted) return null
            const img = await fetchFromCoverArtArchive('release-group', candidate.id, signal)
            if (img) return img
        }
        return null
    }

    async function fetchArtistPortraitFromDeezer(
        artist: string,
        signal?: AbortSignal,
    ): Promise<DownloadedImage | null> {
        if (!artist || isGenericAlbumArtist(artist)) return null
        const url = `https://api.deezer.com/search/artist?q=${encodeURIComponent(artist)}&limit=5`
        const res = await fetchWithHeaders(url, signal)
        if (!res || !res.ok) return null

        const data = await res.json().catch(() => null) as {
            data?: {
                name?: string
                picture_xl?: string
                picture_big?: string
            }[]
        } | null

        let best: { urls: string[]; score: number } | null = null
        for (const item of data?.data ?? []) {
            if (!item.name) continue
            const score = matchScore(artist, item.name)
            if (score < 0.85) continue
            const urls = [item.picture_xl, item.picture_big].filter(
                // Skip Deezer's default placeholder artist silhouette URLs
                (u): u is string => typeof u === 'string' && u.length > 0 && !u.includes('/images/artist//') && !u.includes('d41d8cd98f00b204e9800998ecf8427e'),
            )
            if (urls.length === 0) continue
            if (!best || score > best.score) best = { urls, score }
        }
        if (!best) return null

        for (const imgUrl of best.urls) {
            const img = await downloadImage(imgUrl, 'deezer', signal)
            if (img) return img
        }
        return null
    }

    async function lookupAlbumCover(target: AlbumTarget, signal?: AbortSignal): Promise<DownloadedImage | null> {
        // 1. Exact Cover Art Archive lookup via MusicBrainz release ID (highest accuracy)
        if (target.mbReleaseId) {
            const caa = await fetchFromCoverArtArchive('release', target.mbReleaseId, signal)
            if (caa) return caa
        }
        if (signal?.aborted) return null

        // 2. iTunes Search API (fast, 1000x1000)
        const itunes = await fetchAlbumFromItunes(target.artist, target.album, signal)
        if (itunes) return itunes
        if (signal?.aborted) return null

        // 3. Deezer Public API (strong international, jazz, indie, world catalog)
        const deezer = await fetchAlbumFromDeezer(target.artist, target.album, signal)
        if (deezer) return deezer
        if (signal?.aborted) return null

        // 4. MusicBrainz release-group search -> Cover Art Archive (best for obscure/eclectic releases)
        return fetchAlbumFromMusicBrainzSearch(target.artist, target.album, signal)
    }

    async function recordLookup(
        entityType: 'album' | 'artist',
        entityId: string,
        displayName: string,
        lookupStatus: 'found' | 'not_found' | 'error',
        source: ArtworkSource | null,
        errorMessage: string | null = null,
    ) {
        const id = `${entityType}:${entityId}`
        const now = new Date().toISOString()
        await db
            .insert(artworkLookupLog)
            .values({
                id,
                entityType,
                entityId,
                displayName,
                status: lookupStatus,
                source,
                errorMessage,
                attemptedAt: now,
            })
            .onConflictDoUpdate({
                target: artworkLookupLog.id,
                set: {
                    displayName,
                    status: lookupStatus,
                    source,
                    errorMessage,
                    attemptedAt: now,
                },
            })
    }

    async function collectMissingAlbums(): Promise<AlbumTarget[]> {
        const [tracks, existingAlbumArt, existingTrackArt] = await Promise.all([
            db
                .select({
                    id: mediaFiles.id,
                    relativePath: mediaFiles.relativePath,
                    filename: mediaFiles.filename,
                    audioArtist: mediaFiles.audioArtist,
                    audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    audioAlbum: mediaFiles.audioAlbum,
                    mbReleaseId: audioProfiles.mbReleaseId,
                })
                .from(mediaFiles)
                .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio'))),
            db
                .select({ entityId: entityArtwork.entityId })
                .from(entityArtwork)
                .where(and(eq(entityArtwork.entityType, 'album'), eq(entityArtwork.role, 'cover'))),
            db
                .select({ entityId: entityArtwork.entityId })
                .from(entityArtwork)
                .where(and(eq(entityArtwork.entityType, 'track'), eq(entityArtwork.role, 'cover'))),
        ])

        const cachedAlbums = new Set(existingAlbumArt.map((r) => r.entityId))
        const cachedTracks = new Set(existingTrackArt.map((r) => r.entityId))
        const grouped = new Map<string, AlbumTarget & { hasCachedTrack: boolean }>()

        for (const row of tracks) {
            const { albumId, artistId } = computeTrackEntityIds(row)
            const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
            const artist = (!isGenericAlbumArtist(row.audioAlbumArtist) ? row.audioAlbumArtist?.trim() : null)
                || row.audioArtist?.trim()
                || fallbackArtist
                || 'Unknown Artist'
            const album = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'

            let entry = grouped.get(albumId)
            if (!entry) {
                entry = {
                    albumId,
                    artistId,
                    artist,
                    album,
                    mbReleaseId: row.mbReleaseId ?? null,
                    trackIds: [],
                    hasCachedTrack: false,
                }
                grouped.set(albumId, entry)
            }
            entry.trackIds.push(row.id)
            if (!entry.mbReleaseId && row.mbReleaseId) entry.mbReleaseId = row.mbReleaseId
            if (cachedTracks.has(row.id)) entry.hasCachedTrack = true
        }

        const missing: AlbumTarget[] = []
        for (const entry of grouped.values()) {
            if (cachedAlbums.has(entry.albumId) || entry.hasCachedTrack) continue
            if (entry.album.toLowerCase() === 'unknown album') continue
            missing.push({
                albumId: entry.albumId,
                artistId: entry.artistId,
                artist: entry.artist,
                album: entry.album,
                mbReleaseId: entry.mbReleaseId,
                trackIds: entry.trackIds,
            })
        }
        return missing
    }

    async function collectMissingArtists(): Promise<ArtistTarget[]> {
        const [tracks, existingPortraits] = await Promise.all([
            db
                .select({
                    relativePath: mediaFiles.relativePath,
                    filename: mediaFiles.filename,
                    audioArtist: mediaFiles.audioArtist,
                    audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    audioAlbum: mediaFiles.audioAlbum,
                })
                .from(mediaFiles)
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio'))),
            db
                .select({ entityId: entityArtwork.entityId })
                .from(entityArtwork)
                .where(and(eq(entityArtwork.entityType, 'artist'), eq(entityArtwork.role, 'portrait'))),
        ])

        const cachedPortraits = new Set(existingPortraits.map((r) => r.entityId))
        const artists = new Map<string, ArtistTarget>()

        for (const row of tracks) {
            const { artistId } = computeTrackEntityIds(row)
            if (cachedPortraits.has(artistId) || artists.has(artistId)) continue
            const { fallbackArtist } = parsePathAudioFallback(row.relativePath, row.filename)
            const artist = row.audioArtist?.trim() || row.audioAlbumArtist?.trim() || fallbackArtist || ''
            if (!artist || isGenericAlbumArtist(artist)) continue
            artists.set(artistId, { artistId, artist })
        }

        return [...artists.values()]
    }

    async function applyAlbumCover(
        target: AlbumTarget,
        downloaded: DownloadedImage,
        prewarmThumbnails: boolean,
        signal?: AbortSignal,
    ): Promise<string> {
        const stored = await artwork.storeBlob(downloaded.bytes, downloaded.mimeType, downloaded.source)
        await artwork.linkEntityArtwork('album', target.albumId, stored.hash, downloaded.source, {
            role: 'cover',
            respectLock: true,
            overwriteExisting: true,
        })
        for (const trackId of target.trackIds) {
            await artwork.linkEntityArtwork('track', trackId, stored.hash, downloaded.source, {
                role: 'cover',
                respectLock: true,
                overwriteExisting: false,
            })
        }
        await artwork.linkEntityArtwork('artist', target.artistId, stored.hash, downloaded.source, {
            role: 'cover',
            respectLock: true,
            overwriteExisting: false,
        })
        if (prewarmThumbnails) {
            await artwork.prewarmBlobThumbnails(stored.hash, stored.ext, stored.width, stored.height, signal)
        }
        return stored.hash
    }

    async function fetchSingleAlbumBySampleFile(
        sampleFileId: string,
    ): Promise<{ found: boolean; source: ArtworkSource | null; albumId: string | null; displayName: string | null }> {
        const [sample] = await db
            .select({
                id: mediaFiles.id,
                relativePath: mediaFiles.relativePath,
                filename: mediaFiles.filename,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
            })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.id, sampleFileId), eq(mediaFiles.userId, userId)))
            .limit(1)

        if (!sample) return { found: false, source: null, albumId: null, displayName: null }

        const { albumId, artistId } = computeTrackEntityIds(sample)
        const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(sample.relativePath, sample.filename)
        const artist = (!isGenericAlbumArtist(sample.audioAlbumArtist) ? sample.audioAlbumArtist?.trim() : null)
            || sample.audioArtist?.trim()
            || fallbackArtist
            || 'Unknown Artist'
        const album = sample.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
        const displayName = `${artist} — ${album}`

        const allAudio = await db
            .select({
                id: mediaFiles.id,
                relativePath: mediaFiles.relativePath,
                filename: mediaFiles.filename,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
                mbReleaseId: audioProfiles.mbReleaseId,
            })
            .from(mediaFiles)
            .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        const trackIds: string[] = []
        let mbReleaseId: string | null = null
        for (const row of allAudio) {
            if (computeTrackEntityIds(row).albumId === albumId) {
                trackIds.push(row.id)
                if (!mbReleaseId && row.mbReleaseId) mbReleaseId = row.mbReleaseId
            }
        }

        const target: AlbumTarget = { albumId, artistId, artist, album, mbReleaseId, trackIds }
        const downloaded = await lookupAlbumCover(target)
        if (!downloaded) {
            await recordLookup('album', albumId, displayName, 'not_found', null)
            return { found: false, source: null, albumId, displayName }
        }

        await applyAlbumCover(target, downloaded, true)
        await recordLookup('album', albumId, displayName, 'found', downloaded.source)
        return { found: true, source: downloaded.source, albumId, displayName }
    }

    async function runFetch(
        opts: { force: boolean; includeArtists: boolean; prewarmThumbnails: boolean },
        signal: AbortSignal,
    ) {
        try {
            const [missingAlbums, previousLogs] = await Promise.all([
                collectMissingAlbums(),
                db.select().from(artworkLookupLog),
            ])

            const attemptedAlbumIds = new Set(
                previousLogs
                    .filter((l) => l.entityType === 'album' && l.status === 'not_found')
                    .map((l) => l.entityId),
            )
            const attemptedArtistIds = new Set(
                previousLogs
                    .filter((l) => l.entityType === 'artist' && l.status === 'not_found')
                    .map((l) => l.entityId),
            )

            status.phase = 'fetching_albums'
            status.totalAlbums = missingAlbums.length

            for (const target of missingAlbums) {
                if (signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }
                const displayName = `${target.artist} — ${target.album}`
                status.currentItem = displayName

                if (!opts.force && attemptedAlbumIds.has(target.albumId)) {
                    status.skippedAlbums += 1
                    status.processedAlbums += 1
                    continue
                }

                try {
                    const downloaded = await lookupAlbumCover(target, signal)
                    if (signal.aborted) {
                        status.phase = 'cancelled'
                        return
                    }
                    if (downloaded) {
                        await applyAlbumCover(target, downloaded, opts.prewarmThumbnails, signal)
                        await recordLookup('album', target.albumId, displayName, 'found', downloaded.source)
                        status.foundAlbums += 1
                        status.bySource[downloaded.source] += 1
                    } else {
                        await recordLookup('album', target.albumId, displayName, 'not_found', null)
                        status.notFoundAlbums += 1
                    }
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err)
                    await recordLookup('album', target.albumId, displayName, 'error', null, msg)
                    status.failedAlbums += 1
                    status.lastError = msg
                }

                status.processedAlbums += 1
                if (requestDelayMs > 0) await abortableSleep(requestDelayMs, signal)
            }

            if (opts.includeArtists && !signal.aborted) {
                const missingArtists = await collectMissingArtists()
                status.phase = 'fetching_artists'
                status.totalArtists = missingArtists.length

                for (const target of missingArtists) {
                    if (signal.aborted) {
                        status.phase = 'cancelled'
                        return
                    }
                    status.currentItem = target.artist

                    if (!opts.force && attemptedArtistIds.has(target.artistId)) {
                        status.processedArtists += 1
                        continue
                    }

                    try {
                        const downloaded = await fetchArtistPortraitFromDeezer(target.artist, signal)
                        if (signal.aborted) {
                            status.phase = 'cancelled'
                            return
                        }
                        if (downloaded) {
                            const stored = await artwork.storeBlob(downloaded.bytes, downloaded.mimeType, downloaded.source)
                            await artwork.linkEntityArtwork('artist', target.artistId, stored.hash, downloaded.source, {
                                role: 'portrait',
                                respectLock: true,
                                overwriteExisting: true,
                            })
                            await artwork.linkEntityArtwork('artist', target.artistId, stored.hash, downloaded.source, {
                                role: 'cover',
                                respectLock: true,
                                overwriteExisting: true,
                            })
                            if (opts.prewarmThumbnails) {
                                await artwork.prewarmBlobThumbnails(stored.hash, stored.ext, stored.width, stored.height, signal)
                            }
                            await recordLookup('artist', target.artistId, target.artist, 'found', downloaded.source)
                            status.foundArtists += 1
                            status.bySource.deezer += 1
                        } else {
                            await recordLookup('artist', target.artistId, target.artist, 'not_found', null)
                        }
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err)
                        await recordLookup('artist', target.artistId, target.artist, 'error', null, msg)
                        status.lastError = msg
                    }

                    status.processedArtists += 1
                    if (requestDelayMs > 0) await abortableSleep(requestDelayMs, signal)
                }
            }

            status.phase = 'completed'
        } catch (err) {
            status.phase = 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
        } finally {
            status.running = false
            status.currentItem = null
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function resetStatus() {
        status.running = true
        status.phase = 'fetching_albums'
        status.totalAlbums = 0
        status.processedAlbums = 0
        status.foundAlbums = 0
        status.notFoundAlbums = 0
        status.failedAlbums = 0
        status.skippedAlbums = 0
        status.totalArtists = 0
        status.processedArtists = 0
        status.foundArtists = 0
        status.bySource = { coverartarchive: 0, itunes: 0, deezer: 0 }
        status.currentItem = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null
    }

    function getStatus(): ArtworkFetchJobStatus {
        return {
            ...status,
            bySource: { ...status.bySource },
        }
    }

    function cancel(): ArtworkFetchJobStatus {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort()
        }
        return getStatus()
    }

    function start(
        opts: { force?: boolean; includeArtists?: boolean; prewarmThumbnails?: boolean } = {},
    ): { started: boolean; status: ArtworkFetchJobStatus } {
        if (status.running) {
            return { started: false, status: getStatus() }
        }
        abortController = new AbortController()
        resetStatus()
        void runFetch(
            {
                force: Boolean(opts.force),
                includeArtists: opts.includeArtists ?? true,
                prewarmThumbnails: opts.prewarmThumbnails ?? true,
            },
            abortController.signal,
        )
        return { started: true, status: getStatus() }
    }

    async function getLookupStats(): Promise<ArtworkLookupStats> {
        const [statusRows, sourceRows] = await Promise.all([
            db
                .select({
                    entityType: artworkLookupLog.entityType,
                    status: artworkLookupLog.status,
                    count: sql<number>`count(*)`,
                })
                .from(artworkLookupLog)
                .groupBy(artworkLookupLog.entityType, artworkLookupLog.status),
            db
                .select({
                    source: artworkLookupLog.source,
                    count: sql<number>`count(*)`,
                })
                .from(artworkLookupLog)
                .where(eq(artworkLookupLog.status, 'found'))
                .groupBy(artworkLookupLog.source),
        ])

        const getCount = (type: string, st: string) =>
            Number(statusRows.find((r) => r.entityType === type && r.status === st)?.count ?? 0)
        const getSource = (src: string) =>
            Number(sourceRows.find((r) => r.source === src)?.count ?? 0)

        return {
            albumsFound: getCount('album', 'found'),
            albumsNotFound: getCount('album', 'not_found'),
            albumsError: getCount('album', 'error'),
            artistsFound: getCount('artist', 'found'),
            artistsNotFound: getCount('artist', 'not_found'),
            bySource: {
                coverartarchive: getSource('coverartarchive'),
                itunes: getSource('itunes'),
                deezer: getSource('deezer'),
            },
        }
    }

    async function getUnfindableAlbums(limit = 100): Promise<UnfindableAlbum[]> {
        const rows = await db
            .select()
            .from(artworkLookupLog)
            .where(and(eq(artworkLookupLog.entityType, 'album'), eq(artworkLookupLog.status, 'not_found')))
            .orderBy(desc(artworkLookupLog.attemptedAt))
            .limit(limit)

        return rows.map((r) => ({
            albumId: r.entityId,
            displayName: r.displayName,
            status: r.status,
            errorMessage: r.errorMessage ?? null,
            attemptedAt: r.attemptedAt,
        }))
    }

    return {
        start,
        cancel,
        getStatus,
        getLookupStats,
        getUnfindableAlbums,
        fetchSingleAlbumBySampleFile,
        runSync: async (opts: { force?: boolean; includeArtists?: boolean; prewarmThumbnails?: boolean } = {}) => {
            const controller = new AbortController()
            resetStatus()
            await runFetch(
                {
                    force: Boolean(opts.force),
                    includeArtists: opts.includeArtists ?? true,
                    prewarmThumbnails: opts.prewarmThumbnails ?? true,
                },
                controller.signal,
            )
            return getStatus()
        },
    }
}

export type ArtworkFetcher = ReturnType<typeof createArtworkFetcher>
