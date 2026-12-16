<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Check, Disc3, ExternalLink, Loader2, Search } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import type { ReleaseEditionCandidate } from '@/db/schema'

const props = defineProps<{
    albumId: string
    albumTitle: string
    artistName: string
    localTrackCount: number
    currentReleaseId: string | null
    initialCandidates: ReleaseEditionCandidate[]
    searchEditions: (albumId: string, query?: string) => Promise<ReleaseEditionCandidate[]>
    selectEdition: (albumId: string, mbReleaseId: string) => Promise<unknown>
}>()

const emit = defineEmits<{
    close: []
    selected: []
}>()

const query = ref('')
const candidates = ref<ReleaseEditionCandidate[]>([...props.initialCandidates])
const isSearching = ref(false)
const selectingId = ref<string | null>(null)
const errorMessage = ref('')

async function runSearch(custom?: string) {
    isSearching.value = true
    errorMessage.value = ''
    try {
        candidates.value = await props.searchEditions(props.albumId, custom)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to search MusicBrainz editions'
    } finally {
        isSearching.value = false
    }
}

async function handleSelect(mbReleaseId: string) {
    if (selectingId.value) return
    selectingId.value = mbReleaseId
    errorMessage.value = ''
    try {
        await props.selectEdition(props.albumId, mbReleaseId)
        emit('selected')
        emit('close')
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to apply edition'
    } finally {
        selectingId.value = null
    }
}

function formatMeta(ed: ReleaseEditionCandidate): string {
    return [
        ed.format || null,
        ed.country || null,
        ed.date ? ed.date.slice(0, 4) : null,
        ed.status || null,
        ed.disambiguation || null,
    ]
        .filter((part): part is string => Boolean(part))
        .join(' · ')
}

onMounted(() => {
    if (candidates.value.length === 0) {
        void runSearch()
    }
})
</script>

<template>
    <ModalShell title="Choose MusicBrainz Edition" @close="emit('close')">
        <template #header>
            <div class="min-w-0">
                <h2 class="truncate text-lg font-semibold tracking-tight text-gemini-text">
                    Choose Edition
                </h2>
                <p class="truncate text-sm text-gemini-subtext">
                    {{ albumTitle }} · {{ artistName }} ({{ localTrackCount }} local {{ localTrackCount === 1 ? 'track' : 'tracks' }})
                </p>
            </div>
        </template>

        <template #body>
            <div class="space-y-5">
                <form class="flex flex-col gap-2 sm:flex-row" @submit.prevent="runSearch(query)">
                    <BaseInput
                        v-model="query"
                        placeholder="Optional custom MusicBrainz query (e.g. album title or edition)"
                    />
                    <BaseButton type="submit" variant="primary" :disabled="isSearching" class="shrink-0">
                        <Loader2 v-if="isSearching" class="h-4 w-4 animate-spin" />
                        <Search v-else class="h-4 w-4" />
                        Search
                    </BaseButton>
                </form>

                <p v-if="errorMessage" role="alert" class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm text-gemini-text">
                    {{ errorMessage }}
                </p>

                <div v-if="isSearching && candidates.length === 0" class="flex items-center justify-center gap-2 py-10 text-sm text-gemini-subtext">
                    <Loader2 class="h-4 w-4 animate-spin" />
                    Searching MusicBrainz releases…
                </div>

                <div v-else-if="candidates.length === 0" class="rounded-2xl border border-gemini-border bg-gemini-surface p-6 text-center text-sm text-gemini-subtext">
                    No matching MusicBrainz editions found. Try a broader search query above.
                </div>

                <div v-else class="max-h-96 space-y-2.5 overflow-y-auto pr-1">
                    <div
                        v-for="ed in candidates"
                        :key="ed.mbReleaseId"
                        class="flex flex-col gap-3 rounded-2xl border border-gemini-border bg-gemini-card p-4 transition-colors sm:flex-row sm:items-center sm:justify-between"
                        :class="ed.mbReleaseId === currentReleaseId ? 'border-gemini-blue bg-gemini-surface' : 'hover:border-gemini-blue'"
                    >
                        <div class="min-w-0 flex-1 space-y-1">
                            <div class="flex items-center gap-2">
                                <Disc3 class="h-4 w-4 shrink-0 text-gemini-blue" />
                                <span class="truncate font-medium text-gemini-text">{{ ed.title }}</span>
                                <span
                                    v-if="ed.mbReleaseId === currentReleaseId"
                                    class="inline-flex items-center gap-1 rounded-full bg-gemini-blue/10 px-2 py-0.5 text-xs font-medium text-gemini-blue"
                                >
                                    <Check class="h-3 w-3" />
                                    Current
                                </span>
                            </div>
                            <p class="truncate text-xs text-gemini-subtext">
                                {{ ed.artist }} · {{ ed.trackCount }} {{ ed.trackCount === 1 ? 'track' : 'tracks' }}
                                <span v-if="formatMeta(ed)"> · {{ formatMeta(ed) }}</span>
                            </p>
                        </div>

                        <div class="flex shrink-0 items-center gap-2">
                            <a
                                :href="`https://musicbrainz.org/release/${ed.mbReleaseId}`"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1 rounded-xl border border-gemini-border px-3 py-2 text-xs font-medium text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                                title="View on MusicBrainz"
                            >
                                MB
                                <ExternalLink class="h-3 w-3" />
                            </a>
                            <BaseButton
                                :variant="ed.mbReleaseId === currentReleaseId ? 'secondary' : 'primary'"
                                :disabled="selectingId !== null"
                                @click="handleSelect(ed.mbReleaseId)"
                            >
                                <Loader2 v-if="selectingId === ed.mbReleaseId" class="h-4 w-4 animate-spin" />
                                {{ ed.mbReleaseId === currentReleaseId ? 'Reload' : 'Use edition' }}
                            </BaseButton>
                        </div>
                    </div>
                </div>

                <p class="text-xs text-gemini-subtext">
                    Tracklist metadata provided by
                    <a
                        href="https://musicbrainz.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-gemini-blue hover:underline"
                    >MusicBrainz</a>.
                </p>
            </div>
        </template>
    </ModalShell>
</template>
