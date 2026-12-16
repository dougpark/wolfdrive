import { and, eq } from 'drizzle-orm'
import {
    albumCompletions,
    audioProfiles,
    mediaFiles,
    type AlbumCompletionStatus,
    type CanonicalReleaseTrack,
    type ReleaseEditionCandidate,
} from '../db/schema'
import type { db as defaultDb } from '../db'
import { isGenericAlbumArtist, parsePathAudioFallback } from './audioMetadata'
import { computeTrackEntityIds } from './artworkStore'
import { cleanSearchTitle, normalizeForMatch } from './artworkFetcher'

type DbClient = typeof defaultDb

const USER_AGENT = 'WolfDrive/1.0 (https://github.com/dougpark/wolfdrive)'
const DEFAULT_MB_DELAY_MS = 1200
const MAX_RETRY_ATTEMPTS = 4
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

export type EffectiveAlbumStatus =
    | 'incomplete'
    | 'needs_review'
    | 'complete'
    | 'unchecked'
    | 'unmatched'
    | 'dismissed'
    | 'error'

export interface StoreSearchLink {
    storeId: 'qobuz' | 'bandcamp' | 'amazon' | '7digital' | 'itunes'
    storeName: string
    label: string
    formatHint: string
    kind: 'search'
    url: string
}

export interface LocalAlbumTrack {
    fileId: string
    title: string
    artist: string
    discNumber: number | null
    trackNumber: number | null
    durationSec: number | null
    filename: string
}

export interface LocalAlbumSummary {
    albumId: string
    artist: string
    album: string
    year: number | null
    sampleFileId: string
    mbReleaseId: string | null
    tracks: LocalAlbumTrack[]
}

export interface ReconciledTrack extends CanonicalReleaseTrack {
    trackKey: string
    owned: boolean
    ownedBy: 'matched' | 'manual' | null
    matchConfidence: 'high' | 'medium' | 'manual' | null
    localFileId: string | null
    localTitle: string | null
    purchaseLinks: StoreSearchLink[]
}

export interface AlbumCompletionListItem {
    albumId: string
    artist: string
    album: string
    year: number | null
    sampleFileId: string
    artworkUrl: string
    status: EffectiveAlbumStatus
    localTrackCount: number
    canonicalTrackCount: number | null
    ownedTrackCount: number
    missingTrackCount: number | null
    unmatchedLocalCount: number
    matchConfidence: number | null
    matchMethod: string | null
    mbReleaseId: string | null
    mbReleaseGroupId: string | null
    editionSummary: string | null
    editionTitle: string | null
    editionCountry: string | null
    editionDate: string | null
    editionFormat: string | null
    editionDisambiguation: string | null
    isDismissed: boolean
    errorMessage: string | null
    checkedAt: string | null
}

export interface AlbumCompletionDetail extends AlbumCompletionListItem {
    tracks: ReconciledTrack[]
    unmatchedLocalTracks: LocalAlbumTrack[]
    candidateReleases: ReleaseEditionCandidate[]
    albumPurchaseLinks: StoreSearchLink[]
    musicBrainzUrl: string | null
}

export interface AlbumCompletionCounts {
    total: number
    incomplete: number
    needs_review: number
    complete: number
    unchecked: number
    unmatched: number
    dismissed: number
    error: number
}

export interface AlbumCompletionJobStatus {
    running: boolean
    phase: 'idle' | 'scanning' | 'completed' | 'cancelled' | 'error'
    totalAlbums: number
    processedAlbums: number
    incompleteFound: number
    needsReviewFound: number
    completeFound: number
    unmatchedFound: number
    failedAlbums: number
    currentAlbum: string | null
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
}

interface MbArtistCredit {
    name?: string
    artist?: { name?: string }
}

interface MbMediaTrack {
    position?: number
    number?: string
    title?: string
    length?: number | null
    recording?: {
        id?: string
        title?: string
        length?: number | null
    }
}

interface MbMedia {
    position?: number
    format?: string
    'track-count'?: number
    tracks?: MbMediaTrack[]
}

interface MbReleaseResponse {
    id?: string
    title?: string
    status?: string
    date?: string
    country?: string
    disambiguation?: string
    'artist-credit'?: MbArtistCredit[]
    'release-group'?: {
        id?: string
        title?: string
        'primary-type'?: string
    }
    media?: MbMedia[]
    score?: number
    'track-count'?: number
}

interface MbReleaseSearchResponse {
    releases?: MbReleaseResponse[]
}

interface ParsedMbRelease {
    mbReleaseId: string
    mbReleaseGroupId: string | null
    title: string
    artist: string
    date: string | null
    country: string | null
    format: string | null
    status: string | null
    disambiguation: string | null
    tracks: CanonicalReleaseTrack[]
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

export function makeTrackKey(discNumber: number, trackNumber: number): string {
    return `${discNumber}:${trackNumber}`
}

export function normalizeTrackTitle(raw: string): string {
    const stripped = raw
        .replace(/^\s*\d{1,3}\s*[-._)]\s*/, '')
        .replace(/\([^)]*(?:feat\.?|ft\.?|featuring|remaster\w*|radio\s+edit|album\s+version|single\s+version|explicit|clean|bonus\s+track|live)[^)]*\)/gi, ' ')
        .replace(/\[[^\]]*(?:feat\.?|ft\.?|featuring|remaster\w*|explicit|clean|bonus|flac|mp3)[^\]]*\]/gi, ' ')
        .replace(/\b(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ')
    return normalizeForMatch(stripped)
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

function tokenSimilarity(a: string, b: string): number {
    if (!a || !b) return 0
    if (a === b) return 1
    if (a.includes(b) || b.includes(a)) {
        const minLen = Math.min(a.length, b.length)
        const maxLen = Math.max(a.length, b.length)
        if (minLen >= 4 && minLen / maxLen >= 0.65) return 0.9
    }
    const tokensA = new Set(a.split(' ').filter(Boolean))
    const tokensB = new Set(b.split(' ').filter(Boolean))
    if (tokensA.size === 0 || tokensB.size === 0) return 0
    let overlap = 0
    for (const token of tokensA) {
        if (tokensB.has(token)) overlap++
    }
    const union = new Set([...tokensA, ...tokensB]).size
    return union > 0 ? overlap / union : 0
}

function isGenericTrackTitle(title: string): boolean {
    const cleaned = title.trim().toLowerCase()
    return !cleaned || /^(?:track|audio\s*track|song|untitled)\s*\d*$/i.test(cleaned)
}

export function buildStoreSearchLinks(artist: string, album: string, trackTitle?: string | null): StoreSearchLink[] {
    const cleanArtist = isGenericAlbumArtist(artist) ? '' : artist.trim()
    const cleanTarget = trackTitle?.trim() || cleanSearchTitle(album) || album.trim()
    const query = [cleanArtist, cleanTarget].filter(Boolean).join(' ').trim()
    const encoded = encodeURIComponent(query)

    return [
        {
            storeId: 'qobuz',
            storeName: 'Qobuz',
            label: 'Search Qobuz',
            formatHint: 'FLAC / Hi-Res',
            kind: 'search',
            url: `https://www.qobuz.com/us-en/search?q=${encoded}`,
        },
        {
            storeId: 'bandcamp',
            storeName: 'Bandcamp',
            label: 'Search Bandcamp',
            formatHint: 'FLAC / MP3',
            kind: 'search',
            url: `https://bandcamp.com/search?q=${encoded}`,
        },
        {
            storeId: 'amazon',
            storeName: 'Amazon Digital Music',
            label: 'Search Amazon MP3',
            formatHint: 'MP3',
            kind: 'search',
            url: `https://www.amazon.com/s?k=${encoded}&i=digital-music`,
        },
        {
            storeId: '7digital',
            storeName: '7digital',
            label: 'Search 7digital',
            formatHint: 'MP3 / FLAC',
            kind: 'search',
            url: `https://us.7digital.com/search?q=${encoded}`,
        },
        {
            storeId: 'itunes',
            storeName: 'iTunes Store',
            label: 'Search iTunes Store',
            formatHint: '256k AAC',
            kind: 'search',
            url: `https://music.apple.com/us/search?term=${encoded}`,
        },
    ]
}

export function formatEditionSummary(parts: {
    editionFormat?: string | null
    editionCountry?: string | null
    editionDate?: string | null
    editionDisambiguation?: string | null
}): string | null {
    const year = parts.editionDate ? parts.editionDate.slice(0, 4) : null
    const tokens = [
        parts.editionFormat?.trim() || null,
        parts.editionCountry?.trim() || null,
        year,
        parts.editionDisambiguation?.trim() || null,
    ].filter((v): v is string => Boolean(v))
    return tokens.length > 0 ? tokens.join(' · ') : null
}

export function reconcileAlbumTracks(
    artist: string,
    album: string,
    canonicalTracks: CanonicalReleaseTrack[],
    localTracks: LocalAlbumTrack[],
    manualOwnedKeys: string[] = [],
): {
    tracks: ReconciledTrack[]
    ownedCount: number
    missingCount: number
    matchedLocalCount: number
    unmatchedLocalTracks: LocalAlbumTrack[]
} {
    const manualSet = new Set(manualOwnedKeys)
    const usedLocalIds = new Set<string>()
    const localNormalized = localTracks.map((lt) => ({
        track: lt,
        normTitle: normalizeTrackTitle(lt.title || lt.filename),
        disc: lt.discNumber ?? 1,
    }))

    const results: ReconciledTrack[] = canonicalTracks.map((ct) => {
        const trackKey = makeTrackKey(ct.discNumber, ct.trackNumber)
        return {
            ...ct,
            trackKey,
            owned: false,
            ownedBy: null,
            matchConfidence: null,
            localFileId: null,
            localTitle: null,
            purchaseLinks: [],
        }
    })

    // Pass 1: exact normalized title matches
    for (const item of results) {
        const normCanon = normalizeTrackTitle(item.title)
        if (!normCanon) continue

        let bestIdx = -1
        let bestScore = -1
        for (let i = 0; i < localNormalized.length; i++) {
            const candidate = localNormalized[i]!
            if (usedLocalIds.has(candidate.track.fileId)) continue
            if (candidate.normTitle !== normCanon) continue

            let score = 10
            if (candidate.disc === item.discNumber) score += 2
            if (candidate.track.trackNumber === item.trackNumber) score += 4
            if (
                candidate.track.durationSec !== null
                && item.durationSec !== null
                && Math.abs(candidate.track.durationSec - item.durationSec) <= 12
            ) {
                score += 2
            }
            if (score > bestScore) {
                bestScore = score
                bestIdx = i
            }
        }

        if (bestIdx >= 0) {
            const matched = localNormalized[bestIdx]!.track
            usedLocalIds.add(matched.fileId)
            item.owned = true
            item.ownedBy = 'matched'
            item.matchConfidence = 'high'
            item.localFileId = matched.fileId
            item.localTitle = matched.title
        }
    }

    // Pass 2: fuzzy title similarity and/or track position + duration match
    for (const item of results) {
        if (item.owned) continue
        const normCanon = normalizeTrackTitle(item.title)

        let bestIdx = -1
        let bestScore = 0
        let bestConfidence: 'high' | 'medium' = 'medium'

        for (let i = 0; i < localNormalized.length; i++) {
            const candidate = localNormalized[i]!
            if (usedLocalIds.has(candidate.track.fileId)) continue

            const titleSim = tokenSimilarity(normCanon, candidate.normTitle)
            const samePosition = candidate.disc === item.discNumber && candidate.track.trackNumber === item.trackNumber
            const durationClose =
                candidate.track.durationSec !== null
                && item.durationSec !== null
                && Math.abs(candidate.track.durationSec - item.durationSec) <= 15

            if (titleSim >= 0.8) {
                const score = titleSim + (samePosition ? 0.25 : 0) + (durationClose ? 0.1 : 0)
                if (score > bestScore) {
                    bestScore = score
                    bestIdx = i
                    bestConfidence = titleSim >= 0.88 || samePosition ? 'high' : 'medium'
                }
            } else if (titleSim >= 0.6 && (samePosition || durationClose)) {
                const score = titleSim + (samePosition ? 0.2 : 0) + (durationClose ? 0.1 : 0)
                if (score > bestScore) {
                    bestScore = score
                    bestIdx = i
                    bestConfidence = 'medium'
                }
            } else if (samePosition && (durationClose || isGenericTrackTitle(candidate.track.title))) {
                const score = 0.55 + (durationClose ? 0.15 : 0)
                if (score > bestScore) {
                    bestScore = score
                    bestIdx = i
                    bestConfidence = 'medium'
                }
            }
        }

        if (bestIdx >= 0) {
            const matched = localNormalized[bestIdx]!.track
            usedLocalIds.add(matched.fileId)
            item.owned = true
            item.ownedBy = 'matched'
            item.matchConfidence = bestConfidence
            item.localFileId = matched.fileId
            item.localTitle = matched.title
        }
    }

    // Pass 3: manual owned overrides & purchase links for missing tracks
    for (const item of results) {
        if (!item.owned && (manualSet.has(item.trackKey) || (item.recordingMbid && manualSet.has(item.recordingMbid)))) {
            item.owned = true
            item.ownedBy = 'manual'
            item.matchConfidence = 'manual'
        }
        if (!item.owned) {
            item.purchaseLinks = buildStoreSearchLinks(artist, album, item.title)
        }
    }

    const ownedCount = results.filter((t) => t.owned).length
    const missingCount = results.length - ownedCount
    const matchedLocalCount = usedLocalIds.size
    const unmatchedLocalTracks = localTracks.filter((lt) => !usedLocalIds.has(lt.fileId))

    return {
        tracks: results,
        ownedCount,
        missingCount,
        matchedLocalCount,
        unmatchedLocalTracks,
    }
}

export function extractMbArtistCredit(credits?: MbArtistCredit[]): string {
    if (!credits?.length) return 'Unknown Artist'
    return credits
        .map((c) => c.name?.trim() || c.artist?.name?.trim() || '')
        .filter(Boolean)
        .join(', ') || 'Unknown Artist'
}

export function parseMbRelease(raw: MbReleaseResponse): ParsedMbRelease | null {
    if (!raw.id || !raw.title) return null
    const mediaList = raw.media ?? []
    const tracks: CanonicalReleaseTrack[] = []
    const formats = new Set<string>()

    mediaList.forEach((medium, mediumIdx) => {
        const discNumber = typeof medium.position === 'number' && medium.position > 0 ? medium.position : mediumIdx + 1
        if (medium.format?.trim()) formats.add(medium.format.trim())
        const mediaTracks = medium.tracks ?? []
        mediaTracks.forEach((tr, trIdx) => {
            const trackNumber = typeof tr.position === 'number' && tr.position > 0 ? tr.position : trIdx + 1
            const lengthMs = typeof tr.length === 'number' ? tr.length : (typeof tr.recording?.length === 'number' ? tr.recording.length : null)
            const title = tr.title?.trim() || tr.recording?.title?.trim() || `Track ${trackNumber}`
            tracks.push({
                discNumber,
                trackNumber,
                position: tr.number?.trim() || String(trackNumber),
                title,
                durationSec: lengthMs !== null ? Math.round(lengthMs / 1000) : null,
                recordingMbid: tr.recording?.id?.trim() || null,
            })
        })
    })

    return {
        mbReleaseId: raw.id,
        mbReleaseGroupId: raw['release-group']?.id?.trim() || null,
        title: raw.title.trim(),
        artist: extractMbArtistCredit(raw['artist-credit']),
        date: raw.date?.trim() || null,
        country: raw.country?.trim() || null,
        format: formats.size > 0 ? Array.from(formats).join(' + ') : null,
        status: raw.status?.trim() || null,
        disambiguation: raw.disambiguation?.trim() || null,
        tracks,
    }
}

export function scoreMbReleaseCandidate(
    localArtist: string,
    localAlbum: string,
    localTrackCount: number,
    localYear: number | null,
    candidate: MbReleaseResponse,
): { score: number; parsed: ReleaseEditionCandidate } | null {
    if (!candidate.id || !candidate.title) return null
    const candArtist = extractMbArtistCredit(candidate['artist-credit'])
    const candTitle = candidate.title.trim()

    const normLocalAlbum = normalizeForMatch(localAlbum)
    const normCandAlbum = normalizeForMatch(candTitle)
    const albumSim = tokenSimilarity(normLocalAlbum, normCandAlbum)

    const normLocalArtist = normalizeForMatch(localArtist)
    const normCandArtist = normalizeForMatch(candArtist)
    const artistSim = isGenericAlbumArtist(localArtist)
        ? 0.8
        : tokenSimilarity(normLocalArtist, normCandArtist)

    const formats = Array.from(
        new Set((candidate.media ?? []).map((m) => m.format?.trim()).filter((f): f is string => Boolean(f))),
    )
    const trackCount = typeof candidate['track-count'] === 'number'
        ? candidate['track-count']
        : (candidate.media ?? []).reduce((acc, m) => acc + (m['track-count'] ?? m.tracks?.length ?? 0), 0)

    let score = albumSim * 0.5 + artistSim * 0.3
    if (candidate.status?.toLowerCase() === 'official') score += 0.1
    if (trackCount > 0) {
        if (trackCount >= localTrackCount) {
            score += 0.08
            // Slight preference for editions close to local track count (standard vs massive 4-disc box set)
            const extraRatio = (trackCount - localTrackCount) / Math.max(localTrackCount, 1)
            if (extraRatio <= 1.0) score += 0.04
            else if (extraRatio > 2.5) score -= 0.06
        } else {
            // Penalize releases with fewer tracks than the user already owns
            score -= 0.18
        }
    }
    if (localYear && candidate.date) {
        const candYear = Number.parseInt(candidate.date.slice(0, 4), 10)
        if (Number.isFinite(candYear)) {
            if (candYear === localYear) score += 0.06
            else if (Math.abs(candYear - localYear) <= 1) score += 0.03
        }
    }
    if (candidate.country === 'US' || candidate.country === 'XW') score += 0.02
    if (formats.some((f) => /cd|digital media/i.test(f))) score += 0.02

    const clampedScore = Math.max(0, Math.min(1, Number(score.toFixed(3))))

    return {
        score: clampedScore,
        parsed: {
            mbReleaseId: candidate.id,
            mbReleaseGroupId: candidate['release-group']?.id?.trim() || null,
            title: candTitle,
            artist: candArtist,
            date: candidate.date?.trim() || null,
            country: candidate.country?.trim() || null,
            format: formats.length > 0 ? formats.join(' + ') : null,
            trackCount,
            status: candidate.status?.trim() || null,
            disambiguation: candidate.disambiguation?.trim() || null,
            score: clampedScore,
        },
    }
}

function deriveEffectiveStatus(params: {
    savedRow: typeof albumCompletions.$inferSelect | undefined
    localTrackCount: number
    canonicalTrackCount: number | null
    missingCount: number | null
    matchedLocalCount: number
    unmatchedLocalCount: number
}): EffectiveAlbumStatus {
    const { savedRow, localTrackCount, canonicalTrackCount, missingCount, matchedLocalCount, unmatchedLocalCount } = params
    if (!savedRow) return 'unchecked'
    if (savedRow.isDismissed) return 'dismissed'
    if (savedRow.status === 'unmatched' || savedRow.status === 'error') return savedRow.status
    if (!canonicalTrackCount || missingCount === null) return 'unmatched'

    if (savedRow.matchMethod !== 'manual') {
        const confidence = savedRow.matchConfidence ?? 0
        const matchRatio = localTrackCount > 0 ? matchedLocalCount / localTrackCount : 1
        const tooManyUnmatched = unmatchedLocalCount >= 2 && unmatchedLocalCount > matchedLocalCount
        if (confidence < 0.72 || matchRatio < 0.55 || tooManyUnmatched) {
            return 'needs_review'
        }
    }

    return missingCount === 0 ? 'complete' : 'incomplete'
}

export function createAlbumCompleter(
    db: DbClient,
    options: {
        userId?: string
        rateLimitMs?: number
        retryBaseMs?: number
        fetchImpl?: typeof fetch
    } = {},
) {
    const defaultUserId = options.userId ?? 'usr_default'
    const rateLimitMs = options.rateLimitMs ?? DEFAULT_MB_DELAY_MS
    const retryBaseMs = options.retryBaseMs ?? 1500
    const fetchFn = options.fetchImpl ?? fetch

    let lastMbRequestAt = 0
    let abortController: AbortController | null = null

    const status: AlbumCompletionJobStatus = {
        running: false,
        phase: 'idle',
        totalAlbums: 0,
        processedAlbums: 0,
        incompleteFound: 0,
        needsReviewFound: 0,
        completeFound: 0,
        unmatchedFound: 0,
        failedAlbums: 0,
        currentAlbum: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
    }

    function getStatus(): AlbumCompletionJobStatus {
        return { ...status }
    }

    async function mbFetchJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
        for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
            if (signal?.aborted) return null

            const elapsed = Date.now() - lastMbRequestAt
            if (elapsed < rateLimitMs) {
                await abortableSleep(rateLimitMs - elapsed, signal)
                if (signal?.aborted) return null
            }
            lastMbRequestAt = Date.now()

            try {
                const res = await fetchFn(url, {
                    headers: {
                        'User-Agent': USER_AGENT,
                        Accept: 'application/json',
                    },
                    signal,
                })

                if (res.status === 404) return null
                if (res.ok) {
                    return (await res.json()) as T
                }

                if (RETRYABLE_STATUSES.has(res.status) && attempt < MAX_RETRY_ATTEMPTS) {
                    const retryAfter = Number(res.headers.get('retry-after'))
                    const delay = Number.isFinite(retryAfter) && retryAfter > 0
                        ? retryAfter * 1000
                        : retryBaseMs * attempt
                    await abortableSleep(delay, signal)
                    continue
                }

                throw new Error(`MusicBrainz HTTP ${res.status}`)
            } catch (err) {
                if (signal?.aborted) return null
                if (attempt >= MAX_RETRY_ATTEMPTS) throw err
                await abortableSleep(retryBaseMs * attempt, signal)
            }
        }
        return null
    }

    async function loadLocalAlbums(userId = defaultUserId): Promise<Map<string, LocalAlbumSummary>> {
        const rows = await db
            .select({
                id: mediaFiles.id,
                relativePath: mediaFiles.relativePath,
                filename: mediaFiles.filename,
                audioTitle: mediaFiles.audioTitle,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
                audioTrackNumber: mediaFiles.audioTrackNumber,
                audioDiscNumber: mediaFiles.audioDiscNumber,
                audioYear: mediaFiles.audioYear,
                audioDurationSec: mediaFiles.audioDurationSec,
                mbReleaseId: audioProfiles.mbReleaseId,
            })
            .from(mediaFiles)
            .leftJoin(audioProfiles, eq(audioProfiles.fileId, mediaFiles.id))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        const grouped = new Map<string, {
            albumId: string
            album: string
            albumArtists: Map<string, number>
            trackArtists: Map<string, number>
            years: Map<number, number>
            sampleFileId: string
            mbReleaseId: string | null
            tracks: LocalAlbumTrack[]
        }>()

        for (const row of rows) {
            const { albumId } = computeTrackEntityIds(row)
            const { fallbackArtist, fallbackAlbum } = parsePathAudioFallback(row.relativePath, row.filename)
            const albumName = row.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album'
            const trackArtist = row.audioArtist?.trim() || row.audioAlbumArtist?.trim() || fallbackArtist || 'Unknown Artist'
            const rawAlbumArtist = row.audioAlbumArtist?.trim() || ''
            const trackTitle = row.audioTitle?.trim() || row.filename.replace(/\.[^.]+$/, '')

            let group = grouped.get(albumId)
            if (!group) {
                group = {
                    albumId,
                    album: albumName,
                    albumArtists: new Map(),
                    trackArtists: new Map(),
                    years: new Map(),
                    sampleFileId: row.id,
                    mbReleaseId: row.mbReleaseId?.trim() || null,
                    tracks: [],
                }
                grouped.set(albumId, group)
            }

            if (rawAlbumArtist && !isGenericAlbumArtist(rawAlbumArtist)) {
                group.albumArtists.set(rawAlbumArtist, (group.albumArtists.get(rawAlbumArtist) ?? 0) + 1)
            }
            group.trackArtists.set(trackArtist, (group.trackArtists.get(trackArtist) ?? 0) + 1)
            if (typeof row.audioYear === 'number' && row.audioYear > 1900) {
                group.years.set(row.audioYear, (group.years.get(row.audioYear) ?? 0) + 1)
            }
            if (!group.mbReleaseId && row.mbReleaseId?.trim()) {
                group.mbReleaseId = row.mbReleaseId.trim()
            }

            group.tracks.push({
                fileId: row.id,
                title: trackTitle,
                artist: trackArtist,
                discNumber: row.audioDiscNumber ?? null,
                trackNumber: row.audioTrackNumber ?? null,
                durationSec: row.audioDurationSec ?? null,
                filename: row.filename,
            })
        }

        const result = new Map<string, LocalAlbumSummary>()
        for (const [albumId, g] of grouped) {
            const pickTop = <K>(m: Map<K, number>): K | null => {
                let best: K | null = null
                let max = -1
                for (const [k, count] of m) {
                    if (count > max) {
                        max = count
                        best = k
                    }
                }
                return best
            }

            const topAlbumArtist = pickTop(g.albumArtists)
            const artist = topAlbumArtist
                ?? (g.trackArtists.size > 3 ? 'Various Artists' : (pickTop(g.trackArtists) ?? 'Unknown Artist'))
            const year = pickTop(g.years)

            g.tracks.sort((a, b) => {
                const discDiff = (a.discNumber ?? 1) - (b.discNumber ?? 1)
                if (discDiff !== 0) return discDiff
                const trackDiff = (a.trackNumber ?? Number.MAX_SAFE_INTEGER) - (b.trackNumber ?? Number.MAX_SAFE_INTEGER)
                if (trackDiff !== 0) return trackDiff
                return a.title.localeCompare(b.title)
            })

            result.set(albumId, {
                albumId,
                artist,
                album: g.album,
                year,
                sampleFileId: g.sampleFileId,
                mbReleaseId: g.mbReleaseId,
                tracks: g.tracks,
            })
        }

        return result
    }

    async function searchMbCandidates(
        artist: string,
        album: string,
        localTrackCount: number,
        localYear: number | null,
        customQuery?: string,
        signal?: AbortSignal,
    ): Promise<ReleaseEditionCandidate[]> {
        const cleanAlbum = cleanSearchTitle(album) || album
        const escapedAlbum = cleanAlbum.replace(/"/g, '\\"')
        const escapedArtist = artist.replace(/"/g, '\\"')

        const query = customQuery?.trim()
            ? customQuery.trim()
            : isGenericAlbumArtist(artist)
                ? `release:"${escapedAlbum}"`
                : `release:"${escapedAlbum}" AND artist:"${escapedArtist}"`

        const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=15`
        const data = await mbFetchJson<MbReleaseSearchResponse>(url, signal)
        const releases = data?.releases ?? []

        const scored = releases
            .map((r) => scoreMbReleaseCandidate(artist, album, localTrackCount, localYear, r))
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .sort((a, b) => b.score - a.score)

        // Deduplicate near-identical edition entries while preserving distinct editions
        const deduped: ReleaseEditionCandidate[] = []
        const seenSignatures = new Set<string>()
        for (const item of scored) {
            const p = item.parsed
            const sig = `${normalizeForMatch(p.title)}|${p.country ?? ''}|${p.date?.slice(0, 4) ?? ''}|${p.format ?? ''}|${p.trackCount}|${p.disambiguation ?? ''}`
            if (seenSignatures.has(sig)) continue
            seenSignatures.add(sig)
            deduped.push(p)
            if (deduped.length >= 12) break
        }

        return deduped
    }

    async function fetchMbReleaseDetail(mbReleaseId: string, signal?: AbortSignal): Promise<ParsedMbRelease | null> {
        const url = `https://musicbrainz.org/ws/2/release/${encodeURIComponent(mbReleaseId)}?inc=recordings+release-groups+artist-credits&fmt=json`
        const data = await mbFetchJson<MbReleaseResponse>(url, signal)
        if (!data) return null
        return parseMbRelease(data)
    }

    function buildAlbumView(
        local: LocalAlbumSummary,
        savedRow: typeof albumCompletions.$inferSelect | undefined,
    ): AlbumCompletionDetail {
        const canonicalTracks = savedRow?.canonicalTracks ?? []
        const manualOwnedKeys = savedRow?.manualOwnedKeys ?? []
        const hasCanonical = canonicalTracks.length > 0

        const reconciled = hasCanonical
            ? reconcileAlbumTracks(local.artist, local.album, canonicalTracks, local.tracks, manualOwnedKeys)
            : {
                tracks: [],
                ownedCount: local.tracks.length,
                missingCount: null as unknown as number,
                matchedLocalCount: 0,
                unmatchedLocalTracks: local.tracks,
            }

        const canonicalTrackCount = hasCanonical ? canonicalTracks.length : null
        const missingTrackCount = hasCanonical ? reconciled.missingCount : null
        const effectiveStatus = deriveEffectiveStatus({
            savedRow,
            localTrackCount: local.tracks.length,
            canonicalTrackCount,
            missingCount: missingTrackCount,
            matchedLocalCount: reconciled.matchedLocalCount,
            unmatchedLocalCount: hasCanonical ? reconciled.unmatchedLocalTracks.length : 0,
        })

        return {
            albumId: local.albumId,
            artist: local.artist,
            album: local.album,
            year: local.year,
            sampleFileId: local.sampleFileId,
            artworkUrl: `/api/audio/${local.sampleFileId}/art?size=256`,
            status: effectiveStatus,
            localTrackCount: local.tracks.length,
            canonicalTrackCount,
            ownedTrackCount: hasCanonical ? reconciled.ownedCount : local.tracks.length,
            missingTrackCount,
            unmatchedLocalCount: hasCanonical ? reconciled.unmatchedLocalTracks.length : 0,
            matchConfidence: savedRow?.matchConfidence ?? null,
            matchMethod: savedRow?.matchMethod ?? null,
            mbReleaseId: savedRow?.mbReleaseId ?? local.mbReleaseId,
            mbReleaseGroupId: savedRow?.mbReleaseGroupId ?? null,
            editionSummary: savedRow ? formatEditionSummary(savedRow) : null,
            editionTitle: savedRow?.editionTitle ?? null,
            editionCountry: savedRow?.editionCountry ?? null,
            editionDate: savedRow?.editionDate ?? null,
            editionFormat: savedRow?.editionFormat ?? null,
            editionDisambiguation: savedRow?.editionDisambiguation ?? null,
            isDismissed: Boolean(savedRow?.isDismissed),
            errorMessage: savedRow?.errorMessage ?? null,
            checkedAt: savedRow?.checkedAt ?? null,
            tracks: reconciled.tracks,
            unmatchedLocalTracks: hasCanonical ? reconciled.unmatchedLocalTracks : [],
            candidateReleases: savedRow?.candidateReleases ?? [],
            albumPurchaseLinks: buildStoreSearchLinks(local.artist, local.album),
            musicBrainzUrl: savedRow?.mbReleaseId
                ? `https://musicbrainz.org/release/${savedRow.mbReleaseId}`
                : null,
        }
    }

    async function upsertCompletionRow(
        userId: string,
        local: LocalAlbumSummary,
        data: {
            status: AlbumCompletionStatus
            matchConfidence: number | null
            matchMethod: string | null
            mbReleaseId: string | null
            mbReleaseGroupId: string | null
            editionTitle: string | null
            editionCountry: string | null
            editionDate: string | null
            editionFormat: string | null
            editionDisambiguation: string | null
            canonicalTracks: CanonicalReleaseTrack[] | null
            candidateReleases: ReleaseEditionCandidate[] | null
            manualOwnedKeys?: string[]
            isDismissed?: boolean
            errorMessage: string | null
        },
    ): Promise<typeof albumCompletions.$inferSelect> {
        const id = `${userId}:${local.albumId}`
        const now = new Date().toISOString()

        const [existing] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, id))
            .limit(1)

        const manualOwnedKeys = data.manualOwnedKeys ?? existing?.manualOwnedKeys ?? []
        const isDismissed = data.isDismissed ?? existing?.isDismissed ?? false

        const rowValues = {
            id,
            userId,
            albumId: local.albumId,
            artist: local.artist,
            album: local.album,
            status: isDismissed ? ('dismissed' as AlbumCompletionStatus) : data.status,
            matchConfidence: data.matchConfidence,
            matchMethod: data.matchMethod,
            mbReleaseId: data.mbReleaseId,
            mbReleaseGroupId: data.mbReleaseGroupId,
            editionTitle: data.editionTitle,
            editionCountry: data.editionCountry,
            editionDate: data.editionDate,
            editionFormat: data.editionFormat,
            editionDisambiguation: data.editionDisambiguation,
            canonicalTracks: data.canonicalTracks,
            manualOwnedKeys,
            candidateReleases: data.candidateReleases,
            isDismissed,
            errorMessage: data.errorMessage,
            checkedAt: now,
            updatedAt: now,
        }

        await db
            .insert(albumCompletions)
            .values(rowValues)
            .onConflictDoUpdate({
                target: albumCompletions.id,
                set: {
                    artist: rowValues.artist,
                    album: rowValues.album,
                    status: rowValues.status,
                    matchConfidence: rowValues.matchConfidence,
                    matchMethod: rowValues.matchMethod,
                    mbReleaseId: rowValues.mbReleaseId,
                    mbReleaseGroupId: rowValues.mbReleaseGroupId,
                    editionTitle: rowValues.editionTitle,
                    editionCountry: rowValues.editionCountry,
                    editionDate: rowValues.editionDate,
                    editionFormat: rowValues.editionFormat,
                    editionDisambiguation: rowValues.editionDisambiguation,
                    canonicalTracks: rowValues.canonicalTracks,
                    manualOwnedKeys: rowValues.manualOwnedKeys,
                    candidateReleases: rowValues.candidateReleases,
                    isDismissed: rowValues.isDismissed,
                    errorMessage: rowValues.errorMessage,
                    checkedAt: rowValues.checkedAt,
                    updatedAt: rowValues.updatedAt,
                },
            })

        return rowValues
    }

    async function checkAlbumInternal(
        userId: string,
        local: LocalAlbumSummary,
        signal?: AbortSignal,
    ): Promise<AlbumCompletionDetail> {
        try {
            let parsedRelease: ParsedMbRelease | null = null
            let candidates: ReleaseEditionCandidate[] = []
            let matchMethod: string | null = null
            let matchConfidence: number | null = null

            // 1. Direct lookup if local files already carry a MusicBrainz Release ID
            if (local.mbReleaseId) {
                parsedRelease = await fetchMbReleaseDetail(local.mbReleaseId, signal)
                if (signal?.aborted) {
                    throw new Error('Cancelled')
                }
                if (parsedRelease && parsedRelease.tracks.length > 0) {
                    matchMethod = 'mb_release_id'
                    matchConfidence = 0.96
                }
            }

            // 2. Otherwise search MusicBrainz for candidate editions
            if (!parsedRelease) {
                candidates = await searchMbCandidates(
                    local.artist,
                    local.album,
                    local.tracks.length,
                    local.year,
                    undefined,
                    signal,
                )
                if (signal?.aborted) {
                    throw new Error('Cancelled')
                }

                const top = candidates[0]
                if (top && top.score >= 0.45) {
                    parsedRelease = await fetchMbReleaseDetail(top.mbReleaseId, signal)
                    if (signal?.aborted) {
                        throw new Error('Cancelled')
                    }
                    if (parsedRelease && parsedRelease.tracks.length > 0) {
                        matchMethod = 'search'
                        matchConfidence = top.score
                    }
                }
            }

            if (!parsedRelease || parsedRelease.tracks.length === 0) {
                const saved = await upsertCompletionRow(userId, local, {
                    status: 'unmatched',
                    matchConfidence: null,
                    matchMethod: null,
                    mbReleaseId: null,
                    mbReleaseGroupId: null,
                    editionTitle: null,
                    editionCountry: null,
                    editionDate: null,
                    editionFormat: null,
                    editionDisambiguation: null,
                    canonicalTracks: null,
                    candidateReleases: candidates,
                    errorMessage: null,
                })
                return buildAlbumView(local, saved)
            }

            const reconciled = reconcileAlbumTracks(local.artist, local.album, parsedRelease.tracks, local.tracks)
            const derived = deriveEffectiveStatus({
                savedRow: {
                    id: `${userId}:${local.albumId}`,
                    userId,
                    albumId: local.albumId,
                    artist: local.artist,
                    album: local.album,
                    status: 'incomplete',
                    matchConfidence,
                    matchMethod,
                    mbReleaseId: parsedRelease.mbReleaseId,
                    mbReleaseGroupId: parsedRelease.mbReleaseGroupId,
                    editionTitle: parsedRelease.title,
                    editionCountry: parsedRelease.country,
                    editionDate: parsedRelease.date,
                    editionFormat: parsedRelease.format,
                    editionDisambiguation: parsedRelease.disambiguation,
                    canonicalTracks: parsedRelease.tracks,
                    manualOwnedKeys: [],
                    candidateReleases: candidates,
                    isDismissed: false,
                    errorMessage: null,
                    checkedAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
                localTrackCount: local.tracks.length,
                canonicalTrackCount: parsedRelease.tracks.length,
                missingCount: reconciled.missingCount,
                matchedLocalCount: reconciled.matchedLocalCount,
                unmatchedLocalCount: reconciled.unmatchedLocalTracks.length,
            })

            const storedStatus: AlbumCompletionStatus =
                derived === 'unchecked' ? 'unmatched' : derived

            const saved = await upsertCompletionRow(userId, local, {
                status: storedStatus,
                matchConfidence,
                matchMethod,
                mbReleaseId: parsedRelease.mbReleaseId,
                mbReleaseGroupId: parsedRelease.mbReleaseGroupId,
                editionTitle: parsedRelease.title,
                editionCountry: parsedRelease.country,
                editionDate: parsedRelease.date,
                editionFormat: parsedRelease.format,
                editionDisambiguation: parsedRelease.disambiguation,
                canonicalTracks: parsedRelease.tracks,
                candidateReleases: candidates,
                errorMessage: null,
            })

            return buildAlbumView(local, saved)
        } catch (err) {
            if (signal?.aborted) throw err
            const msg = err instanceof Error ? err.message : String(err)
            const saved = await upsertCompletionRow(userId, local, {
                status: 'error',
                matchConfidence: null,
                matchMethod: null,
                mbReleaseId: null,
                mbReleaseGroupId: null,
                editionTitle: null,
                editionCountry: null,
                editionDate: null,
                editionFormat: null,
                editionDisambiguation: null,
                canonicalTracks: null,
                candidateReleases: null,
                errorMessage: msg,
            })
            return buildAlbumView(local, saved)
        }
    }

    async function listAlbums(params: {
        userId?: string
        status?: string | null
        sort?: string | null
        search?: string | null
    } = {}): Promise<{
        albums: AlbumCompletionListItem[]
        counts: AlbumCompletionCounts
        job: AlbumCompletionJobStatus
    }> {
        const userId = params.userId ?? defaultUserId
        const [localMap, savedRows] = await Promise.all([
            loadLocalAlbums(userId),
            db.select().from(albumCompletions).where(eq(albumCompletions.userId, userId)),
        ])

        const savedByAlbumId = new Map(savedRows.map((r) => [r.albumId, r]))
        const counts: AlbumCompletionCounts = {
            total: localMap.size,
            incomplete: 0,
            needs_review: 0,
            complete: 0,
            unchecked: 0,
            unmatched: 0,
            dismissed: 0,
            error: 0,
        }

        const allItems: AlbumCompletionListItem[] = []
        for (const local of localMap.values()) {
            const detail = buildAlbumView(local, savedByAlbumId.get(local.albumId))
            counts[detail.status]++

            const {
                tracks: _t,
                unmatchedLocalTracks: _u,
                candidateReleases: _c,
                albumPurchaseLinks: _p,
                musicBrainzUrl: _m,
                ...listItem
            } = detail
            allItems.push(listItem)
        }

        const filterStatus = params.status?.trim().toLowerCase() || 'all'
        const searchNeedle = params.search?.trim().toLowerCase() || ''

        let filtered = allItems.filter((item) => {
            if (filterStatus === 'needs_review') {
                if (item.status !== 'needs_review' && item.status !== 'unmatched' && item.status !== 'error') {
                    return false
                }
            } else if (filterStatus !== 'all' && item.status !== filterStatus) {
                return false
            }

            if (searchNeedle) {
                const hay = `${item.album} ${item.artist} ${item.editionSummary ?? ''}`.toLowerCase()
                if (!hay.includes(searchNeedle)) return false
            }
            return true
        })

        const sortBy = params.sort?.trim() || 'fewest_missing'
        filtered.sort((a, b) => {
            if (sortBy === 'fewest_missing') {
                const ma = a.missingTrackCount ?? Number.MAX_SAFE_INTEGER
                const mb = b.missingTrackCount ?? Number.MAX_SAFE_INTEGER
                if (ma !== mb) return ma - mb
                return a.album.localeCompare(b.album)
            }
            if (sortBy === 'most_missing') {
                const ma = a.missingTrackCount ?? -1
                const mb = b.missingTrackCount ?? -1
                if (ma !== mb) return mb - ma
                return a.album.localeCompare(b.album)
            }
            if (sortBy === 'artist') {
                const cmp = a.artist.localeCompare(b.artist)
                return cmp !== 0 ? cmp : a.album.localeCompare(b.album)
            }
            return a.album.localeCompare(b.album)
        })

        return {
            albums: filtered,
            counts,
            job: getStatus(),
        }
    }

    async function getAlbumDetail(albumId: string, userId = defaultUserId): Promise<AlbumCompletionDetail | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null

        const [saved] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, `${userId}:${albumId}`))
            .limit(1)

        return buildAlbumView(local, saved)
    }

    async function checkSingleAlbum(albumId: string, userId = defaultUserId): Promise<AlbumCompletionDetail | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null
        return checkAlbumInternal(userId, local)
    }

    async function searchEditionsForAlbum(
        albumId: string,
        customQuery?: string,
        userId = defaultUserId,
    ): Promise<ReleaseEditionCandidate[] | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null

        const candidates = await searchMbCandidates(
            local.artist,
            local.album,
            local.tracks.length,
            local.year,
            customQuery,
        )

        // Persist refreshed candidates if a completion record exists
        const id = `${userId}:${albumId}`
        const [existing] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, id))
            .limit(1)
        if (existing) {
            await db
                .update(albumCompletions)
                .set({ candidateReleases: candidates, updatedAt: new Date().toISOString() })
                .where(eq(albumCompletions.id, id))
        }

        return candidates
    }

    async function selectEdition(
        albumId: string,
        mbReleaseId: string,
        userId = defaultUserId,
    ): Promise<AlbumCompletionDetail | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null

        const parsed = await fetchMbReleaseDetail(mbReleaseId)
        if (!parsed || parsed.tracks.length === 0) {
            throw new Error('Could not load tracklist for the selected MusicBrainz edition')
        }

        const [existing] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, `${userId}:${albumId}`))
            .limit(1)

        const reconciled = reconcileAlbumTracks(
            local.artist,
            local.album,
            parsed.tracks,
            local.tracks,
            existing?.manualOwnedKeys ?? [],
        )

        const nextStatus: AlbumCompletionStatus = reconciled.missingCount === 0 ? 'complete' : 'incomplete'
        const saved = await upsertCompletionRow(userId, local, {
            status: nextStatus,
            matchConfidence: 1.0,
            matchMethod: 'manual',
            mbReleaseId: parsed.mbReleaseId,
            mbReleaseGroupId: parsed.mbReleaseGroupId,
            editionTitle: parsed.title,
            editionCountry: parsed.country,
            editionDate: parsed.date,
            editionFormat: parsed.format,
            editionDisambiguation: parsed.disambiguation,
            canonicalTracks: parsed.tracks,
            candidateReleases: existing?.candidateReleases ?? [],
            manualOwnedKeys: existing?.manualOwnedKeys ?? [],
            isDismissed: false,
            errorMessage: null,
        })

        return buildAlbumView(local, saved)
    }

    async function toggleManualOwned(
        albumId: string,
        trackKey: string,
        owned: boolean,
        userId = defaultUserId,
    ): Promise<AlbumCompletionDetail | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null

        const id = `${userId}:${albumId}`
        const [existing] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, id))
            .limit(1)
        if (!existing) return null

        const nextSet = new Set(existing.manualOwnedKeys ?? [])
        if (owned) nextSet.add(trackKey)
        else nextSet.delete(trackKey)
        const manualOwnedKeys = Array.from(nextSet)

        const canonicalTracks = existing.canonicalTracks ?? []
        const reconciled = reconcileAlbumTracks(local.artist, local.album, canonicalTracks, local.tracks, manualOwnedKeys)
        const nextStatus = existing.isDismissed
            ? 'dismissed'
            : (reconciled.missingCount === 0 ? 'complete' : 'incomplete')

        await db
            .update(albumCompletions)
            .set({
                manualOwnedKeys,
                status: nextStatus,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(albumCompletions.id, id))

        return buildAlbumView(local, { ...existing, manualOwnedKeys, status: nextStatus })
    }

    async function setDismissed(
        albumId: string,
        dismissed: boolean,
        userId = defaultUserId,
    ): Promise<AlbumCompletionDetail | null> {
        const localMap = await loadLocalAlbums(userId)
        const local = localMap.get(albumId)
        if (!local) return null

        const id = `${userId}:${albumId}`
        const [existing] = await db
            .select()
            .from(albumCompletions)
            .where(eq(albumCompletions.id, id))
            .limit(1)

        if (!existing) {
            const saved = await upsertCompletionRow(userId, local, {
                status: dismissed ? 'dismissed' : 'unmatched',
                matchConfidence: null,
                matchMethod: null,
                mbReleaseId: null,
                mbReleaseGroupId: null,
                editionTitle: null,
                editionCountry: null,
                editionDate: null,
                editionFormat: null,
                editionDisambiguation: null,
                canonicalTracks: null,
                candidateReleases: null,
                isDismissed: dismissed,
                errorMessage: null,
            })
            return buildAlbumView(local, saved)
        }

        const canonicalTracks = existing.canonicalTracks ?? []
        let restoredStatus: AlbumCompletionStatus = existing.status === 'dismissed' ? 'unmatched' : existing.status
        if (!dismissed && canonicalTracks.length > 0) {
            const reconciled = reconcileAlbumTracks(
                local.artist,
                local.album,
                canonicalTracks,
                local.tracks,
                existing.manualOwnedKeys ?? [],
            )
            restoredStatus = reconciled.missingCount === 0 ? 'complete' : 'incomplete'
        }

        const nextStatus: AlbumCompletionStatus = dismissed ? 'dismissed' : restoredStatus
        await db
            .update(albumCompletions)
            .set({
                isDismissed: dismissed,
                status: nextStatus,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(albumCompletions.id, id))

        return buildAlbumView(local, { ...existing, isDismissed: dismissed, status: nextStatus })
    }

    async function runScan(params: { userId?: string; force?: boolean; limit?: number }) {
        const userId = params.userId ?? defaultUserId
        const controller = new AbortController()
        abortController = controller

        status.running = true
        status.phase = 'scanning'
        status.totalAlbums = 0
        status.processedAlbums = 0
        status.incompleteFound = 0
        status.needsReviewFound = 0
        status.completeFound = 0
        status.unmatchedFound = 0
        status.failedAlbums = 0
        status.currentAlbum = null
        status.startedAt = new Date().toISOString()
        status.finishedAt = null
        status.lastError = null

        try {
            const [localMap, savedRows] = await Promise.all([
                loadLocalAlbums(userId),
                db.select().from(albumCompletions).where(eq(albumCompletions.userId, userId)),
            ])

            const savedByAlbumId = new Map(savedRows.map((r) => [r.albumId, r]))
            let targets = Array.from(localMap.values()).filter((local) => {
                const existing = savedByAlbumId.get(local.albumId)
                if (existing?.isDismissed) return false
                if (!params.force && existing && existing.status !== 'error') return false
                if (params.force && existing?.matchMethod === 'manual') return false
                return true
            })

            if (params.limit && params.limit > 0) {
                targets = targets.slice(0, params.limit)
            }

            status.totalAlbums = targets.length

            for (const local of targets) {
                if (controller.signal.aborted) {
                    status.phase = 'cancelled'
                    return
                }

                status.currentAlbum = `${local.artist} — ${local.album}`
                try {
                    const result = await checkAlbumInternal(userId, local, controller.signal)
                    status.processedAlbums++
                    if (result.status === 'incomplete') status.incompleteFound++
                    else if (result.status === 'needs_review') status.needsReviewFound++
                    else if (result.status === 'complete') status.completeFound++
                    else if (result.status === 'unmatched') status.unmatchedFound++
                    else if (result.status === 'error') status.failedAlbums++
                } catch (err) {
                    if (controller.signal.aborted) {
                        status.phase = 'cancelled'
                        return
                    }
                    status.processedAlbums++
                    status.failedAlbums++
                    status.lastError = err instanceof Error ? err.message : String(err)
                }
            }

            status.phase = 'completed'
        } catch (err) {
            status.phase = 'error'
            status.lastError = err instanceof Error ? err.message : String(err)
        } finally {
            status.running = false
            status.currentAlbum = null
            status.finishedAt = new Date().toISOString()
            abortController = null
        }
    }

    function start(params: { userId?: string; force?: boolean; limit?: number } = {}): {
        started: boolean
        status: AlbumCompletionJobStatus
    } {
        if (status.running) {
            return { started: false, status: getStatus() }
        }
        void runScan(params)
        return { started: true, status: getStatus() }
    }

    function cancel(): AlbumCompletionJobStatus {
        if (abortController) {
            abortController.abort()
        }
        return getStatus()
    }

    return {
        getStatus,
        listAlbums,
        getAlbumDetail,
        checkSingleAlbum,
        searchEditionsForAlbum,
        selectEdition,
        toggleManualOwned,
        setDismissed,
        start,
        cancel,
    }
}
