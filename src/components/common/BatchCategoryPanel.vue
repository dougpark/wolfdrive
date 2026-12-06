<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Folder, RotateCcw } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useCategories } from '@/composables/useCategories'
import { resolveCategoryIcon } from '@/config/libraryCategories'

export interface BatchFilterPayload {
    categoryId?: string | null
    categorySlug?: string | null
    directoryId?: string | null
    mediaCategory?: string | null
    search?: string | null
    defaultFilter?: string | null
    tagIds?: string[]
    excludeTagIds?: string[]
    tagMode?: 'all' | 'any'
}

const props = defineProps<{
    fileIds: string[]
    /** When set, applies to ALL files matching this filter instead of just `fileIds`. */
    filter?: BatchFilterPayload | null
    /** Total file count affected (equals fileIds.length or totalMatchCount when `filter` is used). */
    targetCount: number
    /** Summary of current categories among visible selected files (e.g. "12 Uncategorized, 4 Videos"). */
    distributionSummary?: string
}>()

const emit = defineEmits<{
    close: []
    changed: []
}>()

const { allCategories, fetchCategories } = useCategories()
const isApplying = ref(false)
const errorMessage = ref('')

const headingText = computed(() =>
    props.filter
        ? `Assign category to all ${props.targetCount.toLocaleString()} matching files`
        : `Assign category to ${props.targetCount.toLocaleString()} selected ${props.targetCount === 1 ? 'file' : 'files'}`,
)

async function applyCategory(payload: { categoryId?: string | null; mode?: 'auto' }) {
    if (isApplying.value) return
    isApplying.value = true
    errorMessage.value = ''
    try {
        const body = props.filter
            ? { filter: props.filter, ...payload }
            : { fileIds: props.fileIds, ...payload }
        const res = await fetch('/api/files/category/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
        if (!res.ok) {
            const data = await res.json().catch(() => null)
            throw new Error(data?.error ?? 'Failed to update categories')
        }
        emit('changed')
        emit('close')
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to update categories'
    } finally {
        isApplying.value = false
    }
}

onMounted(() => {
    void fetchCategories()
})
</script>

<template>
    <ModalShell :title="headingText" @close="emit('close')">
        <template #header>
            <div class="min-w-0">
                <h2 class="text-base font-semibold tracking-tight text-gemini-text">Batch assign category</h2>
                <p class="text-xs text-gemini-subtext">{{ headingText }}</p>
            </div>
        </template>

        <template #body>
            <div class="space-y-4">
                <p v-if="props.distributionSummary" class="text-xs text-gemini-subtext">
                    Currently: <span class="font-medium text-gemini-text">{{ props.distributionSummary }}</span>
                </p>

                <p class="text-xs leading-relaxed text-gemini-subtext">
                    Click a category to assign it to every file in this batch. Manual assignments survive future rescans.
                </p>

                <div class="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                    <button v-for="cat in allCategories" :key="cat.id" type="button" :disabled="isApplying"
                        class="flex cursor-pointer items-center gap-3 rounded-xl border border-gemini-border bg-gemini-card px-4 py-3 text-left text-sm font-medium text-gemini-text transition-all hover:border-gemini-blue hover:bg-gemini-surface disabled:cursor-wait disabled:opacity-60"
                        @click="applyCategory({ categoryId: cat.id })">
                        <component :is="resolveCategoryIcon(cat.icon)" class="h-4 w-4 shrink-0 text-gemini-blue" />
                        <span class="flex-1 truncate">{{ cat.name }}</span>
                        <span class="font-mono text-xs text-gemini-subtext">{{ cat.fileCount.toLocaleString() }}</span>
                    </button>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 border-t border-gemini-border pt-4">
                    <div class="flex flex-wrap gap-2">
                        <BaseButton :disabled="isApplying" @click="applyCategory({ categoryId: null })">
                            <Folder class="h-3.5 w-3.5" />
                            <span>Clear (Uncategorized)</span>
                        </BaseButton>
                        <BaseButton :disabled="isApplying" @click="applyCategory({ mode: 'auto' })">
                            <RotateCcw class="h-3.5 w-3.5" />
                            <span>Reset to Auto</span>
                        </BaseButton>
                    </div>
                    <BaseButton @click="emit('close')">Cancel</BaseButton>
                </div>

                <p v-if="errorMessage" role="alert" class="text-xs font-medium text-red-500">{{ errorMessage }}</p>
            </div>
        </template>
    </ModalShell>
</template>
