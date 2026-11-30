<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Check, Folder, RotateCcw } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useCategories } from '@/composables/useCategories'
import { resolveCategoryIcon } from '@/config/libraryCategories'
import type { MediaFile } from '@/types/media'

const props = defineProps<{
    file: MediaFile
}>()

const emit = defineEmits<{
    close: []
    saved: [categoryId: string | null]
}>()

const { allCategories, fetchCategories } = useCategories()

const selectedId = ref<string | null>(props.file.categoryId ?? null)
const isSaving = ref(false)
const errorMessage = ref('')

async function save(mode?: 'auto') {
    isSaving.value = true
    errorMessage.value = ''
    try {
        const res = await fetch(`/api/files/${encodeURIComponent(props.file.id)}/category`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(mode === 'auto' ? { mode: 'auto' } : { categoryId: selectedId.value }),
        })
        if (!res.ok) {
            const body = await res.json().catch(() => null)
            throw new Error(body?.error ?? `Save failed (${res.status})`)
        }
        const updated = await res.json() as { categoryId: string | null }
        emit('saved', updated.categoryId ?? null)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to save category'
    } finally {
        isSaving.value = false
    }
}

onMounted(() => {
    void fetchCategories()
})
</script>

<template>
    <ModalShell :title="`Category for ${props.file.filename}`" @close="emit('close')">
        <template #header>
            <div class="min-w-0">
                <h2 class="text-base font-semibold tracking-tight text-gemini-text">Assign category</h2>
                <p class="truncate text-xs text-gemini-subtext" :title="props.file.filename">
                    {{ props.file.filename }}
                </p>
            </div>
        </template>

        <template #body>
            <div class="space-y-4">
                <p v-if="props.file.categorySource" class="text-xs text-gemini-subtext">
                    Current assignment source:
                    <span class="font-medium capitalize text-gemini-text">{{ props.file.categorySource }}</span>
                </p>

                <div class="flex flex-wrap gap-2">
                    <button type="button"
                        class="flex cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-all"
                        :class="selectedId === null
                            ? 'border-gemini-blue bg-gemini-blue/10 text-gemini-blue'
                            : 'border-gemini-border bg-gemini-card text-gemini-subtext hover:border-gemini-subtext/40 hover:text-gemini-text'"
                        @click="selectedId = null">
                        <Folder class="h-4 w-4" />
                        <span>Uncategorized</span>
                        <Check v-if="selectedId === null" class="h-3.5 w-3.5" />
                    </button>

                    <button v-for="cat in allCategories" :key="cat.id" type="button"
                        class="flex cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-all"
                        :class="selectedId === cat.id
                            ? 'border-gemini-blue bg-gemini-blue/10 text-gemini-blue'
                            : 'border-gemini-border bg-gemini-card text-gemini-subtext hover:border-gemini-subtext/40 hover:text-gemini-text'"
                        @click="selectedId = cat.id">
                        <component :is="resolveCategoryIcon(cat.icon)" class="h-4 w-4" />
                        <span>{{ cat.name }}</span>
                        <Check v-if="selectedId === cat.id" class="h-3.5 w-3.5" />
                    </button>
                </div>

                <p class="text-xs leading-relaxed text-gemini-subtext">
                    Manually assigned categories survive future folder rescans. Use "Reset to Auto" to re-evaluate
                    folder defaults and file-type rules.
                </p>

                <p v-if="errorMessage" role="alert" class="text-xs font-medium text-red-500">{{ errorMessage }}</p>

                <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <BaseButton :disabled="isSaving" @click="save('auto')">
                        <RotateCcw class="h-3.5 w-3.5" />
                        <span>Reset to Auto</span>
                    </BaseButton>
                    <div class="flex items-center gap-2">
                        <BaseButton @click="emit('close')">Cancel</BaseButton>
                        <BaseButton variant="primary" :disabled="isSaving" @click="save()">
                            {{ isSaving ? 'Saving…' : 'Save' }}
                        </BaseButton>
                    </div>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
