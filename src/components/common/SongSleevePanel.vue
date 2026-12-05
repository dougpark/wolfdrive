<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { BookOpenText, Disc3, LocateFixed, Music2, RefreshCw, ScrollText, X } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import { findActiveLrcIndex, parseLrc } from '@/services/lrc'
import type { MediaFile } from '@/types/media'

type SleeveTab = 'lyrics' | 'liner-notes'

interface TrackLyricsResponse {
    fileId: string
    status: 'found' | 'instrumental' | 'not_found' | 'error'
    source: 'sidecar' | 'embedded' | 'lrclib' | null
    plainLyrics: string | null
    syncedLyrics: string | null
    lrclibId: number | null
    errorMessage: string | null
    fetchedAt: string
    cached: boolean
}

const props = withDefaults(defineProps<{
    track: MediaFile | null
    position: number
    isPlaying: boolean
    initialTab?: SleeveTab
}>(), {
    initialTab: 'lyrics',
})

const emit = defineEmits<{
    close: []
    seek: [seconds: number]
}>()

const activeTab = ref<SleeveTab>(props.initialTab)
const lyricsData = ref<TrackLyricsResponse | null>(null)
const isLoading = ref(false)
const fetchError = ref('')
const autoScroll = ref(true)
const scrollContainer = ref<HTMLElement | null>(null)
const lineEls = ref<Map<number, HTMLElement>>(new Map())

let lyricsRequestId = 0

const trackTitle = computed(() => {
    const t = props.track
    if (!t) return 'No track selected'
    return t.audioTitle || t.filename.replace(/\.[^.]+$/, '')
})

const trackSubtitle = computed(() => {
    const t = props.track
    if (!t) return ''
    return [t.audioArtist, t.audioAlbum].filter(Boolean).join(' · ')
})

const syncedLines = computed(() => parseLrc(lyricsData.value?.syncedLyrics))
const hasSynced = computed(() => syncedLines.value.length > 0)
const activeLineIndex = computed(() =>
    hasSynced.value ? findActiveLrcIndex(syncedLines.value, props.position) : -1,
)

const sourceLabel = computed(() => {
    const data = lyricsData.value
    if (!data || data.status !== 'found') return ''
    const mode = hasSynced.value ? 'Synced' : 'Plain'
    if (data.source === 'lrclib') return `${mode} · LRCLIB`
    if (data.source === 'sidecar') return `${mode} · Local file`
    if (data.source === 'embedded') return `${mode} · Embedded tag`
    return mode
})

function setLineRef(index: number, el: unknown) {
    if (el instanceof HTMLElement) {
        lineEls.value.set(index, el)
    } else {
        lineEls.value.delete(index)
    }
}

function scrollActiveLineIntoView(smooth = true) {
    const container = scrollContainer.value
    const idx = activeLineIndex.value
    if (!container || idx < 0) return
    const target = lineEls.value.get(idx)
    if (!target) return

    const targetTop = target.offsetTop - container.offsetTop
    const desiredScrollTop = Math.max(0, targetTop - container.clientHeight * 0.35)
    container.scrollTo({
        top: desiredScrollTop,
        behavior: smooth ? 'smooth' : 'auto',
    })
}

function onUserScrollIntent() {
    if (hasSynced.value && autoScroll.value) {
        autoScroll.value = false
    }
}

function resumeAutoScroll() {
    autoScroll.value = true
    scrollActiveLineIntoView(true)
}

function handleLineClick(timeSec: number) {
    autoScroll.value = true
    emit('seek', timeSec)
}

async function fetchLyrics(fileId: string, forceRefresh = false) {
    const requestId = ++lyricsRequestId
    isLoading.value = true
    fetchError.value = ''
    if (!forceRefresh) {
        lyricsData.value = null
        lineEls.value.clear()
    }
    try {
        const suffix = forceRefresh ? '?refresh=1' : ''
        const res = await fetch(`/api/audio/${encodeURIComponent(fileId)}/lyrics${suffix}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const payload = await res.json() as TrackLyricsResponse
        if (requestId !== lyricsRequestId) return
        lyricsData.value = payload
        autoScroll.value = true
        await nextTick()
        if (scrollContainer.value) {
            scrollContainer.value.scrollTop = 0
        }
        if (hasSynced.value && activeLineIndex.value >= 0) {
            scrollActiveLineIntoView(false)
        }
    } catch (err) {
        if (requestId !== lyricsRequestId) return
        console.error('Failed to load lyrics:', err)
        fetchError.value = 'Unable to load lyrics right now.'
    } finally {
        if (requestId === lyricsRequestId) {
            isLoading.value = false
        }
    }
}

function refreshCurrent() {
    const id = props.track?.id
    if (!id || isLoading.value) return
    void fetchLyrics(id, true)
}

watch(
    () => props.track?.id,
    (id) => {
        if (id) {
            void fetchLyrics(id, false)
        } else {
            lyricsData.value = null
            fetchError.value = ''
        }
    },
    { immediate: true },
)

watch(activeLineIndex, (nextIdx, prevIdx) => {
    if (activeTab.value !== 'lyrics' || !autoScroll.value || nextIdx < 0 || nextIdx === prevIdx) return
    scrollActiveLineIntoView(true)
})

watch(activeTab, async (tab) => {
    if (tab === 'lyrics' && autoScroll.value && hasSynced.value && activeLineIndex.value >= 0) {
        await nextTick()
        scrollActiveLineIntoView(false)
    }
})
</script>

<template>
    <aside
        class="flex h-full min-h-96 flex-col overflow-hidden rounded-3xl border border-gemini-border bg-gemini-card shadow-sm"
        aria-label="Song lyrics and liner notes"
    >
        <!-- Header -->
        <header class="shrink-0 border-b border-gemini-border p-6">
            <div class="flex items-start justify-between gap-3">
                <div class="flex min-w-0 items-center gap-3">
                    <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue">
                        <BookOpenText class="h-5 w-5" />
                    </span>
                    <div class="min-w-0">
                        <h2 class="truncate text-base font-semibold tracking-tight text-gemini-text">
                            {{ trackTitle }}
                        </h2>
                        <p v-if="trackSubtitle" class="truncate text-xs text-gemini-subtext">
                            {{ trackSubtitle }}
                        </p>
                    </div>
                </div>

                <div class="flex shrink-0 items-center gap-1">
                    <BaseButton
                        v-if="activeTab === 'lyrics' && track"
                        :disabled="isLoading"
                        aria-label="Refresh lyrics"
                        title="Refresh lyrics"
                        class="px-2.5 py-2"
                        @click="refreshCurrent"
                    >
                        <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isLoading }" />
                    </BaseButton>
                    <BaseButton
                        aria-label="Close sleeve panel"
                        title="Close"
                        class="px-2.5 py-2"
                        @click="emit('close')"
                    >
                        <X class="h-4 w-4" />
                    </BaseButton>
                </div>
            </div>

            <!-- Segmented Tab Toggle -->
            <div class="mt-4 flex items-center justify-between gap-2">
                <div class="flex items-center gap-1 rounded-xl bg-gemini-surface p-1 text-xs font-medium">
                    <BaseButton
                        class="border-0 px-3 py-1.5 text-xs shadow-none"
                        :class="activeTab === 'lyrics'
                            ? 'bg-gemini-card text-gemini-blue shadow-xs'
                            : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                        @click="activeTab = 'lyrics'"
                    >
                        <ScrollText class="h-3.5 w-3.5" />
                        Lyrics
                    </BaseButton>
                    <BaseButton
                        class="border-0 px-3 py-1.5 text-xs shadow-none"
                        :class="activeTab === 'liner-notes'
                            ? 'bg-gemini-card text-gemini-blue shadow-xs'
                            : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                        @click="activeTab = 'liner-notes'"
                    >
                        <Disc3 class="h-3.5 w-3.5" />
                        Liner Notes
                    </BaseButton>
                </div>

                <BaseButton
                    v-if="activeTab === 'lyrics' && hasSynced && !autoScroll"
                    class="px-3 py-1.5 text-xs text-gemini-blue"
                    @click="resumeAutoScroll"
                >
                    <LocateFixed class="h-3.5 w-3.5" />
                    Sync
                </BaseButton>
            </div>
        </header>

        <!-- Lyrics Body -->
        <div
            v-if="activeTab === 'lyrics'"
            ref="scrollContainer"
            class="min-h-0 flex-1 overflow-y-auto p-6"
            @wheel.passive="onUserScrollIntent"
            @touchmove.passive="onUserScrollIntent"
        >
            <div v-if="!track" class="py-12 text-center text-sm text-gemini-subtext">
                Select a song to view its lyrics.
            </div>

            <div v-else-if="isLoading && !lyricsData" class="py-12 text-center text-sm text-gemini-subtext">
                Fetching lyrics...
            </div>

            <div v-else-if="fetchError || lyricsData?.status === 'error'" class="flex flex-col items-center gap-4 py-12 text-center">
                <p class="text-sm text-gemini-subtext">
                    {{ fetchError || lyricsData?.errorMessage || 'Unable to fetch lyrics.' }}
                </p>
                <BaseButton @click="refreshCurrent">
                    <RefreshCw class="h-4 w-4" />
                    Try again
                </BaseButton>
            </div>

            <div v-else-if="lyricsData?.status === 'instrumental'" class="flex flex-col items-center gap-3 py-12 text-center">
                <span class="flex h-12 w-12 items-center justify-center rounded-full bg-gemini-surface text-gemini-subtext">
                    <Music2 class="h-6 w-6" />
                </span>
                <p class="text-sm font-medium text-gemini-text">Instrumental track</p>
                <p class="max-w-xs text-xs text-gemini-subtext">
                    Marked as instrumental on LRCLIB.
                </p>
                <BaseButton class="mt-2" @click="refreshCurrent">
                    <RefreshCw class="h-4 w-4" />
                    Check again
                </BaseButton>
            </div>

            <div v-else-if="lyricsData?.status === 'not_found'" class="flex flex-col items-center gap-3 py-12 text-center">
                <span class="flex h-12 w-12 items-center justify-center rounded-full bg-gemini-surface text-gemini-subtext">
                    <ScrollText class="h-6 w-6" />
                </span>
                <p class="text-sm font-medium text-gemini-text">No lyrics found</p>
                <p class="max-w-xs text-xs text-gemini-subtext">
                    Checked local sidecars, embedded tags, and LRCLIB.
                </p>
                <BaseButton class="mt-2" @click="refreshCurrent">
                    <RefreshCw class="h-4 w-4" />
                    Search again
                </BaseButton>
            </div>

            <!-- Time-synced lyrics -->
            <div v-else-if="hasSynced" class="space-y-1.5 pb-16">
                <div
                    v-for="(line, idx) in syncedLines"
                    :key="`${idx}-${line.timeSec}`"
                    :ref="(el) => setLineRef(idx, el)"
                >
                    <button
                        type="button"
                        class="w-full cursor-pointer rounded-xl px-3 py-2 text-left text-sm leading-relaxed transition-colors hover:bg-gemini-surface"
                        :class="idx === activeLineIndex
                            ? 'bg-gemini-blue/10 font-semibold text-gemini-text'
                            : idx < activeLineIndex
                                ? 'text-gemini-subtext opacity-75'
                                : 'text-gemini-subtext'"
                        @click="handleLineClick(line.timeSec)"
                    >
                        {{ line.text || '♪' }}
                    </button>
                </div>
            </div>

            <!-- Plain lyrics -->
            <div v-else-if="lyricsData?.plainLyrics" class="whitespace-pre-line text-sm leading-relaxed text-gemini-text">
                {{ lyricsData.plainLyrics }}
            </div>
        </div>

        <!-- Liner Notes Body (Phase 7.2 placeholder) -->
        <div v-else class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <span class="flex h-12 w-12 items-center justify-center rounded-full bg-gemini-surface text-gemini-blue">
                <Disc3 class="h-6 w-6" />
            </span>
            <p class="text-sm font-semibold tracking-tight text-gemini-text">Liner Notes (Phase 7.2)</p>
            <p class="max-w-xs text-xs leading-relaxed text-gemini-subtext">
                MusicBrainz session musicians, songwriters, recording studios, and album editorial notes will appear here next.
            </p>
        </div>

        <!-- Footer -->
        <footer
            v-if="activeTab === 'lyrics' && sourceLabel"
            class="flex shrink-0 items-center justify-between border-t border-gemini-border px-6 py-3 text-xs text-gemini-subtext"
        >
            <span>{{ sourceLabel }}</span>
            <span v-if="hasSynced">Click any line to seek</span>
        </footer>
    </aside>
</template>
