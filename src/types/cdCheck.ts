export type CdPhotoViewType = 'front' | 'back' | 'spine' | 'disc' | 'booklet' | 'unknown'

export type CdVerdict = 'skip' | 'optional' | 'buy' | 'unknown'

export type CdTrackMatchTier =
    | 'owned_on_album'
    | 'owned_by_artist'
    | 'owned_other_artist'
    | 'missing'

export type CdTracklistSource = 'photo' | 'musicbrainz' | 'hybrid' | 'manual'

export interface CdExtractedTrack {
    discNumber: number
    trackNumber: number
    title: string
    durationSec: number | null
}

export interface CdExtractionResult {
    artist: string | null
    albumTitle: string | null
    year: string | null
    label: string | null
    catalogNumber: string | null
    barcode: string | null
    viewTypes: CdPhotoViewType[]
    tracks: CdExtractedTrack[]
    confidence: 'high' | 'medium' | 'low'
    notes: string | null
}

export interface CdTrackResult {
    discNumber: number
    trackNumber: number
    title: string
    durationSec: number | null
    tier: CdTrackMatchTier
    matchedFileId: string | null
    matchedTitle: string | null
    matchedArtist: string | null
    matchedAlbum: string | null
    otherArtistCount: number
}

export interface CdScanPhoto {
    id: string
    scanId: string
    linkedAlbumId: string | null
    viewType: CdPhotoViewType
    originalFilename: string
    mimeType: string
    sizeBytes: number
    sortOrder: number
    imageUrl: string
    createdAt: string
}

export interface CdScanSummary {
    id: string
    artist: string | null
    albumTitle: string | null
    year: string | null
    label: string | null
    catalogNumber: string | null
    barcode: string | null
    modelUsed: string | null
    verdict: CdVerdict
    verdictReason: string | null
    totalTracks: number
    ownedOnAlbumCount: number
    ownedByArtistCount: number
    ownedOtherArtistCount: number
    missingCount: number
    linkedAlbumId: string | null
    linkedAlbumName: string | null
    linkedAlbumArtist: string | null
    mbReleaseId: string | null
    tracklistSource: CdTracklistSource
    photoCount: number
    primaryPhotoUrl: string | null
    createdAt: string
    updatedAt: string
}

export interface CdScanDetail extends CdScanSummary {
    extraction: CdExtractionResult | null
    tracks: CdTrackResult[]
    photos: CdScanPhoto[]
    notes: string | null
}

export interface LocalAlbumOption {
    albumId: string
    artist: string
    album: string
    year: number | null
    trackCount: number
    sampleFileId: string
    artworkUrl: string
}

export interface AlbumCdPhotosResponse {
    albumId: string
    artist: string | null
    album: string | null
    photos: CdScanPhoto[]
    scans: CdScanSummary[]
}

export interface CdOllamaVisionModel {
    name: string
    sizeBytes: number | null
    parameterSize: string | null
    supportsVision: boolean
}
