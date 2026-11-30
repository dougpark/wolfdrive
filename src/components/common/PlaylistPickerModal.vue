<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ListMusic, Plus } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { usePlaylists } from '@/composables/usePlaylists'

const props = defineProps<{
    fileIds: string[]
    subtitle?: string
}>()

const emit = defineEmits<{
    close: []
    added: [payload: { playlistId: string; playlistName: string; addedCount: number; skippedDuplicates: number }]
}>()

const { allPlaylists, isLoading, fetchPlaylists, createPlaylist, addTracksToPlaylist } = usePlaylists()

const newName = ref('')
const isSaving = ref(false)
const errorMessage = ref('')
const feedbackMessage = ref('')

async function addToExisting(playlistId: string, playlistName: string) {
    if (isSaving.value || props.fileIds.length === 0) return
    isSaving.value = true
    errorMessage.value = ''
    feedbackMessage.value = ''
    try {
        const res = await addTracksToPlaylist(playlistId, props.fileIds)
        if (!res.ok) {
            errorMessage.value = res.error || 'Failed to add songs to playlist'
            return
        }
        const added = res.addedCount ?? 0
        const skipped = res.skippedDuplicates ?? 0
        emit('added', { playlistId, playlistName, addedCount: added, skippedDuplicates: skipped })
        if (added === 0 && skipped > 0) {
            feedbackMessage.value = skipped === 1
                ? `Already in "${playlistName}".`
                : `All ${skipped} selected songs are already in "${playlistName}".`
        } else if (skipped > 0) {
            feedbackMessage.value = `Added ${added} to "${playlistName}" (${skipped} already present).`
        } else {
            feedbackMessage.value = `Added ${added} ${added === 1 ? 'song' : 'songs'} to "${playlistName}".`
        }
    } finally {
        isSaving.value = false
    }
}

async function handleCreateAndAdd() {
    const name = newName.value.trim()
    if (!name || isSaving.value) return
    isSaving.value = true
    errorMessage.value = ''
    feedbackMessage.value = ''
    try {
        const res = await createPlaylist({ name, fileIds: props.fileIds })
        if (res.error || !res.playlist) {
            errorMessage.value = res.error || 'Failed to create playlist'
            return
        }
        newName.value = ''
        emit('added', {
            playlistId: res.playlist.id,
            playlistName: res.playlist.name,
            addedCount: res.playlist.trackCount,
            skippedDuplicates: 0,
        })
        feedbackMessage.value = `Created "${res.playlist.name}" with ${res.playlist.trackCount} ${res.playlist.trackCount === 1 ? 'song' : 'songs'}.`
    } finally {
        isSaving.value = false
    }
}

onMounted(() => {
    void fetchPlaylists(true)
})
</script>

<template>
    <ModalShell :title="`Add ${props.fileIds.length === 1 ? 'song' : `${props.fileIds.length} songs`} to playlist`"
        @close="emit('close')">
        <template #body>
            <div class="space-y-5">
                <p v-if="props.subtitle" class="text-sm text-gemini-subtext truncate">
                    {{ props.subtitle }}
                </p>

                <p v-if="errorMessage" role="alert"
                    class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-500">
                    {{ errorMessage }}
                </p>
                <p v-if="feedbackMessage"
                    class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5 text-sm text-gemini-blue">
                    {{ feedbackMessage }}
                </p>

                <!-- Existing playlists -->
                <div class="space-y-2">
                    <div class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                        Existing playlists
                    </div>
                    <div v-if="isLoading && allPlaylists.length === 0" class="py-4 text-sm text-gemini-subtext">
                        Loading playlists...
                    </div>
                    <div v-else-if="allPlaylists.length === 0"
                        class="rounded-xl border border-dashed border-gemini-border p-4 text-center text-sm text-gemini-subtext">
                        No playlists yet. Create one below.
                    </div>
                    <div v-else class="max-h-60 divide-y divide-gemini-border overflow-y-auto rounded-xl border border-gemini-border">
                        <button v-for="pl in allPlaylists" :key="pl.id" type="button"
                            class="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-gemini-surface disabled:opacity-50"
                            :disabled="isSaving"
                            @click="addToExisting(pl.id, pl.name)">
                            <span class="flex min-w-0 items-center gap-3">
                                <ListMusic class="h-4 w-4 shrink-0 text-gemini-blue" />
                                <span class="truncate text-sm font-medium text-gemini-text">{{ pl.name }}</span>
                            </span>
                            <span class="shrink-0 font-mono text-xs text-gemini-subtext">
                                {{ pl.trackCount }} {{ pl.trackCount === 1 ? 'song' : 'songs' }}
                            </span>
                        </button>
                    </div>
                </div>

                <!-- Create new playlist inline -->
                <form class="space-y-2 border-t border-gemini-border pt-4" @submit.prevent="handleCreateAndAdd">
                    <div class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                        Or create new playlist
                    </div>
                    <div class="flex flex-col gap-2 sm:flex-row">
                        <BaseInput v-model="newName" placeholder="New playlist name (e.g. Road Trip, Favorites)"
                            aria-label="New playlist name" class="flex-1" />
                        <BaseButton type="submit" variant="primary" :disabled="isSaving || !newName.trim()">
                            <Plus class="h-4 w-4" />
                            <span>Create &amp; Add</span>
                        </BaseButton>
                    </div>
                </form>

                <div class="flex justify-end pt-2">
                    <BaseButton variant="secondary" @click="emit('close')">Done</BaseButton>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
