import { ref } from 'vue'
import type {
    CdOllamaVisionModel,
    CdPhotoViewType,
    CdScanDetail,
    CdScanSummary,
    LocalAlbumOption,
} from '@/types/cdCheck'

export function useCdChecker() {
    const models = ref<CdOllamaVisionModel[]>([])
    const defaultModel = ref('gemma4:12b')
    const ollamaReachable = ref(true)

    const scans = ref<CdScanSummary[]>([])
    const activeScan = ref<CdScanDetail | null>(null)
    const albumOptions = ref<LocalAlbumOption[]>([])

    const isLoadingScans = ref(false)
    const isLoadingDetail = ref(false)
    const isAnalyzing = ref(false)
    const isRematching = ref(false)
    const isUploadingExtraPhoto = ref(false)
    const isLoadingAlbums = ref(false)
    const errorMessage = ref('')

    async function fetchModels() {
        try {
            const res = await fetch('/api/music/cd-check/models')
            if (!res.ok) return
            const data = await res.json() as {
                reachable: boolean
                defaultModel: string
                models: CdOllamaVisionModel[]
            }
            ollamaReachable.value = data.reachable
            defaultModel.value = data.defaultModel || 'gemma4:12b'
            models.value = data.models || []
        } catch {
            ollamaReachable.value = false
        }
    }

    async function fetchScans() {
        isLoadingScans.value = true
        try {
            const res = await fetch('/api/music/cd-check/scans?limit=100')
            if (!res.ok) throw new Error(`Failed to load scan history (${res.status})`)
            const data = await res.json() as { scans: CdScanSummary[] }
            scans.value = data.scans || []
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load scans'
        } finally {
            isLoadingScans.value = false
        }
    }

    async function fetchScanDetail(scanId: string) {
        isLoadingDetail.value = true
        errorMessage.value = ''
        try {
            const res = await fetch(`/api/music/cd-check/scans/${encodeURIComponent(scanId)}`)
            if (!res.ok) throw new Error(`Failed to load scan (${res.status})`)
            const detail = await res.json() as CdScanDetail
            activeScan.value = detail
            upsertSummary(detail)
            return detail
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load scan detail'
            return null
        } finally {
            isLoadingDetail.value = false
        }
    }

    async function analyzePhotos(input: {
        files: Array<{ file: File; viewType?: CdPhotoViewType }>
        model?: string
        albumId?: string | null
    }) {
        if (input.files.length === 0) return null
        isAnalyzing.value = true
        errorMessage.value = ''
        try {
            const form = new FormData()
            for (const item of input.files) {
                form.append('photos', item.file)
                form.append('viewTypes', item.viewType || 'unknown')
            }
            if (input.model) form.append('model', input.model)
            if (input.albumId) form.append('albumId', input.albumId)

            const res = await fetch('/api/music/cd-check/analyze', {
                method: 'POST',
                body: form,
            })
            const data = await res.json() as CdScanDetail & { error?: string }
            if (!res.ok) {
                throw new Error(data.error || `Analysis failed (${res.status})`)
            }
            activeScan.value = data
            upsertSummary(data)
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to analyze CD photo'
            return null
        } finally {
            isAnalyzing.value = false
        }
    }

    async function rematchScan(
        scanId: string,
        updates: {
            artist?: string | null
            albumTitle?: string | null
            linkedAlbumId?: string | null
            useMusicBrainz?: boolean
        },
    ) {
        isRematching.value = true
        errorMessage.value = ''
        try {
            const res = await fetch(`/api/music/cd-check/scans/${encodeURIComponent(scanId)}/rematch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates),
            })
            const data = await res.json() as CdScanDetail & { error?: string }
            if (!res.ok) throw new Error(data.error || `Re-match failed (${res.status})`)
            activeScan.value = data
            upsertSummary(data)
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to re-match scan'
            return null
        } finally {
            isRematching.value = false
        }
    }

    async function linkScanToAlbum(scanId: string, albumId: string | null) {
        isRematching.value = true
        errorMessage.value = ''
        try {
            const res = await fetch(`/api/music/cd-check/scans/${encodeURIComponent(scanId)}/link`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ albumId }),
            })
            const data = await res.json() as CdScanDetail & { error?: string }
            if (!res.ok) throw new Error(data.error || `Link failed (${res.status})`)
            activeScan.value = data
            upsertSummary(data)
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to link album'
            return null
        } finally {
            isRematching.value = false
        }
    }

    async function addExtraPhotos(scanId: string, files: File[], viewType: CdPhotoViewType = 'unknown') {
        if (files.length === 0) return null
        isUploadingExtraPhoto.value = true
        errorMessage.value = ''
        try {
            const form = new FormData()
            for (const f of files) form.append('photos', f)
            form.append('viewType', viewType)
            const res = await fetch(`/api/music/cd-check/scans/${encodeURIComponent(scanId)}/photos`, {
                method: 'POST',
                body: form,
            })
            const data = await res.json() as CdScanDetail & { error?: string }
            if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`)
            activeScan.value = data
            upsertSummary(data)
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to upload photo'
            return null
        } finally {
            isUploadingExtraPhoto.value = false
        }
    }

    async function updatePhotoViewType(photoId: string, viewType: CdPhotoViewType) {
        try {
            const res = await fetch(`/api/music/cd-check/photos/${encodeURIComponent(photoId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ viewType }),
            })
            if (!res.ok) return false
            if (activeScan.value) {
                const target = activeScan.value.photos.find((p) => p.id === photoId)
                if (target) target.viewType = viewType
            }
            return true
        } catch {
            return false
        }
    }

    async function deletePhoto(photoId: string) {
        try {
            const res = await fetch(`/api/music/cd-check/photos/${encodeURIComponent(photoId)}`, {
                method: 'DELETE',
            })
            if (!res.ok) return false
            if (activeScan.value) {
                activeScan.value = {
                    ...activeScan.value,
                    photos: activeScan.value.photos.filter((p) => p.id !== photoId),
                    photoCount: Math.max(0, activeScan.value.photoCount - 1),
                }
                upsertSummary(activeScan.value)
            }
            return true
        } catch {
            return false
        }
    }

    async function deleteScan(scanId: string) {
        try {
            const res = await fetch(`/api/music/cd-check/scans/${encodeURIComponent(scanId)}`, {
                method: 'DELETE',
            })
            if (!res.ok) return false
            scans.value = scans.value.filter((s) => s.id !== scanId)
            if (activeScan.value?.id === scanId) {
                activeScan.value = null
            }
            return true
        } catch {
            return false
        }
    }

    async function searchLocalAlbums(query = '') {
        isLoadingAlbums.value = true
        try {
            const res = await fetch(`/api/music/cd-check/albums?q=${encodeURIComponent(query)}`)
            if (!res.ok) return
            const data = await res.json() as { albums: LocalAlbumOption[] }
            albumOptions.value = data.albums || []
        } finally {
            isLoadingAlbums.value = false
        }
    }

    function upsertSummary(detail: CdScanDetail) {
        const summary: CdScanSummary = {
            id: detail.id,
            artist: detail.artist,
            albumTitle: detail.albumTitle,
            year: detail.year,
            label: detail.label,
            catalogNumber: detail.catalogNumber,
            barcode: detail.barcode,
            modelUsed: detail.modelUsed,
            verdict: detail.verdict,
            verdictReason: detail.verdictReason,
            totalTracks: detail.totalTracks,
            ownedOnAlbumCount: detail.ownedOnAlbumCount,
            ownedByArtistCount: detail.ownedByArtistCount,
            ownedOtherArtistCount: detail.ownedOtherArtistCount,
            missingCount: detail.missingCount,
            linkedAlbumId: detail.linkedAlbumId,
            linkedAlbumName: detail.linkedAlbumName,
            linkedAlbumArtist: detail.linkedAlbumArtist,
            mbReleaseId: detail.mbReleaseId,
            tracklistSource: detail.tracklistSource,
            photoCount: detail.photos.length,
            primaryPhotoUrl: detail.photos.find((p) => p.viewType === 'front')?.imageUrl
                || detail.photos.find((p) => p.viewType === 'back')?.imageUrl
                || detail.photos[0]?.imageUrl
                || null,
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
        }
        const idx = scans.value.findIndex((s) => s.id === summary.id)
        if (idx >= 0) {
            scans.value.splice(idx, 1, summary)
        } else {
            scans.value.unshift(summary)
        }
    }

    return {
        models,
        defaultModel,
        ollamaReachable,
        scans,
        activeScan,
        albumOptions,
        isLoadingScans,
        isLoadingDetail,
        isAnalyzing,
        isRematching,
        isUploadingExtraPhoto,
        isLoadingAlbums,
        errorMessage,
        fetchModels,
        fetchScans,
        fetchScanDetail,
        analyzePhotos,
        rematchScan,
        linkScanToAlbum,
        addExtraPhotos,
        updatePhotoViewType,
        deletePhoto,
        deleteScan,
        searchLocalAlbums,
    }
}
