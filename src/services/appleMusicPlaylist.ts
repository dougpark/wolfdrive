import { basename, extname } from 'node:path'

export interface AppleMusicTrack {
    rowNumber: number
    name: string
    artist: string
    album: string
    genre: string
    sizeBytes: number | null
    durationSec: number | null
    trackNumber: number | null
    year: number | null
    location: string
}

export interface LibraryAudioFile {
    id: string
    path: string
    filename: string
    audioTitle: string | null
    audioArtist: string | null
    audioAlbumArtist: string | null
    audioAlbum: string | null
    audioTrackNumber: number | null
    audioDurationSec: number | null
    sizeBytes: number
}

export type MatchStrategy =
    | 'path_tail'
    | 'filename_size'
    | 'filename'
    | 'title_artist'
    | 'title_album'
    | 'title_duration'

export interface MatchedTrack {
    track: AppleMusicTrack
    file: LibraryAudioFile
    strategy: MatchStrategy
}

export interface DuplicateTrack {
    track: AppleMusicTrack
    file: LibraryAudioFile
}

export interface AppleMusicMatchResult {
    matched: MatchedTrack[]
    duplicates: DuplicateTrack[]
    unmatched: AppleMusicTrack[]
    strategyCounts: Record<MatchStrategy, number>
}

export function decodeAppleMusicExport(bytes: Uint8Array): string {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/^\uFEFF/, '')
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(bytes.subarray(2)).replace(/^\uFEFF/, '')
    }
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder('utf-8').decode(bytes.subarray(3))
    }

    // Apple Music exports on macOS are often UTF-16 LE without a BOM; detect alternating null bytes in ASCII header.
    const sampleLen = Math.min(bytes.length, 64)
    let oddNulls = 0
    let evenNulls = 0
    for (let i = 0; i < sampleLen; i++) {
        if (bytes[i] === 0) {
            if (i % 2 === 1) oddNulls++
            else evenNulls++
        }
    }
    if (oddNulls >= 4 && oddNulls > evenNulls * 2) {
        return new TextDecoder('utf-16le').decode(bytes).replace(/^\uFEFF/, '')
    }
    if (evenNulls >= 4 && evenNulls > oddNulls * 2) {
        return new TextDecoder('utf-16be').decode(bytes).replace(/^\uFEFF/, '')
    }

    return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
}

function unquoteTsvField(raw: string): string {
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
        return raw.slice(1, -1).replace(/""/g, '"')
    }
    return raw
}

function parseIntOrNull(value: string): number | null {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number.parseInt(trimmed, 10)
    return Number.isFinite(parsed) ? parsed : null
}

export function parseAppleMusicPlaylist(text: string): AppleMusicTrack[] {
    const normalized = text.replace(/^\uFEFF/, '')
    const rawLines = normalized.split(/\r\n|\r|\n/).filter((line) => line.trim().length > 0)
    if (rawLines.length < 2) return []

    const headerCells = rawLines[0]!.split('\t').map((h) => unquoteTsvField(h).trim().toLowerCase())
    const colIndex = new Map<string, number>()
    headerCells.forEach((header, idx) => {
        if (header && !colIndex.has(header)) colIndex.set(header, idx)
    })

    if (!colIndex.has('name') && !colIndex.has('location')) {
        throw new Error(
            `File does not look like an Apple Music tab-separated playlist export (headers found: ${headerCells.slice(0, 6).join(', ')})`
        )
    }

    const getCell = (cols: string[], key: string): string => {
        const idx = colIndex.get(key)
        if (idx === undefined || idx >= cols.length) return ''
        return unquoteTsvField(cols[idx] ?? '').trim()
    }

    const tracks: AppleMusicTrack[] = []
    for (let i = 1; i < rawLines.length; i++) {
        const cols = rawLines[i]!.split('\t')
        const name = getCell(cols, 'name')
        const location = getCell(cols, 'location')
        if (!name && !location) continue

        tracks.push({
            rowNumber: i + 1,
            name,
            artist: getCell(cols, 'artist'),
            album: getCell(cols, 'album'),
            genre: getCell(cols, 'genre'),
            sizeBytes: parseIntOrNull(getCell(cols, 'size')),
            durationSec: parseIntOrNull(getCell(cols, 'time')),
            trackNumber: parseIntOrNull(getCell(cols, 'track number')),
            year: parseIntOrNull(getCell(cols, 'year')),
            location,
        })
    }

    return tracks
}

export function playlistNameFromPath(filePath: string): string {
    const ext = extname(filePath)
    const base = basename(filePath, ext).trim()
    return base || basename(filePath).trim()
}

export function normalizeText(value: string | null | undefined): string {
    return (value ?? '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
}

const MUSIC_PATH_MARKERS = [
    '/itunes media/music/',
    '/media.localized/music/',
    '/apple music/',
    '/music/',
]

export function extractMusicPathTail(location: string): string {
    if (!location) return ''
    // Older macOS iTunes exports used HFS ':' path separators (e.g. "Macintosh HD:Users:...")
    const slashNormalized = location.includes('/') ? location : location.replace(/:/g, '/')
    const lower = slashNormalized.toLowerCase()
    for (const marker of MUSIC_PATH_MARKERS) {
        const idx = lower.lastIndexOf(marker)
        if (idx >= 0) {
            return slashNormalized.slice(idx + marker.length).replace(/^\/+/, '')
        }
    }
    return ''
}

export function extractLocationFilename(location: string): string {
    if (!location) return ''
    const slashNormalized = location.includes('/') ? location : location.replace(/:/g, '/')
    const parts = slashNormalized.split('/')
    return (parts[parts.length - 1] ?? '').trim()
}

function disambiguateCandidates(candidates: LibraryAudioFile[], track: AppleMusicTrack): LibraryAudioFile | null {
    if (candidates.length === 0) return null
    if (candidates.length === 1) return candidates[0]!

    if (track.sizeBytes !== null) {
        const bySize = candidates.filter((c) => c.sizeBytes === track.sizeBytes)
        if (bySize.length === 1) return bySize[0]!
    }

    const normAlbum = normalizeText(track.album)
    if (normAlbum) {
        const byAlbum = candidates.filter((c) => normalizeText(c.audioAlbum) === normAlbum)
        if (byAlbum.length === 1) return byAlbum[0]!
    }

    const normArtist = normalizeText(track.artist)
    if (normArtist) {
        const byArtist = candidates.filter(
            (c) => normalizeText(c.audioArtist) === normArtist || normalizeText(c.audioAlbumArtist) === normArtist
        )
        if (byArtist.length === 1) return byArtist[0]!
    }

    if (track.trackNumber !== null) {
        const byTrackNum = candidates.filter((c) => c.audioTrackNumber === track.trackNumber)
        if (byTrackNum.length === 1) return byTrackNum[0]!
    }

    if (track.durationSec !== null) {
        const byDuration = candidates.filter(
            (c) => c.audioDurationSec !== null && Math.abs(c.audioDurationSec - track.durationSec!) <= 2
        )
        if (byDuration.length === 1) return byDuration[0]!
    }

    return candidates[0]!
}

export function matchAppleMusicTracks(
    tracks: AppleMusicTrack[],
    library: LibraryAudioFile[]
): AppleMusicMatchResult {
    const byFilename = new Map<string, LibraryAudioFile[]>()
    const byTitle = new Map<string, LibraryAudioFile[]>()
    const lowerPaths = library.map((file) => ({
        file,
        lowerPath: file.path.toLowerCase(),
    }))

    for (const file of library) {
        const fnKey = file.filename.toLowerCase()
        const fnList = byFilename.get(fnKey)
        if (fnList) fnList.push(file)
        else byFilename.set(fnKey, [file])

        const titleKey = normalizeText(file.audioTitle)
        if (titleKey) {
            const titleList = byTitle.get(titleKey)
            if (titleList) titleList.push(file)
            else byTitle.set(titleKey, [file])
        }
    }

    const matched: MatchedTrack[] = []
    const duplicates: DuplicateTrack[] = []
    const unmatched: AppleMusicTrack[] = []
    const seenFileIds = new Set<string>()
    const strategyCounts: Record<MatchStrategy, number> = {
        path_tail: 0,
        filename_size: 0,
        filename: 0,
        title_artist: 0,
        title_album: 0,
        title_duration: 0,
    }

    const recordMatch = (track: AppleMusicTrack, file: LibraryAudioFile, strategy: MatchStrategy) => {
        if (seenFileIds.has(file.id)) {
            duplicates.push({ track, file })
            return
        }
        seenFileIds.add(file.id)
        strategyCounts[strategy]++
        matched.push({ track, file, strategy })
    }

    for (const track of tracks) {
        // 1. Exact path tail from Location (after /iTunes Media/Music/, /Apple Music/, etc.)
        const tail = extractMusicPathTail(track.location)
        if (tail) {
            const suffix = `/${tail.toLowerCase()}`
            const tailMatches = lowerPaths.filter((entry) => entry.lowerPath.endsWith(suffix)).map((e) => e.file)
            const picked = disambiguateCandidates(tailMatches, track)
            if (picked) {
                recordMatch(track, picked, 'path_tail')
                continue
            }
        }

        // 2. Filename (+ size) from Location
        const fname = extractLocationFilename(track.location)
        if (fname) {
            const fnMatches = byFilename.get(fname.toLowerCase()) ?? []
            if (fnMatches.length > 0) {
                if (track.sizeBytes !== null) {
                    const sizeMatches = fnMatches.filter((f) => f.sizeBytes === track.sizeBytes)
                    if (sizeMatches.length === 1) {
                        recordMatch(track, sizeMatches[0]!, 'filename_size')
                        continue
                    }
                }
                if (fnMatches.length === 1) {
                    recordMatch(track, fnMatches[0]!, 'filename')
                    continue
                }
                const picked = disambiguateCandidates(fnMatches, track)
                if (picked) {
                    recordMatch(track, picked, 'filename')
                    continue
                }
            }
        }

        // 3. Normalized Title + Artist / AlbumArtist
        const normTitle = normalizeText(track.name)
        const normArtist = normalizeText(track.artist)
        const normAlbum = normalizeText(track.album)
        const titleCandidates = normTitle ? (byTitle.get(normTitle) ?? []) : []

        if (titleCandidates.length > 0 && normArtist) {
            const taMatches = titleCandidates.filter(
                (f) => normalizeText(f.audioArtist) === normArtist || normalizeText(f.audioAlbumArtist) === normArtist
            )
            const picked = disambiguateCandidates(taMatches, track)
            if (picked) {
                recordMatch(track, picked, 'title_artist')
                continue
            }
        }

        // 4. Normalized Title + Album
        if (titleCandidates.length > 0 && normAlbum) {
            const albumMatches = titleCandidates.filter((f) => normalizeText(f.audioAlbum) === normAlbum)
            const picked = disambiguateCandidates(albumMatches, track)
            if (picked) {
                recordMatch(track, picked, 'title_album')
                continue
            }
        }

        // 5. Unique Normalized Title with compatible duration (within 3s)
        if (titleCandidates.length === 1) {
            const only = titleCandidates[0]!
            const durationCompatible =
                track.durationSec === null ||
                only.audioDurationSec === null ||
                Math.abs(only.audioDurationSec - track.durationSec) <= 3
            if (durationCompatible) {
                recordMatch(track, only, 'title_duration')
                continue
            }
        }

        unmatched.push(track)
    }

    return { matched, duplicates, unmatched, strategyCounts }
}
