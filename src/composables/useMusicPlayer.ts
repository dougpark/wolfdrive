import { inject, onBeforeUnmount, provide, ref, shallowRef, type InjectionKey } from 'vue'
import { Howl } from 'howler'
import type { MediaFile } from '@/types/media'

/** Owns playback for the lifetime of the app, rather than a particular route. */
export function provideMusicPlayer() {
    const playlist = ref<MediaFile[]>([])
    const playlistMode = ref<'album' | 'artist' | 'playlist'>('album')
    const activePlaylistId = ref<string | null>(null)
    const playlistLabel = ref('')
    const currentIndex = ref(-1)
    const isPlaying = ref(false)
    const position = ref(0)
    const duration = ref(0)
    const volume = ref(1)
    const loadError = ref('')

    const howl = shallowRef<Howl | null>(null)
    let rafId: number | null = null
    let scrobbledForCurrentPlay = false

    async function scrobbleTrack(track: MediaFile) {
        try {
            const res = await fetch(`/api/audio/${encodeURIComponent(track.id)}/scrobble`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source: 'web' }),
            })
            if (!res.ok) throw new Error(`Scrobble request failed: ${res.status}`)
            const data = await res.json() as { playCount: number; lastPlayedAt: string }
            track.playCount = data.playCount
            track.lastPlayedAt = data.lastPlayedAt
        } catch (error) {
            console.error('Failed to record play:', error)
        }
    }

    const currentTrack = () =>
        currentIndex.value >= 0 ? playlist.value[currentIndex.value] ?? null : null

    function maybeScrobble(track: MediaFile | null, currentPos: number, totalDur: number) {
        if (scrobbledForCurrentPlay || !track) return
        const threshold = totalDur > 0 ? Math.min(totalDur * 0.5, 30) : 30
        if (currentPos >= threshold) {
            scrobbledForCurrentPlay = true
            void scrobbleTrack(track)
        }
    }

    function effectiveVolumeFor(track: MediaFile | null, baseVolume: number): number {
        const gainDb = track?.replayGainTrackDb
        if (typeof gainDb !== 'number' || !Number.isFinite(gainDb)) return baseVolume
        // Clamp ReplayGain linear factor so playback never clips above 1.0 or drops silent
        const linear = Math.pow(10, gainDb / 20)
        return Math.max(0, Math.min(1, baseVolume * linear))
    }

    function stopProgressLoop() {
        if (rafId !== null) {
            cancelAnimationFrame(rafId)
            rafId = null
        }
    }

    function startProgressLoop() {
        stopProgressLoop()
        const tick = () => {
            const active = howl.value
            if (active) {
                const pos = active.seek() as number
                position.value = pos
                maybeScrobble(currentTrack(), pos, duration.value)
            }
            rafId = requestAnimationFrame(tick)
        }
        rafId = requestAnimationFrame(tick)
    }

    function teardownHowl() {
        stopProgressLoop()
        howl.value?.unload()
        howl.value = null
    }

    function playIndex(index: number, attemptsRemaining = playlist.value.length) {
        if (index < 0 || index >= playlist.value.length) return
        teardownHowl()
        scrobbledForCurrentPlay = false
        currentIndex.value = index
        position.value = 0
        duration.value = 0
        loadError.value = ''

        const track = playlist.value[index]
        if (!track) return
        const trackId = track.id
        const trackExtension = track.extension

        // A stale index entry (file moved/deleted since the last scan) fails to load/decode;
        // skip to the next track instead of stalling playback, bounded to avoid infinite loops.
        function skipBrokenTrack() {
            isPlaying.value = false
            stopProgressLoop()
            loadError.value = `"${track!.filename}" is unavailable and was skipped.`
            if (attemptsRemaining > 1 && currentIndex.value < playlist.value.length - 1) {
                playIndex(currentIndex.value + 1, attemptsRemaining - 1)
            }
        }

        const instance = new Howl({
            src: [`/api/stream/${trackId}`],
            html5: true,
            volume: effectiveVolumeFor(track, volume.value),
            format: [trackExtension],
            onload: () => { duration.value = instance.duration() },
            onloaderror: skipBrokenTrack,
            onplayerror: skipBrokenTrack,
            onplay: () => { isPlaying.value = true; startProgressLoop() },
            onpause: () => { isPlaying.value = false; stopProgressLoop() },
            onend: () => {
                if (!scrobbledForCurrentPlay && track) {
                    scrobbledForCurrentPlay = true
                    void scrobbleTrack(track)
                }
                isPlaying.value = false
                stopProgressLoop()
                if (currentIndex.value < playlist.value.length - 1) playIndex(currentIndex.value + 1)
            },
        })
        howl.value = instance
        instance.play()
    }

    function load(tracks: MediaFile[], startIndex = 0) {
        playlist.value = tracks
        playIndex(startIndex)
    }

    /**
     * Swap the queue without interrupting playback when the currently playing track
     * is still in `tracks` at `activeIndex`; otherwise start playing `activeIndex`.
     */
    function replacePlaylist(tracks: MediaFile[], activeIndex = 0) {
        const playingId = currentTrack()?.id
        const nextTrack = tracks[activeIndex]
        playlist.value = tracks
        if (playingId && nextTrack && nextTrack.id === playingId && howl.value) {
            currentIndex.value = activeIndex
        } else {
            playIndex(activeIndex)
        }
    }

    function toggle() {
        const active = howl.value
        if (!active) return
        if (active.playing()) active.pause()
        else active.play()
    }

    function next() {
        if (currentIndex.value < playlist.value.length - 1) playIndex(currentIndex.value + 1)
    }

    function previous() {
        if (currentIndex.value > 0) playIndex(currentIndex.value - 1)
    }

    function seek(seconds: number) {
        const active = howl.value
        if (!active) return
        active.seek(seconds)
        position.value = seconds
    }

    function setVolume(value: number) {
        volume.value = value
        howl.value?.volume(effectiveVolumeFor(currentTrack(), value))
    }

    onBeforeUnmount(teardownHowl)

    const player = {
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
    }
    provide(musicPlayerKey, player)
    return player
}

type MusicPlayer = ReturnType<typeof provideMusicPlayer>
const musicPlayerKey: InjectionKey<MusicPlayer> = Symbol('music-player')

export function useMusicPlayer() {
    const player = inject(musicPlayerKey)
    if (!player) throw new Error('Music player provider is missing')
    return player
}
