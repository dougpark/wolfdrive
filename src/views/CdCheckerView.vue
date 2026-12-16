<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
    Camera,
    CheckCircle2,
    CircleAlert,
    Disc3,
    ExternalLink,
    History,
    ImagePlus,
    Link2,
    Link2Off,
    Loader2,
    Play,
    RefreshCw,
    Search,
    ShoppingBag,
    Sparkles,
    Trash2,
    Upload,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import { useCdChecker } from '@/composables/useCdChecker'
import type { CdPhotoViewType, CdScanPhoto, CdTrackMatchTier, CdVerdict } from '@/types/cdCheck'

interface QueuedPhoto {
    id: string
    file: File
    previewUrl: string
    viewType: CdPhotoViewType
}

const route = useRoute()
const router = useRouter()

const {
    models,
    defaultModel,
    ollamaReachable,
    scans,
    activeScan,
    albumOptions,
    isLoadingScans,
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
} = useCdChecker()

const selectedModel = ref('gemma4:12b')
const queuedPhotos = ref<QueuedPhoto[]>([])
const isDragging = ref(false)

const cameraInputRef = ref<HTMLInputElement | null>(null)
const galleryInputRef = ref<HTMLInputElement | null>(null)
const extraPhotoInputRef = ref<HTMLInputElement | null>(null)

// Optional pre-selected album when launched from an album page
const targetAlbumId = ref<string | null>(null)
const targetAlbumLabel = ref<string>('')

// Editable fields for rematching active scan
const editArtist = ref('')
const editAlbum = ref('')

// Album Link Modal
const showLinkModal = ref(false)
const albumSearchQuery = ref('')
let albumSearchTimer: ReturnType<typeof setTimeout> | null = null

// Lightbox for viewing a saved photo
const lightboxPhoto = ref<CdScanPhoto | null>(null)

const VIEW_TYPE_OPTIONS: Array<{ value: CdPhotoViewType; label: string }> = [
    { value: 'unknown', label: 'Auto' },
    { value: 'back', label: 'Back' },
    { value: 'front', label: 'Front' },
    { value: 'spine', label: 'Spine' },
    { value: 'disc', label: 'Disc' },
    { value: 'booklet', label: 'Booklet' },
]

watch(defaultModel, (val) => {
    if (val && !selectedModel.value) selectedModel.value = val
})

watch(activeScan, (scan) => {
    editArtist.value = scan?.artist || ''
    editAlbum.value = scan?.albumTitle || ''
})

watch(albumSearchQuery, (q) => {
    if (!showLinkModal.value) return
    if (albumSearchTimer) clearTimeout(albumSearchTimer)
    albumSearchTimer = setTimeout(() => {
        void searchLocalAlbums(q)
    }, 220)
})

const verdictMeta = computed(() => {
    const v: CdVerdict = activeScan.value?.verdict || 'unknown'
    switch (v) {
        case 'skip':
            return {
                label: 'Skip — Already Own',
                classes: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                icon: CheckCircle2,
            }
        case 'optional':
            return {
                label: 'Optional — Mostly Covered',
                classes: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                icon: CircleAlert,
            }
        case 'buy':
            return {
                label: 'Buy — Missing Tracks',
                classes: 'border-gemini-blue/40 bg-gemini-blue/10 text-gemini-blue',
                icon: ShoppingBag,
            }
        default:
            return {
                label: 'Needs Review',
                classes: 'border-gemini-border bg-gemini-surface text-gemini-subtext',
                icon: Disc3,
            }
    }
})

function verdictBadgeClasses(verdict: CdVerdict): string {
    switch (verdict) {
        case 'skip': return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
        case 'optional': return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
        case 'buy': return 'bg-gemini-blue/15 text-gemini-blue'
        default: return 'bg-gemini-surface text-gemini-subtext'
    }
}

function verdictShortLabel(verdict: CdVerdict): string {
    switch (verdict) {
        case 'skip': return 'Skip'
        case 'optional': return 'Optional'
        case 'buy': return 'Buy'
        default: return 'Review'
    }
}

function tierBadge(tier: CdTrackMatchTier): { label: string; classes: string } {
    switch (tier) {
        case 'owned_on_album':
            return { label: 'On Album', classes: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
        case 'owned_by_artist':
            return { label: 'Other Album', classes: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' }
        case 'owned_other_artist':
            return { label: 'Other Artist', classes: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
        default:
            return { label: 'Missing', classes: 'bg-rose-500/15 text-rose-700 dark:text-rose-300' }
    }
}

function formatDuration(sec: number | null): string {
    if (!sec || !Number.isFinite(sec)) return ''
    const m = Math.floor(sec / 60)
    const s = Math.floor(sec % 60)
    return `${m}:${s.toString().padStart(2, '0')}`
}

function formatDate(iso: string): string {
    try {
        return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
    } catch {
        return iso
    }
}

function addFilesToQueue(fileList: FileList | File[]) {
    const incoming = Array.from(fileList).filter((f) =>
        f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name),
    )
    for (const file of incoming) {
        if (queuedPhotos.value.length >= 6) break
        const lower = file.name.toLowerCase()
        let guess: CdPhotoViewType = 'unknown'
        if (lower.includes('back')) guess = 'back'
        else if (lower.includes('front')) guess = 'front'
        else if (lower.includes('spine')) guess = 'spine'
        else if (lower.includes('disc')) guess = 'disc'
        queuedPhotos.value.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            previewUrl: URL.createObjectURL(file),
            viewType: guess,
        })
    }
}

function onFileInputChange(event: Event) {
    const input = event.target as HTMLInputElement
    if (input.files && input.files.length > 0) {
        addFilesToQueue(input.files)
    }
    input.value = ''
}

function onDropFiles(event: DragEvent) {
    isDragging.value = false
    if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
        addFilesToQueue(event.dataTransfer.files)
    }
}

function removeQueuedPhoto(id: string) {
    const idx = queuedPhotos.value.findIndex((p) => p.id === id)
    if (idx < 0) return
    URL.revokeObjectURL(queuedPhotos.value[idx]!.previewUrl)
    queuedPhotos.value.splice(idx, 1)
}

function clearQueue() {
    for (const p of queuedPhotos.value) URL.revokeObjectURL(p.previewUrl)
    queuedPhotos.value = []
}

async function runAnalysis() {
    if (queuedPhotos.value.length === 0 || isAnalyzing.value) return
    const result = await analyzePhotos({
        files: queuedPhotos.value.map((p) => ({ file: p.file, viewType: p.viewType })),
        model: selectedModel.value || defaultModel.value,
        albumId: targetAlbumId.value,
    })
    if (result) {
        clearQueue()
    }
}

async function handleRematch(useMusicBrainz = false) {
    if (!activeScan.value) return
    await rematchScan(activeScan.value.id, {
        artist: editArtist.value,
        albumTitle: editAlbum.value,
        useMusicBrainz,
    })
}

async function openAlbumLinkModal() {
    showLinkModal.value = true
    albumSearchQuery.value = activeScan.value?.albumTitle || activeScan.value?.artist || ''
    await searchLocalAlbums(albumSearchQuery.value)
}

async function selectAlbumToLink(albumId: string | null) {
    if (!activeScan.value) return
    await linkScanToAlbum(activeScan.value.id, albumId)
    showLinkModal.value = false
}

async function onExtraPhotoChange(event: Event) {
    const input = event.target as HTMLInputElement
    if (input.files && input.files.length > 0 && activeScan.value) {
        await addExtraPhotos(activeScan.value.id, Array.from(input.files), 'unknown')
    }
    input.value = ''
}

function playMatchedTrack(fileId: string | null) {
    if (!fileId) return
    router.push(`/music/play/${encodeURIComponent(fileId)}`)
}

function startNewScan() {
    activeScan.value = null
    errorMessage.value = ''
}

onMounted(async () => {
    const qAlbumId = typeof route.query.albumId === 'string' ? route.query.albumId.trim() : ''
    const qArtist = typeof route.query.artist === 'string' ? route.query.artist.trim() : ''
    const qAlbum = typeof route.query.album === 'string' ? route.query.album.trim() : ''
    if (qAlbumId) {
        targetAlbumId.value = qAlbumId
        targetAlbumLabel.value = [qArtist, qAlbum].filter(Boolean).join(' — ') || qAlbumId
    }

    await Promise.all([fetchModels(), fetchScans()])
    if (models.value.length > 0 && !models.value.some((m) => m.name === selectedModel.value)) {
        selectedModel.value = models.value[0]!.name
    }
})

onBeforeUnmount(() => {
    clearQueue()
    if (albumSearchTimer) clearTimeout(albumSearchTimer)
})
</script>

<template>
    <main class="min-h-screen bg-gemini-bg px-4 py-5 text-gemini-text sm:px-6 md:p-8">
        <div class="mx-auto flex max-w-5xl flex-col gap-6">
            <!-- Header -->
            <header class="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <div class="flex items-center gap-2.5">
                        <div class="flex h-10 w-10 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                            <Camera class="h-5 w-5" />
                        </div>
                        <div>
                            <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                                CD Photo Checker
                            </h1>
                            <p class="text-sm text-gemini-subtext">
                                Snap a CD cover to check which tracks you already own and link photos to your albums.
                            </p>
                        </div>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <label class="flex items-center gap-2 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-xs text-gemini-subtext">
                        <Sparkles class="h-3.5 w-3.5 text-gemini-blue" />
                        <select
                            v-model="selectedModel"
                            aria-label="Vision model"
                            class="bg-transparent font-medium text-gemini-text focus:outline-none"
                        >
                            <option v-if="models.length === 0" :value="defaultModel">{{ defaultModel }}</option>
                            <option v-for="m in models" :key="m.name" :value="m.name">
                                {{ m.name }}{{ m.parameterSize ? ` (${m.parameterSize})` : '' }}
                            </option>
                        </select>
                    </label>

                    <BaseButton v-if="activeScan" variant="secondary" @click="startNewScan">
                        <Camera class="h-4 w-4" />
                        New Scan
                    </BaseButton>
                </div>
            </header>

            <!-- Ollama Offline Warning -->
            <div
                v-if="!ollamaReachable"
                class="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300"
            >
                Local Ollama server was not reachable. You can still browse saved scans and linked photos, but new photo analysis requires Ollama running on port 11434.
            </div>

            <!-- Target Album Banner (when opened from an album page) -->
            <div
                v-if="targetAlbumId"
                class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-3 text-sm"
            >
                <div class="flex items-center gap-2 text-gemini-text">
                    <Link2 class="h-4 w-4 shrink-0 text-gemini-blue" />
                    <span>
                        Photos from your next scan will auto-link to:
                        <strong class="font-semibold">{{ targetAlbumLabel }}</strong>
                    </span>
                </div>
                <BaseButton variant="secondary" @click="targetAlbumId = null; targetAlbumLabel = ''">
                    <X class="h-3.5 w-3.5" />
                    Clear
                </BaseButton>
            </div>

            <!-- Error Banner -->
            <div
                v-if="errorMessage"
                role="alert"
                class="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
            >
                <span>{{ errorMessage }}</span>
                <BaseButton variant="secondary" @click="errorMessage = ''">
                    <X class="h-4 w-4" />
                </BaseButton>
            </div>

            <!-- Capture / Upload Card -->
            <section
                class="rounded-3xl border bg-gemini-card p-5 shadow-sm transition-colors md:p-6"
                :class="isDragging ? 'border-gemini-blue bg-gemini-blue/5' : 'border-gemini-border'"
                @dragover.prevent="isDragging = true"
                @dragleave.prevent="isDragging = false"
                @drop.prevent="onDropFiles"
            >
                <!-- Hidden file inputs -->
                <input
                    ref="cameraInputRef"
                    type="file"
                    accept="image/*,.heic,.heif"
                    capture="environment"
                    class="hidden"
                    @change="onFileInputChange"
                />
                <input
                    ref="galleryInputRef"
                    type="file"
                    accept="image/*,.heic,.heif"
                    multiple
                    class="hidden"
                    @change="onFileInputChange"
                />

                <div class="flex flex-col gap-4">
                    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <h2 class="text-base font-semibold tracking-tight text-gemini-text">
                                Capture or Upload CD Photos
                            </h2>
                            <p class="mt-0.5 text-xs text-gemini-subtext">
                                Tip: Start with the <strong>Back cover</strong> (tracklist + barcode). Add the <strong>Front</strong> or <strong>Spine</strong> if artist/title isn't printed on the back.
                            </p>
                        </div>

                        <div class="flex flex-wrap items-center gap-2">
                            <BaseButton variant="primary" :disabled="isAnalyzing" @click="cameraInputRef?.click()">
                                <Camera class="h-4 w-4" />
                                Take Photo
                            </BaseButton>
                            <BaseButton variant="secondary" :disabled="isAnalyzing" @click="galleryInputRef?.click()">
                                <Upload class="h-4 w-4" />
                                Choose Photos
                            </BaseButton>
                        </div>
                    </div>

                    <!-- Queued Photo Previews -->
                    <div v-if="queuedPhotos.length > 0" class="flex flex-col gap-4 pt-2">
                        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                            <div
                                v-for="item in queuedPhotos"
                                :key="item.id"
                                class="relative overflow-hidden rounded-2xl border border-gemini-border bg-gemini-surface p-2"
                            >
                                <div class="aspect-square w-full overflow-hidden rounded-xl bg-gemini-bg">
                                    <img :src="item.previewUrl" :alt="item.file.name" class="h-full w-full object-cover" />
                                </div>
                                <div class="mt-2 flex items-center justify-between gap-1">
                                    <select
                                        v-model="item.viewType"
                                        aria-label="Photo view"
                                        class="w-full rounded-lg border border-gemini-border bg-gemini-card px-2 py-1 text-xs text-gemini-text focus:border-gemini-blue focus:outline-none"
                                    >
                                        <option v-for="opt in VIEW_TYPE_OPTIONS" :key="opt.value" :value="opt.value">
                                            {{ opt.label }}
                                        </option>
                                    </select>
                                    <BaseButton
                                        variant="secondary"
                                        aria-label="Remove photo"
                                        class="px-2 py-1"
                                        @click="removeQueuedPhoto(item.id)"
                                    >
                                        <X class="h-3.5 w-3.5" />
                                    </BaseButton>
                                </div>
                            </div>
                        </div>

                        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-gemini-border pt-3">
                            <span class="text-xs text-gemini-subtext">
                                {{ queuedPhotos.length }} {{ queuedPhotos.length === 1 ? 'photo' : 'photos' }} ready to analyze
                            </span>
                            <div class="flex items-center gap-2">
                                <BaseButton variant="secondary" :disabled="isAnalyzing" @click="clearQueue">
                                    Clear
                                </BaseButton>
                                <BaseButton variant="primary" :disabled="isAnalyzing" @click="runAnalysis">
                                    <Loader2 v-if="isAnalyzing" class="h-4 w-4 animate-spin" />
                                    <Sparkles v-else class="h-4 w-4" />
                                    <span>{{ isAnalyzing ? 'Analyzing with Ollama…' : 'Analyze CD & Check Library' }}</span>
                                </BaseButton>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Active Scan Result -->
            <section
                v-if="activeScan"
                class="flex flex-col gap-5 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm md:p-6"
            >
                <!-- Verdict Banner -->
                <div
                    class="flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-4 py-3.5"
                    :class="verdictMeta.classes"
                >
                    <div class="flex items-center gap-3">
                        <component :is="verdictMeta.icon" class="h-6 w-6 shrink-0" />
                        <div>
                            <p class="text-base font-semibold tracking-tight">{{ verdictMeta.label }}</p>
                            <p v-if="activeScan.verdictReason" class="text-xs opacity-90">
                                {{ activeScan.verdictReason }}
                            </p>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2 text-xs font-medium">
                        <span class="rounded-full bg-gemini-card/80 px-2.5 py-1 text-gemini-text">
                            {{ activeScan.ownedOnAlbumCount }}/{{ activeScan.totalTracks }} on album
                        </span>
                        <span v-if="activeScan.ownedByArtistCount > 0" class="rounded-full bg-gemini-card/80 px-2.5 py-1 text-gemini-text">
                            +{{ activeScan.ownedByArtistCount }} other album
                        </span>
                        <span v-if="activeScan.ownedOtherArtistCount > 0" class="rounded-full bg-gemini-card/80 px-2.5 py-1 text-gemini-text">
                            {{ activeScan.ownedOtherArtistCount }} other artist
                        </span>
                        <span class="rounded-full bg-gemini-card/80 px-2.5 py-1 text-gemini-text">
                            {{ activeScan.missingCount }} missing
                        </span>
                    </div>
                </div>

                <!-- Saved Photos Strip -->
                <div>
                    <div class="mb-2.5 flex items-center justify-between gap-2">
                        <h3 class="text-sm font-semibold text-gemini-text">
                            Saved CD Photos ({{ activeScan.photos.length }})
                        </h3>
                        <div>
                            <input
                                ref="extraPhotoInputRef"
                                type="file"
                                accept="image/*,.heic,.heif"
                                multiple
                                class="hidden"
                                @change="onExtraPhotoChange"
                            />
                            <BaseButton
                                variant="secondary"
                                :disabled="isUploadingExtraPhoto"
                                @click="extraPhotoInputRef?.click()"
                            >
                                <Loader2 v-if="isUploadingExtraPhoto" class="h-4 w-4 animate-spin" />
                                <ImagePlus v-else class="h-4 w-4" />
                                Add Photo
                            </BaseButton>
                        </div>
                    </div>

                    <div v-if="activeScan.photos.length > 0" class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                        <div
                            v-for="photo in activeScan.photos"
                            :key="photo.id"
                            class="overflow-hidden rounded-2xl border border-gemini-border bg-gemini-surface p-2"
                        >
                            <button
                                type="button"
                                class="block aspect-square w-full overflow-hidden rounded-xl bg-gemini-bg cursor-pointer"
                                @click="lightboxPhoto = photo"
                            >
                                <img
                                    :src="photo.imageUrl"
                                    :alt="photo.viewType"
                                    class="h-full w-full object-cover transition-transform duration-200 hover:scale-105"
                                />
                            </button>
                            <div class="mt-2 flex items-center gap-1">
                                <select
                                    :value="photo.viewType"
                                    aria-label="Photo view type"
                                    class="w-full rounded-lg border border-gemini-border bg-gemini-card px-2 py-1 text-xs text-gemini-text focus:border-gemini-blue focus:outline-none"
                                    @change="updatePhotoViewType(photo.id, ($event.target as HTMLSelectElement).value as CdPhotoViewType)"
                                >
                                    <option v-for="opt in VIEW_TYPE_OPTIONS" :key="opt.value" :value="opt.value">
                                        {{ opt.label }}
                                    </option>
                                </select>
                                <BaseButton
                                    variant="secondary"
                                    aria-label="Delete photo"
                                    class="px-2 py-1"
                                    @click="deletePhoto(photo.id)"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Editable Metadata & Album Link -->
                <div class="grid grid-cols-1 gap-4 rounded-2xl border border-gemini-border bg-gemini-surface/60 p-4 md:grid-cols-2">
                    <div class="flex flex-col gap-3">
                        <p class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                            Identified CD Details
                        </p>
                        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <BaseInput v-model="editArtist" placeholder="Artist" />
                            <BaseInput v-model="editAlbum" placeholder="Album title" />
                        </div>
                        <div class="flex flex-wrap gap-2 text-xs text-gemini-subtext">
                            <span v-if="activeScan.year">Year: {{ activeScan.year }}</span>
                            <span v-if="activeScan.label">· {{ activeScan.label }}</span>
                            <span v-if="activeScan.catalogNumber">· Cat# {{ activeScan.catalogNumber }}</span>
                            <span v-if="activeScan.barcode">· Barcode {{ activeScan.barcode }}</span>
                        </div>
                        <div class="flex flex-wrap items-center gap-2">
                            <BaseButton variant="secondary" :disabled="isRematching" @click="handleRematch(false)">
                                <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isRematching }" />
                                Re-match Library
                            </BaseButton>
                            <BaseButton variant="secondary" :disabled="isRematching" @click="handleRematch(true)">
                                <Search class="h-4 w-4" />
                                Fetch MusicBrainz Tracks
                            </BaseButton>
                        </div>
                    </div>

                    <div class="flex flex-col justify-between gap-3 border-t border-gemini-border pt-3 md:border-l md:border-t-0 md:pl-4 md:pt-0">
                        <div>
                            <p class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                Linked Digital Album
                            </p>
                            <div v-if="activeScan.linkedAlbumId" class="mt-2">
                                <p class="text-sm font-semibold text-gemini-text">
                                    {{ activeScan.linkedAlbumName || 'Linked Album' }}
                                </p>
                                <p class="text-xs text-gemini-subtext">
                                    {{ activeScan.linkedAlbumArtist || '—' }} · Photos appear on this album's page
                                </p>
                            </div>
                            <p v-else class="mt-2 text-xs text-gemini-subtext">
                                Not linked to an album in your library yet. Link it so these CD photos show up on the album page.
                            </p>
                        </div>

                        <div class="flex flex-wrap items-center gap-2">
                            <BaseButton variant="primary" :disabled="isRematching" @click="openAlbumLinkModal">
                                <Link2 class="h-4 w-4" />
                                {{ activeScan.linkedAlbumId ? 'Change Linked Album' : 'Link to Album' }}
                            </BaseButton>
                            <BaseButton
                                v-if="activeScan.linkedAlbumId"
                                variant="secondary"
                                :disabled="isRematching"
                                @click="selectAlbumToLink(null)"
                            >
                                <Link2Off class="h-4 w-4" />
                                Unlink
                            </BaseButton>
                        </div>
                    </div>
                </div>

                <!-- Track-by-Track Ownership Table -->
                <div>
                    <div class="mb-3 flex items-center justify-between gap-2">
                        <h3 class="text-sm font-semibold text-gemini-text">
                            Tracklist Comparison ({{ activeScan.tracks.length }})
                        </h3>
                        <span class="text-xs text-gemini-subtext">
                            Source: {{ activeScan.tracklistSource }}
                        </span>
                    </div>

                    <div v-if="activeScan.tracks.length === 0" class="rounded-2xl border border-gemini-border bg-gemini-surface p-4 text-sm text-gemini-subtext">
                        No tracks were extracted from the photo. Enter Artist &amp; Album above and click <strong>Fetch MusicBrainz Tracks</strong>, or upload a clearer photo of the back cover.
                    </div>

                    <div v-else class="divide-y divide-gemini-border overflow-hidden rounded-2xl border border-gemini-border">
                        <div
                            v-for="(track, idx) in activeScan.tracks"
                            :key="`${track.discNumber}-${track.trackNumber}-${idx}`"
                            class="flex flex-wrap items-center justify-between gap-2 bg-gemini-card px-3.5 py-2.5 text-sm hover:bg-gemini-surface/50"
                        >
                            <div class="flex min-w-0 flex-1 items-center gap-3">
                                <span class="w-6 shrink-0 text-right font-mono text-xs text-gemini-subtext">
                                    {{ track.trackNumber }}
                                </span>
                                <div class="min-w-0 flex-1">
                                    <p class="truncate font-medium text-gemini-text">{{ track.title }}</p>
                                    <p
                                        v-if="track.tier === 'owned_by_artist' && track.matchedAlbum"
                                        class="truncate text-xs text-gemini-subtext"
                                    >
                                        Owned on: {{ track.matchedAlbum }}
                                    </p>
                                    <p
                                        v-else-if="track.tier === 'owned_other_artist' && track.matchedArtist"
                                        class="truncate text-xs text-gemini-subtext"
                                    >
                                        By {{ track.matchedArtist }}{{ track.otherArtistCount > 1 ? ` (+${track.otherArtistCount - 1} more)` : '' }}
                                    </p>
                                </div>
                            </div>

                            <div class="flex shrink-0 items-center gap-2">
                                <span v-if="track.durationSec" class="font-mono text-xs text-gemini-subtext">
                                    {{ formatDuration(track.durationSec) }}
                                </span>
                                <span
                                    class="rounded-full px-2.5 py-0.5 text-xs font-medium"
                                    :class="tierBadge(track.tier).classes"
                                >
                                    {{ tierBadge(track.tier).label }}
                                </span>
                                <BaseButton
                                    v-if="track.matchedFileId"
                                    variant="secondary"
                                    aria-label="Play matched track"
                                    class="px-2 py-1"
                                    @click="playMatchedTrack(track.matchedFileId)"
                                >
                                    <Play class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Scan History -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm md:p-6">
                <div class="mb-4 flex items-center justify-between gap-3">
                    <div class="flex items-center gap-2">
                        <History class="h-4 w-4 text-gemini-blue" />
                        <h2 class="text-base font-semibold tracking-tight text-gemini-text">
                            Scan History ({{ scans.length }})
                        </h2>
                    </div>
                    <BaseButton variant="secondary" :disabled="isLoadingScans" @click="fetchScans">
                        <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isLoadingScans }" />
                        Refresh
                    </BaseButton>
                </div>

                <div v-if="isLoadingScans && scans.length === 0" class="py-6 text-center text-sm text-gemini-subtext">
                    Loading scan history…
                </div>

                <div v-else-if="scans.length === 0" class="py-8 text-center text-sm text-gemini-subtext">
                    No CD scans saved yet. Snap a CD cover above to start building your history!
                </div>

                <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div
                        v-for="scan in scans"
                        :key="scan.id"
                        class="flex items-center gap-3 rounded-2xl border p-3 transition-all cursor-pointer"
                        :class="activeScan?.id === scan.id
                            ? 'border-gemini-blue bg-gemini-blue/5'
                            : 'border-gemini-border bg-gemini-card hover:border-gemini-blue/60 hover:shadow-sm'"
                        @click="fetchScanDetail(scan.id)"
                    >
                        <div class="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gemini-surface">
                            <img
                                v-if="scan.primaryPhotoUrl"
                                :src="scan.primaryPhotoUrl"
                                :alt="scan.albumTitle || 'CD photo'"
                                loading="lazy"
                                class="h-full w-full object-cover"
                            />
                            <Disc3 v-else class="h-7 w-7 text-gemini-subtext" />
                        </div>

                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2">
                                <p class="truncate text-sm font-semibold text-gemini-text">
                                    {{ scan.albumTitle || 'Untitled CD' }}
                                </p>
                                <span
                                    class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
                                    :class="verdictBadgeClasses(scan.verdict)"
                                >
                                    {{ verdictShortLabel(scan.verdict) }}
                                </span>
                            </div>
                            <p class="truncate text-xs text-gemini-subtext">
                                {{ scan.artist || 'Unknown Artist' }}
                                <span v-if="scan.year">· {{ scan.year }}</span>
                            </p>
                            <div class="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-gemini-subtext">
                                <span>{{ scan.ownedOnAlbumCount + scan.ownedByArtistCount }}/{{ scan.totalTracks }} owned</span>
                                <span>· {{ scan.photoCount }} {{ scan.photoCount === 1 ? 'photo' : 'photos' }}</span>
                                <span v-if="scan.linkedAlbumId" class="inline-flex items-center gap-0.5 text-gemini-blue">
                                    <Link2 class="h-3 w-3" /> Linked
                                </span>
                                <span>· {{ formatDate(scan.createdAt) }}</span>
                            </div>
                        </div>

                        <BaseButton
                            variant="secondary"
                            aria-label="Delete scan"
                            class="shrink-0 px-2.5 py-2"
                            @click.stop="deleteScan(scan.id)"
                        >
                            <Trash2 class="h-4 w-4" />
                        </BaseButton>
                    </div>
                </div>
            </section>
        </div>

        <!-- Album Link Picker Modal -->
        <ModalShell v-if="showLinkModal" title="Link CD Photos to Digital Album" @close="showLinkModal = false">
            <template #body>
                <div class="flex flex-col gap-4">
                    <BaseInput
                        v-model="albumSearchQuery"
                        placeholder="Search your music library by album or artist…"
                    />

                    <div v-if="isLoadingAlbums" class="py-6 text-center text-sm text-gemini-subtext">
                        Searching albums…
                    </div>

                    <div v-else-if="albumOptions.length === 0" class="py-6 text-center text-sm text-gemini-subtext">
                        No matching albums found in your library.
                    </div>

                    <div v-else class="max-h-96 divide-y divide-gemini-border overflow-y-auto rounded-2xl border border-gemini-border">
                        <button
                            v-for="alb in albumOptions"
                            :key="alb.albumId"
                            type="button"
                            class="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-gemini-surface cursor-pointer"
                            @click="selectAlbumToLink(alb.albumId)"
                        >
                            <div class="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gemini-surface">
                                <img :src="alb.artworkUrl" :alt="alb.album" class="h-full w-full object-cover" />
                            </div>
                            <div class="min-w-0 flex-1">
                                <p class="truncate text-sm font-medium text-gemini-text">{{ alb.album }}</p>
                                <p class="truncate text-xs text-gemini-subtext">
                                    {{ alb.artist }} · {{ alb.trackCount }} tracks
                                    <span v-if="alb.year">· {{ alb.year }}</span>
                                </p>
                            </div>
                            <ExternalLink class="h-4 w-4 shrink-0 text-gemini-subtext" />
                        </button>
                    </div>
                </div>
            </template>
        </ModalShell>

        <!-- Saved Photo Lightbox -->
        <ModalShell
            v-if="lightboxPhoto"
            :title="`${lightboxPhoto.viewType.toUpperCase()} — ${activeScan?.albumTitle || 'CD Photo'}`"
            @close="lightboxPhoto = null"
        >
            <template #body>
                <div class="flex max-h-[75vh] items-center justify-center overflow-hidden rounded-2xl bg-gemini-surface">
                    <img
                        :src="lightboxPhoto.imageUrl"
                        :alt="lightboxPhoto.viewType"
                        class="max-h-[75vh] w-auto object-contain"
                    />
                </div>
            </template>
        </ModalShell>
    </main>
</template>
