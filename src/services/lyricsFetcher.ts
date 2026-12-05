import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { parseFile } from 'music-metadata'
import { mediaFiles, trackLyrics, type LyricsSource, type LyricsStatus } from '../db/schema'
import type { db as defaultDb } from '../db'
import { parsePathAudioFallback } from './audioMetadata'
import { parseLrc, stripLrcTimestamps } from './lrc'

type DbClient = typeof defaultDb
type AudioRow = typeof mediaFiles.$inferSelect

const LRCLIB_BASE_URL = 'https://lrclib.net'
const USER_AGENT = 'WolfDrive/1.0 (https://github.com/dougpark/wolfdrive)'
const REQUEST_TIMEOUT_MS = 10_000

export interface TrackLyricsResult {
    fileId: string
    status: LyricsStatus
    source: LyricsSource | null
    plainLyrics: string | null
    syncedLyrics: string | null
    lrclibId: number | null
    errorMessage: string | null
    fetchedAt: string
    cached: boolean
}

export interface LrclibApiRecord {
    id?: number
    trackName?: string
    artistName?: string
    albumName?: string
    duration?: number
    instrumental?: boolean
    plainLyrics?: string | null
    syncedLyrics?: string | null
}

export interface LyricsStats {
    tracksWithLyrics: number
    syncedLyricsTracks: number
    plainLyricsTracks: number
    lyricsCheckedTracks: number
}

export interface LyricsFetcherOptions {
    fetchFn?: typeof fetch
    baseUrl?: string
    parseAudioFile?: typeof parseFile
}

/**
 * Strips common edition/remaster/live/featuring suffixes from a track title
 * to improve LRCLIB fallback search recall.
 */
export function cleanTrackTitle(title: string): string {
    return title
        .replace(/\s*[\(\[](?:[^)\]]*(?:remaster|deluxe|edition|version|mono|stereo|live|bonus|explicit|clean|radio edit|album version|single version|acoustic|demo|anniversary|feat\.?|ft\.?)[^)\]]*)[\)\]]/gi, '')
        .replace(/\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|mono|stereo|live|single version|album version|radio edit|bonus track|acoustic|demo).*$/i, '')
        .replace(/\s+/g, ' ')
        .trim()
}

export function normalizeLyricsMatch(value: string | null | undefined): string {
    return (value ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’`]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
}

/**
 * Picks the best LRCLIB search candidate by artist/title similarity, duration proximity,
 * and preference for time-synced lyrics.
 */
export function pickBestLrclibCandidate(
    candidates: LrclibApiRecord[],
    query: { title: string; artist: string; album?: string | null; durationSec?: number | null },
): LrclibApiRecord | null {
    if (!candidates.length) return null

    const normTitle = normalizeLyricsMatch(cleanTrackTitle(query.title)) || normalizeLyricsMatch(query.title)
    const normArtist = normalizeLyricsMatch(query.artist)
    const normAlbum = normalizeLyricsMatch(query.album)

    let best: LrclibApiRecord | null = null
    let bestScore = -Infinity

    for (const candidate of candidates) {
        const hasContent = Boolean(
            candidate.instrumental ||
            candidate.syncedLyrics?.trim() ||
            candidate.plainLyrics?.trim(),
        )
        if (!hasContent) continue

        const candTitle = normalizeLyricsMatch(cleanTrackTitle(candidate.trackName ?? '')) || normalizeLyricsMatch(candidate.trackName)
        const candArtist = normalizeLyricsMatch(candidate.artistName)
        const candAlbum = normalizeLyricsMatch(candidate.albumName)

        let score = 0

        if (candTitle === normTitle) score += 50
        else if (normTitle && (candTitle.includes(normTitle) || normTitle.includes(candTitle))) score += 25
        else continue // title must at least partially match

        if (normArtist) {
            if (candArtist === normArtist) score += 40
            else if (candArtist.includes(normArtist) || normArtist.includes(candArtist)) score += 22
            else continue // artist must at least partially match
        }

        if (normAlbum && candAlbum) {
            if (candAlbum === normAlbum) score += 15
            else if (candAlbum.includes(normAlbum) || normAlbum.includes(candAlbum)) score += 8
        }

        if (typeof query.durationSec === 'number' && query.durationSec > 0 && typeof candidate.duration === 'number' && candidate.duration > 0) {
            const diff = Math.abs(candidate.duration - query.durationSec)
            if (diff <= 2) score += 25
            else if (diff <= 5) score += 15
            else if (diff <= 12) score += 5
            else if (diff > 30) score -= 35
        }

        if (candidate.syncedLyrics?.trim()) score += 10
        else if (candidate.plainLyrics?.trim()) score += 4

        if (score > bestScore) {
            bestScore = score
            best = candidate
        }
    }

    return bestScore >= 50 ? best : null
}

function readSidecarLyrics(audioPath: string): { plainLyrics: string | null; syncedLyrics: string | null } | null {
    const dir = dirname(audioPath)
    const stem = basename(audioPath, extname(audioPath))

    const lrcPath = join(dir, `${stem}.lrc`)
    if (existsSync(lrcPath)) {
        try {
            const raw = readFileSync(lrcPath, 'utf8').trim()
            if (raw) {
                const parsed = parseLrc(raw)
                if (parsed.length > 0) {
                    return { syncedLyrics: raw, plainLyrics: stripLrcTimestamps(raw) || null }
                }
                return { syncedLyrics: null, plainLyrics: raw }
            }
        } catch {
            // Ignore unreadable sidecar
        }
    }

    const txtPath = join(dir, `${stem}.txt`)
    if (existsSync(txtPath)) {
        try {
            const raw = readFileSync(txtPath, 'utf8').trim()
            if (raw) {
                return { syncedLyrics: null, plainLyrics: raw }
            }
        } catch {
            // Ignore unreadable sidecar
        }
    }

    return null
}

async function readEmbeddedLyrics(
    audioPath: string,
    parseAudioFile: typeof parseFile,
): Promise<{ plainLyrics: string | null; syncedLyrics: string | null } | null> {
    if (!existsSync(audioPath)) return null
    try {
        const meta = await parseAudioFile(audioPath, { skipCovers: true })
        const entries = meta.common.lyrics
        if (!entries || !entries.length) return null

        let syncedLyrics: string | null = null
        let plainLyrics: string | null = null

        for (const rawEntry of entries as unknown[]) {
            if (typeof rawEntry === 'string') {
                const trimmed = rawEntry.trim()
                if (!trimmed) continue
                if (!syncedLyrics && parseLrc(trimmed).length > 0) {
                    syncedLyrics = trimmed
                    plainLyrics ??= stripLrcTimestamps(trimmed) || null
                } else if (!plainLyrics) {
                    plainLyrics = trimmed
                }
                continue
            }

            if (rawEntry && typeof rawEntry === 'object') {
                const entry = rawEntry as { text?: unknown; syncText?: { timestamp?: unknown; text?: unknown }[] }
                const syncItems = Array.isArray(entry.syncText) ? entry.syncText : []
                if (!syncedLyrics && syncItems.length > 0) {
                    const formatted = syncItems
                        .filter((item): item is { timestamp: number; text: string } =>
                            typeof item.timestamp === 'number' && typeof item.text === 'string',
                        )
                        .map((item) => {
                            const totalSec = Math.max(0, item.timestamp / 1000)
                            const mins = Math.floor(totalSec / 60).toString().padStart(2, '0')
                            const secs = (totalSec % 60).toFixed(2).padStart(5, '0')
                            return `[${mins}:${secs}] ${item.text.trim()}`
                        })
                        .join('\n')
                    if (formatted) {
                        syncedLyrics = formatted
                        plainLyrics ??= stripLrcTimestamps(formatted) || null
                    }
                }
                const text = typeof entry.text === 'string' ? entry.text.trim() : ''
                if (text) {
                    if (!syncedLyrics && parseLrc(text).length > 0) {
                        syncedLyrics = text
                        plainLyrics ??= stripLrcTimestamps(text) || null
                    } else if (!plainLyrics) {
                        plainLyrics = text
                    }
                }
            }
        }

        if (syncedLyrics || plainLyrics) {
            return { syncedLyrics, plainLyrics }
        }
    } catch {
        // Ignore tag parsing errors and fall through to LRCLIB
    }
    return null
}

function buildTrackQuery(file: AudioRow): {
    title: string
    artist: string
    album: string | null
    durationSec: number | null
} {
    const fallback = parsePathAudioFallback(file.relativePath, file.filename)
    const title = (file.audioTitle || fallback.fallbackTitle || '').trim()
    const artist = (file.audioArtist || file.audioAlbumArtist || fallback.fallbackArtist || '').trim()
    const album = (file.audioAlbum || fallback.fallbackAlbum || '').trim() || null
    const durationSec = typeof file.audioDurationSec === 'number' && Number.isFinite(file.audioDurationSec) && file.audioDurationSec > 0
        ? Math.round(file.audioDurationSec)
        : null
    return { title, artist, album, durationSec }
}

export function createLyricsFetcher(db: DbClient, options: LyricsFetcherOptions = {}) {
    const fetchFn = options.fetchFn ?? fetch
    const baseUrl = (options.baseUrl ?? LRCLIB_BASE_URL).replace(/\/+$/, '')
    const parseAudioFile = options.parseAudioFile ?? parseFile

    async function fetchLrclibJson<T>(url: string): Promise<{ status: number; data: T | null }> {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
        try {
            const res = await fetchFn(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Accept': 'application/json',
                },
                signal: controller.signal,
            })
            if (res.status === 404) return { status: 404, data: null }
            if (!res.ok) {
                throw new Error(`LRCLIB HTTP ${res.status}`)
            }
            const data = await res.json() as T
            return { status: res.status, data }
        } finally {
            clearTimeout(timer)
        }
    }

    async function saveAndReturn(
        fileId: string,
        record: {
            status: LyricsStatus
            source: LyricsSource | null
            plainLyrics: string | null
            syncedLyrics: string | null
            lrclibId: number | null
            errorMessage: string | null
        },
    ): Promise<TrackLyricsResult> {
        const fetchedAt = new Date().toISOString()
        await db
            .insert(trackLyrics)
            .values({
                fileId,
                status: record.status,
                source: record.source,
                plainLyrics: record.plainLyrics,
                syncedLyrics: record.syncedLyrics,
                lrclibId: record.lrclibId,
                errorMessage: record.errorMessage,
                fetchedAt,
            })
            .onConflictDoUpdate({
                target: trackLyrics.fileId,
                set: {
                    status: record.status,
                    source: record.source,
                    plainLyrics: record.plainLyrics,
                    syncedLyrics: record.syncedLyrics,
                    lrclibId: record.lrclibId,
                    errorMessage: record.errorMessage,
                    fetchedAt,
                },
            })

        return {
            fileId,
            ...record,
            fetchedAt,
            cached: false,
        }
    }

    async function getLyricsForTrack(
        file: AudioRow,
        opts: { forceRefresh?: boolean } = {},
    ): Promise<TrackLyricsResult> {
        if (!opts.forceRefresh) {
            const [existing] = await db
                .select()
                .from(trackLyrics)
                .where(eq(trackLyrics.fileId, file.id))
                .limit(1)

            // Return cached result immediately unless the previous attempt failed due to a transient error
            if (existing && existing.status !== 'error') {
                return {
                    fileId: existing.fileId,
                    status: existing.status,
                    source: existing.source ?? null,
                    plainLyrics: existing.plainLyrics ?? null,
                    syncedLyrics: existing.syncedLyrics ?? null,
                    lrclibId: existing.lrclibId ?? null,
                    errorMessage: existing.errorMessage ?? null,
                    fetchedAt: existing.fetchedAt,
                    cached: true,
                }
            }
        }

        // 1. Check local sidecar (.lrc / .txt)
        const sidecar = readSidecarLyrics(file.path)
        if (sidecar && (sidecar.syncedLyrics || sidecar.plainLyrics)) {
            return saveAndReturn(file.id, {
                status: 'found',
                source: 'sidecar',
                plainLyrics: sidecar.plainLyrics,
                syncedLyrics: sidecar.syncedLyrics,
                lrclibId: null,
                errorMessage: null,
            })
        }

        // 2. Check embedded audio tags (USLT / SYLT / LYRICS)
        const embedded = await readEmbeddedLyrics(file.path, parseAudioFile)
        if (embedded && (embedded.syncedLyrics || embedded.plainLyrics)) {
            return saveAndReturn(file.id, {
                status: 'found',
                source: 'embedded',
                plainLyrics: embedded.plainLyrics,
                syncedLyrics: embedded.syncedLyrics,
                lrclibId: null,
                errorMessage: null,
            })
        }

        // 3. Query LRCLIB
        const query = buildTrackQuery(file)
        if (!query.title || !query.artist || query.artist === 'Unknown Artist') {
            return saveAndReturn(file.id, {
                status: 'not_found',
                source: null,
                plainLyrics: null,
                syncedLyrics: null,
                lrclibId: null,
                errorMessage: null,
            })
        }

        try {
            const exactParams = new URLSearchParams({
                artist_name: query.artist,
                track_name: query.title,
            })
            if (query.album && query.album !== 'Unknown Album') {
                exactParams.set('album_name', query.album)
            }
            if (query.durationSec) {
                exactParams.set('duration', String(query.durationSec))
            }

            let matched: LrclibApiRecord | null = null
            const exactRes = await fetchLrclibJson<LrclibApiRecord>(
                `${baseUrl}/api/get?${exactParams.toString()}`,
            )
            if (exactRes.status === 200 && exactRes.data) {
                matched = exactRes.data
            } else {
                // Fallback to /api/search with cleaned title
                const cleanedTitle = cleanTrackTitle(query.title) || query.title
                const searchParams = new URLSearchParams({
                    track_name: cleanedTitle,
                    artist_name: query.artist,
                })
                const searchRes = await fetchLrclibJson<LrclibApiRecord[]>(
                    `${baseUrl}/api/search?${searchParams.toString()}`,
                )
                if (searchRes.status === 200 && Array.isArray(searchRes.data)) {
                    matched = pickBestLrclibCandidate(searchRes.data, query)
                }
            }

            if (!matched) {
                return saveAndReturn(file.id, {
                    status: 'not_found',
                    source: null,
                    plainLyrics: null,
                    syncedLyrics: null,
                    lrclibId: null,
                    errorMessage: null,
                })
            }

            const synced = matched.syncedLyrics?.trim() || null
            const plain = matched.plainLyrics?.trim() || (synced ? stripLrcTimestamps(synced) || null : null)

            if (matched.instrumental && !synced && !plain) {
                return saveAndReturn(file.id, {
                    status: 'instrumental',
                    source: 'lrclib',
                    plainLyrics: null,
                    syncedLyrics: null,
                    lrclibId: typeof matched.id === 'number' ? matched.id : null,
                    errorMessage: null,
                })
            }

            if (!synced && !plain) {
                return saveAndReturn(file.id, {
                    status: 'not_found',
                    source: null,
                    plainLyrics: null,
                    syncedLyrics: null,
                    lrclibId: typeof matched.id === 'number' ? matched.id : null,
                    errorMessage: null,
                })
            }

            return saveAndReturn(file.id, {
                status: 'found',
                source: 'lrclib',
                plainLyrics: plain,
                syncedLyrics: synced,
                lrclibId: typeof matched.id === 'number' ? matched.id : null,
                errorMessage: null,
            })
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Unable to reach LRCLIB'
            return saveAndReturn(file.id, {
                status: 'error',
                source: null,
                plainLyrics: null,
                syncedLyrics: null,
                lrclibId: null,
                errorMessage: message,
            })
        }
    }

    async function getStats(userId = 'usr_default'): Promise<LyricsStats> {
        const rows = await db
            .select({
                status: trackLyrics.status,
                syncedLyrics: trackLyrics.syncedLyrics,
                plainLyrics: trackLyrics.plainLyrics,
            })
            .from(trackLyrics)
            .innerJoin(mediaFiles, eq(mediaFiles.id, trackLyrics.fileId))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        let tracksWithLyrics = 0
        let syncedLyricsTracks = 0
        let plainLyricsTracks = 0
        let lyricsCheckedTracks = 0

        for (const row of rows) {
            if (row.status !== 'error') lyricsCheckedTracks++
            if (row.status === 'found') {
                tracksWithLyrics++
                if (row.syncedLyrics?.trim()) syncedLyricsTracks++
                else if (row.plainLyrics?.trim()) plainLyricsTracks++
            }
        }

        return {
            tracksWithLyrics,
            syncedLyricsTracks,
            plainLyricsTracks,
            lyricsCheckedTracks,
        }
    }

    return {
        getLyricsForTrack,
        getStats,
    }
}
