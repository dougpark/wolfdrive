<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    AlertTriangle,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Disc3,
    ExternalLink,
    EyeOff,
    Loader2,
    RefreshCw,
    RotateCcw,
    Search,
    ShoppingBag,
    SlidersHorizontal,
    Square,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import EditionPickerModal from '@/components/common/EditionPickerModal.vue'
import AlbumCdPhotosCard from '@/components/common/AlbumCdPhotosCard.vue'
import {
    useAlbumCompletion,
    type AlbumCompletionFilter,
    type AlbumCompletionSort,
} from '@/composables/useAlbumCompletion'
import type { AlbumCompletionDetail, AlbumCompletionListItem } from '@/services/albumCompleter'

const {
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
} = useAlbumCompletion()

const expandedAlbumId = ref<string | null>(null)
const openPurchaseKey = ref<string | null>(null)
const editionModalAlbum = ref<AlbumCompletionDetail | null>(null)
const artFailedIds = ref<Set<string>>(new Set())
let searchDebounce: ReturnType<typeof setTimeout> | null = null

const needsReviewTotal = computed(
    () => counts.value.needs_review + counts.value.unmatched + counts.value.error,
)

const filterTabs = computed<{ id: AlbumCompletionFilter; label: string; count: number }[]>(() => [
    { id: 'incomplete', label: 'Incomplete', count: counts.value.incomplete },
    { id: 'needs_review', label: 'Needs review', count: needsReviewTotal.value },
    { id: 'complete', label: 'Complete', count: counts.value.complete },
    { id: 'unchecked', label: 'Unchecked', count: counts.value.unchecked },
    { id: 'dismissed', label: 'Dismissed', count: counts.value.dismissed },
])

const scanProgressPercent = computed(() => {
    if (!job.value.totalAlbums) return 0
    return Math.min(100, Math.round((job.value.processedAlbums / job.value.totalAlbums) * 100))
})

function markArtFailed(albumId: string) {
    if (artFailedIds.value.has(albumId)) return
    const next = new Set(artFailedIds.value)
    next.add(albumId)
    artFailedIds.value = next
}

function progressPercent(album: AlbumCompletionListItem): number {
    if (!album.canonicalTrackCount || album.canonicalTrackCount <= 0) return 0
    return Math.min(100, Math.round((album.ownedTrackCount / album.canonicalTrackCount) * 100))
}

function formatDuration(sec: number | null): string {
    if (sec === null || !Number.isFinite(sec) || sec <= 0) return ''
    const mins = Math.floor(sec / 60)
    const rem = Math.round(sec % 60)
    return `${mins}:${String(rem).padStart(2, '0')}`
}

function formatTrackNo(disc: number, track: number, multiDisc: boolean): string {
    const padded = String(track).padStart(2, '0')
    return multiDisc ? `${disc}-${padded}` : padded
}

function isMultiDisc(detail: AlbumCompletionDetail): boolean {
    return detail.tracks.some((t) => t.discNumber > 1)
}

function statusLabel(status: AlbumCompletionListItem['status']): string {
    switch (status) {
        case 'incomplete':
            return 'Incomplete'
        case 'needs_review':
            return 'Needs review'
        case 'complete':
            return 'Complete'
        case 'unchecked':
            return 'Not checked'
        case 'unmatched':
            return 'No match found'
        case 'dismissed':
            return 'Dismissed'
        case 'error':
            return 'Lookup error'
    }
}

async function toggleExpand(albumId: string) {
    openPurchaseKey.value = null
    if (expandedAlbumId.value === albumId) {
        expandedAlbumId.value = null
        return
    }
    expandedAlbumId.value = albumId
    await fetchAlbumDetail(albumId, true)
}

async function handleCheckNow(albumId: string) {
    expandedAlbumId.value = albumId
    await checkSingleAlbum(albumId)
}

async function openEditionModal(albumId: string) {
    const detail = detailsByAlbumId.value[albumId] ?? (await fetchAlbumDetail(albumId, true))
    if (detail) {
        editionModalAlbum.value = detail
    }
}

function togglePurchaseMenu(key: string) {
    openPurchaseKey.value = openPurchaseKey.value === key ? null : key
}

function handleDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null
    if (!target?.closest('[data-purchase-menu]')) {
        openPurchaseKey.value = null
    }
}

function selectFilter(filter: AlbumCompletionFilter) {
    activeFilter.value = filter
    expandedAlbumId.value = null
    openPurchaseKey.value = null
    void fetchAlbums()
}

function handleSortChange(event: Event) {
    const value = (event.target as HTMLSelectElement).value as AlbumCompletionSort
    activeSort.value = value
    void fetchAlbums()
}

watch(searchQuery, () => {
    if (searchDebounce) clearTimeout(searchDebounce)
    searchDebounce = setTimeout(() => {
        void fetchAlbums()
    }, 250)
})

onMounted(async () => {
    document.addEventListener('click', handleDocumentClick)
    await fetchAlbums()
    // If nothing has been checked yet and Incomplete is empty, switch to Unchecked so the user immediately sees their albums
    if (
        activeFilter.value === 'incomplete'
        && counts.value.incomplete === 0
        && counts.value.unchecked > 0
        && counts.value.complete === 0
        && needsReviewTotal.value === 0
    ) {
        activeFilter.value = 'unchecked'
        await fetchAlbums()
    }
})

onBeforeUnmount(() => {
    document.removeEventListener('click', handleDocumentClick)
    if (searchDebounce) clearTimeout(searchDebounce)
})
</script>

<template>
    <div class="bg-gemini-bg text-gemini-text transition-colors duration-200">
        <main class="mx-auto w-full max-w-5xl space-y-6 p-6 sm:p-8">
            <!-- Header -->
            <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div class="flex items-start gap-3">
                    <span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gemini-surface">
                        <Disc3 class="h-5 w-5 text-gemini-blue" />
                    </span>
                    <div>
                        <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                            Complete my Albums
                        </h1>
                        <p class="mt-0.5 text-sm leading-relaxed text-gemini-subtext">
                            Compare your local albums against MusicBrainz tracklists and open DRM-free store searches for missing tracks.
                        </p>
                    </div>
                </div>

                <div class="flex shrink-0 flex-wrap items-center gap-2">
                    <template v-if="job.running">
                        <BaseButton variant="secondary" @click="cancelScan">
                            <Square class="h-4 w-4" />
                            Stop scan
                        </BaseButton>
                    </template>
                    <template v-else>
                        <BaseButton
                            variant="primary"
                            :disabled="counts.total === 0"
                            @click="startScan({ force: false })"
                        >
                            <Search class="h-4 w-4" />
                            {{ counts.unchecked > 0 ? `Scan ${counts.unchecked} unchecked` : 'Scan new albums' }}
                        </BaseButton>
                        <BaseButton
                            v-if="counts.total > 0 && counts.unchecked < counts.total"
                            variant="secondary"
                            title="Re-check non-manual albums against MusicBrainz"
                            @click="startScan({ force: true })"
                        >
                            <RefreshCw class="h-4 w-4" />
                            Re-scan all
                        </BaseButton>
                    </template>
                </div>
            </div>

            <!-- Live Background Scan Banner -->
            <section
                v-if="job.running || job.phase === 'error'"
                class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm"
            >
                <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div class="flex items-center gap-2 font-medium text-gemini-text">
                        <Loader2 v-if="job.running" class="h-4 w-4 animate-spin text-gemini-blue" />
                        <AlertTriangle v-else class="h-4 w-4 text-gemini-purple" />
                        <span v-if="job.running">
                            Checking albums against MusicBrainz (1 req/sec)…
                        </span>
                        <span v-else>
                            Scan finished with an error: {{ job.lastError }}
                        </span>
                    </div>
                    <span v-if="job.totalAlbums > 0" class="font-mono text-xs text-gemini-subtext">
                        {{ job.processedAlbums }} / {{ job.totalAlbums }} ({{ scanProgressPercent }}%)
                    </span>
                </div>

                <div v-if="job.running" class="mt-3 h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div
                        class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                        :style="{ width: `${scanProgressPercent}%` }"
                    />
                </div>

                <p v-if="job.currentAlbum" class="mt-2 truncate text-xs text-gemini-subtext">
                    Current: {{ job.currentAlbum }}
                </p>
            </section>

            <!-- Filter Tabs + Search & Sort Controls -->
            <section class="space-y-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                <div class="flex flex-wrap items-center gap-2">
                    <BaseButton
                        v-for="tab in filterTabs"
                        :key="tab.id"
                        :variant="activeFilter === tab.id ? 'primary' : 'secondary'"
                        @click="selectFilter(tab.id)"
                    >
                        <span>{{ tab.label }}</span>
                        <span
                            class="rounded-full px-2 py-0.5 font-mono text-xs"
                            :class="activeFilter === tab.id ? 'bg-white/20 text-white' : 'bg-gemini-surface text-gemini-subtext'"
                        >
                            {{ tab.count }}
                        </span>
                    </BaseButton>
                </div>

                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div class="relative flex-1">
                        <BaseInput
                            v-model="searchQuery"
                            placeholder="Filter albums or artists…"
                        />
                    </div>

                    <div class="flex shrink-0 items-center gap-2">
                        <SlidersHorizontal class="h-4 w-4 text-gemini-subtext" />
                        <label for="album-completion-sort" class="text-xs font-medium text-gemini-subtext">
                            Sort:
                        </label>
                        <select
                            id="album-completion-sort"
                            :value="activeSort"
                            class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                            @change="handleSortChange"
                        >
                            <option value="fewest_missing">Fewest missing</option>
                            <option value="most_missing">Most missing</option>
                            <option value="title">Album title (A–Z)</option>
                            <option value="artist">Artist (A–Z)</option>
                        </select>
                    </div>
                </div>
            </section>

            <!-- Error / Loading / Empty States -->
            <p
                v-if="loadError"
                role="alert"
                class="rounded-2xl border border-gemini-border bg-gemini-surface px-5 py-4 text-sm text-gemini-text"
            >
                {{ loadError }}
            </p>

            <div
                v-else-if="isLoading"
                class="flex items-center justify-center gap-2 py-16 text-sm text-gemini-subtext"
            >
                <Loader2 class="h-5 w-5 animate-spin text-gemini-blue" />
                Loading albums…
            </div>

            <div
                v-else-if="albums.length === 0"
                class="rounded-3xl border border-gemini-border bg-gemini-card p-10 text-center shadow-sm"
            >
                <Disc3 class="mx-auto h-10 w-10 text-gemini-subtext" />
                <h2 class="mt-3 text-base font-semibold text-gemini-text">
                    <template v-if="counts.total === 0">
                        No music albums indexed yet
                    </template>
                    <template v-else-if="searchQuery.trim()">
                        No albums match "{{ searchQuery.trim() }}"
                    </template>
                    <template v-else-if="activeFilter === 'incomplete' && counts.unchecked > 0">
                        No incomplete albums found yet
                    </template>
                    <template v-else>
                        No albums in {{ filterTabs.find((t) => t.id === activeFilter)?.label ?? 'this view' }}
                    </template>
                </h2>
                <p class="mt-1 text-sm text-gemini-subtext">
                    <template v-if="counts.total === 0">
                        Add a music folder and run a library scan first.
                    </template>
                    <template v-else-if="counts.unchecked > 0 && activeFilter !== 'unchecked'">
                        You still have {{ counts.unchecked }} unchecked {{ counts.unchecked === 1 ? 'album' : 'albums' }}. Run a scan to check them against MusicBrainz.
                    </template>
                    <template v-else>
                        Switch tabs above to browse other albums in your library.
                    </template>
                </p>
            </div>

            <!-- Album List -->
            <div v-else class="space-y-4">
                <article
                    v-for="album in albums"
                    :key="album.albumId"
                    class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm transition-all"
                    :class="expandedAlbumId === album.albumId ? 'border-gemini-blue' : 'hover:border-gemini-blue/60'"
                >
                    <!-- Card Summary Row -->
                    <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
                        <!-- Artwork -->
                        <div class="h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-gemini-border bg-gemini-surface">
                            <img
                                v-if="!artFailedIds.has(album.albumId)"
                                :src="album.artworkUrl"
                                :alt="album.album"
                                class="h-full w-full object-cover"
                                loading="lazy"
                                @error="markArtFailed(album.albumId)"
                            />
                            <div v-else class="flex h-full w-full items-center justify-center">
                                <Disc3 class="h-8 w-8 text-gemini-subtext" />
                            </div>
                        </div>

                        <!-- Metadata & Progress -->
                        <div class="min-w-0 flex-1 space-y-2">
                            <div class="flex flex-wrap items-center gap-2">
                                <h2 class="truncate text-base font-semibold tracking-tight text-gemini-text">
                                    {{ album.album }}
                                </h2>
                                <span class="text-gemini-subtext">·</span>
                                <span class="truncate text-sm text-gemini-subtext">
                                    {{ album.artist }}
                                </span>
                            </div>

                            <div class="flex flex-wrap items-center gap-2 text-xs text-gemini-subtext">
                                <span
                                    v-if="album.editionSummary"
                                    class="rounded-full bg-gemini-surface px-2.5 py-0.5 font-medium text-gemini-subtext"
                                >
                                    {{ album.editionSummary }}
                                </span>
                                <span
                                    v-else-if="album.year"
                                    class="rounded-full bg-gemini-surface px-2.5 py-0.5 font-medium text-gemini-subtext"
                                >
                                    {{ album.year }}
                                </span>

                                <span
                                    v-if="album.status === 'needs_review' || album.status === 'unmatched' || album.status === 'error'"
                                    class="inline-flex items-center gap-1 rounded-full bg-gemini-purple/10 px-2.5 py-0.5 font-medium text-gemini-purple"
                                >
                                    <AlertTriangle class="h-3 w-3" />
                                    {{ statusLabel(album.status) }}
                                </span>
                                <span
                                    v-else-if="album.status === 'complete'"
                                    class="inline-flex items-center gap-1 rounded-full bg-gemini-blue/10 px-2.5 py-0.5 font-medium text-gemini-blue"
                                >
                                    <CheckCircle2 class="h-3 w-3" />
                                    Complete
                                </span>
                            </div>

                            <!-- Progress Bar -->
                            <div v-if="album.canonicalTrackCount" class="space-y-1">
                                <div class="flex items-center justify-between text-xs">
                                    <span class="font-medium text-gemini-text">
                                        {{ album.ownedTrackCount }} of {{ album.canonicalTrackCount }} tracks owned
                                    </span>
                                    <span
                                        v-if="album.missingTrackCount && album.missingTrackCount > 0"
                                        class="font-medium text-gemini-blue"
                                    >
                                        {{ album.missingTrackCount }} missing
                                    </span>
                                    <span v-else class="text-gemini-subtext">
                                        All tracks owned
                                    </span>
                                </div>
                                <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                                    <div
                                        class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                                        :style="{ width: `${progressPercent(album)}%` }"
                                    />
                                </div>
                            </div>
                            <p v-else class="text-xs text-gemini-subtext">
                                {{ album.localTrackCount }} local {{ album.localTrackCount === 1 ? 'track' : 'tracks' }}
                                <span v-if="album.errorMessage"> · {{ album.errorMessage }}</span>
                            </p>
                        </div>

                        <!-- Actions -->
                        <div class="flex shrink-0 items-center gap-2">
                            <BaseButton
                                v-if="album.status === 'unchecked'"
                                variant="primary"
                                :disabled="checkingAlbumIds.has(album.albumId)"
                                @click="handleCheckNow(album.albumId)"
                            >
                                <Loader2 v-if="checkingAlbumIds.has(album.albumId)" class="h-4 w-4 animate-spin" />
                                <Search v-else class="h-4 w-4" />
                                Check album
                            </BaseButton>

                            <BaseButton
                                :variant="expandedAlbumId === album.albumId ? 'primary' : 'secondary'"
                                @click="toggleExpand(album.albumId)"
                            >
                                <span>{{ expandedAlbumId === album.albumId ? 'Hide details' : 'Review album' }}</span>
                                <ChevronUp v-if="expandedAlbumId === album.albumId" class="h-4 w-4" />
                                <ChevronDown v-else class="h-4 w-4" />
                            </BaseButton>
                        </div>
                    </div>

                    <!-- Expanded Album Details Panel -->
                    <div
                        v-if="expandedAlbumId === album.albumId"
                        class="mt-6 space-y-5 border-t border-gemini-border pt-6"
                    >
                        <div
                            v-if="loadingDetailIds.has(album.albumId) || checkingAlbumIds.has(album.albumId)"
                            class="flex items-center justify-center gap-2 py-8 text-sm text-gemini-subtext"
                        >
                            <Loader2 class="h-4 w-4 animate-spin text-gemini-blue" />
                            {{ checkingAlbumIds.has(album.albumId) ? 'Checking MusicBrainz…' : 'Loading tracklist…' }}
                        </div>

                        <template v-else-if="detailsByAlbumId[album.albumId]">
                            <!-- Needs review hint -->
                            <div
                                v-if="detailsByAlbumId[album.albumId]!.status === 'needs_review'"
                                class="flex flex-col gap-3 rounded-2xl border border-gemini-border bg-gemini-surface p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
                            >
                                <div class="flex items-start gap-2.5">
                                    <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-gemini-purple" />
                                    <p class="text-gemini-text">
                                        This MusicBrainz match looks uncertain or may be a different edition. Confirm the tracklist or choose another edition before buying tracks.
                                    </p>
                                </div>
                                <BaseButton variant="primary" class="shrink-0" @click="openEditionModal(album.albumId)">
                                    Change edition
                                </BaseButton>
                            </div>

                            <!-- Tracklist -->
                            <div v-if="detailsByAlbumId[album.albumId]!.tracks.length > 0" class="space-y-1.5">
                                <div class="flex items-center justify-between px-3 pb-1 text-xs font-medium uppercase tracking-wider text-gemini-subtext">
                                    <span>Tracklist</span>
                                    <span>Status & Store Search</span>
                                </div>

                                <div
                                    v-for="track in detailsByAlbumId[album.albumId]!.tracks"
                                    :key="track.trackKey"
                                    class="flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-sm transition-colors sm:flex-row sm:items-center sm:justify-between"
                                    :class="track.owned
                                        ? 'border-transparent bg-gemini-surface/50 text-gemini-subtext'
                                        : 'border-gemini-border bg-gemini-card text-gemini-text'"
                                >
                                    <div class="flex min-w-0 items-center gap-3">
                                        <span class="w-9 shrink-0 font-mono text-xs text-gemini-subtext">
                                            {{ formatTrackNo(track.discNumber, track.trackNumber, isMultiDisc(detailsByAlbumId[album.albumId]!)) }}
                                        </span>
                                        <div class="min-w-0">
                                            <p class="truncate" :class="track.owned ? 'font-normal' : 'font-medium text-gemini-text'">
                                                {{ track.title }}
                                            </p>
                                            <p
                                                v-if="track.localTitle && track.localTitle.toLowerCase() !== track.title.toLowerCase()"
                                                class="truncate text-xs text-gemini-subtext"
                                            >
                                                Matched local file: {{ track.localTitle }}
                                            </p>
                                        </div>
                                        <span
                                            v-if="track.durationSec"
                                            class="shrink-0 font-mono text-xs text-gemini-subtext"
                                        >
                                            {{ formatDuration(track.durationSec) }}
                                        </span>
                                    </div>

                                    <!-- Right column: Owned badge OR Missing actions -->
                                    <div class="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                                        <template v-if="track.owned">
                                            <span class="inline-flex items-center gap-1 rounded-full bg-gemini-surface px-2.5 py-1 text-xs font-medium text-gemini-subtext">
                                                <Check class="h-3.5 w-3.5 text-gemini-blue" />
                                                {{ track.ownedBy === 'manual' ? 'Owned (manual)' : 'Owned' }}
                                            </span>
                                            <BaseButton
                                                v-if="track.ownedBy === 'manual'"
                                                variant="secondary"
                                                class="!px-2.5 !py-1 !text-xs"
                                                @click="toggleTrackOwned(album.albumId, track.trackKey, false)"
                                            >
                                                Undo
                                            </BaseButton>
                                        </template>

                                        <template v-else>
                                            <BaseButton
                                                variant="secondary"
                                                class="!px-2.5 !py-1.5 !text-xs"
                                                title="Mark this track as already owned"
                                                @click="toggleTrackOwned(album.albumId, track.trackKey, true)"
                                            >
                                                <Check class="h-3.5 w-3.5" />
                                                Mark owned
                                            </BaseButton>

                                            <div class="relative" data-purchase-menu>
                                                <BaseButton
                                                    variant="primary"
                                                    class="!px-3 !py-1.5 !text-xs"
                                                    @click.stop="togglePurchaseMenu(`${album.albumId}:${track.trackKey}`)"
                                                >
                                                    <ShoppingBag class="h-3.5 w-3.5" />
                                                    Find purchase
                                                    <ChevronDown class="h-3.5 w-3.5" />
                                                </BaseButton>

                                                <div
                                                    v-if="openPurchaseKey === `${album.albumId}:${track.trackKey}`"
                                                    class="absolute right-0 z-30 mt-2 w-64 rounded-2xl border border-gemini-border bg-gemini-card p-2 shadow-md"
                                                >
                                                    <div class="px-3 py-1.5 text-[11px] font-medium text-gemini-subtext">
                                                        Search DRM-free stores
                                                    </div>
                                                    <a
                                                        v-for="link in track.purchaseLinks"
                                                        :key="link.storeId"
                                                        :href="link.url"
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        class="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs text-gemini-text transition-colors hover:bg-gemini-surface"
                                                        @click="openPurchaseKey = null"
                                                    >
                                                        <div>
                                                            <div class="font-medium">{{ link.label }}</div>
                                                            <div class="text-[11px] text-gemini-subtext">{{ link.formatHint }}</div>
                                                        </div>
                                                        <ExternalLink class="h-3.5 w-3.5 shrink-0 text-gemini-subtext" />
                                                    </a>
                                                </div>
                                            </div>
                                        </template>
                                    </div>
                                </div>
                            </div>

                            <!-- Unmatched / no canonical tracklist fallback -->
                            <div
                                v-else
                                class="rounded-2xl border border-gemini-border bg-gemini-surface p-5 text-sm text-gemini-subtext"
                            >
                                No MusicBrainz tracklist is linked to this album yet. Click
                                <strong class="text-gemini-text">Change edition</strong> to search MusicBrainz manually, or
                                <strong class="text-gemini-text">Re-check</strong> to try automatic matching.
                            </div>

                            <!-- Unmatched Local Tracks Callout -->
                            <div
                                v-if="detailsByAlbumId[album.albumId]!.unmatchedLocalTracks.length > 0"
                                class="rounded-2xl border border-gemini-border bg-gemini-surface p-4 text-xs text-gemini-subtext"
                            >
                                <p class="font-medium text-gemini-text">
                                    {{ detailsByAlbumId[album.albumId]!.unmatchedLocalTracks.length }} local
                                    {{ detailsByAlbumId[album.albumId]!.unmatchedLocalTracks.length === 1 ? 'track did' : 'tracks did' }}
                                    not match this edition (bonus tracks or different edition):
                                </p>
                                <ul class="mt-1.5 list-disc space-y-0.5 pl-5">
                                    <li
                                        v-for="lt in detailsByAlbumId[album.albumId]!.unmatchedLocalTracks"
                                        :key="lt.fileId"
                                    >
                                        {{ lt.title }}
                                    </li>
                                </ul>
                            </div>

                            <!-- Linked Physical CD Photos -->
                            <AlbumCdPhotosCard
                                :album-id="album.albumId"
                                :artist="album.artist"
                                :album="album.album"
                                compact
                            />

                            <!-- Album-level Store Links & Edition Controls -->
                            <div class="flex flex-col gap-4 border-t border-gemini-border pt-4">
                                <div class="flex flex-wrap items-center gap-2 text-xs">
                                    <span class="font-medium text-gemini-subtext">Search full album:</span>
                                    <a
                                        v-for="link in detailsByAlbumId[album.albumId]!.albumPurchaseLinks"
                                        :key="link.storeId"
                                        :href="link.url"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="inline-flex items-center gap-1 rounded-full border border-gemini-border bg-gemini-surface px-3 py-1 font-medium text-gemini-text transition-colors hover:border-gemini-blue hover:text-gemini-blue"
                                    >
                                        <span>{{ link.storeName }}</span>
                                        <span class="text-gemini-subtext">({{ link.formatHint }})</span>
                                        <ExternalLink class="h-3 w-3 text-gemini-subtext" />
                                    </a>
                                </div>

                                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                    <div class="space-y-0.5 text-xs text-gemini-subtext">
                                        <p v-if="detailsByAlbumId[album.albumId]!.editionTitle">
                                            Edition:
                                            <span class="font-medium text-gemini-text">
                                                {{ detailsByAlbumId[album.albumId]!.editionTitle }}
                                            </span>
                                            <span v-if="detailsByAlbumId[album.albumId]!.editionSummary">
                                                · {{ detailsByAlbumId[album.albumId]!.editionSummary }}
                                            </span>
                                        </p>
                                        <p>
                                            Tracklist provided by
                                            <a
                                                :href="detailsByAlbumId[album.albumId]!.musicBrainzUrl || 'https://musicbrainz.org'"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                class="text-gemini-blue hover:underline"
                                            >MusicBrainz</a>.
                                            Store links open search pages; individual track availability varies by release.
                                        </p>
                                    </div>

                                    <div class="flex shrink-0 flex-wrap items-center gap-2">
                                        <BaseButton variant="secondary" @click="openEditionModal(album.albumId)">
                                            Change edition
                                        </BaseButton>
                                        <BaseButton
                                            variant="secondary"
                                            :disabled="checkingAlbumIds.has(album.albumId)"
                                            @click="handleCheckNow(album.albumId)"
                                        >
                                            <RefreshCw class="h-3.5 w-3.5" />
                                            Re-check
                                        </BaseButton>
                                        <BaseButton
                                            v-if="!album.isDismissed"
                                            variant="secondary"
                                            @click="setDismissed(album.albumId, true)"
                                        >
                                            <EyeOff class="h-3.5 w-3.5" />
                                            Dismiss
                                        </BaseButton>
                                        <BaseButton
                                            v-else
                                            variant="secondary"
                                            @click="setDismissed(album.albumId, false)"
                                        >
                                            <RotateCcw class="h-3.5 w-3.5" />
                                            Restore
                                        </BaseButton>
                                    </div>
                                </div>
                            </div>
                        </template>
                    </div>
                </article>
            </div>
        </main>

        <!-- Edition Picker Modal -->
        <EditionPickerModal
            v-if="editionModalAlbum"
            :album-id="editionModalAlbum.albumId"
            :album-title="editionModalAlbum.album"
            :artist-name="editionModalAlbum.artist"
            :local-track-count="editionModalAlbum.localTrackCount"
            :current-release-id="editionModalAlbum.mbReleaseId"
            :initial-candidates="editionModalAlbum.candidateReleases"
            :search-editions="searchEditions"
            :select-edition="selectEdition"
            @close="editionModalAlbum = null"
        />
    </div>
</template>
