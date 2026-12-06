<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import FileBrowser from '@/components/drive/FileBrowser.vue'
import { useCategories } from '@/composables/useCategories'
import { useMediaProgress } from '@/composables/useMediaProgress'
import type { MediaFile } from '@/types/media'

const route = useRoute()
const { allCategories, isLoaded, loadError, fetchCategories } = useCategories()
const { progressMap, setAll, update } = useMediaProgress()

// Preserve the active category slug while deactivated inside <keep-alive>
// so navigating to another route (e.g. /files or /music/play/:id) doesn't clear it.
const slug = ref(typeof route.params.slug === 'string' ? route.params.slug : '')
watch(
    () => route.params.slug,
    (nextSlug) => {
        if (typeof nextSlug === 'string' && nextSlug) {
            slug.value = nextSlug
        }
    },
)
const currentCategory = computed(() =>
    allCategories.value.find((cat) => cat.slug === slug.value) ?? null,
)
const hasEpubs = ref(false)

async function handleFilesLoaded(loadedFiles: MediaFile[]) {
    const epubs = loadedFiles.filter((f) => f.mediaCategory === 'epub')
    hasEpubs.value = epubs.length > 0
    if (!epubs.length) return

    const key = epubs.map((f) => f.id).join(',')
    try {
        const res = await fetch(`/api/reading-state?ids=${encodeURIComponent(key)}`)
        if (!res.ok) return
        const rows: { fileId: string; percentRead: number | null }[] = await res.json()
        setAll(rows)
    } catch (err) {
        console.error('Failed to load reading progress:', err)
    }
}

function handleProgress(payload: Record<string, unknown> & { fileId: string }) {
    update(payload.fileId, { percentRead: (payload.percentRead as number | null) ?? null })
}

onMounted(() => {
    void fetchCategories()
})
</script>

<template>
    <p v-if="loadError && !isLoaded" role="alert" class="p-8 text-gemini-subtext">{{ loadError }}</p>
    <p v-else-if="!isLoaded" class="p-8 text-gemini-subtext">Loading category...</p>
    <p v-else-if="!currentCategory && slug !== 'uncategorized'" role="alert" class="p-8 text-gemini-subtext">Category not found.</p>
    <FileBrowser v-else
        :category-id="currentCategory?.id ?? undefined"
        :category-slug="slug"
        :category-label="currentCategory?.name ?? slug"
        :default-filter="currentCategory?.defaultFilter ?? null"
        @files-loaded="handleFilesLoaded"
        @progress="handleProgress"
    >
        <template v-if="hasEpubs" #column-header>
            <span class="hidden sm:block w-12 text-right" title="Reading progress">Read</span>
        </template>
        <template v-if="hasEpubs" #column-cell="{ file }">
            <span class="hidden sm:block w-12 text-right font-mono"
                :class="progressMap[file.id]?.percentRead != null ? 'text-gemini-text' : 'text-gemini-subtext/50'">
                {{ file.mediaCategory === 'epub' && progressMap[file.id]?.percentRead != null ? progressMap[file.id]!.percentRead + '%' : '—' }}
            </span>
        </template>
    </FileBrowser>
</template>
