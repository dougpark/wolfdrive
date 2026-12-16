<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
    ArrowLeft,
    BookOpenText,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Info,
    ListPlus,
    Minimize2,
    Music,
    Pause,
    Play,
    SkipBack,
    SkipForward,
    Volume1,
    Volume2,
    VolumeX,
    X,
} from 'lucide-vue-next'
import StarRating from '@/components/common/StarRating.vue'
import PlaylistPickerModal from '@/components/common/PlaylistPickerModal.vue'
import SongInfoModal from '@/components/common/SongInfoModal.vue'
import SongSleevePanel from '@/components/common/SongSleevePanel.vue'
import SongActionsMenu from '@/components/common/SongActionsMenu.vue'
import AlbumCdPhotosCard from '@/components/common/AlbumCdPhotosCard.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useCategories } from '@/composables/useCategories'
import { getRating, setRating } from '@/composables/useFileRating'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { usePlaylists } from '@/composables/usePlaylists'
import type { MediaFile, PlaylistDetail } from '@/types/media'

interface AudioMetadata {
    title: string
    artist: string
    album: string
    trackNumber: number | null
    year: number | null
    durationSec: number | null
    hasArt: boolean
}

const route = useRoute()
const router = useRouter()
const originalTitle = document.title

const isLoading = ref(true)
const isSwitchingPlaylist = ref(false)
const isCreatingInstant = ref(false)
const instantNotice = ref<{ text: string; playlistId?: string; isError?: boolean } | null>(null)
const pickerFileIds = ref<string[] | null>(null)
const pickerSubtitle = ref<string | undefined>(undefined)
const songInfoTrack = ref<MediaFile | null>(null)
const showSleevePanel = ref(false)
const isMobile = ref(false)
let mobileMql: MediaQueryList | null = null
const expandedTrackId = ref<string | null>(null)

function updateIsMobile(event?: MediaQueryListEvent) {
    isMobile.value = event ? event.matches : (mobileMql?.matches ?? false)
}

function toggleExpandTrack(id: string) {
    expandedTrackId.value = expandedTrackId.value === id ? null : id
}
const { allCategories, fetchCategories } = useCategories()
const { createInstantPlaylist, getPlaylist } = usePlaylists()
const errorMessage = ref('')
const trackMeta = ref<AudioMetadata | null>(null)
const artFailed = ref(false)
const metadataPanelIndex = ref<number | null>(null)
const metadataPanelMeta = ref<AudioMetadata | null>(null)
const metadataPanelLoading = ref(false)
const metadataPanelError = ref('')
let metadataRequestId = 0
let trackMetaRequestId = 0
let playlistRequestId = 0

const {
    playlist,
    playlistMode,
    activePlaylistId,
    playlistLabel,
    currentIndex,
    isPlaying,
    position,
    duration,
    volume,
    loadError,
    currentTrack,
    load,
    replacePlaylist,
    playIndex,
    toggle,
    next,
    previous,
    seek,
    setVolume,
} = useMusicPlayer()

const hasMultipleArtists = computed(() => {
    const distinct = new Set(
        playlist.value
            .map((t) => t.audioArtist?.trim().toLowerCase())
            .filter((artist): artist is string => Boolean(artist)),
    )
    return distinct.size > 1
})

const albumArtUrl = computed(() => {
    const track = currentTrack()
    return track ? `/api/audio/${track.id}/art` : ''
})

const volumeIcon = computed(() => {
    if (volume.value === 0) return VolumeX
    return volume.value < 0.5 ? Volume1 : Volume2
})

const metadataPanelTrack = computed(() => {
    const index = metadataPanelIndex.value
    return index === null ? null : playlist.value[index] ?? null
})

const metadataPanelHasPrevious = computed(() => (metadataPanelIndex.value ?? 0) > 0)
const metadataPanelHasNext = computed(() => {
    const index = metadataPanelIndex.value
    return index !== null && index < playlist.value.length - 1
})

function formatTime(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
}

async function fetchTrackMeta(fileId: string) {
    const requestId = ++trackMetaRequestId
    artFailed.value = false
    try {
        const res = await fetch(`/api/audio/${fileId}/metadata`)
        if (!res.ok) throw new Error(`Metadata request failed: ${res.status}`)
        const data = await res.json() as AudioMetadata
        if (requestId !== trackMetaRequestId) return
        trackMeta.value = data
        if (trackMeta.value) {
            document.title = `${trackMeta.value.artist} \u2013 ${trackMeta.value.title}`
        }
    } catch (error) {
        console.error('Failed to load track metadata:', error)
        if (requestId === trackMetaRequestId) trackMeta.value = null
    }
}

async function fetchMetadataPanelMeta(fileId: string) {
    const requestId = ++metadataRequestId
    metadataPanelLoading.value = true
    metadataPanelError.value = ''
    metadataPanelMeta.value = null
    try {
        const res = await fetch(`/api/audio/${fileId}/metadata`)
        if (!res.ok) throw new Error(`Metadata request failed: ${res.status}`)
        const data = await res.json() as AudioMetadata
        if (requestId === metadataRequestId) metadataPanelMeta.value = data
    } catch (error) {
        console.error('Failed to load playlist track metadata:', error)
        if (requestId === metadataRequestId) {
            metadataPanelError.value = 'Unable to load metadata for this track.'
        }
    } finally {
        if (requestId === metadataRequestId) metadataPanelLoading.value = false
    }
}

watch(() => currentTrack()?.id, (trackId) => {
    if (trackId) fetchTrackMeta(trackId)
}, { immediate: true })

watch(metadataPanelTrack, (track) => {
    if (track) fetchMetadataPanelMeta(track.id)
})

async function loadInitialPlayback(playlistId: string, id: string, requestedTrackId: string, isCurrent: () => boolean) {
    isLoading.value = true
    errorMessage.value = ''
    try {
        if (playlistId) {
            const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}`)
            if (!res.ok) throw new Error(`Playlist request failed: ${res.status}`)
            const detail = await res.json() as PlaylistDetail
            if (!isCurrent()) return
            if (!detail.tracks.length) {
                errorMessage.value = `Playlist "${detail.name}" has no songs yet.`
                return
            }
            const startIndex = requestedTrackId
                ? Math.max(detail.tracks.findIndex((t) => t.id === requestedTrackId), 0)
                : 0

            activePlaylistId.value = detail.id
            playlistMode.value = 'playlist'
            playlistLabel.value = detail.name
            load(detail.tracks, startIndex)
            window.history.replaceState({ ...window.history.state, wolfdriveMusicLoaded: true }, '')
            return
        }

        const [fileRes, albumRes] = await Promise.all([
            fetch(`/api/files/${encodeURIComponent(id)}`),
            fetch(`/api/audio/${encodeURIComponent(id)}/album`),
        ])
        if (!fileRes.ok) throw new Error(`File request failed: ${fileRes.status}`)
        if (!albumRes.ok) throw new Error(`Album request failed: ${albumRes.status}`)

        const file = await fileRes.json() as MediaFile
        const tracks = await albumRes.json() as MediaFile[]
        if (!isCurrent()) return
        const startIndex = Math.max(tracks.findIndex((t) => t.id === file.id), 0)

        activePlaylistId.value = null
        playlistMode.value = 'album'
        load(tracks.length ? tracks : [file], startIndex)
        playlistLabel.value = (tracks[startIndex] ?? file).audioAlbum || 'Album'
        window.history.replaceState({ ...window.history.state, wolfdriveMusicLoaded: true }, '')
    } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to load audio for playback:', error)
        errorMessage.value = 'Unable to load audio for playback.'
    } finally {
        if (isCurrent()) isLoading.value = false
    }
}

watch(() => route.fullPath, (_path, _previous, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    playlistRequestId++
    isSwitchingPlaylist.value = false
    // Returning to a played history entry should show the live queue, not restart it.
    if (route.name === 'music-now-playing' || (
        (route.name === 'music-play' || route.name === 'music-playlist') &&
        window.history.state?.wolfdriveMusicLoaded && currentTrack()
    )) {
        isLoading.value = false
        errorMessage.value = currentTrack() ? '' : 'No music is playing. Choose a song or playlist to start playback.'
    } else if (route.name === 'music-play' || route.name === 'music-playlist') {
        void loadInitialPlayback(
            typeof route.params.playlistId === 'string' ? route.params.playlistId : '',
            typeof route.params.id === 'string' ? route.params.id : '',
            typeof route.query.track === 'string' ? route.query.track : '',
            () => current,
        )
    }
}, { immediate: true })

async function switchBackToSavedPlaylist() {
    if (!activePlaylistId.value || isSwitchingPlaylist.value) return
    const requestId = ++playlistRequestId
    isSwitchingPlaylist.value = true
    try {
        const res = await fetch(`/api/playlists/${encodeURIComponent(activePlaylistId.value)}`)
        if (!res.ok) throw new Error(`Playlist request failed: ${res.status}`)
        const detail = await res.json() as PlaylistDetail
        if (requestId !== playlistRequestId) return
        if (!detail.tracks.length) return

        const activeId = currentTrack()?.id
        const keepIndex = activeId ? detail.tracks.findIndex((t) => t.id === activeId) : -1
        const nextIndex = keepIndex >= 0 ? keepIndex : 0

        playlistMode.value = 'playlist'
        playlistLabel.value = detail.name
        metadataPanelIndex.value = null
        replacePlaylist(detail.tracks, nextIndex)
    } catch (error) {
        console.error('Failed to reload playlist:', error)
    } finally {
        if (requestId === playlistRequestId) isSwitchingPlaylist.value = false
    }
}

function openPlaylistPicker(track: MediaFile | null) {
    if (!track) return
    pickerFileIds.value = [track.id]
    pickerSubtitle.value = trackLabel(track)
}

async function handleInstantPlaylist(seedTrack: MediaFile | null) {
    if (!seedTrack || isCreatingInstant.value) return
    const requestId = ++playlistRequestId
    isCreatingInstant.value = true
    instantNotice.value = null
    try {
        const res = await createInstantPlaylist(seedTrack.id)
        if (requestId !== playlistRequestId) return
        if (res.error || !res.playlist) {
            instantNotice.value = {
                text: res.error || 'Unable to create instant playlist.',
                isError: true,
            }
            return
        }

        const detail = await getPlaylist(res.playlist.id)
        if (requestId !== playlistRequestId) return
        if (!detail || !detail.tracks.length) {
            instantNotice.value = {
                text: `Created "${res.playlist.name}", but no playable tracks were returned.`,
                playlistId: res.playlist.id,
            }
            return
        }

        activePlaylistId.value = detail.id
        playlistMode.value = 'playlist'
        playlistLabel.value = detail.name
        metadataPanelIndex.value = null
        replacePlaylist(detail.tracks, 0)
        instantNotice.value = {
            text: `Created Instant Playlist "${detail.name}" (${detail.tracks.length} tracks).`,
            playlistId: detail.id,
        }
    } catch (error) {
        if (requestId !== playlistRequestId) return
        console.error('Failed to create instant playlist:', error)
        instantNotice.value = {
            text: 'Unable to create instant playlist.',
            isError: true,
        }
    } finally {
        if (requestId === playlistRequestId) isCreatingInstant.value = false
    }
}

async function switchToAlbum(seedTrack?: MediaFile) {
    const target = seedTrack ?? currentTrack()
    if (!target || isSwitchingPlaylist.value) return
    const requestId = ++playlistRequestId
    isSwitchingPlaylist.value = true
    try {
        const res = await fetch(`/api/audio/${encodeURIComponent(target.id)}/album`)
        if (!res.ok) throw new Error(`Album request failed: ${res.status}`)
        const tracks = await res.json() as MediaFile[]
        if (requestId !== playlistRequestId) return
        if (!tracks.length) return

        const activeId = currentTrack()?.id
        const keepIndex = activeId ? tracks.findIndex((t) => t.id === activeId) : -1
        const nextIndex = keepIndex >= 0 ? keepIndex : Math.max(tracks.findIndex((t) => t.id === target.id), 0)

        playlistMode.value = 'album'
        playlistLabel.value = target.audioAlbum || trackMeta.value?.album || 'Album'
        metadataPanelIndex.value = null
        replacePlaylist(tracks, nextIndex)
    } catch (error) {
        console.error('Failed to switch to album playlist:', error)
    } finally {
        if (requestId === playlistRequestId) isSwitchingPlaylist.value = false
    }
}

async function switchToArtist(artistName?: string, seedTrack?: MediaFile) {
    const target = seedTrack ?? currentTrack()
    if (!target || isSwitchingPlaylist.value) return
    const requestId = ++playlistRequestId
    isSwitchingPlaylist.value = true
    try {
        const query = artistName ? `?artist=${encodeURIComponent(artistName)}` : ''
        const res = await fetch(`/api/audio/${encodeURIComponent(target.id)}/artist${query}`)
        if (!res.ok) throw new Error(`Artist request failed: ${res.status}`)
        const tracks = await res.json() as MediaFile[]
        if (requestId !== playlistRequestId) return
        if (!tracks.length) return

        const activeId = currentTrack()?.id
        const keepIndex = activeId ? tracks.findIndex((t) => t.id === activeId) : -1
        const nextIndex = keepIndex >= 0 ? keepIndex : Math.max(tracks.findIndex((t) => t.id === target.id), 0)

        playlistMode.value = 'artist'
        playlistLabel.value = artistName || target.audioArtist || trackMeta.value?.artist || 'Artist'
        metadataPanelIndex.value = null
        replacePlaylist(tracks, nextIndex)
    } catch (error) {
        console.error('Failed to switch to artist playlist:', error)
    } finally {
        if (requestId === playlistRequestId) isSwitchingPlaylist.value = false
    }
}

function goBack() {
    router.back()
}

async function minimizeToMusicList() {
    if (!allCategories.value.length) {
        await fetchCategories()
    }
    const trackCatId = currentTrack()?.categoryId
    const musicCategory =
        (trackCatId ? allCategories.value.find((c) => c.id === trackCatId) : undefined) ??
        allCategories.value.find((c) => c.slug.toLowerCase() === 'music' || c.name.toLowerCase() === 'music') ??
        allCategories.value.find((c) => c.icon === 'music')

    router.push(musicCategory ? `/categories/${musicCategory.slug}` : '/files')
}

function onSeekInput(event: Event) {
    seek(Number((event.target as HTMLInputElement).value))
}

function onVolumeInput(event: Event) {
    setVolume(Number((event.target as HTMLInputElement).value))
}

function trackLabel(file: MediaFile) {
    return file.audioTitle || file.filename.replace(/\.[^.]+$/, '')
}

async function handleRate(file: MediaFile, rating: number) {
    const previousTags = file.tags
    const updated = await setRating(file.id, rating)
    file.tags = updated ?? previousTags
    if (updated) {
        window.dispatchEvent(new CustomEvent('wolfdrive:file-tags-updated', {
            detail: { fileId: file.id, tags: updated },
        }))
    }
}

function formatFileSize(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
    const value = bytes / Math.pow(1024, exponent)
    return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`
}

function formatDate(ms: number) {
    if (!Number.isFinite(ms) || ms <= 0) return '—'
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms))
}

function openMetadataPanel(index: number) {
    if (index < 0 || index >= playlist.value.length) return
    metadataPanelIndex.value = index
}

function closeMetadataPanel() {
    metadataPanelIndex.value = null
    metadataPanelMeta.value = null
    metadataPanelError.value = ''
}

function showPreviousMetadata() {
    if (!metadataPanelHasPrevious.value || metadataPanelIndex.value === null) return
    metadataPanelIndex.value -= 1
}

function showNextMetadata() {
    if (!metadataPanelHasNext.value || metadataPanelIndex.value === null) return
    metadataPanelIndex.value += 1
}

function onMetadataPanelKeydown(event: KeyboardEvent) {
    if (metadataPanelIndex.value === null) return
    if (event.key === 'Escape') closeMetadataPanel()
    else if (event.key === 'ArrowLeft') showPreviousMetadata()
    else if (event.key === 'ArrowRight') showNextMetadata()
    else return
    event.preventDefault()
}

onMounted(() => {
    mobileMql = window.matchMedia('(max-width: 767px)')
    updateIsMobile()
    mobileMql.addEventListener('change', updateIsMobile)
    document.addEventListener('keydown', onMetadataPanelKeydown)
})

onBeforeUnmount(() => {
    mobileMql?.removeEventListener('change', updateIsMobile)
    trackMetaRequestId++
    playlistRequestId++
    document.removeEventListener('keydown', onMetadataPanelKeydown)
    document.title = originalTitle
})
</script>

<template>
    <main class="min-h-screen bg-gemini-bg px-3 py-4 text-gemini-text sm:px-6 md:p-8">
        <div v-if="isLoading" class="rounded-3xl border border-gemini-border bg-gemini-card p-6 md:p-8 shadow-sm">
            Loading album...
        </div>
        <div v-else-if="errorMessage" class="rounded-3xl border border-gemini-border bg-gemini-card p-6 md:p-8 shadow-sm">
            {{ errorMessage }}
        </div>

        <div v-else class="mx-auto flex flex-col gap-4 md:gap-6 transition-all"
            :class="showSleevePanel ? 'max-w-7xl' : 'max-w-5xl'">
            <div class="flex items-center justify-between gap-4">
                <BaseButton @click="goBack">
                    <ArrowLeft class="h-4 w-4" />
                    Back
                </BaseButton>
                <BaseButton aria-label="Minimize music player" title="Minimize music player"
                    @click="minimizeToMusicList">
                    <Minimize2 class="h-4 w-4" />
                    Mini-player
                </BaseButton>
            </div>

            <div v-if="loadError"
                class="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-600">
                {{ loadError }}
            </div>

            <div v-if="instantNotice" role="status"
                class="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm"
                :class="instantNotice.isError
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-600'
                    : 'border-gemini-border bg-gemini-surface text-gemini-text'">
                <span>{{ instantNotice.text }}</span>
                <div class="flex items-center gap-2">
                    <BaseButton v-if="instantNotice.playlistId" class="px-3 py-1 text-xs"
                        @click="router.push(`/playlists/${instantNotice.playlistId}`)">
                        View playlist
                    </BaseButton>
                    <BaseButton aria-label="Dismiss notice" class="px-2 py-1 text-xs"
                        @click="instantNotice = null">
                        <X class="h-3.5 w-3.5" />
                    </BaseButton>
                </div>
            </div>

            <div class="grid grid-cols-1 items-start gap-4 md:gap-6" :class="showSleevePanel ? 'lg:grid-cols-12' : ''">
                <div class="flex min-w-0 flex-col gap-4 md:gap-6" :class="showSleevePanel ? 'lg:col-span-7' : ''">
            <div class="rounded-3xl border border-gemini-border bg-gemini-card p-5 md:p-8 shadow-sm">
                <div class="flex flex-col gap-5 sm:flex-row sm:gap-8">
                    <div
                        class="mx-auto flex h-44 w-44 shrink-0 items-center justify-center overflow-hidden rounded-3xl bg-gemini-surface sm:mx-0 sm:h-56 sm:w-56">
                        <img v-if="!artFailed" :src="albumArtUrl" :alt="trackMeta?.album || 'Album art'"
                            class="h-full w-full object-cover" @error="artFailed = true" />
                        <Music v-else class="h-16 w-16 text-gemini-subtext" />
                    </div>

                    <div class="flex min-w-0 flex-1 flex-col justify-between">
                        <div class="min-w-0 text-center sm:text-left">
                            <button type="button"
                                class="mx-auto block max-w-full cursor-pointer truncate text-sm font-medium transition-colors hover:text-gemini-blue hover:underline sm:mx-0 sm:text-left"
                                :class="playlistMode === 'album' ? 'text-gemini-blue' : 'text-gemini-subtext'"
                                title="Play full album"
                                @click="switchToAlbum()">
                                {{ trackMeta?.album || '—' }}
                            </button>
                            <h1 class="mt-1 truncate text-xl font-semibold tracking-tight sm:text-2xl">
                                {{ trackMeta?.title || currentTrack()?.filename }}
                            </h1>
                            <button type="button"
                                class="mx-auto mt-1 block max-w-full cursor-pointer truncate text-sm transition-colors hover:text-gemini-blue hover:underline sm:mx-0 sm:text-left sm:text-base"
                                :class="playlistMode === 'artist' ? 'font-medium text-gemini-blue' : 'text-gemini-subtext'"
                                title="Play all songs by this artist"
                                @click="switchToArtist(trackMeta?.artist && trackMeta.artist !== 'Unknown Artist' ? trackMeta.artist : undefined)">
                                {{ trackMeta?.artist || '—' }}
                            </button>
                        </div>

                        <div class="mt-5 sm:mt-6">
                            <input type="range" min="0" :max="duration || 0" step="1" :value="position"
                                class="w-full accent-gemini-blue" @input="onSeekInput" />
                            <div class="mt-1 flex items-center justify-between text-xs text-gemini-subtext">
                                <span>{{ formatTime(position) }}</span>
                                <span>{{ formatTime(duration) }}</span>
                            </div>
                        </div>

                        <div class="mt-4 flex flex-wrap items-center justify-center gap-2 sm:justify-start sm:gap-3">
                            <button type="button"
                                class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-40"
                                :disabled="currentIndex <= 0" title="Previous track" @click="previous">
                                <SkipBack class="h-5 w-5" />
                            </button>
                            <button type="button"
                                class="cursor-pointer rounded-full bg-gemini-blue p-3.5 sm:p-4 text-white shadow-sm transition-all hover:opacity-90"
                                :title="isPlaying ? 'Pause' : 'Play'" @click="toggle">
                                <Pause v-if="isPlaying" class="h-6 w-6" />
                                <Play v-else class="h-6 w-6" />
                            </button>
                            <button type="button"
                                class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-40"
                                :disabled="currentIndex >= playlist.length - 1" title="Next track" @click="next">
                                <SkipForward class="h-5 w-5" />
                            </button>
                            <button type="button"
                                class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
                                title="Add current song to playlist" aria-label="Add current song to playlist"
                                @click="openPlaylistPicker(currentTrack())">
                                <ListPlus class="h-5 w-5" />
                            </button>
                            <button type="button"
                                class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
                                title="Song Info" aria-label="Song Info"
                                @click="songInfoTrack = currentTrack()">
                                <Info class="h-5 w-5" />
                            </button>
                            <button type="button"
                                class="cursor-pointer rounded-xl p-2 transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
                                :class="showSleevePanel ? 'bg-gemini-blue/10 text-gemini-blue' : 'text-gemini-subtext'"
                                :aria-pressed="showSleevePanel"
                                title="Lyrics & Liner Notes" aria-label="Lyrics & Liner Notes"
                                @click="showSleevePanel = !showSleevePanel">
                                <BookOpenText class="h-5 w-5" />
                            </button>
                            <SongActionsMenu
                                v-if="currentTrack()"
                                :track="currentTrack()!"
                                align="left"
                                size="md"
                                :creating-instant="isCreatingInstant"
                                @instant-playlist="handleInstantPlaylist"
                                @add-to-playlist="openPlaylistPicker"
                                @play-album="(t) => switchToAlbum(t)"
                                @play-artist="(t) => switchToArtist(t.audioArtist || undefined, t)"
                                @show-song-info="(t) => { songInfoTrack = t }"
                            />
                        </div>

                        <div class="mt-4 hidden sm:flex items-center gap-3">
                            <component :is="volumeIcon" class="h-4 w-4 shrink-0 text-gemini-subtext" />
                            <input type="range" min="0" max="1" step="0.05" :value="volume"
                                aria-label="Volume"
                                class="w-full max-w-44 accent-gemini-blue" @input="onVolumeInput" />
                        </div>
                    </div>
                </div>
            </div>

            <div class="rounded-3xl border border-gemini-border bg-gemini-card shadow-sm">
                <div class="flex flex-wrap items-center justify-between gap-3 border-b border-gemini-border px-4 py-3.5 md:px-6 md:py-4">
                    <div class="min-w-0">
                        <span class="text-sm font-semibold tracking-tight text-gemini-text">
                            {{ playlistMode === 'playlist' ? 'Playlist' : playlistMode === 'album' ? 'Album' : 'Artist' }}
                        </span>
                        <span v-if="playlistLabel" class="ml-2 text-sm text-gemini-subtext">
                            &middot; {{ playlistLabel }}
                        </span>
                        <span class="ml-2 font-mono text-xs text-gemini-subtext">
                            ({{ playlist.length }})
                        </span>
                    </div>
                    <div class="flex items-center gap-1 rounded-xl bg-gemini-surface p-1 text-xs font-medium">
                        <button v-if="activePlaylistId" type="button"
                            class="cursor-pointer rounded-lg px-3 py-1 transition-colors disabled:opacity-50"
                            :class="playlistMode === 'playlist' ? 'bg-gemini-card text-gemini-blue shadow-xs' : 'text-gemini-subtext hover:text-gemini-text'"
                            :disabled="isSwitchingPlaylist"
                            @click="switchBackToSavedPlaylist()">
                            Playlist
                        </button>
                        <button type="button"
                            class="cursor-pointer rounded-lg px-3 py-1 transition-colors disabled:opacity-50"
                            :class="playlistMode === 'album' ? 'bg-gemini-card text-gemini-blue shadow-xs' : 'text-gemini-subtext hover:text-gemini-text'"
                            :disabled="isSwitchingPlaylist"
                            @click="switchToAlbum()">
                            Album
                        </button>
                        <button type="button"
                            class="cursor-pointer rounded-lg px-3 py-1 transition-colors disabled:opacity-50"
                            :class="playlistMode === 'artist' ? 'bg-gemini-card text-gemini-blue shadow-xs' : 'text-gemini-subtext hover:text-gemini-text'"
                            :disabled="isSwitchingPlaylist"
                            @click="switchToArtist(trackMeta?.artist && trackMeta.artist !== 'Unknown Artist' ? trackMeta.artist : undefined)">
                            Artist
                        </button>
                    </div>
                </div>
                <div class="divide-y divide-gemini-border" :class="{ 'opacity-60': isSwitchingPlaylist }">
                    <div v-for="(track, index) in playlist" :key="track.id"
                        class="flex flex-col px-3 py-2 md:px-4 transition-colors hover:bg-gemini-surface/60"
                        :class="index === currentIndex ? 'bg-gemini-blue/10' : ''">
                        <!-- Primary Track Row -->
                        <div class="flex items-center gap-1 md:gap-2">
                            <button type="button"
                                class="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 md:gap-3 rounded-xl px-1.5 py-1 md:px-2 text-left"
                                @click="playIndex(index)">
                                <span class="min-w-0">
                                    <span class="block truncate text-sm"
                                        :class="index === currentIndex ? 'font-semibold text-gemini-blue' : 'text-gemini-text'">
                                        {{ index + 1 }}. {{ trackLabel(track) }}
                                    </span>
                                    <span v-if="playlistMode === 'playlist' && (track.audioArtist || track.audioAlbum)"
                                        class="block truncate text-xs text-gemini-subtext">
                                        <span v-if="track.audioArtist" class="hover:text-gemini-blue hover:underline"
                                            title="Play all songs by this artist"
                                            @click.stop="switchToArtist(track.audioArtist!, track)">
                                            {{ track.audioArtist }}
                                        </span>
                                        <span v-if="track.audioArtist && track.audioAlbum"> &middot; </span>
                                        <span v-if="track.audioAlbum" class="hover:text-gemini-blue hover:underline"
                                            title="Play this album"
                                            @click.stop="switchToAlbum(track)">
                                            {{ track.audioAlbum }}
                                        </span>
                                    </span>
                                    <span v-else-if="playlistMode === 'album' && hasMultipleArtists && track.audioArtist"
                                        class="block truncate text-xs text-gemini-subtext">
                                        <span class="hover:text-gemini-blue hover:underline"
                                            title="Play all songs by this artist"
                                            @click.stop="switchToArtist(track.audioArtist!, track)">
                                            {{ track.audioArtist }}
                                        </span>
                                    </span>
                                    <span v-else-if="playlistMode === 'artist' && track.audioAlbum"
                                        class="block truncate text-xs text-gemini-subtext">
                                        <span class="hover:text-gemini-blue hover:underline"
                                            title="Play this album"
                                            @click.stop="switchToAlbum(track)">
                                            {{ track.audioAlbum }}
                                        </span>
                                    </span>
                                </span>
                                <span v-if="index === currentIndex && isPlaying"
                                    class="shrink-0 text-xs font-medium text-gemini-blue">
                                    Playing
                                </span>
                            </button>

                            <!-- Desktop Track Controls -->
                            <div class="hidden md:flex items-center gap-2 shrink-0">
                                <div class="flex w-24 shrink-0 justify-end" @click.stop>
                                    <StarRating :rating="getRating(track)" interactive
                                        @rate="(value) => handleRate(track, value)" />
                                </div>
                                <button type="button"
                                    class="shrink-0 cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-gemini-blue"
                                    :aria-label="`Add ${trackLabel(track)} to playlist`" title="Add to playlist"
                                    @click="openPlaylistPicker(track)">
                                    <ListPlus class="h-4 w-4" />
                                </button>
                                <button type="button"
                                    class="shrink-0 cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-card hover:text-gemini-blue"
                                    :aria-label="`Song Info for ${trackLabel(track)}`" title="Song Info"
                                    @click="songInfoTrack = track">
                                    <Info class="h-4 w-4" />
                                </button>
                                <SongActionsMenu
                                    :track="track"
                                    align="right"
                                    size="sm"
                                    :creating-instant="isCreatingInstant"
                                    @instant-playlist="handleInstantPlaylist"
                                    @add-to-playlist="openPlaylistPicker"
                                    @play-album="(t) => switchToAlbum(t)"
                                    @play-artist="(t) => switchToArtist(t.audioArtist || undefined, t)"
                                    @show-song-info="(t) => { songInfoTrack = t }"
                                />
                            </div>

                            <!-- Mobile Expand & Actions -->
                            <div class="flex md:hidden items-center gap-0.5 shrink-0" @click.stop>
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                                    :aria-expanded="expandedTrackId === track.id"
                                    :aria-label="expandedTrackId === track.id ? `Hide details for ${trackLabel(track)}` : `Show details for ${trackLabel(track)}`"
                                    @click="toggleExpandTrack(track.id)">
                                    <ChevronDown class="h-4 w-4 transition-transform duration-150"
                                        :class="{ 'rotate-180 text-gemini-blue': expandedTrackId === track.id }" />
                                </button>
                                <SongActionsMenu
                                    :track="track"
                                    align="right"
                                    size="sm"
                                    :creating-instant="isCreatingInstant"
                                    @instant-playlist="handleInstantPlaylist"
                                    @add-to-playlist="openPlaylistPicker"
                                    @play-album="(t) => switchToAlbum(t)"
                                    @play-artist="(t) => switchToArtist(t.audioArtist || undefined, t)"
                                    @show-song-info="(t) => { songInfoTrack = t }"
                                />
                            </div>
                        </div>

                        <!-- Mobile Expanded 2nd Detail Row -->
                        <div v-if="isMobile && expandedTrackId === track.id"
                            class="mt-2 space-y-2.5 border-t border-gemini-border/70 px-1.5 pb-1 pt-2.5 text-xs text-gemini-subtext"
                            @click.stop>
                            <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <span v-if="track.extension"
                                    class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] uppercase text-gemini-text">
                                    {{ track.extension }}
                                </span>
                                <span>{{ formatFileSize(track.sizeBytes) }}</span>
                                <template v-if="track.playCount">
                                    <span>&bull;</span>
                                    <span>{{ track.playCount }} {{ track.playCount === 1 ? 'play' : 'plays' }}</span>
                                </template>
                            </div>

                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <StarRating :rating="getRating(track)" interactive size="md"
                                    @rate="(value) => handleRate(track, value)" />
                                <div class="flex items-center gap-1.5">
                                    <button type="button"
                                        class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gemini-border bg-gemini-surface px-2.5 py-1.5 text-xs font-medium text-gemini-text transition-colors hover:border-gemini-blue hover:text-gemini-blue"
                                        @click="openPlaylistPicker(track)">
                                        <ListPlus class="h-3.5 w-3.5" />
                                        <span>Playlist</span>
                                    </button>
                                    <button type="button"
                                        class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gemini-border bg-gemini-surface px-2.5 py-1.5 text-xs font-medium text-gemini-text transition-colors hover:border-gemini-blue hover:text-gemini-blue"
                                        @click="songInfoTrack = track">
                                        <Info class="h-3.5 w-3.5" />
                                        <span>Info</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <AlbumCdPhotosCard
                v-if="currentTrack()?.id"
                :track-file-id="currentTrack()?.id ?? null"
                :artist="trackMeta?.artist ?? currentTrack()?.audioArtist ?? null"
                :album="trackMeta?.album ?? currentTrack()?.audioAlbum ?? null"
                compact
            />
                </div>

                <div v-if="showSleevePanel" class="sleeve-panel-column lg:sticky lg:top-8 lg:col-span-5">
                    <SongSleevePanel
                        :track="currentTrack()"
                        :position="position"
                        :is-playing="isPlaying"
                        @close="showSleevePanel = false"
                        @seek="seek"
                    />
                </div>
            </div>
        </div>

        <div v-if="metadataPanelTrack"
            class="fixed inset-0 z-50 flex justify-end bg-black/40 p-4 backdrop-blur-sm sm:p-6" role="dialog"
            aria-modal="true" :aria-label="`Metadata for ${trackLabel(metadataPanelTrack)}`"
            @click.self="closeMetadataPanel">
            <section
                class="flex h-full w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-gemini-border bg-gemini-card shadow-sm">
                <header class="flex shrink-0 items-start justify-between gap-4 border-b border-gemini-border p-6">
                    <div class="min-w-0">
                        <p class="text-xs font-medium uppercase tracking-wide text-gemini-subtext">
                            {{ (metadataPanelIndex ?? 0) + 1 }} of {{ playlist.length }}
                        </p>
                        <h2 class="mt-1 truncate text-xl font-semibold tracking-tight text-gemini-text">
                            {{ metadataPanelMeta?.title || trackLabel(metadataPanelTrack) }}
                        </h2>
                        <p class="truncate text-sm text-gemini-subtext">
                            {{ metadataPanelMeta?.artist || 'Unknown artist' }}
                        </p>
                    </div>
                    <button type="button"
                        class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                        aria-label="Close metadata panel" title="Close" @click="closeMetadataPanel">
                        <X class="h-5 w-5" />
                    </button>
                </header>

                <div class="min-h-0 flex-1 overflow-auto p-6">
                    <div v-if="metadataPanelLoading" class="text-sm text-gemini-subtext">Loading metadata...</div>
                    <div v-else-if="metadataPanelError" class="text-sm text-amber-600">{{ metadataPanelError }}</div>
                    <dl v-else class="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Title</dt>
                            <dd class="mt-1 truncate font-medium text-gemini-text">
                                {{ metadataPanelMeta?.title || trackLabel(metadataPanelTrack) }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Artist</dt>
                            <dd class="mt-1 truncate font-medium text-gemini-text">
                                {{ metadataPanelMeta?.artist || '—' }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Album</dt>
                            <dd class="mt-1 truncate font-medium text-gemini-text">
                                {{ metadataPanelMeta?.album || '—' }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Track</dt>
                            <dd class="mt-1 font-medium text-gemini-text">
                                {{ metadataPanelMeta?.trackNumber ?? '—' }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Year</dt>
                            <dd class="mt-1 font-medium text-gemini-text">{{ metadataPanelMeta?.year ?? '—' }}</dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Duration</dt>
                            <dd class="mt-1 font-medium text-gemini-text">
                                {{ formatTime(metadataPanelMeta?.durationSec ?? 0) }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">File type</dt>
                            <dd class="mt-1 font-medium text-gemini-text">{{ metadataPanelTrack.mimeType }}</dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">File size</dt>
                            <dd class="mt-1 font-medium text-gemini-text">{{
                                formatFileSize(metadataPanelTrack.sizeBytes) }}</dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Plays</dt>
                            <dd class="mt-1 font-medium text-gemini-text">{{ metadataPanelTrack.playCount ?? 0 }}</dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4">
                            <dt class="text-xs font-medium text-gemini-subtext">Last played</dt>
                            <dd class="mt-1 font-medium text-gemini-text">
                                {{ metadataPanelTrack.lastPlayedAt ? formatDate(Date.parse(metadataPanelTrack.lastPlayedAt)) : 'Never' }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4 sm:col-span-2">
                            <dt class="text-xs font-medium text-gemini-subtext">Path</dt>
                            <dd class="mt-1 break-words font-medium text-gemini-text">
                                {{ metadataPanelTrack.relativePath }}
                            </dd>
                        </div>
                        <div class="rounded-xl bg-gemini-surface p-4 sm:col-span-2">
                            <dt class="text-xs font-medium text-gemini-subtext">Modified</dt>
                            <dd class="mt-1 font-medium text-gemini-text">{{ formatDate(metadataPanelTrack.mtimeMs) }}
                            </dd>
                        </div>
                    </dl>
                </div>

                <footer class="flex shrink-0 items-center justify-between gap-3 border-t border-gemini-border p-4">
                    <button type="button"
                        class="cursor-pointer rounded-xl p-3 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-40"
                        :disabled="!metadataPanelHasPrevious" title="Previous track" @click="showPreviousMetadata">
                        <ChevronLeft class="h-5 w-5" />
                    </button>
                    <button type="button"
                        class="cursor-pointer rounded-full bg-gemini-blue px-6 py-3 text-sm font-medium text-white transition-all hover:opacity-90"
                        @click="playIndex(metadataPanelIndex ?? 0)">
                        Play track
                    </button>
                    <button type="button"
                        class="cursor-pointer rounded-xl p-3 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text disabled:cursor-not-allowed disabled:opacity-40"
                        :disabled="!metadataPanelHasNext" title="Next track" @click="showNextMetadata">
                        <ChevronRight class="h-5 w-5" />
                    </button>
                </footer>
            </section>
        </div>

        <PlaylistPickerModal v-if="pickerFileIds"
            :file-ids="pickerFileIds"
            :subtitle="pickerSubtitle"
            @close="pickerFileIds = null" />

        <SongInfoModal v-if="songInfoTrack"
            :file="songInfoTrack"
            @close="songInfoTrack = null" />
    </main>
</template>

<style scoped>
@media (min-width: 1024px) {
    .sleeve-panel-column {
        height: calc(100vh - 4rem);
    }
}
</style>
