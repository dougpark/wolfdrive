import { dirname } from 'node:path'
import { parseFile } from 'music-metadata'

export interface IndexedAudioMetadata {
    audioTitle: string | null
    audioArtist: string | null
    audioAlbumArtist: string | null
    audioAlbum: string | null
    audioTrackNumber: number | null
    audioDiscNumber: number | null
    audioYear: number | null
    audioDurationSec: number | null
}

const GENERIC_ALBUM_ARTISTS = new Set([
    'various artists',
    'various',
    'va',
    'soundtrack',
    'original soundtrack',
    'ost',
    'compilation',
    'unknown artist',
])

export function isGenericAlbumArtist(albumArtist: string | null | undefined): boolean {
    const normalized = albumArtist?.trim().toLowerCase()
    if (!normalized) return true
    return GENERIC_ALBUM_ARTISTS.has(normalized)
}

/**
 * Folder convention fallback: `.../artist/album/title.ext` (or `album/title.ext`).
 * Used whenever embedded ID3/Vorbis/MP4 tags are absent or unreadable.
 */
export function parsePathAudioFallback(relativePath: string, filename: string): {
    fallbackTitle: string
    fallbackArtist: string | null
    fallbackAlbum: string | null
} {
    const normalized = relativePath.replace(/\\/g, '/')
    const parts = normalized.split('/').filter(Boolean)
    const fallbackTitle = filename.replace(/\.[^.]+$/, '')

    if (parts.length >= 3) {
        return {
            fallbackTitle,
            fallbackArtist: parts[parts.length - 3] || null,
            fallbackAlbum: parts[parts.length - 2] || null,
        }
    }
    if (parts.length === 2) {
        return {
            fallbackTitle,
            fallbackArtist: null,
            fallbackAlbum: parts[0] || null,
        }
    }
    return { fallbackTitle, fallbackArtist: null, fallbackAlbum: null }
}

export async function extractAudioMetadataForIndex(
    absolutePath: string,
    relativePath: string,
    filename: string,
): Promise<IndexedAudioMetadata> {
    const { fallbackTitle, fallbackArtist, fallbackAlbum } = parsePathAudioFallback(relativePath, filename)

    try {
        const parsed = await parseFile(absolutePath, { duration: true, skipCovers: true })
        const { common, format } = parsed
        const title = common.title?.trim() || fallbackTitle
        const artist = common.artist?.trim() || common.albumartist?.trim() || fallbackArtist
        // Keep albumArtist strictly from the tag (not folder fallback) so multi-artist albums
        // split across artist folders aren't falsely treated as separate single-artist albums.
        const albumArtist = common.albumartist?.trim() || null
        const album = common.album?.trim() || fallbackAlbum
        return {
            audioTitle: title || null,
            audioArtist: artist || null,
            audioAlbumArtist: albumArtist,
            audioAlbum: album || null,
            audioTrackNumber: typeof common.track?.no === 'number' ? common.track.no : null,
            audioDiscNumber: typeof common.disk?.no === 'number' ? common.disk.no : null,
            audioYear: typeof common.year === 'number' ? common.year : null,
            audioDurationSec: typeof format.duration === 'number' && Number.isFinite(format.duration)
                ? format.duration
                : null,
        }
    } catch {
        return {
            audioTitle: fallbackTitle || null,
            audioArtist: fallbackArtist,
            audioAlbumArtist: null,
            audioAlbum: fallbackAlbum,
            audioTrackNumber: null,
            audioDiscNumber: null,
            audioYear: null,
            audioDurationSec: null,
        }
    }
}

export function naturalCompare(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export interface SortableAudioTrack {
    filename: string
    relativePath: string
    audioAlbum?: string | null
    audioDiscNumber?: number | null
    audioTrackNumber?: number | null
}

/** Sort tracks within an album by disc number, track number, then filename. */
export function sortAlbumTracks<T extends SortableAudioTrack>(tracks: T[]): T[] {
    return [...tracks].sort((a, b) => {
        const discDiff = (a.audioDiscNumber ?? 1) - (b.audioDiscNumber ?? 1)
        if (discDiff !== 0) return discDiff

        const trackA = a.audioTrackNumber ?? Number.MAX_SAFE_INTEGER
        const trackB = b.audioTrackNumber ?? Number.MAX_SAFE_INTEGER
        if (trackA !== trackB) return trackA - trackB

        return naturalCompare(a.filename, b.filename)
    })
}

/** Sort tracks for an artist across albums: by album name, then disc/track/filename. */
export function sortArtistTracks<T extends SortableAudioTrack>(tracks: T[]): T[] {
    return [...tracks].sort((a, b) => {
        const albumA = a.audioAlbum || dirname(a.relativePath)
        const albumB = b.audioAlbum || dirname(b.relativePath)
        const albumDiff = naturalCompare(albumA, albumB)
        if (albumDiff !== 0) return albumDiff

        const discDiff = (a.audioDiscNumber ?? 1) - (b.audioDiscNumber ?? 1)
        if (discDiff !== 0) return discDiff

        const trackA = a.audioTrackNumber ?? Number.MAX_SAFE_INTEGER
        const trackB = b.audioTrackNumber ?? Number.MAX_SAFE_INTEGER
        if (trackA !== trackB) return trackA - trackB

        return naturalCompare(a.filename, b.filename)
    })
}
