<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Disc3, Music, Play, Sparkles } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import type { MediaFile } from '@/types/media'

interface SongProfileResponse {
    artwork?: {
        source: string
        blobHash: string
        aiMeta: {
            prompt: string
            style: string | null
            llmModel: string | null
            imageModel: string | null
            seed: number | null
        } | null
    } | null
    track: {
        id: string
        title: string
        artist: string
        albumArtist: string | null
        album: string
        trackNumber: number | null
        discNumber: number | null
        year: number | null
        durationSec: number | null
        playCount: number
        lastPlayedAt: string | null
        filename: string
        relativePath: string
        mimeType: string | null
        sizeBytes: number
    }
    profile: {
        genres: string[]
        moodSummary: string | null
        mbArtistId: string | null
        mbReleaseId: string | null
        hasEmbeddedArt: boolean | null
        hasFolderArt: boolean | null
        replayGainTrackDb: number | null
        replayGainAlbumDb: number | null
        replayGainTrackPeak: number | null
        replayGainAlbumPeak: number | null
        embeddingDim: number | null
        embeddingPreview: number[]
        llmModel: string | null
        embeddingModel: string | null
        bpm: number | null
        energy: number | null
        brightness: number | null
        danceability: number | null
        vocalScore: number | null
        isInstrumental: boolean | null
        vocalModel: string | null
        vocalAnalyzedAt: string | null
        updatedAt: string | null
    } | null
    nearestNeighbors: {
        id: string
        title: string
        artist: string
        album: string
        similarity: number
    }[]
    relatedArtists?: {
        mbid: string
        name: string
        relationType: string
        weight: number
    }[]
}

const props = defineProps<{
    file: MediaFile
}>()

const emit = defineEmits<{
    close: []
}>()

const router = useRouter()
const activeFileId = ref(props.file.id)
const data = ref<SongProfileResponse | null>(null)
const isLoading = ref(true)
const errorMessage = ref('')
const artFailed = ref(false)

const modalTitle = computed(() => data.value?.track.title || props.file.audioTitle || props.file.filename)

function formatDuration(seconds: number | null | undefined) {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '—'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
}

function formatBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
    return `${(bytes / Math.pow(1024, exp)).toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`
}

function formatDb(value: number | null | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
    const sign = value > 0 ? '+' : ''
    return `${sign}${value.toFixed(2)} dB`
}

function formatTimestamp(iso: string | null | undefined) {
    if (!iso) return '—'
    const ms = Date.parse(iso)
    if (Number.isNaN(ms)) return iso
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms))
}

function formatArtStatus(embedded: boolean | null | undefined, folder: boolean | null | undefined) {
    if (embedded && folder) return 'Embedded + Folder'
    if (embedded) return 'Embedded'
    if (folder) return 'Folder image'
    if (embedded === false && folder === false) return 'Missing'
    return 'Not scanned'
}

async function fetchProfile(fileId: string) {
    isLoading.value = true
    errorMessage.value = ''
    artFailed.value = false
    try {
        const res = await fetch(`/api/audio/${encodeURIComponent(fileId)}/profile`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        data.value = await res.json() as SongProfileResponse
    } catch (err) {
        console.error('Failed to load song profile:', err)
        errorMessage.value = 'Unable to load song AI profile.'
        data.value = null
    } finally {
        isLoading.value = false
    }
}

function inspectNeighbor(id: string) {
    activeFileId.value = id
}

function playSong(id: string) {
    emit('close')
    router.push(`/music/play/${encodeURIComponent(id)}`)
}

watch(
    () => props.file.id,
    (id) => {
        activeFileId.value = id
    },
)

watch(activeFileId, (id) => {
    void fetchProfile(id)
}, { immediate: true })
</script>

<template>
    <ModalShell :title="`Song Info — ${modalTitle}`" @close="emit('close')">
        <template #header>
            <div class="flex min-w-0 items-center gap-3">
                <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue">
                    <Sparkles class="h-5 w-5" />
                </span>
                <div class="min-w-0">
                    <h2 class="truncate text-lg font-semibold tracking-tight text-gemini-text">
                        {{ modalTitle }}
                    </h2>
                    <p v-if="data" class="truncate text-xs text-gemini-subtext">
                        {{ data.track.artist }} &middot; {{ data.track.album }}
                        <template v-if="data.track.year"> ({{ data.track.year }})</template>
                    </p>
                </div>
            </div>
        </template>

        <template #body>
            <div v-if="isLoading" class="py-8 text-center text-sm text-gemini-subtext">
                Loading AI enrichment details...
            </div>
            <p v-else-if="errorMessage" role="alert"
                class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
                {{ errorMessage }}
            </p>
            <div v-else-if="data" class="space-y-6 text-sm">
                <!-- Track Summary Row -->
                <div class="flex flex-col gap-4 rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 sm:flex-row sm:items-center">
                    <div class="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gemini-card border border-gemini-border">
                        <img v-if="!artFailed" :src="`/api/audio/${data.track.id}/art`" :alt="data.track.album"
                            class="h-full w-full object-cover" @error="artFailed = true" />
                        <Music v-else class="h-8 w-8 text-gemini-subtext" />
                        <span v-if="data.artwork?.source === 'ai' && !artFailed"
                            :title="data.artwork.aiMeta?.prompt ? `AI-generated cover (${data.artwork.aiMeta.imageModel || 'diffusion'}): ${data.artwork.aiMeta.prompt}` : 'AI-generated cover art'"
                            class="absolute bottom-1 right-1 inline-flex items-center gap-0.5 rounded-full bg-black/65 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-white backdrop-blur-xs">
                            <Sparkles class="h-2.5 w-2.5" />
                            AI
                        </span>
                    </div>
                    <div class="min-w-0 flex-1 space-y-1">
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gemini-subtext">
                            <span>Duration: <strong class="text-gemini-text">{{ formatDuration(data.track.durationSec) }}</strong></span>
                            <span>Track: <strong class="text-gemini-text">{{ data.track.trackNumber ?? '—' }}</strong></span>
                            <span>Plays: <strong class="text-gemini-text">{{ data.track.playCount }}</strong></span>
                            <span>Size: <strong class="text-gemini-text">{{ formatBytes(data.track.sizeBytes) }}</strong></span>
                        </div>
                        <p class="truncate font-mono text-xs text-gemini-subtext" :title="data.track.relativePath">
                            {{ data.track.relativePath }}
                        </p>
                    </div>
                    <BaseButton variant="primary" class="shrink-0" @click="playSong(data.track.id)">
                        <Play class="h-4 w-4" />
                        <span>Play</span>
                    </BaseButton>
                </div>

                <!-- AI Enrichment Profile -->
                <section class="space-y-3 rounded-2xl border border-gemini-border bg-gemini-card p-5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            AI Sonic Profile
                        </h3>
                        <div v-if="data.profile?.llmModel || data.profile?.embeddingModel"
                            class="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-gemini-subtext">
                            <span v-if="data.profile.llmModel" class="rounded-md bg-gemini-surface px-2 py-0.5">
                                LLM: {{ data.profile.llmModel }}
                            </span>
                            <span v-if="data.profile.embeddingModel" class="rounded-md bg-gemini-surface px-2 py-0.5">
                                Embed: {{ data.profile.embeddingModel }}
                            </span>
                        </div>
                    </div>

                    <div v-if="!data.profile" class="rounded-xl border border-dashed border-gemini-border p-4 text-xs text-gemini-subtext">
                        Not enriched yet. Run AI Enrichment in <strong>Settings &rarr; Music</strong> to generate genres, mood profile, and semantic embeddings for this song.
                    </div>

                    <template v-else>
                        <!-- Vocal / Instrumental Classification + Genres -->
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span v-if="data.profile.isInstrumental !== null"
                                :title="data.profile.vocalScore !== null ? `Vocal probability: ${Math.round(data.profile.vocalScore * 100)}% (${data.profile.vocalModel || 'Essentia'})` : undefined"
                                class="rounded-full border border-gemini-border bg-gemini-surface px-2.5 py-0.5 text-xs font-semibold text-gemini-text">
                                {{ data.profile.isInstrumental ? 'Instrumental' : 'Vocals' }}
                                <span v-if="data.profile.vocalScore !== null" class="ml-1 font-normal text-gemini-subtext">
                                    ({{ Math.round((data.profile.isInstrumental ? 1 - data.profile.vocalScore : data.profile.vocalScore) * 100) }}%)
                                </span>
                            </span>
                            <span v-for="genre in data.profile.genres" :key="genre"
                                class="rounded-full bg-gemini-blue/10 px-2.5 py-0.5 text-xs font-medium text-gemini-blue">
                                {{ genre }}
                            </span>
                            <span v-if="data.profile.genres.length === 0 && data.profile.isInstrumental === null" class="text-xs text-gemini-subtext">
                                No genres recorded yet.
                            </span>
                        </div>

                        <!-- Mood Summary -->
                        <div class="rounded-xl bg-gemini-surface p-3.5 text-sm leading-relaxed text-gemini-text">
                            {{ data.profile.moodSummary || 'No LLM mood summary generated yet.' }}
                        </div>

                        <!-- Embedding Vector Info -->
                        <div v-if="data.profile.embeddingDim" class="space-y-1.5 pt-1">
                            <div class="flex items-center justify-between text-xs text-gemini-subtext">
                                <span class="font-medium text-gemini-text">Dense Vector Embedding</span>
                                <span class="font-mono">{{ data.profile.embeddingDim }}-dim Float32 (L2-normalized)</span>
                            </div>
                            <div v-if="data.profile.embeddingPreview.length"
                                class="overflow-x-auto rounded-lg bg-gemini-surface px-3 py-2 font-mono text-[11px] text-gemini-subtext">
                                [{{ data.profile.embeddingPreview.join(', ') }}, &hellip;]
                            </div>
                        </div>

                        <p v-if="data.profile.updatedAt" class="text-[11px] text-gemini-subtext">
                            Last enriched: {{ formatTimestamp(data.profile.updatedAt) }}
                        </p>
                    </template>
                </section>

                <!-- Acoustic Features (Phase 3) -->
                <section v-if="data.profile && data.profile.energy != null"
                    class="space-y-3 rounded-2xl border border-gemini-border bg-gemini-card p-5">
                    <div class="flex items-center justify-between gap-2">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Acoustic Profile
                        </h3>
                        <span v-if="data.profile.bpm != null"
                            class="rounded-full bg-gemini-blue/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-gemini-blue">
                            {{ Math.round(data.profile.bpm) }} BPM
                        </span>
                    </div>
                    <div class="grid gap-3 sm:grid-cols-3 text-xs">
                        <div class="space-y-1">
                            <div class="flex justify-between text-gemini-subtext">
                                <span>Energy</span>
                                <span class="font-mono text-gemini-text">{{ Math.round((data.profile.energy ?? 0) * 100) }}%</span>
                            </div>
                            <div class="h-1.5 overflow-hidden rounded-full bg-gemini-surface">
                                <div class="h-full rounded-full bg-gemini-blue"
                                    :style="{ width: `${Math.round((data.profile.energy ?? 0) * 100)}%` }"></div>
                            </div>
                        </div>
                        <div class="space-y-1">
                            <div class="flex justify-between text-gemini-subtext">
                                <span>Brightness</span>
                                <span class="font-mono text-gemini-text">{{ Math.round((data.profile.brightness ?? 0) * 100) }}%</span>
                            </div>
                            <div class="h-1.5 overflow-hidden rounded-full bg-gemini-surface">
                                <div class="h-full rounded-full bg-gemini-blue"
                                    :style="{ width: `${Math.round((data.profile.brightness ?? 0) * 100)}%` }"></div>
                            </div>
                        </div>
                        <div class="space-y-1">
                            <div class="flex justify-between text-gemini-subtext">
                                <span>Danceability</span>
                                <span class="font-mono text-gemini-text">{{ Math.round((data.profile.danceability ?? 0) * 100) }}%</span>
                            </div>
                            <div class="h-1.5 overflow-hidden rounded-full bg-gemini-surface">
                                <div class="h-full rounded-full bg-gemini-blue"
                                    :style="{ width: `${Math.round((data.profile.danceability ?? 0) * 100)}%` }"></div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- MusicBrainz Related Artists (Phase 4) -->
                <section v-if="data.relatedArtists && data.relatedArtists.length > 0"
                    class="space-y-2.5 rounded-2xl border border-gemini-border bg-gemini-card p-5">
                    <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                        MusicBrainz Artist Connections
                    </h3>
                    <div class="flex flex-wrap gap-1.5">
                        <span v-for="rel in data.relatedArtists" :key="`${rel.mbid}-${rel.relationType}`"
                            class="inline-flex items-center gap-1.5 rounded-full border border-gemini-border bg-gemini-surface px-2.5 py-1 text-xs text-gemini-text">
                            <span class="font-medium">{{ rel.name }}</span>
                            <span class="text-[10px] text-gemini-subtext">({{ rel.relationType }})</span>
                        </span>
                    </div>
                </section>

                <!-- Top Semantic Neighbors -->
                <section v-if="data.nearestNeighbors.length > 0"
                    class="space-y-3 rounded-2xl border border-gemini-border bg-gemini-card p-5">
                    <div class="flex items-center justify-between gap-2">
                        <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Closest Semantic Matches (Raw Cosine Similarity)
                        </h3>
                        <span class="text-[11px] text-gemini-subtext">Click to inspect</span>
                    </div>
                    <div class="divide-y divide-gemini-border overflow-hidden rounded-xl border border-gemini-border">
                        <div v-for="neighbor in data.nearestNeighbors" :key="neighbor.id"
                            class="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-gemini-surface/60">
                            <button type="button"
                                class="min-w-0 flex-1 cursor-pointer text-left"
                                @click="inspectNeighbor(neighbor.id)">
                                <div class="truncate text-sm font-medium text-gemini-text hover:text-gemini-blue">
                                    {{ neighbor.title }}
                                </div>
                                <div class="truncate text-xs text-gemini-subtext">
                                    {{ neighbor.artist }} &middot; {{ neighbor.album }}
                                </div>
                            </button>
                            <div class="flex shrink-0 items-center gap-2">
                                <div class="hidden w-20 overflow-hidden rounded-full bg-gemini-surface h-1.5 sm:block">
                                    <div class="h-full rounded-full bg-gemini-blue"
                                        :style="{ width: `${Math.max(0, Math.min(100, Math.round(neighbor.similarity * 100)))}%` }">
                                    </div>
                                </div>
                                <span class="w-12 text-right font-mono text-xs font-semibold text-gemini-blue">
                                    {{ (neighbor.similarity * 100).toFixed(1) }}%
                                </span>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Technical / Audio Details Grid -->
                <section class="grid gap-3 sm:grid-cols-2">
                    <div class="rounded-xl bg-gemini-surface p-3.5 space-y-1">
                        <div class="text-xs font-medium text-gemini-subtext">ReplayGain</div>
                        <div class="font-mono text-xs text-gemini-text">
                            Track: {{ formatDb(data.profile?.replayGainTrackDb) }} &middot;
                            Album: {{ formatDb(data.profile?.replayGainAlbumDb) }}
                        </div>
                        <div v-if="data.profile?.replayGainTrackPeak != null || data.profile?.replayGainAlbumPeak != null" class="font-mono text-[11px] text-gemini-subtext">
                            <template v-if="data.profile?.replayGainTrackPeak != null">
                                Track Peak: {{ data.profile.replayGainTrackPeak.toFixed(4) }}
                            </template>
                            <template v-if="data.profile?.replayGainTrackPeak != null && data.profile?.replayGainAlbumPeak != null">
                                &middot;
                            </template>
                            <template v-if="data.profile?.replayGainAlbumPeak != null">
                                Album Peak: {{ data.profile.replayGainAlbumPeak.toFixed(4) }}
                            </template>
                        </div>
                    </div>

                    <div class="rounded-xl bg-gemini-surface p-3.5 space-y-1">
                        <div class="text-xs font-medium text-gemini-subtext">Cover Art &amp; Format</div>
                        <div class="text-xs font-medium text-gemini-text">
                            {{ formatArtStatus(data.profile?.hasEmbeddedArt, data.profile?.hasFolderArt) }}
                        </div>
                        <div class="font-mono text-[11px] text-gemini-subtext">
                            {{ data.track.mimeType || 'audio/*' }}
                        </div>
                    </div>

                    <div class="rounded-xl bg-gemini-surface p-3.5 space-y-1 sm:col-span-2">
                        <div class="flex items-center gap-1.5 text-xs font-medium text-gemini-subtext">
                            <Disc3 class="h-3.5 w-3.5" />
                            <span>MusicBrainz IDs</span>
                        </div>
                        <div class="grid gap-1 font-mono text-[11px] text-gemini-text sm:grid-cols-2">
                            <div class="truncate" :title="data.profile?.mbArtistId || ''">
                                Artist: {{ data.profile?.mbArtistId || '—' }}
                            </div>
                            <div class="truncate" :title="data.profile?.mbReleaseId || ''">
                                Release: {{ data.profile?.mbReleaseId || '—' }}
                            </div>
                        </div>
                    </div>
                </section>

                <div class="flex justify-end pt-1">
                    <BaseButton variant="secondary" @click="emit('close')">Close</BaseButton>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
