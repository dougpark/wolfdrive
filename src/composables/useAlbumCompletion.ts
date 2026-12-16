import { onBeforeUnmount, ref } from 'vue'
import type {
    AlbumCompletionCounts,
    AlbumCompletionDetail,
    AlbumCompletionJobStatus,
    AlbumCompletionListItem,
} from '@/services/albumCompleter'
import type { ReleaseEditionCandidate } from '@/db/schema'

export type AlbumCompletionFilter =
    | 'incomplete'
    | 'needs_review'
    | 'complete'
    | 'unchecked'
    | 'dismissed'
    | 'all'

export type AlbumCompletionSort =
    | 'fewest_missing'
    | 'most_missing'
    | 'title'
    | 'artist'

export function useAlbumCompletion() {
    const albums = ref<AlbumCompletionListItem[]>([])
    const counts = ref<AlbumCompletionCounts>({
        total: 0,
        incomplete: 0,
        needs_review: 0,
        complete: 0,
        unchecked: 0,
        unmatched: 0,
        dismissed: 0,
        error: 0,
    })
    const job = ref<AlbumCompletionJobStatus>({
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
    })

    const activeFilter = ref<AlbumCompletionFilter>('incomplete')
    const activeSort = ref<AlbumCompletionSort>('fewest_missing')
    const searchQuery = ref('')

    const isLoading = ref(false)
    const loadError = ref('')
    const detailsByAlbumId = ref<Record<string, AlbumCompletionDetail>>({})
    const loadingDetailIds = ref<Set<string>>(new Set())
    const checkingAlbumIds = ref<Set<string>>(new Set())

    let pollTimer: ReturnType<typeof setInterval> | null = null

    function stopPolling() {
        if (pollTimer !== null) {
            clearInterval(pollTimer)
            pollTimer = null
        }
    }

    function startPolling() {
        if (pollTimer !== null) return
        pollTimer = setInterval(() => {
            void pollStatus()
        }, 1800)
    }

    async function pollStatus() {
        try {
            const res = await fetch('/api/music/complete-albums/status')
            if (!res.ok) return
            const data = (await res.json()) as { job: AlbumCompletionJobStatus }
            const wasRunning = job.value.running
            job.value = data.job
            if (data.job.running) {
                void fetchAlbums(true)
            } else {
                stopPolling()
                if (wasRunning) {
                    void fetchAlbums(true)
                }
            }
        } catch {
            // Keep polling quietly on transient hiccups
        }
    }

    async function fetchAlbums(silent = false) {
        if (!silent) {
            isLoading.value = true
            loadError.value = ''
        }
        try {
            const params = new URLSearchParams()
            params.set('status', activeFilter.value)
            params.set('sort', activeSort.value)
            if (searchQuery.value.trim()) {
                params.set('q', searchQuery.value.trim())
            }

            const res = await fetch(`/api/music/complete-albums?${params.toString()}`)
            if (!res.ok) {
                throw new Error(`Failed to load albums (${res.status})`)
            }
            const data = (await res.json()) as {
                albums: AlbumCompletionListItem[]
                counts: AlbumCompletionCounts
                job: AlbumCompletionJobStatus
            }
            albums.value = data.albums
            counts.value = data.counts
            job.value = data.job

            if (data.job.running) {
                startPolling()
            } else {
                stopPolling()
            }
        } catch (err) {
            if (!silent) {
                loadError.value = err instanceof Error ? err.message : 'Failed to load album completion data'
            }
        } finally {
            if (!silent) {
                isLoading.value = false
            }
        }
    }

    async function fetchAlbumDetail(albumId: string, force = false): Promise<AlbumCompletionDetail | null> {
        if (!force && detailsByAlbumId.value[albumId]) {
            return detailsByAlbumId.value[albumId]!
        }
        const nextLoading = new Set(loadingDetailIds.value)
        nextLoading.add(albumId)
        loadingDetailIds.value = nextLoading
        try {
            const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}`)
            if (!res.ok) return null
            const detail = (await res.json()) as AlbumCompletionDetail
            detailsByAlbumId.value = {
                ...detailsByAlbumId.value,
                [albumId]: detail,
            }
            return detail
        } finally {
            const after = new Set(loadingDetailIds.value)
            after.delete(albumId)
            loadingDetailIds.value = after
        }
    }

    async function startScan(options: { force?: boolean; limit?: number } = {}) {
        loadError.value = ''
        const res = await fetch('/api/music/complete-albums/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(options),
        })
        const data = (await res.json()) as { started: boolean; status: AlbumCompletionJobStatus }
        job.value = data.status
        if (data.status.running) {
            startPolling()
        }
        return data
    }

    async function cancelScan() {
        const res = await fetch('/api/music/complete-albums/scan/cancel', { method: 'POST' })
        if (res.ok) {
            const data = (await res.json()) as { job: AlbumCompletionJobStatus }
            job.value = data.job
        }
    }

    async function checkSingleAlbum(albumId: string): Promise<AlbumCompletionDetail | null> {
        const next = new Set(checkingAlbumIds.value)
        next.add(albumId)
        checkingAlbumIds.value = next
        try {
            const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}/check`, {
                method: 'POST',
            })
            if (!res.ok) return null
            const detail = (await res.json()) as AlbumCompletionDetail
            detailsByAlbumId.value = {
                ...detailsByAlbumId.value,
                [albumId]: detail,
            }
            await fetchAlbums(true)
            return detail
        } finally {
            const after = new Set(checkingAlbumIds.value)
            after.delete(albumId)
            checkingAlbumIds.value = after
        }
    }

    async function searchEditions(albumId: string, query?: string): Promise<ReleaseEditionCandidate[]> {
        const params = new URLSearchParams()
        if (query?.trim()) params.set('q', query.trim())
        const suffix = params.toString() ? `?${params.toString()}` : ''
        const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}/editions${suffix}`)
        if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string }
            throw new Error(err.error || `Edition search failed (${res.status})`)
        }
        const data = (await res.json()) as { editions: ReleaseEditionCandidate[] }
        return data.editions
    }

    async function selectEdition(albumId: string, mbReleaseId: string): Promise<AlbumCompletionDetail> {
        const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}/edition`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mbReleaseId }),
        })
        if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string }
            throw new Error(err.error || `Failed to update edition (${res.status})`)
        }
        const detail = (await res.json()) as AlbumCompletionDetail
        detailsByAlbumId.value = {
            ...detailsByAlbumId.value,
            [albumId]: detail,
        }
        await fetchAlbums(true)
        return detail
    }

    async function toggleTrackOwned(albumId: string, trackKey: string, owned: boolean): Promise<AlbumCompletionDetail | null> {
        const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}/tracks`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trackKey, owned }),
        })
        if (!res.ok) return null
        const detail = (await res.json()) as AlbumCompletionDetail
        detailsByAlbumId.value = {
            ...detailsByAlbumId.value,
            [albumId]: detail,
        }
        await fetchAlbums(true)
        return detail
    }

    async function setDismissed(albumId: string, dismissed: boolean): Promise<AlbumCompletionDetail | null> {
        const res = await fetch(`/api/music/complete-albums/${encodeURIComponent(albumId)}/dismiss`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dismissed }),
        })
        if (!res.ok) return null
        const detail = (await res.json()) as AlbumCompletionDetail
        detailsByAlbumId.value = {
            ...detailsByAlbumId.value,
            [albumId]: detail,
        }
        await fetchAlbums(true)
        return detail
    }

    onBeforeUnmount(() => {
        stopPolling()
    })

    return {
        albums,
        counts,
        job,
        activeFilter,
        activeSort,
        searchQuery,
        isLoading,
        loadError,
        detailsByAlbumId,
        loadingDetailIds,
        checkingAlbumIds,
        fetchAlbums,
        fetchAlbumDetail,
        startScan,
        cancelScan,
        checkSingleAlbum,
        searchEditions,
        selectEdition,
        toggleTrackOwned,
        setDismissed,
    }
}
