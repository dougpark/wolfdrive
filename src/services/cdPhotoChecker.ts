import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { desc, eq, like } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { cdScanPhotos, cdScans, mediaFiles } from '../db/schema'
import type {
    AlbumCdPhotosResponse,
    CdExtractedTrack,
    CdExtractionResult,
    CdOllamaVisionModel,
    CdPhotoViewType,
    CdScanDetail,
    CdScanPhoto,
    CdScanSummary,
    CdTracklistSource,
    CdTrackResult,
    CdVerdict,
    LocalAlbumOption,
} from '../types/cdCheck'
import { isGenericAlbumArtist, parsePathAudioFallback } from './audioMetadata'
import { computeTrackEntityIds } from './artworkStore'
import { cleanSearchTitle, normalizeForMatch } from './artworkFetcher'
import { normalizeTrackTitle } from './albumCompleter'
import { isHeicPath } from './heicConverter'

type DbClient = typeof defaultDb

export const DEFAULT_CD_PHOTOS_DIR = process.env.CD_PHOTOS_DIR || './data/cd-photos'
export const DEFAULT_CD_VISION_MODEL = process.env.OLLAMA_CD_VISION_MODEL || 'gemma4:12b'
const DEFAULT_OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '')
const USER_AGENT = 'WolfDrive/1.0 (https://github.com/dougpark/wolfdrive)'

const VALID_VIEW_TYPES = new Set<CdPhotoViewType>(['front', 'back', 'spine', 'disc', 'booklet', 'unknown'])

export interface LocalLibraryTrack {
    fileId: string
    albumId: string
    title: string
    normTitle: string
    artist: string
    albumArtist: string
    normArtist: string
    album: string
    normAlbum: string
    discNumber: number
    trackNumber: number | null
    year: number | null
    filename: string
}

export interface LocalAlbumBucket {
    albumId: string
    artist: string
    normArtist: string
    album: string
    normAlbum: string
    year: number | null
    sampleFileId: string
    tracks: LocalLibraryTrack[]
}

export interface CdMatchSummary {
    verdict: CdVerdict
    verdictReason: string
    totalTracks: number
    ownedOnAlbumCount: number
    ownedByArtistCount: number
    ownedOtherArtistCount: number
    missingCount: number
    linkedAlbumId: string | null
    linkedAlbumName: string | null
    linkedAlbumArtist: string | null
    tracks: CdTrackResult[]
}

export function normalizeViewType(value: unknown): CdPhotoViewType {
    if (typeof value !== 'string') return 'unknown'
    const lower = value.trim().toLowerCase() as CdPhotoViewType
    return VALID_VIEW_TYPES.has(lower) ? lower : 'unknown'
}

export function normalizeArtistName(raw: string | null | undefined): string {
    if (!raw) return ''
    return normalizeForMatch(raw)
        .replace(/^the\s+/, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

export function normalizeAlbumName(raw: string | null | undefined): string {
    if (!raw) return ''
    return normalizeForMatch(cleanSearchTitle(raw) || raw)
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

export function artistsRoughlyMatch(a: string, b: string): boolean {
    const na = normalizeArtistName(a)
    const nb = normalizeArtistName(b)
    if (!na || !nb) return false
    if (na === nb) return true
    if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true
    const tokA = new Set(na.split(' ').filter((t) => t.length >= 3))
    const tokB = new Set(nb.split(' ').filter((t) => t.length >= 3))
    if (tokA.size === 0 || tokB.size === 0) return false
    let overlap = 0
    for (const t of tokA) if (tokB.has(t)) overlap++
    return overlap / Math.min(tokA.size, tokB.size) >= 0.75
}

export function tokenSimilarity(a: string, b: string): number {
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

export function buildBarcodeCandidates(rawBarcode: string | null | undefined): string[] {
    if (!rawBarcode) return []
    const digits = rawBarcode.replace(/\D/g, '')
    if (digits.length < 8) return []
    const set = new Set<string>([digits])
    if (digits.length < 12) {
        set.add(digits.padStart(12, '0'))
    }
    if (digits.length <= 12) {
        set.add(digits.padStart(13, '0'))
    }
    if (digits.length === 13 && digits.startsWith('0')) {
        set.add(digits.slice(1))
    }
    if (digits.length === 11) {
        set.add(`0${digits}`)
    }
    return Array.from(set)
}

export function parseDurationToSec(raw: unknown): number | null {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        return Math.round(raw > 10_000 ? raw / 1000 : raw)
    }
    if (typeof raw !== 'string') return null
    const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/)
    if (!m) return null
    return Number(m[1]) * 60 + Number(m[2])
}

export function parseExtractedTrackLine(raw: unknown, fallbackIndex: number): CdExtractedTrack | null {
    if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>
        const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : ''
        if (!rawTitle) return null
        const tn = typeof obj.trackNumber === 'number'
            ? obj.trackNumber
            : typeof obj.track_number === 'number'
                ? obj.track_number
                : fallbackIndex
        const dn = typeof obj.discNumber === 'number'
            ? obj.discNumber
            : typeof obj.disc_number === 'number'
                ? obj.disc_number
                : 1
        return {
            discNumber: Math.max(1, Math.round(dn)),
            trackNumber: Math.max(1, Math.round(tn)),
            title: rawTitle,
            durationSec: parseDurationToSec(obj.durationSec ?? obj.duration),
        }
    }

    if (typeof raw !== 'string') return null
    let line = raw.trim()
    if (!line) return null

    let durationSec: number | null = null
    const durMatch = line.match(/\s+(\d{1,2}:\d{2})\s*$/)
    if (durMatch) {
        durationSec = parseDurationToSec(durMatch[1])
        line = line.slice(0, durMatch.index).trim()
    }

    let trackNumber = fallbackIndex
    const numMatch = line.match(/^(\d{1,2})\s*(?:[.):\-]|\s+)\s*(.+)$/)
    if (numMatch && numMatch[2] && !/^(?:women|the\s+night|stars|berlin)/i.test(numMatch[2])) {
        const parsed = Number(numMatch[1])
        if (parsed >= 1 && parsed <= 99) {
            trackNumber = parsed
            line = numMatch[2].trim()
        }
    }

    if (!line) return null
    return {
        discNumber: 1,
        trackNumber,
        title: line,
        durationSec,
    }
}

export function computeCdVerdict(tracks: CdTrackResult[]): {
    verdict: CdVerdict
    verdictReason: string
    totalTracks: number
    ownedOnAlbumCount: number
    ownedByArtistCount: number
    ownedOtherArtistCount: number
    missingCount: number
} {
    const totalTracks = tracks.length
    let ownedOnAlbumCount = 0
    let ownedByArtistCount = 0
    let ownedOtherArtistCount = 0
    let missingCount = 0

    for (const t of tracks) {
        if (t.tier === 'owned_on_album') ownedOnAlbumCount++
        else if (t.tier === 'owned_by_artist') ownedByArtistCount++
        else if (t.tier === 'owned_other_artist') ownedOtherArtistCount++
        else missingCount++
    }

    if (totalTracks === 0) {
        return {
            verdict: 'unknown',
            verdictReason: 'No tracklist found. Try photographing the back cover or editing Artist & Album.',
            totalTracks,
            ownedOnAlbumCount,
            ownedByArtistCount,
            ownedOtherArtistCount,
            missingCount,
        }
    }

    const ownedBySameArtistTotal = ownedOnAlbumCount + ownedByArtistCount

    if (ownedOnAlbumCount === totalTracks) {
        return {
            verdict: 'skip',
            verdictReason: `Already own all ${totalTracks} tracks on this album.`,
            totalTracks,
            ownedOnAlbumCount,
            ownedByArtistCount,
            ownedOtherArtistCount,
            missingCount,
        }
    }

    if (ownedBySameArtistTotal === totalTracks) {
        return {
            verdict: 'skip',
            verdictReason: `Already own all ${totalTracks} tracks by this artist (${ownedOnAlbumCount} on this album, ${ownedByArtistCount} on other albums).`,
            totalTracks,
            ownedOnAlbumCount,
            ownedByArtistCount,
            ownedOtherArtistCount,
            missingCount,
        }
    }

    if (ownedBySameArtistTotal === 0 && ownedOtherArtistCount > 0 && missingCount <= Math.ceil(totalTracks * 0.25)) {
        return {
            verdict: 'optional',
            verdictReason: `0/${totalTracks} by this artist, but ${ownedOtherArtistCount}/${totalTracks} song titles exist by other artists.`,
            totalTracks,
            ownedOnAlbumCount,
            ownedByArtistCount,
            ownedOtherArtistCount,
            missingCount,
        }
    }

    const effectiveMissing = totalTracks - ownedBySameArtistTotal
    if (ownedBySameArtistTotal / totalTracks >= 0.75) {
        return {
            verdict: 'optional',
            verdictReason: `Own ${ownedBySameArtistTotal}/${totalTracks} tracks by this artist — only ${effectiveMissing} missing.`,
            totalTracks,
            ownedOnAlbumCount,
            ownedByArtistCount,
            ownedOtherArtistCount,
            missingCount,
        }
    }

    return {
        verdict: 'buy',
        verdictReason: `Missing ${effectiveMissing} of ${totalTracks} tracks${ownedBySameArtistTotal > 0 ? ` (own ${ownedBySameArtistTotal} by this artist)` : ''}.`,
        totalTracks,
        ownedOnAlbumCount,
        ownedByArtistCount,
        ownedOtherArtistCount,
        missingCount,
    }
}

export function buildLocalAudioIndex(rows: Array<{
    id: string
    path: string
    relativePath?: string | null
    filename: string
    audioTitle: string | null
    audioArtist: string | null
    audioAlbumArtist: string | null
    audioAlbum: string | null
    audioTrackNumber: number | null
    audioDiscNumber: number | null
    audioYear: number | null
}>): { tracks: LocalLibraryTrack[]; albums: LocalAlbumBucket[]; albumsById: Map<string, LocalAlbumBucket> } {
    const tracks: LocalLibraryTrack[] = []
    const albumsById = new Map<string, LocalAlbumBucket>()

    for (const row of rows) {
        const relPath = row.relativePath || row.path
        const fallback = parsePathAudioFallback(relPath, row.filename)
        const title = row.audioTitle?.trim() || fallback.fallbackTitle || row.filename.replace(/\.[^.]+$/, '')
        const artist = row.audioArtist?.trim() || fallback.fallbackArtist || 'Unknown Artist'
        const albumArtist = (!isGenericAlbumArtist(row.audioAlbumArtist) ? row.audioAlbumArtist?.trim() : null)
            || (!isGenericAlbumArtist(artist) ? artist : null)
            || row.audioAlbumArtist?.trim()
            || artist
        const album = row.audioAlbum?.trim() || fallback.fallbackAlbum || 'Unknown Album'
        const { albumId } = computeTrackEntityIds({
            relativePath: relPath,
            filename: row.filename,
            audioArtist: row.audioArtist,
            audioAlbumArtist: row.audioAlbumArtist,
            audioAlbum: row.audioAlbum,
        })

        const lt: LocalLibraryTrack = {
            fileId: row.id,
            albumId,
            title,
            normTitle: normalizeTrackTitle(title),
            artist,
            albumArtist,
            normArtist: normalizeArtistName(artist),
            album,
            normAlbum: normalizeAlbumName(album),
            discNumber: row.audioDiscNumber ?? 1,
            trackNumber: row.audioTrackNumber ?? null,
            year: row.audioYear ?? null,
            filename: row.filename,
        }
        tracks.push(lt)

        let bucket = albumsById.get(albumId)
        if (!bucket) {
            bucket = {
                albumId,
                artist: albumArtist,
                normArtist: normalizeArtistName(albumArtist),
                album,
                normAlbum: normalizeAlbumName(album),
                year: lt.year,
                sampleFileId: row.id,
                tracks: [],
            }
            albumsById.set(albumId, bucket)
        }
        bucket.tracks.push(lt)
        if (!bucket.year && lt.year) bucket.year = lt.year
    }

    return { tracks, albums: Array.from(albumsById.values()), albumsById }
}

const GENERIC_CLASSICAL_MOVEMENTS = new Set([
    'allegro', 'largo', 'adagio', 'presto', 'andante', 'vivace', 'moderato',
    'allegro non molto', 'allegro ma non troppo', 'allegretto', 'grave', 'lento',
    'adagio e piano presto e forte', 'largo e pianissimo sempre',
])

function isGenericMovementTitle(normTitle: string): boolean {
    if (!normTitle) return true
    if (GENERIC_CLASSICAL_MOVEMENTS.has(normTitle)) return true
    return /^(?:i|ii|iii|iv|v)?\s*(?:allegro|largo|adagio|presto|andante|vivace|moderato)\b/.test(normTitle) && normTitle.length <= 36
}

export function matchCdAgainstLibrary(
    input: {
        artist: string | null
        albumTitle: string | null
        tracks: CdExtractedTrack[]
        preferredAlbumId?: string | null
    },
    index: { tracks: LocalLibraryTrack[]; albums: LocalAlbumBucket[]; albumsById: Map<string, LocalAlbumBucket> },
): CdMatchSummary {
    const queryArtist = input.artist?.trim() || ''
    const queryAlbum = input.albumTitle?.trim() || ''
    const normQueryAlbum = normalizeAlbumName(queryAlbum)

    // 1. Choose linked local album: explicit override (including explicit null = unlinked) > auto-detect
    let linkedBucket: LocalAlbumBucket | null = null
    if (input.preferredAlbumId === null) {
        linkedBucket = null
    } else if (input.preferredAlbumId && index.albumsById.has(input.preferredAlbumId)) {
        linkedBucket = index.albumsById.get(input.preferredAlbumId)!
    } else {
        let bestBucket: LocalAlbumBucket | null = null
        let bestScore = 0

        for (const bucket of index.albums) {
            if (!bucket.album || bucket.normAlbum === 'unknown album') continue
            const artistMatch = queryArtist ? artistsRoughlyMatch(queryArtist, bucket.artist) : false
            const albumSim = normQueryAlbum ? tokenSimilarity(normQueryAlbum, bucket.normAlbum) : 0

            let score = 0
            if (artistMatch && albumSim >= 0.75) {
                score = 100 + albumSim * 20
            } else if (albumSim >= 0.88 && (!queryArtist || artistMatch)) {
                score = 90 + albumSim * 15
            } else if (artistMatch && input.tracks.length > 0) {
                // Count how many CD tracks match titles in this album (handles bilingual / subtitled albums)
                let hits = 0
                for (const ct of input.tracks) {
                    const nt = normalizeTrackTitle(ct.title)
                    if (!nt || isGenericMovementTitle(nt)) continue
                    if (bucket.tracks.some((lt) => lt.normTitle === nt || tokenSimilarity(nt, lt.normTitle) >= 0.8)) {
                        hits++
                    }
                }
                if (hits >= Math.max(2, Math.ceil(input.tracks.length * 0.4))) {
                    score = 70 + (hits / input.tracks.length) * 25
                }
            } else if (!queryArtist && input.tracks.length >= 3) {
                // Even if artist was misread (e.g. Kepler trap on CD 4), match by strong multi-track overlap!
                let hits = 0
                for (const ct of input.tracks) {
                    const nt = normalizeTrackTitle(ct.title)
                    if (!nt || isGenericMovementTitle(nt)) continue
                    if (bucket.tracks.some((lt) => lt.normTitle === nt)) hits++
                }
                if (hits >= Math.max(3, Math.ceil(input.tracks.length * 0.5))) {
                    score = 80 + (hits / input.tracks.length) * 20
                }
            }

            if (score > bestScore) {
                bestScore = score
                bestBucket = bucket
            }
        }
        linkedBucket = bestBucket
    }

    const effectiveArtist = queryArtist || linkedBucket?.artist || ''
    const sameArtistTracks = effectiveArtist
        ? index.tracks.filter((lt) => artistsRoughlyMatch(effectiveArtist, lt.artist) || artistsRoughlyMatch(effectiveArtist, lt.albumArtist))
        : []

    // Build exact-title lookup across entire library for fast Tier 3 checks
    const tracksByExactNormTitle = new Map<string, LocalLibraryTrack[]>()
    for (const lt of index.tracks) {
        if (!lt.normTitle || isGenericMovementTitle(lt.normTitle)) continue
        const list = tracksByExactNormTitle.get(lt.normTitle)
        if (list) list.push(lt)
        else tracksByExactNormTitle.set(lt.normTitle, [lt])
    }

    const usedLinkedFileIds = new Set<string>()
    const results: CdTrackResult[] = input.tracks.map((ct) => {
        const nt = normalizeTrackTitle(ct.title)
        const genericMovement = isGenericMovementTitle(nt)

        // Tier 1: Owned on the linked album
        if (linkedBucket) {
            let bestLocal: LocalLibraryTrack | null = null
            let bestSim = 0

            for (const lt of linkedBucket.tracks) {
                if (usedLinkedFileIds.has(lt.fileId)) continue
                if (!genericMovement && nt && lt.normTitle) {
                    const sim = tokenSimilarity(nt, lt.normTitle)
                    if (sim >= 0.72 && sim > bestSim) {
                        bestSim = sim
                        bestLocal = lt
                    }
                }
            }

            // Fallback for classical movements or numbered tracks on the linked album:
            // match by exact disc+trackNumber if the movement keyword also appears in the local title
            if (!bestLocal && ct.trackNumber) {
                const byNum = linkedBucket.tracks.find(
                    (lt) =>
                        !usedLinkedFileIds.has(lt.fileId) &&
                        lt.discNumber === ct.discNumber &&
                        lt.trackNumber === ct.trackNumber,
                )
                if (byNum) {
                    const firstWord = nt.split(' ').find((w) => w.length >= 4) || ''
                    if (!nt || !firstWord || byNum.normTitle.includes(firstWord) || tokenSimilarity(nt, byNum.normTitle) >= 0.4) {
                        bestLocal = byNum
                    }
                }
            }

            if (bestLocal) {
                usedLinkedFileIds.add(bestLocal.fileId)
                return {
                    discNumber: ct.discNumber,
                    trackNumber: ct.trackNumber,
                    title: ct.title,
                    durationSec: ct.durationSec,
                    tier: 'owned_on_album',
                    matchedFileId: bestLocal.fileId,
                    matchedTitle: bestLocal.title,
                    matchedArtist: bestLocal.artist,
                    matchedAlbum: bestLocal.album,
                    otherArtistCount: 0,
                }
            }
        }

        // Tier 2: Owned by same artist on another album / compilation
        if (!genericMovement && nt && sameArtistTracks.length > 0) {
            let bestLocal: LocalLibraryTrack | null = null
            let bestSim = 0
            for (const lt of sameArtistTracks) {
                const sim = tokenSimilarity(nt, lt.normTitle)
                if (sim >= 0.78 && sim > bestSim) {
                    bestSim = sim
                    bestLocal = lt
                }
            }
            if (bestLocal) {
                return {
                    discNumber: ct.discNumber,
                    trackNumber: ct.trackNumber,
                    title: ct.title,
                    durationSec: ct.durationSec,
                    tier: 'owned_by_artist',
                    matchedFileId: bestLocal.fileId,
                    matchedTitle: bestLocal.title,
                    matchedArtist: bestLocal.artist,
                    matchedAlbum: bestLocal.album,
                    otherArtistCount: 0,
                }
            }
        }

        // Tier 3: Owned by a different artist (exact normalized title match, e.g. holiday standards)
        if (!genericMovement && nt && nt.length >= 4) {
            const hits = tracksByExactNormTitle.get(nt)
            if (hits && hits.length > 0) {
                const first = hits[0]!
                return {
                    discNumber: ct.discNumber,
                    trackNumber: ct.trackNumber,
                    title: ct.title,
                    durationSec: ct.durationSec,
                    tier: 'owned_other_artist',
                    matchedFileId: first.fileId,
                    matchedTitle: first.title,
                    matchedArtist: first.artist,
                    matchedAlbum: first.album,
                    otherArtistCount: hits.length,
                }
            }
        }

        // Tier 4: Missing
        return {
            discNumber: ct.discNumber,
            trackNumber: ct.trackNumber,
            title: ct.title,
            durationSec: ct.durationSec,
            tier: 'missing',
            matchedFileId: null,
            matchedTitle: null,
            matchedArtist: null,
            matchedAlbum: null,
            otherArtistCount: 0,
        }
    })

    const summary = computeCdVerdict(results)
    return {
        ...summary,
        linkedAlbumId: linkedBucket?.albumId ?? null,
        linkedAlbumName: linkedBucket?.album ?? null,
        linkedAlbumArtist: linkedBucket?.artist ?? null,
        tracks: results,
    }
}

export async function listVisionModels(ollamaBaseUrl = DEFAULT_OLLAMA_BASE_URL): Promise<{
    reachable: boolean
    defaultModel: string
    models: CdOllamaVisionModel[]
}> {
    try {
        const res = await fetch(`${ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) })
        if (!res.ok) return { reachable: false, defaultModel: DEFAULT_CD_VISION_MODEL, models: [] }
        const data = await res.json() as {
            models?: Array<{
                name?: string
                size?: number
                capabilities?: string[]
                details?: { parameter_size?: string; families?: string[] }
            }>
        }
        const rawModels = data.models || []
        const models: CdOllamaVisionModel[] = rawModels
            .filter((m) => typeof m.name === 'string' && m.name.length > 0)
            .map((m) => {
                const caps = Array.isArray(m.capabilities) ? m.capabilities : []
                const nameLower = m.name!.toLowerCase()
                const supportsVision =
                    caps.includes('vision') ||
                    /gemma4|qwen3\.5|qwen2\.5vl|llava|moondream|minicpm-v|llama3\.2-vision/.test(nameLower)
                return {
                    name: m.name!,
                    sizeBytes: typeof m.size === 'number' ? m.size : null,
                    parameterSize: m.details?.parameter_size ?? null,
                    supportsVision,
                }
            })
            .filter((m) => m.supportsVision)

        return { reachable: true, defaultModel: DEFAULT_CD_VISION_MODEL, models }
    } catch {
        return { reachable: false, defaultModel: DEFAULT_CD_VISION_MODEL, models: [] }
    }
}

/**
 * Downscales large phone JPEGs (e.g., 3024x4032) to max 1600px JPEG for fast Ollama inference.
 * Falls back to the original buffer if python3/PIL isn't available.
 */
async function prepareImageForVision(imageBytes: Buffer, filename: string): Promise<string> {
    try {
        const proc = Bun.spawn(
            [
                'python3',
                '-c',
                `import sys, io
from PIL import Image, ImageOps
data = sys.stdin.buffer.read()
im = Image.open(io.BytesIO(data))
im = ImageOps.exif_transpose(im)
if im.mode not in ('RGB', 'L'):
    im = im.convert('RGB')
im.thumbnail((1600, 1600))
out = io.BytesIO()
im.save(out, format='JPEG', quality=88)
sys.stdout.buffer.write(out.getvalue())`,
            ],
            { stdin: imageBytes, stdout: 'pipe', stderr: 'pipe' },
        )
        const [stdout, exitCode] = await Promise.all([
            new Response(proc.stdout).arrayBuffer(),
            proc.exited,
        ])
        if (exitCode === 0 && stdout.byteLength > 0) {
            return Buffer.from(stdout).toString('base64')
        }
    } catch {
        // Fallback to raw image bytes
    }
    void filename
    return imageBytes.toString('base64')
}

export async function convertHeicBufferToJpeg(bytes: Buffer, filename: string): Promise<{ bytes: Buffer; mimeType: string; ext: string }> {
    if (!isHeicPath(filename)) {
        const lowerExt = extname(filename).toLowerCase()
        if (lowerExt === '.png') return { bytes, mimeType: 'image/png', ext: '.png' }
        if (lowerExt === '.webp') return { bytes, mimeType: 'image/webp', ext: '.webp' }
        return { bytes, mimeType: 'image/jpeg', ext: '.jpg' }
    }

    // Try pillow-heif or sips/ffmpeg/heif-convert via subprocess if available; otherwise store raw
    try {
        const proc = Bun.spawn(
            [
                'python3',
                '-c',
                `import sys, io
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass
from PIL import Image, ImageOps
im = Image.open(io.BytesIO(sys.stdin.buffer.read()))
im = ImageOps.exif_transpose(im).convert('RGB')
out = io.BytesIO()
im.save(out, format='JPEG', quality=92)
sys.stdout.buffer.write(out.getvalue())`,
            ],
            { stdin: bytes, stdout: 'pipe', stderr: 'pipe' },
        )
        const [stdout, exitCode] = await Promise.all([
            new Response(proc.stdout).arrayBuffer(),
            proc.exited,
        ])
        if (exitCode === 0 && stdout.byteLength > 0) {
            return { bytes: Buffer.from(stdout), mimeType: 'image/jpeg', ext: '.jpg' }
        }
    } catch {
        // ignore
    }

    return { bytes, mimeType: 'image/heic', ext: '.heic' }
}

const CD_VISION_PROMPT = `You are analyzing 1 or more photos of the SAME music CD case (which may include the back cover, front cover, spine, or disc).
Combine information across ALL provided photos to produce one unified JSON object with these exact keys:
{
  "view_types": ["back" | "front" | "spine" | "disc" | "booklet" | "unknown"],
  "artist": string | null,
  "album_title": string | null,
  "year": string | null,
  "label": string | null,
  "catalog_number": string | null,
  "barcode": string | null,
  "tracks": [
    { "disc_number": 1, "track_number": 1, "title": "Track Title", "duration": "3:45" }
  ],
  "confidence": "high" | "medium" | "low",
  "notes": string
}
Rules:
- "view_types" MUST have one entry per input photo in the exact order provided.
- Use the cleanest artist and album title across all photos (for example, prefer the spine or front cover over stylized artwork or quotes printed on the back).
- Only include tracks actually printed and readable in the photos.
- For classical CDs, include the parent work/concerto name with each movement title (e.g. "Concerto No. 1 Spring: I. Allegro") rather than just "Allegro".
- Read all barcode digits carefully (including any leading 0) if a barcode is visible.
- Return ONLY valid JSON.`

export async function extractCdInfoWithOllama(
    photos: Array<{ bytes: Buffer; filename: string }>,
    options: { model?: string; ollamaBaseUrl?: string; fetchFn?: typeof fetch } = {},
): Promise<CdExtractionResult> {
    const model = options.model?.trim() || DEFAULT_CD_VISION_MODEL
    const baseUrl = (options.ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '')
    const fetchFn = options.fetchFn || fetch

    const base64Images = await Promise.all(
        photos.map((p) => prepareImageForVision(p.bytes, p.filename)),
    )

    const res = await fetchFn(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            stream: false,
            think: false,
            format: 'json',
            messages: [
                {
                    role: 'user',
                    content: CD_VISION_PROMPT,
                    images: base64Images,
                },
            ],
            options: { temperature: 0.1 },
        }),
        signal: AbortSignal.timeout(120_000),
    })

    if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Ollama vision request failed (${res.status}): ${text.slice(0, 300)}`)
    }

    const payload = await res.json() as { message?: { content?: string } }
    const rawContent = payload.message?.content?.trim() || '{}'
    let parsed: Record<string, unknown> = {}
    try {
        parsed = JSON.parse(rawContent) as Record<string, unknown>
    } catch {
        const jsonMatch = rawContent.match(/\{[\s\S]*\}/)
        if (jsonMatch) {
            parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
        }
    }

    const rawViews = Array.isArray(parsed.view_types) ? parsed.view_types : []
    const viewTypes: CdPhotoViewType[] = photos.map((_, i) => normalizeViewType(rawViews[i]))

    const rawTracks = Array.isArray(parsed.tracks) ? parsed.tracks : []
    const tracks: CdExtractedTrack[] = []
    for (let i = 0; i < rawTracks.length; i++) {
        const t = parseExtractedTrackLine(rawTracks[i], i + 1)
        if (t) tracks.push(t)
    }

    const strOrNull = (v: unknown): string | null =>
        typeof v === 'string' && v.trim().length > 0 ? v.trim() : null

    const conf = parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
        ? parsed.confidence
        : 'medium'

    return {
        artist: strOrNull(parsed.artist),
        albumTitle: strOrNull(parsed.album_title ?? parsed.albumTitle),
        year: strOrNull(parsed.year),
        label: strOrNull(parsed.label),
        catalogNumber: strOrNull(parsed.catalog_number ?? parsed.catalogNumber),
        barcode: strOrNull(parsed.barcode),
        viewTypes,
        tracks,
        confidence: conf,
        notes: strOrNull(parsed.notes),
    }
}

interface MbLookupResult {
    releaseId: string
    artist: string | null
    albumTitle: string | null
    year: string | null
    tracks: CdExtractedTrack[]
}

async function fetchMbReleaseTracks(releaseId: string, fetchFn: typeof fetch = fetch): Promise<MbLookupResult | null> {
    const url = `https://musicbrainz.org/ws/2/release/${encodeURIComponent(releaseId)}?inc=recordings+artist-credits&fmt=json`
    const res = await fetchFn(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const data = await res.json() as {
        id?: string
        title?: string
        date?: string
        'artist-credit'?: Array<{ name?: string; joinphrase?: string }>
        media?: Array<{
            position?: number
            tracks?: Array<{
                position?: number
                title?: string
                length?: number | null
                recording?: { title?: string; length?: number | null }
            }>
        }>
    }

    const tracks: CdExtractedTrack[] = []
    for (const medium of data.media || []) {
        const discNumber = medium.position ?? 1
        for (let i = 0; i < (medium.tracks || []).length; i++) {
            const mt = medium.tracks![i]!
            const title = (mt.title || mt.recording?.title || '').trim()
            if (!title) continue
            const lenMs = mt.length ?? mt.recording?.length ?? null
            tracks.push({
                discNumber,
                trackNumber: mt.position ?? i + 1,
                title,
                durationSec: lenMs && lenMs > 0 ? Math.round(lenMs / 1000) : null,
            })
        }
    }

    const artist = (data['artist-credit'] || [])
        .map((c) => `${c.name || ''}${c.joinphrase || ''}`)
        .join('')
        .trim() || null

    return {
        releaseId: data.id || releaseId,
        artist,
        albumTitle: data.title?.trim() || null,
        year: data.date ? data.date.slice(0, 4) : null,
        tracks,
    }
}

export async function lookupMusicBrainzReleaseForCd(
    input: {
        barcode?: string | null
        catalogNumber?: string | null
        artist?: string | null
        albumTitle?: string | null
    },
    fetchFn: typeof fetch = fetch,
): Promise<MbLookupResult | null> {
    const queries: string[] = []
    for (const bc of buildBarcodeCandidates(input.barcode)) {
        queries.push(`barcode:${bc}`)
    }
    if (input.catalogNumber && input.artist) {
        queries.push(`catno:"${input.catalogNumber.replace(/"/g, '')}" AND artist:"${input.artist.replace(/"/g, '')}"`)
    }
    if (input.artist && input.albumTitle) {
        queries.push(`artist:"${input.artist.replace(/"/g, '')}" AND release:"${input.albumTitle.replace(/"/g, '')}"`)
    }

    for (const q of queries.slice(0, 4)) {
        try {
            const url = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(q)}&fmt=json&limit=3`
            const res = await fetchFn(url, {
                headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
                signal: AbortSignal.timeout(8000),
            })
            if (!res.ok) continue
            const data = await res.json() as {
                releases?: Array<{ id?: string; score?: number }>
            }
            const top = (data.releases || []).find((r) => r.id && (r.score ?? 0) >= 85)
            if (top?.id) {
                const detail = await fetchMbReleaseTracks(top.id, fetchFn)
                if (detail && detail.tracks.length > 0) return detail
            }
        } catch {
            // Best-effort enrichment; keep going if MusicBrainz times out or rate-limits
        }
    }
    return null
}

export function resolveCdPhotosDir(customDir?: string): string {
    const dir = resolve(customDir || DEFAULT_CD_PHOTOS_DIR)
    mkdirSync(dir, { recursive: true })
    return dir
}

export function saveCdPhotoFile(
    photosDir: string,
    scanId: string,
    photoId: string,
    ext: string,
    bytes: Buffer,
): string {
    const safeExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`
    const scanDir = join(photosDir, scanId)
    mkdirSync(scanDir, { recursive: true })
    const storedRel = `${scanId}/${photoId}${safeExt}`
    writeFileSync(join(photosDir, storedRel), bytes)
    return storedRel
}

export function removeCdPhotoFile(photosDir: string, storedFilename: string): void {
    const full = join(photosDir, storedFilename)
    if (existsSync(full)) {
        try {
            unlinkSync(full)
        } catch {
            // ignore
        }
    }
}

export function removeCdScanDirectory(photosDir: string, scanId: string): void {
    const dir = join(photosDir, scanId)
    if (existsSync(dir)) {
        try {
            rmSync(dir, { recursive: true, force: true })
        } catch {
            // ignore
        }
    }
}

export async function loadLocalAudioIndexFromDb(db: DbClient) {
    const rows = await db
        .select({
            id: mediaFiles.id,
            path: mediaFiles.path,
            relativePath: mediaFiles.relativePath,
            filename: mediaFiles.filename,
            audioTitle: mediaFiles.audioTitle,
            audioArtist: mediaFiles.audioArtist,
            audioAlbumArtist: mediaFiles.audioAlbumArtist,
            audioAlbum: mediaFiles.audioAlbum,
            audioTrackNumber: mediaFiles.audioTrackNumber,
            audioDiscNumber: mediaFiles.audioDiscNumber,
            audioYear: mediaFiles.audioYear,
        })
        .from(mediaFiles)
        .where(like(mediaFiles.mimeType, 'audio/%'))

    return buildLocalAudioIndex(rows)
}

export async function listLocalAlbumsForLinking(
    db: DbClient,
    query = '',
    limit = 60,
): Promise<LocalAlbumOption[]> {
    const index = await loadLocalAudioIndexFromDb(db)
    const q = query.trim().toLowerCase()
    const filtered = index.albums
        .filter((b) => {
            if (!q) return true
            return (
                b.album.toLowerCase().includes(q) ||
                b.artist.toLowerCase().includes(q)
            )
        })
        .sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album))
        .slice(0, limit)

    return filtered.map((b) => ({
        albumId: b.albumId,
        artist: b.artist,
        album: b.album,
        year: b.year,
        trackCount: b.tracks.length,
        sampleFileId: b.sampleFileId,
        artworkUrl: `/api/audio/${encodeURIComponent(b.sampleFileId)}/art`,
    }))
}

function mapPhotoRow(row: typeof cdScanPhotos.$inferSelect): CdScanPhoto {
    return {
        id: row.id,
        scanId: row.scanId,
        linkedAlbumId: row.linkedAlbumId ?? null,
        viewType: normalizeViewType(row.viewType),
        originalFilename: row.originalFilename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        sortOrder: row.sortOrder,
        imageUrl: `/api/music/cd-check/photos/${encodeURIComponent(row.id)}/image`,
        createdAt: row.createdAt,
    }
}

function mapScanSummary(
    row: typeof cdScans.$inferSelect,
    photos: CdScanPhoto[],
): CdScanSummary {
    const preferredPhoto =
        photos.find((p) => p.viewType === 'front') ||
        photos.find((p) => p.viewType === 'back') ||
        photos[0] ||
        null

    return {
        id: row.id,
        artist: row.artist ?? null,
        albumTitle: row.albumTitle ?? null,
        year: row.year ?? null,
        label: row.label ?? null,
        catalogNumber: row.catalogNumber ?? null,
        barcode: row.barcode ?? null,
        modelUsed: row.modelUsed ?? null,
        verdict: (row.verdict as CdVerdict) || 'unknown',
        verdictReason: row.verdictReason ?? null,
        totalTracks: row.totalTracks,
        ownedOnAlbumCount: row.ownedOnAlbumCount,
        ownedByArtistCount: row.ownedByArtistCount,
        ownedOtherArtistCount: row.ownedOtherArtistCount,
        missingCount: row.missingCount,
        linkedAlbumId: row.linkedAlbumId ?? null,
        linkedAlbumName: row.linkedAlbumName ?? null,
        linkedAlbumArtist: row.linkedAlbumArtist ?? null,
        mbReleaseId: row.mbReleaseId ?? null,
        tracklistSource: (row.tracklistSource as CdTracklistSource) || 'photo',
        photoCount: photos.length,
        primaryPhotoUrl: preferredPhoto?.imageUrl ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

export async function listCdScans(db: DbClient, limit = 50): Promise<CdScanSummary[]> {
    const scanRows = await db
        .select()
        .from(cdScans)
        .orderBy(desc(cdScans.createdAt))
        .limit(limit)

    if (scanRows.length === 0) return []
    const allPhotos = await db.select().from(cdScanPhotos)
    const photosByScan = new Map<string, CdScanPhoto[]>()
    for (const p of allPhotos) {
        const mapped = mapPhotoRow(p)
        const list = photosByScan.get(p.scanId)
        if (list) list.push(mapped)
        else photosByScan.set(p.scanId, [mapped])
    }
    for (const list of photosByScan.values()) {
        list.sort((a, b) => a.sortOrder - b.sortOrder)
    }

    return scanRows.map((row) => mapScanSummary(row, photosByScan.get(row.id) || []))
}

export async function getCdScanDetail(db: DbClient, scanId: string): Promise<CdScanDetail | null> {
    const [row] = await db.select().from(cdScans).where(eq(cdScans.id, scanId)).limit(1)
    if (!row) return null
    const photoRows = await db.select().from(cdScanPhotos).where(eq(cdScanPhotos.scanId, scanId))
    const photos = photoRows.map(mapPhotoRow).sort((a, b) => a.sortOrder - b.sortOrder)
    return {
        ...mapScanSummary(row, photos),
        extraction: row.extractionJson ?? null,
        tracks: row.tracksJson ?? [],
        photos,
        notes: row.notes ?? null,
    }
}

export async function getAlbumCdPhotos(db: DbClient, albumId: string): Promise<AlbumCdPhotosResponse> {
    const photoRows = await db
        .select()
        .from(cdScanPhotos)
        .where(eq(cdScanPhotos.linkedAlbumId, albumId))
        .orderBy(desc(cdScanPhotos.createdAt))

    const scanRows = await db
        .select()
        .from(cdScans)
        .where(eq(cdScans.linkedAlbumId, albumId))
        .orderBy(desc(cdScans.createdAt))

    const photos = photoRows.map(mapPhotoRow).sort((a, b) => {
        const order: Record<CdPhotoViewType, number> = { front: 0, back: 1, spine: 2, disc: 3, booklet: 4, unknown: 5 }
        return (order[a.viewType] ?? 5) - (order[b.viewType] ?? 5) || a.sortOrder - b.sortOrder
    })

    const photosByScan = new Map<string, CdScanPhoto[]>()
    for (const p of photos) {
        const list = photosByScan.get(p.scanId)
        if (list) list.push(p)
        else photosByScan.set(p.scanId, [p])
    }

    const scans = scanRows.map((row) => mapScanSummary(row, photosByScan.get(row.id) || []))

    return {
        albumId,
        artist: scanRows[0]?.linkedAlbumArtist ?? scanRows[0]?.artist ?? null,
        album: scanRows[0]?.linkedAlbumName ?? scanRows[0]?.albumTitle ?? null,
        photos,
        scans,
    }
}

export async function getAlbumCdPhotosByTrackFileId(
    db: DbClient,
    fileId: string,
): Promise<AlbumCdPhotosResponse | null> {
    const [row] = await db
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
        .where(eq(mediaFiles.id, fileId))
        .limit(1)

    if (!row) return null
    const relPath = row.relativePath || row.path
    const fallback = parsePathAudioFallback(relPath, row.filename)
    const artist = row.audioArtist?.trim() || fallback.fallbackArtist || 'Unknown Artist'
    const albumArtist = (!isGenericAlbumArtist(row.audioAlbumArtist) ? row.audioAlbumArtist?.trim() : null)
        || (!isGenericAlbumArtist(artist) ? artist : null)
        || row.audioAlbumArtist?.trim()
        || artist
    const album = row.audioAlbum?.trim() || fallback.fallbackAlbum || 'Unknown Album'
    const { albumId } = computeTrackEntityIds({
        relativePath: relPath,
        filename: row.filename,
        audioArtist: row.audioArtist,
        audioAlbumArtist: row.audioAlbumArtist,
        audioAlbum: row.audioAlbum,
    })

    const res = await getAlbumCdPhotos(db, albumId)
    return {
        ...res,
        artist: res.artist || albumArtist,
        album: res.album || album,
    }
}

export interface AnalyzeCdUploadInput {
    photos: Array<{ bytes: Buffer; filename: string; viewTypeHint?: CdPhotoViewType }>
    model?: string
    preferredAlbumId?: string | null
    skipMusicBrainz?: boolean
    photosDir?: string
    ollamaBaseUrl?: string
    fetchFn?: typeof fetch
}

export async function analyzeAndSaveCdScan(
    db: DbClient,
    input: AnalyzeCdUploadInput,
): Promise<CdScanDetail> {
    if (input.photos.length === 0) {
        throw new Error('At least one CD photo is required.')
    }

    const photosDir = resolveCdPhotosDir(input.photosDir)
    const scanId = randomUUID()
    const modelUsed = input.model?.trim() || DEFAULT_CD_VISION_MODEL

    // 1. Normalize/convert photos (including iPhone HEIC)
    const preparedPhotos = await Promise.all(
        input.photos.map(async (p) => {
            const converted = await convertHeicBufferToJpeg(p.bytes, p.filename)
            return {
                originalFilename: basename(p.filename || 'photo.jpg'),
                bytes: converted.bytes,
                mimeType: converted.mimeType,
                ext: converted.ext,
                viewTypeHint: p.viewTypeHint,
            }
        }),
    )

    // 2. Run Ollama vision extraction
    const extraction = await extractCdInfoWithOllama(
        preparedPhotos.map((p) => ({ bytes: p.bytes, filename: p.originalFilename })),
        {
            model: modelUsed,
            ollamaBaseUrl: input.ollamaBaseUrl,
            fetchFn: input.fetchFn,
        },
    )

    // 3. Optional MusicBrainz enrichment (barcode first, or fallback when photo has no tracks)
    let mbReleaseId: string | null = null
    let tracklistSource: CdTracklistSource = 'photo'
    let artist = extraction.artist
    let albumTitle = extraction.albumTitle
    let year = extraction.year
    let tracksToMatch: CdExtractedTrack[] = extraction.tracks

    const shouldQueryMb = !input.skipMusicBrainz && (
        Boolean(extraction.barcode) ||
        tracksToMatch.length === 0 ||
        !artist ||
        !albumTitle
    )

    if (shouldQueryMb) {
        const mb = await lookupMusicBrainzReleaseForCd(
            {
                barcode: extraction.barcode,
                catalogNumber: extraction.catalogNumber,
                artist,
                albumTitle,
            },
            input.fetchFn,
        )
        if (mb) {
            mbReleaseId = mb.releaseId
            if (!artist && mb.artist) artist = mb.artist
            if (!albumTitle && mb.albumTitle) albumTitle = mb.albumTitle
            if (!year && mb.year) year = mb.year
            if (tracksToMatch.length === 0 && mb.tracks.length > 0) {
                tracksToMatch = mb.tracks
                tracklistSource = 'musicbrainz'
            } else if (mb.tracks.length > 0 && mb.tracks.length === tracksToMatch.length && extraction.barcode) {
                // Prefer canonical MB titles when barcode matched exact same track count (great for classical movements)
                tracksToMatch = mb.tracks
                tracklistSource = 'hybrid'
            }
        }
    }

    // 4. Match against local music library
    const index = await loadLocalAudioIndexFromDb(db)
    const match = matchCdAgainstLibrary(
        {
            artist,
            albumTitle,
            tracks: tracksToMatch,
            preferredAlbumId: input.preferredAlbumId || undefined,
        },
        index,
    )

    // If artist/album were still missing or misread, adopt linked album's artist/name when strongly matched
    const finalArtist = artist || match.linkedAlbumArtist
    const finalAlbumTitle = albumTitle || match.linkedAlbumName
    const now = new Date().toISOString()

    // 5. Persist scan + photos on disk & SQLite
    await db.insert(cdScans).values({
        id: scanId,
        artist: finalArtist,
        albumTitle: finalAlbumTitle,
        year,
        label: extraction.label,
        catalogNumber: extraction.catalogNumber,
        barcode: extraction.barcode,
        modelUsed,
        verdict: match.verdict,
        verdictReason: match.verdictReason,
        totalTracks: match.totalTracks,
        ownedOnAlbumCount: match.ownedOnAlbumCount,
        ownedByArtistCount: match.ownedByArtistCount,
        ownedOtherArtistCount: match.ownedOtherArtistCount,
        missingCount: match.missingCount,
        linkedAlbumId: match.linkedAlbumId,
        linkedAlbumName: match.linkedAlbumName,
        linkedAlbumArtist: match.linkedAlbumArtist,
        mbReleaseId,
        tracklistSource,
        extractionJson: extraction,
        tracksJson: match.tracks,
        notes: extraction.notes,
        createdAt: now,
        updatedAt: now,
    })

    for (let i = 0; i < preparedPhotos.length; i++) {
        const p = preparedPhotos[i]!
        const photoId = randomUUID()
        const viewType = p.viewTypeHint && p.viewTypeHint !== 'unknown'
            ? p.viewTypeHint
            : (extraction.viewTypes[i] ?? 'unknown')
        const storedFilename = saveCdPhotoFile(photosDir, scanId, photoId, p.ext, p.bytes)
        await db.insert(cdScanPhotos).values({
            id: photoId,
            scanId,
            linkedAlbumId: match.linkedAlbumId,
            viewType,
            originalFilename: p.originalFilename,
            storedFilename,
            mimeType: p.mimeType,
            sizeBytes: p.bytes.byteLength,
            sortOrder: i,
            createdAt: now,
        })
    }

    const detail = await getCdScanDetail(db, scanId)
    if (!detail) throw new Error('Failed to load saved CD scan.')
    return detail
}

export async function rematchCdScan(
    db: DbClient,
    scanId: string,
    updates: {
        artist?: string | null
        albumTitle?: string | null
        linkedAlbumId?: string | null
        useMusicBrainz?: boolean
        fetchFn?: typeof fetch
    },
): Promise<CdScanDetail | null> {
    const [existing] = await db.select().from(cdScans).where(eq(cdScans.id, scanId)).limit(1)
    if (!existing) return null

    const artist = updates.artist !== undefined ? (updates.artist?.trim() || null) : existing.artist
    const albumTitle = updates.albumTitle !== undefined ? (updates.albumTitle?.trim() || null) : existing.albumTitle
    const preferredAlbumId = updates.linkedAlbumId !== undefined ? (updates.linkedAlbumId || null) : undefined

    let mbReleaseId = existing.mbReleaseId
    let tracklistSource: CdTracklistSource = (existing.tracklistSource as CdTracklistSource) || 'photo'
    let tracksToMatch: CdExtractedTrack[] = (existing.tracksJson || []).map((t) => ({
        discNumber: t.discNumber,
        trackNumber: t.trackNumber,
        title: t.title,
        durationSec: t.durationSec,
    }))

    if (updates.useMusicBrainz || tracksToMatch.length === 0) {
        const mb = await lookupMusicBrainzReleaseForCd(
            {
                barcode: existing.barcode,
                catalogNumber: existing.catalogNumber,
                artist,
                albumTitle,
            },
            updates.fetchFn,
        )
        if (mb && mb.tracks.length > 0) {
            mbReleaseId = mb.releaseId
            tracksToMatch = mb.tracks
            tracklistSource = 'musicbrainz'
        }
    }

    const index = await loadLocalAudioIndexFromDb(db)
    const match = matchCdAgainstLibrary(
        {
            artist,
            albumTitle,
            tracks: tracksToMatch,
            preferredAlbumId,
        },
        index,
    )

    const now = new Date().toISOString()
    await db
        .update(cdScans)
        .set({
            artist,
            albumTitle,
            verdict: match.verdict,
            verdictReason: match.verdictReason,
            totalTracks: match.totalTracks,
            ownedOnAlbumCount: match.ownedOnAlbumCount,
            ownedByArtistCount: match.ownedByArtistCount,
            ownedOtherArtistCount: match.ownedOtherArtistCount,
            missingCount: match.missingCount,
            linkedAlbumId: match.linkedAlbumId,
            linkedAlbumName: match.linkedAlbumName,
            linkedAlbumArtist: match.linkedAlbumArtist,
            mbReleaseId,
            tracklistSource,
            tracksJson: match.tracks,
            updatedAt: now,
        })
        .where(eq(cdScans.id, scanId))

    await db
        .update(cdScanPhotos)
        .set({ linkedAlbumId: match.linkedAlbumId })
        .where(eq(cdScanPhotos.scanId, scanId))

    return getCdScanDetail(db, scanId)
}

export async function linkCdScanToAlbum(
    db: DbClient,
    scanId: string,
    albumId: string | null,
): Promise<CdScanDetail | null> {
    return rematchCdScan(db, scanId, { linkedAlbumId: albumId })
}

export async function addPhotosToCdScan(
    db: DbClient,
    scanId: string,
    photos: Array<{ bytes: Buffer; filename: string; viewType?: CdPhotoViewType }>,
    customPhotosDir?: string,
): Promise<CdScanDetail | null> {
    const [existing] = await db.select().from(cdScans).where(eq(cdScans.id, scanId)).limit(1)
    if (!existing) return null

    const photosDir = resolveCdPhotosDir(customPhotosDir)
    const currentPhotos = await db.select().from(cdScanPhotos).where(eq(cdScanPhotos.scanId, scanId))
    let nextOrder = currentPhotos.reduce((max, p) => Math.max(max, p.sortOrder), -1) + 1
    const now = new Date().toISOString()

    for (const p of photos) {
        const converted = await convertHeicBufferToJpeg(p.bytes, p.filename)
        const photoId = randomUUID()
        const storedFilename = saveCdPhotoFile(photosDir, scanId, photoId, converted.ext, converted.bytes)
        await db.insert(cdScanPhotos).values({
            id: photoId,
            scanId,
            linkedAlbumId: existing.linkedAlbumId,
            viewType: normalizeViewType(p.viewType),
            originalFilename: basename(p.filename || 'photo.jpg'),
            storedFilename,
            mimeType: converted.mimeType,
            sizeBytes: converted.bytes.byteLength,
            sortOrder: nextOrder++,
            createdAt: now,
        })
    }

    await db.update(cdScans).set({ updatedAt: now }).where(eq(cdScans.id, scanId))
    return getCdScanDetail(db, scanId)
}

export async function deleteCdScan(db: DbClient, scanId: string, customPhotosDir?: string): Promise<boolean> {
    const [existing] = await db.select().from(cdScans).where(eq(cdScans.id, scanId)).limit(1)
    if (!existing) return false
    const photosDir = resolveCdPhotosDir(customPhotosDir)
    await db.delete(cdScans).where(eq(cdScans.id, scanId))
    removeCdScanDirectory(photosDir, scanId)
    return true
}

export async function deleteCdPhoto(db: DbClient, photoId: string, customPhotosDir?: string): Promise<boolean> {
    const [existing] = await db.select().from(cdScanPhotos).where(eq(cdScanPhotos.id, photoId)).limit(1)
    if (!existing) return false
    const photosDir = resolveCdPhotosDir(customPhotosDir)
    await db.delete(cdScanPhotos).where(eq(cdScanPhotos.id, photoId))
    removeCdPhotoFile(photosDir, existing.storedFilename)
    return true
}

export async function readCdPhotoBytes(
    db: DbClient,
    photoId: string,
    customPhotosDir?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
    const [row] = await db.select().from(cdScanPhotos).where(eq(cdScanPhotos.id, photoId)).limit(1)
    if (!row) return null
    const photosDir = resolveCdPhotosDir(customPhotosDir)
    const fullPath = join(photosDir, row.storedFilename)
    if (!existsSync(fullPath)) return null
    return {
        bytes: readFileSync(fullPath),
        mimeType: row.mimeType,
        filename: row.originalFilename,
    }
}
