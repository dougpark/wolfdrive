<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Check, Globe, ListMusic, Lock, Pencil, Play, Plus, Trash2, X } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { usePlaylists } from '@/composables/usePlaylists'
import type { Playlist } from '@/types/media'

const router = useRouter()
const {
    allPlaylists,
    isLoading,
    loadError,
    fetchPlaylists,
    createPlaylist,
    updatePlaylist,
    deletePlaylist,
} = usePlaylists()

const newName = ref('')
const newDescription = ref('')
const isCreating = ref(false)
const actionError = ref('')

const editingId = ref<string | null>(null)
const editingName = ref('')
const editingDescription = ref('')
const deletingId = ref<string | null>(null)

function formatTotalDuration(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return ''
    const totalMins = Math.round(seconds / 60)
    if (totalMins < 60) return `${totalMins} min`
    const hours = Math.floor(totalMins / 60)
    const mins = totalMins % 60
    return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`
}

async function handleCreate() {
    const name = newName.value.trim()
    if (!name || isCreating.value) return
    actionError.value = ''
    isCreating.value = true
    try {
        const res = await createPlaylist({
            name,
            description: newDescription.value.trim() || undefined,
        })
        if (res.error || !res.playlist) {
            actionError.value = res.error || 'Failed to create playlist'
            return
        }
        newName.value = ''
        newDescription.value = ''
        router.push(`/playlists/${res.playlist.id}`)
    } finally {
        isCreating.value = false
    }
}

function startEdit(pl: Playlist) {
    editingId.value = pl.id
    editingName.value = pl.name
    editingDescription.value = pl.description ?? ''
    deletingId.value = null
}

async function confirmEdit() {
    if (!editingId.value) return
    const name = editingName.value.trim()
    if (!name) return
    actionError.value = ''
    const res = await updatePlaylist(editingId.value, {
        name,
        description: editingDescription.value.trim() || null,
    })
    if (res.error) {
        actionError.value = res.error
        return
    }
    editingId.value = null
}

async function togglePublic(pl: Playlist) {
    actionError.value = ''
    const res = await updatePlaylist(pl.id, { isPublic: !pl.isPublic })
    if (res.error) actionError.value = res.error
}

async function confirmDelete(id: string) {
    actionError.value = ''
    const res = await deletePlaylist(id)
    if (!res.ok) {
        actionError.value = res.error || 'Failed to delete playlist'
        return
    }
    deletingId.value = null
}

onMounted(() => {
    void fetchPlaylists(true)
})
</script>

<template>
    <div class="bg-gemini-bg text-gemini-text transition-colors duration-200">
        <main class="mx-auto w-full max-w-4xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
            <div class="flex items-center gap-3">
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gemini-surface">
                    <ListMusic class="h-5 w-5 text-gemini-blue" />
                </span>
                <div>
                    <h1 class="text-xl font-semibold tracking-tight text-gemini-text">Playlists</h1>
                    <p class="text-sm text-gemini-subtext">
                        Create custom playlists across multiple artists and albums, reorder tracks, and play them in order.
                    </p>
                </div>
            </div>

            <p v-if="actionError || loadError" role="alert"
                class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
                {{ actionError || loadError }}
            </p>

            <!-- Create Playlist -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm space-y-4">
                <h2 class="text-base font-semibold tracking-tight text-gemini-text">Create Playlist</h2>
                <form class="flex flex-col gap-3 sm:flex-row sm:items-center" @submit.prevent="handleCreate">
                    <BaseInput v-model="newName" placeholder="Playlist name (e.g. Road Trip, Late Night Chill)"
                        aria-label="New playlist name" class="flex-1" />
                    <BaseInput v-model="newDescription" placeholder="Optional description"
                        aria-label="Playlist description" class="flex-1" />
                    <BaseButton type="submit" variant="primary" :disabled="isCreating || !newName.trim()">
                        <Plus class="h-4 w-4" />
                        <span>Create</span>
                    </BaseButton>
                </form>
            </section>

            <!-- Playlists List -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card shadow-sm overflow-hidden">
                <div class="border-b border-gemini-border px-6 py-4 text-sm font-semibold tracking-tight">
                    Your Playlists ({{ allPlaylists.length }})
                </div>

                <div v-if="isLoading && allPlaylists.length === 0" class="p-8 text-sm text-gemini-subtext">
                    Loading playlists...
                </div>

                <div v-else-if="allPlaylists.length === 0" class="p-12 text-center">
                    <ListMusic class="mx-auto mb-3 h-10 w-10 text-gemini-subtext opacity-60" />
                    <h3 class="text-base font-semibold text-gemini-text">No playlists yet</h3>
                    <p class="mt-1 text-sm text-gemini-subtext">
                        Create a playlist above, or select songs in Music / Files and click "Add to playlist".
                    </p>
                </div>

                <div v-else class="divide-y divide-gemini-border">
                    <div v-for="pl in allPlaylists" :key="pl.id"
                        class="flex flex-col gap-3 px-6 py-4 transition-colors hover:bg-gemini-surface/50 sm:flex-row sm:items-center sm:justify-between">
                        <template v-if="editingId === pl.id">
                            <div class="flex flex-1 flex-col gap-2 sm:flex-row">
                                <BaseInput v-model="editingName" aria-label="Edit playlist name" class="flex-1" />
                                <BaseInput v-model="editingDescription" placeholder="Description"
                                    aria-label="Edit playlist description" class="flex-1" />
                            </div>
                            <div class="flex items-center gap-2 shrink-0">
                                <BaseButton variant="primary" @click="confirmEdit">
                                    <Check class="h-4 w-4" />
                                    <span>Save</span>
                                </BaseButton>
                                <BaseButton variant="secondary" @click="editingId = null">
                                    <X class="h-4 w-4" />
                                </BaseButton>
                            </div>
                        </template>

                        <template v-else>
                            <div class="min-w-0 flex-1 cursor-pointer" @click="router.push(`/playlists/${pl.id}`)">
                                <div class="flex items-center gap-2">
                                    <span class="truncate text-base font-medium text-gemini-text hover:text-gemini-blue">
                                        {{ pl.name }}
                                    </span>
                                    <span class="shrink-0 rounded-full bg-gemini-surface px-2.5 py-0.5 font-mono text-xs text-gemini-subtext">
                                        {{ pl.trackCount }} {{ pl.trackCount === 1 ? 'song' : 'songs' }}
                                    </span>
                                    <span v-if="pl.isPublic"
                                        class="inline-flex shrink-0 items-center gap-1 rounded-full bg-gemini-blue/10 px-2 py-0.5 text-[11px] font-medium text-gemini-blue"
                                        title="Visible to all family OpenSubsonic users (read-only)">
                                        <Globe class="h-3 w-3" />
                                        Public
                                    </span>
                                    <span v-if="formatTotalDuration(pl.totalDurationSec)"
                                        class="hidden shrink-0 text-xs text-gemini-subtext sm:inline">
                                        &middot; {{ formatTotalDuration(pl.totalDurationSec) }}
                                    </span>
                                </div>
                                <p v-if="pl.description" class="mt-0.5 truncate text-xs text-gemini-subtext">
                                    {{ pl.description }}
                                </p>
                            </div>

                            <div class="flex items-center gap-2 shrink-0">
                                <BaseButton v-if="pl.trackCount > 0" variant="primary"
                                    @click="router.push(`/music/playlist/${pl.id}`)">
                                    <Play class="h-4 w-4" />
                                    <span>Play</span>
                                </BaseButton>
                                <BaseButton variant="secondary" @click="router.push(`/playlists/${pl.id}`)">
                                    Manage
                                </BaseButton>
                                <BaseButton variant="secondary"
                                    :title="pl.isPublic ? 'Make private' : 'Share with family (public)'"
                                    :aria-label="pl.isPublic ? 'Make private' : 'Make public'"
                                    @click="togglePublic(pl)">
                                    <Globe v-if="pl.isPublic" class="h-4 w-4 text-gemini-blue" />
                                    <Lock v-else class="h-4 w-4 text-gemini-subtext" />
                                </BaseButton>
                                <BaseButton variant="secondary" aria-label="Rename playlist" title="Rename playlist"
                                    @click="startEdit(pl)">
                                    <Pencil class="h-4 w-4" />
                                </BaseButton>

                                <template v-if="deletingId === pl.id">
                                    <BaseButton variant="primary" @click="confirmDelete(pl.id)">
                                        Confirm
                                    </BaseButton>
                                    <BaseButton variant="secondary" @click="deletingId = null">
                                        Cancel
                                    </BaseButton>
                                </template>
                                <BaseButton v-else variant="secondary" aria-label="Delete playlist" title="Delete playlist"
                                    @click="deletingId = pl.id">
                                    <Trash2 class="h-4 w-4 text-red-500" />
                                </BaseButton>
                            </div>
                        </template>
                    </div>
                </div>
            </section>
        </main>
    </div>
</template>
