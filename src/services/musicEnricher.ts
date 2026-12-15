import { dirname } from 'node:path'
import { and, asc, eq, sql } from 'drizzle-orm'
import { parseFile } from 'music-metadata'
import { audioProfiles, entityArtwork, mediaFiles } from '../db/schema'
import type { db as defaultDb } from '../db'
import { parsePathAudioFallback } from './audioMetadata'
import { computeTrackEntityIds } from './artworkStore'
import { acousticDistance, type AcousticFeatures } from './acousticAnalyzer'

type DbClient = typeof defaultDb
type AudioRow = typeof mediaFiles.$inferSelect

export const DEFAULT_MUSIC_LLM_MODEL = process.env.OLLAMA_MUSIC_MODEL || 'gemma4:12b'
export const DEFAULT_MUSIC_EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || 'bge-m3'
const COVER_FILENAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png'] as const

export interface AudioProfileTags {
    genres: string[]
    mbArtistId: string | null
    mbReleaseId: string | null
    hasEmbeddedArt: boolean
    hasFolderArt: boolean
    replayGainTrackDb: number | null
    replayGainAlbumDb: number | null
    replayGainTrackPeak: number | null
}

export interface MusicEnrichStatus {
    running: boolean
    mode: 'full' | 'tags_only' | null
    phase: 'idle' | 'scanning_tags' | 'enriching_albums' | 'completed' | 'cancelled' | 'error'
    llmModel: string
    embeddingModel: string
    totalTracks: number
    processedTracks: number
    totalAlbums: number
    processedAlbums: number
    currentAlbum: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

export interface MusicLibraryStats {
    totalAudioTracks: number
    scannedTagProfiles: number
    embeddedTracks: number
    tracksWithArt: number
    tracksWithEmbeddedArt: number
    tracksWithFolderArt: number
    tracksWithOnlineArt: number
    tracksWithAiArt: number
    tracksMissingArt: number
    tracksWithReplayGain: number
    tracksWithGenres: number
    tracksWithMbid: number
}

export interface MissingArtAlbum {
    artist: string
    album: string
    mbReleaseId: string | null
    trackCount: number
    sampleFileId: string
    folder: string
}

/** L2-normalize a numeric vector and pack it as a little-endian Float32Array Buffer for SQLite BLOB storage. */
export function encodeEmbedding(values: ArrayLike<number>): Buffer {
    const arr = new Float32Array(values.length)
    let normSq = 0
    for (let i = 0; i < values.length; i++) {
        const v = Number(values[i]) || 0
        arr[i] = v
        normSq += v * v
    }
    const norm = Math.sqrt(normSq)
    if (norm > 0) {
        for (let i = 0; i < arr.length; i++) arr[i] = arr[i]! / norm
    }
    return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)
}

/** Decode a SQLite BLOB Buffer/Uint8Array back into a Float32Array view. */
export function decodeEmbedding(raw: Buffer | Uint8Array | null | undefined): Float32Array | null {
    if (!raw || raw.byteLength < 4 || raw.byteLength % 4 !== 0) return null
    const copy = new Uint8Array(raw.byteLength)
    copy.set(raw)
    return new Float32Array(copy.buffer)
}

/** Exact cosine similarity between two Float32Array vectors (returns 0 on dimension mismatch). */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
    if (a.length === 0 || a.length !== b.length) return 0
    let dot = 0
    let normA = 0
    let normB = 0
    for (let i = 0; i < a.length; i++) {
        const av = a[i]!
        const bv = b[i]!
        dot += av * bv
        normA += av * av
        normB += bv * bv
    }
    const denom = Math.sqrt(normA * normB)
    if (denom === 0) return 0
    return Math.max(-1, Math.min(1, dot / denom))
}

export interface RadioDjCandidate<T> {
    item: T
    artistKey: string
    albumKey: string
    score: number
    related: boolean
    acoustics?: AcousticFeatures | null
}

/**
 * Radio DJ sliding-window sequencer:
 * Takes pre-scored candidates (already sorted descending by score) and selects `count` items
 * while enforcing an artist cooldown (default 4 tracks) and album cooldown (default 8 tracks).
 * When acoustic features are available, lightly favors smoother tempo/energy transitions from
 * the previous track. Gracefully relaxes constraints on small libraries so the queue still fills.
 */
export function sequenceRadioDj<T>(
    candidates: RadioDjCandidate<T>[],
    count: number,
    options: {
        artistCooldown?: number
        albumCooldown?: number
        poolSize?: number
        seedAcoustics?: AcousticFeatures | null
        initialRecentArtists?: string[]
        initialRecentAlbums?: string[]
    } = {},
): T[] {
    const artistCooldown = options.artistCooldown ?? 4
    const albumCooldown = options.albumCooldown ?? 8
    const poolSize = Math.max(options.poolSize ?? 200, count * 4)

    const pool = [...candidates]
        .sort((a, b) => {
            if (a.related !== b.related) return a.related ? -1 : 1
            return b.score - a.score
        })
        .slice(0, poolSize)

    const selected: T[] = []
    const recentArtists: string[] = [...(options.initialRecentArtists ?? [])]
    const recentAlbums: string[] = [...(options.initialRecentAlbums ?? [])]
    const used = new Set<number>()
    let prevAcoustics: AcousticFeatures | null = options.seedAcoustics ?? null

    function pickBestMatching(predicate: (c: RadioDjCandidate<T>) => boolean): number {
        let bestIdx = -1
        let bestEffective = -Infinity
        let scanned = 0
        for (let i = 0; i < pool.length; i++) {
            if (used.has(i)) continue
            const c = pool[i]!
            if (!predicate(c)) continue
            let effective = c.score
            if (prevAcoustics && c.acoustics) {
                const dist = acousticDistance(prevAcoustics, c.acoustics)
                // Gentle transition flow bonus (+8 for seamless match, 0 for distant)
                effective += Math.max(0, 1 - dist) * 8
            }
            if (effective > bestEffective) {
                bestEffective = effective
                bestIdx = i
            }
            scanned++
            // Without acoustics, the first match in the sorted pool is already optimal
            if (!prevAcoustics || scanned >= 20) break
        }
        return bestIdx
    }

    while (selected.length < count && used.size < pool.length) {
        const recentArtistSet = new Set(recentArtists.slice(-artistCooldown))
        const recentAlbumSet = new Set(recentAlbums.slice(-albumCooldown))

        // Pass 1: respect both artist and album cooldowns
        let pickIdx = pickBestMatching((c) => !recentArtistSet.has(c.artistKey) && !recentAlbumSet.has(c.albumKey))

        // Pass 2: relax album cooldown, keep artist cooldown
        if (pickIdx === -1) {
            pickIdx = pickBestMatching((c) => !recentArtistSet.has(c.artistKey))
        }

        // Pass 3: small library fallback — take highest remaining
        if (pickIdx === -1) {
            pickIdx = pickBestMatching(() => true)
        }

        if (pickIdx === -1) break
        used.add(pickIdx)
        const chosen = pool[pickIdx]!
        selected.push(chosen.item)
        recentArtists.push(chosen.artistKey)
        recentAlbums.push(chosen.albumKey)
        if (chosen.acoustics) prevAcoustics = chosen.acoustics
    }

    return selected
}

/** Normalize raw genre strings (split comma/semicolon-delimited tags, deduplicate case-insensitively). */
export function normalizeGenres(raw: string[] | undefined): string[] {
    if (!raw?.length) return []
    const seen = new Set<string>()
    const result: string[] = []
    for (const entry of raw) {
        for (const part of entry.split(/[;,/]+/)) {
            const clean = part.trim()
            const key = clean.toLowerCase()
            if (clean && !seen.has(key)) {
                seen.add(key)
                result.push(clean)
            }
        }
    }
    return result
}

async function checkFolderHasCoverArt(folderPath: string, cache: Map<string, boolean>): Promise<boolean> {
    const cached = cache.get(folderPath)
    if (cached !== undefined) return cached
    for (const name of COVER_FILENAMES) {
        if (await Bun.file(`${folderPath}/${name}`).exists()) {
            cache.set(folderPath, true)
            return true
        }
    }
    cache.set(folderPath, false)
    return false
}

export async function extractAudioProfileTags(
    absolutePath: string,
    folderArtCache = new Map<string, boolean>(),
): Promise<AudioProfileTags> {
    const hasFolderArt = await checkFolderHasCoverArt(dirname(absolutePath), folderArtCache)
    try {
        const parsed = await parseFile(absolutePath, { duration: false, skipCovers: false })
        const { common } = parsed
        const genres = normalizeGenres(common.genre)
        const mbArtistId = common.musicbrainz_artistid?.[0]?.trim() || null
        const mbReleaseId = common.musicbrainz_albumid?.trim() || null
        const hasEmbeddedArt = (common.picture?.length ?? 0) > 0
        const replayGainTrackDb = typeof common.replaygain_track_gain?.dB === 'number' && Number.isFinite(common.replaygain_track_gain.dB)
            ? common.replaygain_track_gain.dB
            : null
        const replayGainAlbumDb = typeof common.replaygain_album_gain?.dB === 'number' && Number.isFinite(common.replaygain_album_gain.dB)
            ? common.replaygain_album_gain.dB
            : null
        const replayGainTrackPeak = typeof common.replaygain_track_peak?.ratio === 'number' && Number.isFinite(common.replaygain_track_peak.ratio)
            ? common.replaygain_track_peak.ratio
            : null

        return {
            genres,
            mbArtistId,
            mbReleaseId,
            hasEmbeddedArt,
            hasFolderArt,
            replayGainTrackDb,
            replayGainAlbumDb,
            replayGainTrackPeak,
        }
    } catch {
        return {
            genres: [],
            mbArtistId: null,
            mbReleaseId: null,
            hasEmbeddedArt: false,
            hasFolderArt,
            replayGainTrackDb: null,
            replayGainAlbumDb: null,
            replayGainTrackPeak: null,
        }
    }
}

interface AlbumLlmProfile {
    albumGenres: string[]
    albumMood: string
    tracks: Record<string, string>
}

export function buildTrackProfileText(input: {
    artist: string
    album: string
    title: string
    year: number | null
    genres: string[]
    moodSummary: string
}): string {
    const parts = [
        `Artist: ${input.artist}`,
        `Album: ${input.album}`,
        `Track: ${input.title}`,
    ]
    if (input.year) parts.push(`Year: ${input.year}`)
    if (input.genres.length) parts.push(`Genres: ${input.genres.join(', ')}`)
    if (input.moodSummary) parts.push(`Style & Mood: ${input.moodSummary}`)
    return parts.join(' | ')
}

export interface OllamaClientDeps {
    baseUrl: string
    fetchImpl?: typeof fetch
}

async function generateAlbumProfileWithOllama(
    deps: OllamaClientDeps,
    model: string,
    albumInput: {
        artist: string
        album: string
        year: number | null
        existingGenres: string[]
        trackTitles: string[]
    },
    signal?: AbortSignal,
): Promise<AlbumLlmProfile> {
    const fetchFn = deps.fetchImpl ?? fetch
    const prompt = [
        'You are a musicologist building concise sonic profiles for a personal music radio station.',
        'Return ONLY valid JSON matching this schema:',
        '{ "albumGenres": ["genre1", "genre2"], "albumMood": "1-2 sentence description of sonic palette, mood, tempo feel, instrumentation, and vocal style.", "tracks": { "<exact track title>": "short 1-sentence mood/energy/instrumentation note" } }',
        'Keep albumGenres to 2-4 specific genres/subgenres (e.g. "Post-Punk", "Dream Pop", "Classic Rock"). Do not invent fake facts; if a track is unfamiliar, base its note on the album style.',
        '',
        `Artist: ${albumInput.artist}`,
        `Album: ${albumInput.album}`,
        albumInput.year ? `Year: ${albumInput.year}` : '',
        albumInput.existingGenres.length ? `Existing tags: ${albumInput.existingGenres.join(', ')}` : '',
        `Tracks:\n${albumInput.trackTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    ].filter(Boolean).join('\n')

    const res = await fetchFn(`${deps.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            prompt,
            format: 'json',
            stream: false,
            options: { temperature: 0.2 },
        }),
        signal,
    })

    if (!res.ok) {
        throw new Error(`Ollama generate (${model}) failed: HTTP ${res.status}`)
    }

    const data = await res.json() as { response?: string }
    const rawText = (data.response || '').trim()
    try {
        const parsed = JSON.parse(rawText) as Partial<AlbumLlmProfile>
        const albumGenres = Array.isArray(parsed.albumGenres)
            ? normalizeGenres(parsed.albumGenres.filter((g): g is string => typeof g === 'string')).slice(0, 5)
            : []
        const albumMood = typeof parsed.albumMood === 'string' ? parsed.albumMood.trim() : ''
        const tracks: Record<string, string> = {}
        if (parsed.tracks && typeof parsed.tracks === 'object') {
            for (const [k, v] of Object.entries(parsed.tracks)) {
                if (typeof v === 'string' && v.trim()) {
                    tracks[k.trim().toLowerCase()] = v.trim()
                }
            }
        }
        return { albumGenres, albumMood, tracks }
    } catch {
        return { albumGenres: albumInput.existingGenres, albumMood: '', tracks: {} }
    }
}

async function embedTextsWithOllama(
    deps: OllamaClientDeps,
    model: string,
    texts: string[],
    signal?: AbortSignal,
): Promise<number[][]> {
    if (texts.length === 0) return []
    const fetchFn = deps.fetchImpl ?? fetch
    const res = await fetchFn(`${deps.baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts }),
        signal,
    })
    if (!res.ok) {
        throw new Error(`Ollama embed (${model}) failed: HTTP ${res.status}`)
    }
    const data = await res.json() as { embeddings?: number[][] }
    if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
        throw new Error(`Ollama embed (${model}) returned unexpected embedding count`)
    }
    return data.embeddings
}

export function createMusicEnricher(
    db: DbClient,
    options: {
        userId?: string
        ollamaBaseUrl: string
        fetchImpl?: typeof fetch
    },
) {
    const userId = options.userId ?? 'usr_default'
    let abortController: AbortController | null = null

    const status: MusicEnrichStatus = {
        running: false,
        mode: null,
        phase: 'idle',
        llmModel: DEFAULT_MUSIC_LLM_MODEL,
        embeddingModel: DEFAULT_MUSIC_EMBED_MODEL,
        totalTracks: 0,
        processedTracks: 0,
        totalAlbums: 0,
        processedAlbums: 0,
        currentAlbum: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function getStatus(): MusicEnrichStatus {
        return { ...status }
    }

    async function getLibraryStats(): Promise<MusicLibraryStats> {
        const [totalRow, profileRows, trackArtRows] = await Promise.all([
            db
                .select({ count: sql<number>`count(*)` })
                .from(mediaFiles)
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio'))),
            db
                .select({
                    fileId: audioProfiles.fileId,
                    genres: audioProfiles.genres,
                    mbArtistId: audioProfiles.mbArtistId,
                    hasEmbeddedArt: audioProfiles.hasEmbeddedArt,
                    hasFolderArt: audioProfiles.hasFolderArt,
                    replayGainTrackDb: audioProfiles.replayGainTrackDb,
                    embeddingDim: audioProfiles.embeddingDim,
                })
                .from(audioProfiles)
                .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
                .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio'))),
            db
                .select({
                    fileId: entityArtwork.entityId,
                    source: entityArtwork.source,
                })
                .from(entityArtwork)
                .innerJoin(mediaFiles, eq(mediaFiles.id, entityArtwork.entityId))
                .where(and(
                    eq(mediaFiles.userId, userId),
                    eq(mediaFiles.mediaCategory, 'audio'),
                    eq(entityArtwork.entityType, 'track'),
                    eq(entityArtwork.role, 'cover'),
                )),
        ])

        const totalAudioTracks = Number(totalRow[0]?.count ?? 0)
        const artSourceByFile = new Map(trackArtRows.map((r) => [r.fileId, r.source]))
        const onlineSources = new Set(['coverartarchive', 'itunes', 'deezer', 'fanart'])

        let embeddedTracks = 0
        let tracksWithArt = 0
        let tracksWithEmbeddedArt = 0
        let tracksWithFolderArt = 0
        let tracksWithOnlineArt = 0
        let tracksWithAiArt = 0
        let tracksMissingArt = 0
        let tracksWithReplayGain = 0
        let tracksWithGenres = 0
        let tracksWithMbid = 0

        const seenArtFiles = new Set<string>()

        for (const row of profileRows) {
            if (row.embeddingDim && row.embeddingDim > 0) embeddedTracks++
            if (row.replayGainTrackDb !== null && row.replayGainTrackDb !== undefined) tracksWithReplayGain++
            if (Array.isArray(row.genres) && row.genres.length > 0) tracksWithGenres++
            if (row.mbArtistId) tracksWithMbid++

            const cachedSource = artSourceByFile.get(row.fileId)
            if (cachedSource) {
                seenArtFiles.add(row.fileId)
                tracksWithArt++
                if (cachedSource === 'embedded') tracksWithEmbeddedArt++
                else if (cachedSource === 'folder') tracksWithFolderArt++
                else if (onlineSources.has(cachedSource)) tracksWithOnlineArt++
                else if (cachedSource === 'ai') tracksWithAiArt++
            } else if (row.hasEmbeddedArt) {
                tracksWithArt++
                tracksWithEmbeddedArt++
            } else if (row.hasFolderArt) {
                tracksWithArt++
                tracksWithFolderArt++
            } else if (row.hasEmbeddedArt === false && row.hasFolderArt === false) {
                tracksMissingArt++
            }
        }

        // Include tracks that have cached artwork even if they don't have an audio_profiles row yet
        for (const [fileId, cachedSource] of artSourceByFile) {
            if (seenArtFiles.has(fileId)) continue
            tracksWithArt++
            if (cachedSource === 'embedded') tracksWithEmbeddedArt++
            else if (cachedSource === 'folder') tracksWithFolderArt++
            else if (onlineSources.has(cachedSource)) tracksWithOnlineArt++
            else if (cachedSource === 'ai') tracksWithAiArt++
        }

        return {
            totalAudioTracks,
            scannedTagProfiles: profileRows.length,
            embeddedTracks,
            tracksWithArt,
            tracksWithEmbeddedArt,
            tracksWithFolderArt,
            tracksWithOnlineArt,
            tracksWithAiArt,
            tracksMissingArt,
            tracksWithReplayGain,
            tracksWithGenres,
            tracksWithMbid,
        }
    }

    async function getMissingArtAlbums(limit = 100): Promise<MissingArtAlbum[]> {
        const [rows, cachedEntities] = await Promise.all([
            db
                .select({
                    id: mediaFiles.id,
                    filename: mediaFiles.filename,
                    relativePath: mediaFiles.relativePath,
                    audioArtist: mediaFiles.audioArtist,
                    audioAlbumArtist: mediaFiles.audioAlbumArtist,
                    audioAlbum: mediaFiles.audioAlbum,
                    mbReleaseId: audioProfiles.mbReleaseId,
                })
                .from(audioProfiles)
                .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
                .where(and(
                    eq(mediaFiles.userId, userId),
                    eq(mediaFiles.mediaCategory, 'audio'),
                    eq(audioProfiles.hasEmbeddedArt, false),
                    eq(audioProfiles.hasFolderArt, false),
                ))
                .orderBy(asc(mediaFiles.relativePath)),
            db
                .select({
                    entityType: entityArtwork.entityType,
                    entityId: entityArtwork.entityId,
                })
                .from(entityArtwork)
                .where(eq(entityArtwork.role, 'cover')),
        ])

        const cachedTracks = new Set(cachedEntities.filter((e) => e.entityType === 'track').map((e) => e.entityId))
        const cachedAlbums = new Set(cachedEntities.filter((e) => e.entityType === 'album').map((e) => e.entityId))

        const grouped = new Map<string, MissingArtAlbum>()
        for (const row of rows) {
            if (cachedTracks.has(row.id)) continue
            const { albumId } = computeTrackEntityIds(row)
            if (cachedAlbums.has(albumId)) continue
            const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
            const artist = row.audioAlbumArtist?.trim() || row.audioArtist?.trim() || fallbackArtist || 'Unknown Artist'
            const album = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
            const folder = dirname(row.relativePath)
            const key = `${artist.toLowerCase()}::${album.toLowerCase()}::${folder}`
            const existing = grouped.get(key)
            if (existing) {
                existing.trackCount++
                if (!existing.mbReleaseId && row.mbReleaseId) existing.mbReleaseId = row.mbReleaseId
            } else {
                grouped.set(key, {
                    artist,
                    album,
                    mbReleaseId: row.mbReleaseId ?? null,
                    trackCount: 1,
                    sampleFileId: row.id,
                    folder,
                })
            }
        }

        return [...grouped.values()].slice(0, limit)
    }

    async function runEnrichment(params: {
        mode: 'full' | 'tags_only'
        force: boolean
        llmModel: string
        embeddingModel: string
    }) {
        const controller = new AbortController()
        abortController = controller
        const deps: OllamaClientDeps = {
            baseUrl: options.ollamaBaseUrl,
            fetchImpl: options.fetchImpl,
        }

        status.running = true
        status.mode = params.mode
        status.phase = 'scanning_tags'
        status.llmModel = params.llmModel
        status.embeddingModel = params.embeddingModel
        status.processedTracks = 0
        status.processedAlbums = 0
        status.totalAlbums = 0
        status.currentAlbum = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null

        try {
            const [audioRows, existingProfiles] = await Promise.all([
                db
                    .select()
                    .from(mediaFiles)
                    .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
                    .orderBy(asc(mediaFiles.relativePath)),
                db.select().from(audioProfiles),
            ])

            const profileByFileId = new Map(existingProfiles.map((p) => [p.fileId, p]))
            status.totalTracks = audioRows.length

            // Phase A: Fast local tag/art/ReplayGain scan for tracks missing a profile (or all when force=true)
            const folderArtCache = new Map<string, boolean>()
            const now = new Date().toISOString()

            for (const row of audioRows) {
                if (controller.signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }
                const existing = profileByFileId.get(row.id)
                const needsTagScan = params.force
                    || !existing
                    || existing.hasEmbeddedArt === null
                    || existing.hasFolderArt === null

                if (needsTagScan) {
                    const extracted = await extractAudioProfileTags(row.path, folderArtCache)
                    const mergedGenres = normalizeGenres([
                        ...(extracted.genres ?? []),
                        ...(existing?.genres ?? []),
                    ])
                    const mergedReplayGainTrackDb = extracted.replayGainTrackDb ?? existing?.replayGainTrackDb ?? null
                    const mergedReplayGainAlbumDb = extracted.replayGainAlbumDb ?? existing?.replayGainAlbumDb ?? null
                    const mergedReplayGainTrackPeak = extracted.replayGainTrackPeak ?? existing?.replayGainTrackPeak ?? null
                    const mergedReplayGainAlbumPeak = existing?.replayGainAlbumPeak ?? null
                    await db
                        .insert(audioProfiles)
                        .values({
                            fileId: row.id,
                            genres: mergedGenres,
                            mbArtistId: extracted.mbArtistId,
                            mbReleaseId: extracted.mbReleaseId,
                            hasEmbeddedArt: extracted.hasEmbeddedArt,
                            hasFolderArt: extracted.hasFolderArt,
                            replayGainTrackDb: mergedReplayGainTrackDb,
                            replayGainAlbumDb: mergedReplayGainAlbumDb,
                            replayGainTrackPeak: mergedReplayGainTrackPeak,
                            replayGainAlbumPeak: mergedReplayGainAlbumPeak,
                            updatedAt: now,
                        })
                        .onConflictDoUpdate({
                            target: audioProfiles.fileId,
                            set: {
                                genres: mergedGenres,
                                mbArtistId: extracted.mbArtistId,
                                mbReleaseId: extracted.mbReleaseId,
                                hasEmbeddedArt: extracted.hasEmbeddedArt,
                                hasFolderArt: extracted.hasFolderArt,
                                replayGainTrackDb: mergedReplayGainTrackDb,
                                replayGainAlbumDb: mergedReplayGainAlbumDb,
                                replayGainTrackPeak: mergedReplayGainTrackPeak,
                                replayGainAlbumPeak: mergedReplayGainAlbumPeak,
                                updatedAt: now,
                            },
                        })

                    profileByFileId.set(row.id, {
                        fileId: row.id,
                        genres: mergedGenres,
                        mbArtistId: extracted.mbArtistId,
                        mbReleaseId: extracted.mbReleaseId,
                        hasEmbeddedArt: extracted.hasEmbeddedArt,
                        hasFolderArt: extracted.hasFolderArt,
                        replayGainTrackDb: mergedReplayGainTrackDb,
                        replayGainAlbumDb: mergedReplayGainAlbumDb,
                        replayGainTrackPeak: mergedReplayGainTrackPeak,
                        replayGainAlbumPeak: mergedReplayGainAlbumPeak,
                        moodSummary: existing?.moodSummary ?? null,
                        embedding: existing?.embedding ?? null,
                        embeddingDim: existing?.embeddingDim ?? null,
                        llmModel: existing?.llmModel ?? null,
                        embeddingModel: existing?.embeddingModel ?? null,
                        bpm: existing?.bpm ?? null,
                        energy: existing?.energy ?? null,
                        brightness: existing?.brightness ?? null,
                        danceability: existing?.danceability ?? null,
                        vocalScore: existing?.vocalScore ?? null,
                        isInstrumental: existing?.isInstrumental ?? null,
                        vocalModel: existing?.vocalModel ?? null,
                        vocalAnalyzedAt: existing?.vocalAnalyzedAt ?? null,
                        updatedAt: now,
                    })
                }

                if (params.mode === 'tags_only') {
                    status.processedTracks++
                }
            }

            if (params.mode === 'tags_only') {
                status.phase = 'completed'
                return
            }

            // Phase B: Group tracks needing LLM profile + embedding by album
            status.phase = 'enriching_albums'
            const tracksNeedingEmbed: AudioRow[] = []
            for (const row of audioRows) {
                const existing = profileByFileId.get(row.id)
                const alreadyDone = Boolean(
                    !params.force
                    && existing?.embeddingDim
                    && existing.embeddingDim > 0
                    && existing.embeddingModel === params.embeddingModel,
                )
                if (alreadyDone) {
                    status.processedTracks++
                } else {
                    tracksNeedingEmbed.push(row)
                }
            }

            const albumBuckets = new Map<string, { artist: string; album: string; year: number | null; rows: AudioRow[] }>()
            for (const row of tracksNeedingEmbed) {
                const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
                const artist = row.audioAlbumArtist?.trim() || row.audioArtist?.trim() || fallbackArtist || 'Unknown Artist'
                const album = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
                const key = `${artist.toLowerCase()}::${album.toLowerCase()}`
                const bucket = albumBuckets.get(key)
                if (bucket) {
                    bucket.rows.push(row)
                    if (!bucket.year && row.audioYear) bucket.year = row.audioYear
                } else {
                    albumBuckets.set(key, { artist, album, year: row.audioYear ?? null, rows: [row] })
                }
            }

            status.totalAlbums = albumBuckets.size

            for (const bucket of albumBuckets.values()) {
                if (controller.signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }
                status.currentAlbum = `${bucket.artist} — ${bucket.album}`

                const existingAlbumGenres = normalizeGenres(
                    bucket.rows.flatMap((r) => profileByFileId.get(r.id)?.genres ?? []),
                )
                const trackTitles = bucket.rows.map(
                    (r) => r.audioTitle?.trim() || r.filename.replace(/\.[^.]+$/, ''),
                )

                const llmProfile = await generateAlbumProfileWithOllama(
                    deps,
                    params.llmModel,
                    {
                        artist: bucket.artist,
                        album: bucket.album,
                        year: bucket.year,
                        existingGenres: existingAlbumGenres,
                        trackTitles,
                    },
                    controller.signal,
                )

                const combinedGenres = normalizeGenres([...existingAlbumGenres, ...llmProfile.albumGenres])
                const profileTexts: string[] = []
                const trackMoods: string[] = []

                for (let i = 0; i < bucket.rows.length; i++) {
                    const row = bucket.rows[i]!
                    const title = trackTitles[i]!
                    const trackArtist = row.audioArtist?.trim() || bucket.artist
                    const trackNote = llmProfile.tracks[title.toLowerCase()] || ''
                    const moodSummary = [llmProfile.albumMood, trackNote].filter(Boolean).join(' ')
                    trackMoods.push(moodSummary)
                    profileTexts.push(buildTrackProfileText({
                        artist: trackArtist,
                        album: bucket.album,
                        title,
                        year: row.audioYear ?? bucket.year,
                        genres: combinedGenres,
                        moodSummary,
                    }))
                }

                const embeddings = await embedTextsWithOllama(
                    deps,
                    params.embeddingModel,
                    profileTexts,
                    controller.signal,
                )

                const ts = new Date().toISOString()
                db.transaction((tx) => {
                    for (let i = 0; i < bucket.rows.length; i++) {
                        const row = bucket.rows[i]!
                        const vec = embeddings[i]!
                        const blob = encodeEmbedding(vec)
                        const existing = profileByFileId.get(row.id)
                        const mergedGenres = normalizeGenres([
                            ...(existing?.genres ?? []),
                            ...combinedGenres,
                        ])

                        tx.insert(audioProfiles)
                            .values({
                                fileId: row.id,
                                genres: mergedGenres,
                                moodSummary: trackMoods[i] || null,
                                embedding: blob,
                                embeddingDim: vec.length,
                                llmModel: params.llmModel,
                                embeddingModel: params.embeddingModel,
                                updatedAt: ts,
                            })
                            .onConflictDoUpdate({
                                target: audioProfiles.fileId,
                                set: {
                                    genres: mergedGenres,
                                    moodSummary: trackMoods[i] || null,
                                    embedding: blob,
                                    embeddingDim: vec.length,
                                    llmModel: params.llmModel,
                                    embeddingModel: params.embeddingModel,
                                    updatedAt: ts,
                                },
                            })
                            .run()
                    }
                })

                status.processedAlbums++
                status.processedTracks += bucket.rows.length
            }

            status.currentAlbum = null
            status.phase = 'completed'
        } catch (err) {
            if (controller.signal.aborted) {
                status.phase = 'cancelled'
            } else {
                status.phase = 'error'
                status.lastError = err instanceof Error ? err.message : String(err)
                console.error('[MusicEnricher] Enrichment failed:', err)
            }
        } finally {
            status.running = false
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(input?: {
        mode?: 'full' | 'tags_only'
        force?: boolean
        llmModel?: string
        embeddingModel?: string
    }): { started: boolean; status: MusicEnrichStatus } {
        if (status.running) {
            return { started: false, status: getStatus() }
        }
        const mode = input?.mode === 'tags_only' ? 'tags_only' : 'full'
        const force = Boolean(input?.force)
        const llmModel = input?.llmModel?.trim() || DEFAULT_MUSIC_LLM_MODEL
        const embeddingModel = input?.embeddingModel?.trim() || DEFAULT_MUSIC_EMBED_MODEL

        void runEnrichment({ mode, force, llmModel, embeddingModel })
        return { started: true, status: getStatus() }
    }

    function cancel(): MusicEnrichStatus {
        if (abortController) {
            abortController.abort()
        }
        return getStatus()
    }

    return {
        getStatus,
        getLibraryStats,
        getMissingArtAlbums,
        start,
        cancel,
        /** Exposed for synchronous awaiting in unit tests. */
        runNow: runEnrichment,
    }
}
