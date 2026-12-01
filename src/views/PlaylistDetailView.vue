<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Check,
    Globe,
    Info,
    ListMusic,
    Lock,
    Music,
    Play,
    Plus,
    Search,
    Trash2,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import StarRating from '@/components/common/StarRating.vue'
import SongInfoModal from '@/components/common/SongInfoModal.vue'
import { getRating, setRating } from '@/composables/useFileRating'
import { usePlaylists } from '@/composables/usePlaylists'
import type { MediaFile, PlaylistDetail } from '@/types/media'

const route = useRoute()
const router = useRouter()
const {
    getPlaylist,
    updatePlaylist,
    addTracksToPlaylist,
    removeTrackFromPlaylist,
    reorderPlaylistTracks,
} = usePlaylists()

const playlist = ref<PlaylistDetail | null>(null)
const songInfoTrack = ref<MediaFile | null>(null)
const isLoading = ref(true)
const errorMessage = ref('')
const statusMessage = ref('')

// Add Songs modal state
const isAddSongsOpen = ref(false)
const songSearch = ref('')
const songResults = ref<MediaFile[]>([])
const isSearchingSongs = ref(false)
const selectedSongIds = ref<Set<string>>(new Set())
const isAddingSongs = ref(false)

const existingFileIds = computed(() => new Set((playlist.value?.tracks ?? []).map((t) => t.id)))

function trackTitle(track: MediaFile) {
    return track.audioTitle || track.filename.replace(/\.[^.]+$/, '')
}

function formatDuration(seconds: number | null | undefined) {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '—'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
}

async function loadPlaylist() {
    isLoading.value = true
    errorMessage.value = ''
    try {
        const id = String(route.params.id || '')
        const detail = await getPlaylist(id)
        if (!detail) {
            router.replace('/playlists')
            return
        }
        playlist.value = detail
    } catch (err) {
        console.error('Failed to load playlist:', err)
        errorMessage.value = 'Unable to load playlist.'
    } finally {
        isLoading.value = false
    }
}

async function moveTrack(index: number, delta: -1 | 1) {
    if (!playlist.value) return
    const nextIndex = index + delta
    if (nextIndex < 0 || nextIndex >= playlist.value.tracks.length) return

    const reordered = [...playlist.value.tracks]
    const [moved] = reordered.splice(index, 1)
    if (!moved) return
    reordered.splice(nextIndex, 0, moved)

    const previous = playlist.value.tracks
    playlist.value = { ...playlist.value, tracks: reordered }

    const res = await reorderPlaylistTracks(playlist.value.id, reordered.map((t) => t.id))
    if (!res.ok) {
        playlist.value = { ...playlist.value, tracks: previous }
        errorMessage.value = res.error || 'Failed to reorder tracks'
    }
}

async function removeTrack(fileId: string) {
    if (!playlist.value) return
    errorMessage.value = ''
    const res = await removeTrackFromPlaylist(playlist.value.id, fileId)
    if (!res.ok) {
        errorMessage.value = res.error || 'Failed to remove track'
        return
    }
    const nextTracks = playlist.value.tracks.filter((t) => t.id !== fileId)
    playlist.value = {
        ...playlist.value,
        tracks: nextTracks,
        trackCount: nextTracks.length,
    }
}

async function handleRate(track: MediaFile, rating: number) {
    const previousTags = track.tags
    const updated = await setRating(track.id, rating)
    track.tags = updated ?? previousTags
}

async function togglePublic() {
    if (!playlist.value) return
    errorMessage.value = ''
    const nextPublic = !playlist.value.isPublic
    const res = await updatePlaylist(playlist.value.id, { isPublic: nextPublic })
    if (res.error) {
        errorMessage.value = res.error
        return
    }
    playlist.value = { ...playlist.value, isPublic: nextPublic }
    statusMessage.value = nextPublic
        ? 'Playlist is now public (visible to all family music accounts).'
        : 'Playlist is now private.'
}

function playFromTrack(trackId?: string) {
    if (!playlist.value || playlist.value.tracks.length === 0) return
    if (trackId) {
        router.push(`/music/playlist/${playlist.value.id}?track=${encodeURIComponent(trackId)}`)
    } else {
        router.push(`/music/playlist/${playlist.value.id}`)
    }
}

// --- Add Songs Modal ---
let searchTimer: ReturnType<typeof setTimeout>

async function searchAudioFiles() {
    isSearchingSongs.value = true
    try {
        const params = new URLSearchParams()
        params.set('category', 'audio')
        params.set('sort', 'name')
        params.set('dir', 'asc')
        params.set('limit', '100')
        if (songSearch.value.trim()) params.set('search', songSearch.value.trim())
        const res = await fetch(`/api/files?${params.toString()}`)
        songResults.value = res.ok ? await res.json() as MediaFile[] : []
    } catch (err) {
        console.error('Failed to search audio files:', err)
        songResults.value = []
    } finally {
        isSearchingSongs.value = false
    }
}

function openAddSongs() {
    isAddSongsOpen.value = true
    selectedSongIds.value = new Set()
    songSearch.value = ''
    void searchAudioFiles()
}

function toggleSongSelection(id: string) {
    if (existingFileIds.value.has(id)) return
    const next = new Set(selectedSongIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selectedSongIds.value = next
}

async function confirmAddSongs() {
    if (!playlist.value || selectedSongIds.value.size === 0 || isAddingSongs.value) return
    isAddingSongs.value = true
    errorMessage.value = ''
    statusMessage.value = ''
    try {
        const ids = [...selectedSongIds.value]
        const res = await addTracksToPlaylist(playlist.value.id, ids)
        if (!res.ok) {
            errorMessage.value = res.error || 'Failed to add songs'
            return
        }
        isAddSongsOpen.value = false
        selectedSongIds.value = new Set()
        await loadPlaylist()
        const added = res.addedCount ?? 0
        const skipped = res.skippedDuplicates ?? 0
        statusMessage.value = skipped > 0
            ? `Added ${added} ${added === 1 ? 'song' : 'songs'} (${skipped} already in playlist).`
            : `Added ${added} ${added === 1 ? 'song' : 'songs'}.`
    } finally {
        isAddingSongs.value = false
    }
}

watch(songSearch, () => {
    if (!isAddSongsOpen.value) return
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { void searchAudioFiles() }, 250)
})

watch(() => route.params.id, () => {
    void loadPlaylist()
})

onMounted(() => {
    void loadPlaylist()
})
</script>

<template>
    <div class="bg-gemini-bg text-gemini-text transition-colors duration-200">
        <main class="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
            <button type="button"
                class="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium text-gemini-subtext transition-colors hover:text-gemini-text"
                @click="router.push('/playlists')">
                <ArrowLeft class="h-4 w-4" />
                Back to Playlists
            </button>

            <div v-if="isLoading" class="rounded-3xl border border-gemini-border bg-gemini-card p-8 text-sm text-gemini-subtext">
                Loading playlist...
            </div>

            <template v-else-if="playlist">
                <p v-if="errorMessage" role="alert"
                    class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
                    {{ errorMessage }}
                </p>
                <p v-if="statusMessage"
                    class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-3 text-sm text-gemini-blue">
                    {{ statusMessage }}
                </p>

                <!-- Header -->
                <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                    <div class="flex min-w-0 items-center gap-4">
                        <span class="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gemini-surface">
                            <ListMusic class="h-6 w-6 text-gemini-blue" />
                        </span>
                        <div class="min-w-0">
                            <h1 class="truncate text-2xl font-semibold tracking-tight text-gemini-text">
                                {{ playlist.name }}
                            </h1>
                            <p v-if="playlist.description" class="mt-0.5 text-sm text-gemini-subtext">
                                {{ playlist.description }}
                            </p>
                            <p class="mt-1 font-mono text-xs text-gemini-subtext">
                                {{ playlist.tracks.length }} {{ playlist.tracks.length === 1 ? 'song' : 'songs' }}
                            </p>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2 shrink-0">
                        <BaseButton variant="primary" :disabled="playlist.tracks.length === 0"
                            @click="playFromTrack()">
                            <Play class="h-4 w-4" />
                            <span>Play All</span>
                        </BaseButton>
                        <BaseButton variant="secondary" @click="togglePublic">
                            <Globe v-if="playlist.isPublic" class="h-4 w-4 text-gemini-blue" />
                            <Lock v-else class="h-4 w-4 text-gemini-subtext" />
                            <span>{{ playlist.isPublic ? 'Public' : 'Private' }}</span>
                        </BaseButton>
                        <BaseButton variant="secondary" @click="openAddSongs">
                            <Plus class="h-4 w-4" />
                            <span>Add Songs</span>
                        </BaseButton>
                    </div>
                </header>

                <!-- Track List -->
                <section class="rounded-3xl border border-gemini-border bg-gemini-card shadow-sm overflow-hidden">
                    <div v-if="playlist.tracks.length === 0" class="p-12 text-center">
                        <Music class="mx-auto mb-3 h-10 w-10 text-gemini-subtext opacity-60" />
                        <h2 class="text-base font-semibold text-gemini-text">This playlist is empty</h2>
                        <p class="mt-1 text-sm text-gemini-subtext">
                            Click "Add Songs" to search and add tracks from any artist or album.
                        </p>
                        <div class="mt-4">
                            <BaseButton variant="primary" @click="openAddSongs">
                                <Plus class="h-4 w-4" />
                                <span>Add Songs</span>
                            </BaseButton>
                        </div>
                    </div>

                    <div v-else class="divide-y divide-gemini-border">
                        <div v-for="(track, index) in playlist.tracks" :key="track.id"
                            class="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-gemini-surface/60">
                            <span class="w-6 shrink-0 text-right font-mono text-xs text-gemini-subtext">
                                {{ index + 1 }}
                            </span>

                            <button type="button"
                                class="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                                @click="playFromTrack(track.id)">
                                <span class="truncate text-sm font-medium text-gemini-text hover:text-gemini-blue">
                                    {{ trackTitle(track) }}
                                </span>
                                <span class="truncate text-xs text-gemini-subtext">
                                    {{ [track.audioArtist, track.audioAlbum].filter(Boolean).join(' · ') || track.relativePath }}
                                </span>
                            </button>

                            <span class="hidden w-12 shrink-0 text-right font-mono text-xs text-gemini-subtext sm:block">
                                {{ formatDuration(track.audioDurationSec) }}
                            </span>

                            <div class="hidden w-24 shrink-0 justify-end md:flex" @click.stop>
                                <StarRating :rating="getRating(track)" interactive
                                    @rate="(value) => handleRate(track, value)" />
                            </div>

                            <div class="flex shrink-0 items-center gap-1">
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-1.5 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-gemini-blue"
                                    :aria-label="`Song Info for ${trackTitle(track)}`" title="Song Info"
                                    @click="songInfoTrack = track">
                                    <Info class="h-4 w-4" />
                                </button>
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-1.5 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-30"
                                    :disabled="index === 0" title="Move up" aria-label="Move track up"
                                    @click="moveTrack(index, -1)">
                                    <ArrowUp class="h-4 w-4" />
                                </button>
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-1.5 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-30"
                                    :disabled="index === playlist.tracks.length - 1" title="Move down"
                                    aria-label="Move track down"
                                    @click="moveTrack(index, 1)">
                                    <ArrowDown class="h-4 w-4" />
                                </button>
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-1.5 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-red-500"
                                    title="Remove from playlist" aria-label="Remove track from playlist"
                                    @click="removeTrack(track.id)">
                                    <Trash2 class="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    </div>
                </section>
            </template>
        </main>

        <!-- Add Songs Modal -->
        <ModalShell v-if="isAddSongsOpen" title="Add songs to playlist" @close="isAddSongsOpen = false">
            <template #body>
                <div class="space-y-4">
                    <div class="relative">
                        <Search class="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext" />
                        <BaseInput v-model="songSearch"
                            placeholder="Search by title, artist, album, or tag (e.g. artist:queen OR album:soundtrack)..."
                            aria-label="Search songs to add"
                            class="pl-10" />
                    </div>

                    <div class="max-h-96 divide-y divide-gemini-border overflow-y-auto rounded-xl border border-gemini-border">
                        <div v-if="isSearchingSongs" class="p-6 text-center text-sm text-gemini-subtext">
                            Searching songs...
                        </div>
                        <div v-else-if="songResults.length === 0" class="p-6 text-center text-sm text-gemini-subtext">
                            No matching songs found.
                        </div>
                        <button v-for="song in songResults" :key="song.id" type="button"
                            class="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors"
                            :class="existingFileIds.has(song.id)
                                ? 'cursor-default opacity-60'
                                : 'cursor-pointer hover:bg-gemini-surface'"
                            :disabled="existingFileIds.has(song.id)"
                            @click="toggleSongSelection(song.id)">
                            <div class="flex min-w-0 items-center gap-3">
                                <span class="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                                    :class="existingFileIds.has(song.id) || selectedSongIds.has(song.id)
                                        ? 'border-gemini-blue bg-gemini-blue text-white'
                                        : 'border-gemini-border'">
                                    <Check v-if="existingFileIds.has(song.id) || selectedSongIds.has(song.id)" class="h-3 w-3" />
                                </span>
                                <div class="min-w-0">
                                    <span class="block truncate text-sm font-medium text-gemini-text">
                                        {{ trackTitle(song) }}
                                    </span>
                                    <span class="block truncate text-xs text-gemini-subtext">
                                        {{ [song.audioArtist, song.audioAlbum].filter(Boolean).join(' · ') || song.relativePath }}
                                    </span>
                                </div>
                            </div>
                            <span v-if="existingFileIds.has(song.id)"
                                class="shrink-0 rounded-full bg-gemini-surface px-2 py-0.5 text-[11px] font-medium text-gemini-subtext">
                                In playlist
                            </span>
                        </button>
                    </div>

                    <div class="flex items-center justify-between gap-3 pt-2">
                        <span class="text-xs text-gemini-subtext">
                            {{ selectedSongIds.size }} {{ selectedSongIds.size === 1 ? 'song' : 'songs' }} selected
                        </span>
                        <div class="flex items-center gap-2">
                            <BaseButton variant="secondary" @click="isAddSongsOpen = false">Cancel</BaseButton>
                            <BaseButton variant="primary" :disabled="selectedSongIds.size === 0 || isAddingSongs"
                                @click="confirmAddSongs">
                                <Plus class="h-4 w-4" />
                                <span>Add {{ selectedSongIds.size || '' }} {{ selectedSongIds.size === 1 ? 'Song' : 'Songs' }}</span>
                            </BaseButton>
                        </div>
                    </div>
                </div>
            </template>
        </ModalShell>

        <SongInfoModal v-if="songInfoTrack"
            :file="songInfoTrack"
            @close="songInfoTrack = null" />
    </div>
</template>
