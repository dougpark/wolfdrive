import { ref } from 'vue'
import type { MediaFile, Playlist, PlaylistDetail } from '@/types/media'

const allPlaylists = ref<Playlist[]>([])
const isLoading = ref(false)
const loadError = ref('')
let hasLoaded = false

async function fetchPlaylists(force = false) {
    if (hasLoaded && !force) return
    isLoading.value = true
    loadError.value = ''
    try {
        const res = await fetch('/api/playlists')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        allPlaylists.value = await res.json() as Playlist[]
        hasLoaded = true
    } catch (err) {
        console.error('Failed to load playlists:', err)
        loadError.value = 'Unable to load playlists.'
    } finally {
        isLoading.value = false
    }
}

async function getPlaylist(id: string): Promise<PlaylistDetail | null> {
    const res = await fetch(`/api/playlists/${encodeURIComponent(id)}`)
    if (!res.ok) return null
    return await res.json() as PlaylistDetail
}

async function createPlaylist(payload: {
    name: string
    description?: string
    isPublic?: boolean
    fileIds?: string[]
}): Promise<{ playlist?: Playlist; error?: string }> {
    const res = await fetch('/api/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({})) as Playlist & { error?: string }
    if (!res.ok) return { error: data.error || 'Failed to create playlist' }
    await fetchPlaylists(true)
    return { playlist: data }
}

async function createInstantPlaylist(
    fileId: string,
    count = 25,
): Promise<{ playlist?: Playlist; error?: string }> {
    const res = await fetch('/api/playlists/instant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, count }),
    })
    const data = await res.json().catch(() => ({})) as Playlist & { error?: string }
    if (!res.ok) return { error: data.error || 'Failed to create instant playlist' }
    await fetchPlaylists(true)
    return { playlist: data }
}

async function updatePlaylist(
    id: string,
    payload: { name?: string; description?: string | null; isPublic?: boolean },
): Promise<{ playlist?: Playlist; error?: string }> {
    const res = await fetch(`/api/playlists/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({})) as Playlist & { error?: string }
    if (!res.ok) return { error: data.error || 'Failed to update playlist' }
    await fetchPlaylists(true)
    return { playlist: data }
}

async function deletePlaylist(id: string): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) return { ok: false, error: data.error || 'Failed to delete playlist' }
    await fetchPlaylists(true)
    return { ok: true }
}

async function addTracksToPlaylist(
    playlistId: string,
    fileIds: string[],
): Promise<{ ok: boolean; addedCount?: number; skippedDuplicates?: number; trackCount?: number; error?: string }> {
    const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds }),
    })
    const data = await res.json().catch(() => ({})) as {
        addedCount?: number
        skippedDuplicates?: number
        trackCount?: number
        error?: string
    }
    if (!res.ok) return { ok: false, error: data.error || 'Failed to add tracks' }
    await fetchPlaylists(true)
    return {
        ok: true,
        addedCount: data.addedCount ?? 0,
        skippedDuplicates: data.skippedDuplicates ?? 0,
        trackCount: data.trackCount ?? 0,
    }
}

async function removeTrackFromPlaylist(playlistId: string, fileId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch(
        `/api/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(fileId)}`,
        { method: 'DELETE' },
    )
    const data = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) return { ok: false, error: data.error || 'Failed to remove track' }
    await fetchPlaylists(true)
    return { ok: true }
}

async function reorderPlaylistTracks(
    playlistId: string,
    fileIds: string[],
): Promise<{ ok: boolean; tracks?: MediaFile[]; error?: string }> {
    const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds }),
    })
    const data = await res.json().catch(() => ({})) as { tracks?: MediaFile[]; error?: string }
    if (!res.ok) return { ok: false, error: data.error || 'Failed to reorder tracks' }
    return { ok: true, tracks: data.tracks }
}

export function usePlaylists() {
    return {
        allPlaylists,
        isLoading,
        loadError,
        fetchPlaylists,
        getPlaylist,
        createPlaylist,
        createInstantPlaylist,
        updatePlaylist,
        deletePlaylist,
        addTracksToPlaylist,
        removeTrackFromPlaylist,
        reorderPlaylistTracks,
    }
}
