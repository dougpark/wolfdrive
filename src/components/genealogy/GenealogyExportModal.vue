<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Crosshair, Download } from 'lucide-vue-next'
import ModalShell from '@/components/ModalShell.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import GenealogyPersonPickerModal from './GenealogyPersonPickerModal.vue'
import { useGenealogy } from '@/composables/useGenealogy'

interface ExportSummary {
    peopleCount: number
    unionsCount: number
    parentChildCount: number
    eventsCount: number
    publishedStoriesCount: number
    draftStoriesCount: number
    attachmentsCount: number
    attachmentsBytes: number
    estimatedTextOnlyBytes: number
    estimatedWithAttachmentsBytes: number
}

const emit = defineEmits<{
    close: []
}>()

const { people, focusPersonId, graphIndex } = useGenealogy()

function resolveDefaultExportFocusId(): string {
    const elton =
        people.value.find((p) => p.externalKey === 'EltonPark1930') ??
        people.value.find(
            (p) =>
                p.displayName.trim().toLowerCase() === 'elton allen park' &&
                p.birthYear === 1930,
        ) ??
        people.value.find((p) => p.displayName.trim().toLowerCase() === 'elton allen park')
    return elton?.id ?? focusPersonId.value ?? people.value[0]?.id ?? ''
}

const title = ref('Park & Guenzel Family Archive')
const exportFocusId = ref<string>(resolveDefaultExportFocusId())
const focusPickerOpen = ref(false)
const includeAttachments = ref(true)
const includeDrafts = ref(false)
const loadingSummary = ref(false)
const summary = ref<ExportSummary | null>(null)
const errorMessage = ref<string | null>(null)

const exportFocusLabel = computed(() => {
    const person = exportFocusId.value ? graphIndex.value.personById.get(exportFocusId.value) : null
    if (!person) return 'Select focus person…'
    return person.birthYear ? `${person.displayName} (${person.birthYear})` : person.displayName
})

function handleFocusConfirm(personId: string | null): void {
    if (personId) exportFocusId.value = personId
    focusPickerOpen.value = false
}

const includedStoriesCount = computed(() => {
    if (!summary.value) return 0
    return includeDrafts.value
        ? summary.value.publishedStoriesCount + summary.value.draftStoriesCount
        : summary.value.publishedStoriesCount
})

const estimatedBytes = computed(() => {
    if (!summary.value) return 0
    return includeAttachments.value
        ? summary.value.estimatedWithAttachmentsBytes
        : summary.value.estimatedTextOnlyBytes
})

const isLargeExport = computed(() => estimatedBytes.value > 50 * 1024 * 1024)

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function fetchSummary(): Promise<void> {
    loadingSummary.value = true
    errorMessage.value = null
    try {
        const res = await fetch(
            `/api/genealogy/export/summary?includeDrafts=${includeDrafts.value ? 'true' : 'false'}`,
        )
        const data = (await res.json().catch(() => ({}))) as {
            summary?: ExportSummary
            error?: string
        }
        if (!res.ok || !data.summary) {
            throw new Error(data.error || 'Failed to load export summary')
        }
        summary.value = data.summary
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to load export summary'
    } finally {
        loadingSummary.value = false
    }
}

function handleDownload(): void {
    const params = new URLSearchParams()
    if (title.value.trim()) params.set('title', title.value.trim())
    if (exportFocusId.value) params.set('focusPersonId', exportFocusId.value)
    params.set('includeAttachments', includeAttachments.value ? 'true' : 'false')
    params.set('includeDrafts', includeDrafts.value ? 'true' : 'false')

    const url = `/api/genealogy/export/html?${params.toString()}`
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = ''
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    emit('close')
}

watch(people, () => {
    if (!exportFocusId.value) {
        exportFocusId.value = resolveDefaultExportFocusId()
    }
})

watch(includeDrafts, () => {
    void fetchSummary()
})

onMounted(() => {
    void fetchSummary()
})
</script>

<template>
    <ModalShell title="Export Self-Contained Family Archive" @close="emit('close')">
        <template #header>
            <div>
                <h2 class="text-lg font-semibold tracking-tight text-gemini-text">
                    Export Self-Contained Family Archive
                </h2>
                <p class="mt-0.5 text-xs text-gemini-subtext">
                    Generates a single offline .html document (Timeline, Tree, Directory, Stories, and embedded JSON backup) for your digital vault.
                </p>
            </div>
        </template>

        <template #body>
            <div class="flex flex-col gap-5">
                <p
                    v-if="errorMessage"
                    class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm font-medium text-gemini-purple"
                >
                    {{ errorMessage }}
                </p>

                <!-- Archive Metadata -->
                <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                        Archive Title
                        <BaseInput v-model="title" placeholder="Park & Guenzel Family Archive" />
                    </label>

                    <div class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext">
                        <span>Default Focus Person</span>
                        <BaseButton
                            variant="secondary"
                            class="w-full !justify-start"
                            @click="focusPickerOpen = true"
                        >
                            <Crosshair class="h-4 w-4 shrink-0 text-gemini-blue" />
                            <span class="truncate">{{ exportFocusLabel }}</span>
                        </BaseButton>
                    </div>
                </div>

                <GenealogyPersonPickerModal
                    v-if="focusPickerOpen"
                    title="Select Default Focus Person"
                    :people="people"
                    :selected-id="exportFocusId || null"
                    @close="focusPickerOpen = false"
                    @confirm="handleFocusConfirm"
                />

                <!-- Options -->
                <div class="flex flex-col gap-3 rounded-2xl border border-gemini-border bg-gemini-surface p-4">
                    <label class="flex cursor-pointer items-start gap-3 text-sm text-gemini-text">
                        <input
                            v-model="includeAttachments"
                            type="checkbox"
                            class="mt-1 h-4 w-4 accent-gemini-blue"
                        />
                        <span>
                            <span class="font-medium">Include story images &amp; attachments inline</span>
                            <span class="block text-xs text-gemini-subtext">
                                Base64-embeds uploaded photos and documents directly inside the .html file so everything opens offline. Uncheck for a lightweight text-only export.
                            </span>
                        </span>
                    </label>

                    <label class="flex cursor-pointer items-start gap-3 text-sm text-gemini-text">
                        <input
                            v-model="includeDrafts"
                            type="checkbox"
                            class="mt-1 h-4 w-4 accent-gemini-blue"
                        />
                        <span>
                            <span class="font-medium">Include Draft stories</span>
                            <span class="block text-xs text-gemini-subtext">
                                Off by default so unfinished drafts stay out of the vault snapshot.
                            </span>
                        </span>
                    </label>
                </div>

                <!-- Summary Preview -->
                <div
                    v-if="summary"
                    class="rounded-2xl border border-gemini-border bg-gemini-card p-4 text-xs text-gemini-subtext"
                >
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span>
                            <strong class="text-gemini-text">{{ summary.peopleCount }}</strong> people •
                            <strong class="text-gemini-text">{{ summary.unionsCount }}</strong> unions •
                            <strong class="text-gemini-text">{{ includedStoriesCount }}</strong>
                            {{ includedStoriesCount === 1 ? 'story' : 'stories' }}
                            <template v-if="!includeDrafts && summary.draftStoriesCount > 0">
                                ({{ summary.draftStoriesCount }} draft excluded)
                            </template>
                            •
                            <strong class="text-gemini-text">{{ summary.attachmentsCount }}</strong>
                            attachments
                        </span>
                        <span class="font-semibold text-gemini-text">
                            Est. size: ~{{ formatBytes(estimatedBytes) }}
                        </span>
                    </div>

                    <p v-if="isLargeExport" class="mt-2 font-medium text-gemini-purple">
                        Estimated file size exceeds 50 MB. Consider unchecking inline attachments for faster browser loading.
                    </p>
                </div>

                <div class="flex items-center justify-end gap-2 pt-2">
                    <BaseButton variant="secondary" @click="emit('close')">
                        Cancel
                    </BaseButton>
                    <BaseButton variant="primary" :disabled="loadingSummary" @click="handleDownload">
                        <Download class="h-4 w-4" />
                        Download .html Archive
                    </BaseButton>
                </div>
            </div>
        </template>
    </ModalShell>
</template>
