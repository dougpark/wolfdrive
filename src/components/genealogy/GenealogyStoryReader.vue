<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
    ArrowLeft,
    Calendar,
    ExternalLink,
    FileText,
    Paperclip,
    Pencil,
    Users,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import { renderGenealogyMarkdown } from '@/services/genealogyMarkdown'
import type { GenealogyStoryDetail } from '@/types/genealogy'

const props = defineProps<{
    storyId: string
}>()

const emit = defineEmits<{
    back: []
    edit: [storyId: string]
    selectPerson: [personId: string]
}>()

const { graphIndex, fetchStory } = useGenealogy()

const loading = ref(true)
const errorMessage = ref<string | null>(null)
const story = ref<GenealogyStoryDetail | null>(null)

const renderedHtml = computed(() =>
    story.value?.bodyMd.trim()
        ? renderGenealogyMarkdown(story.value.bodyMd)
        : '<p class="text-gemini-subtext italic">This story has no content yet. Click Edit Story to start writing.</p>',
)

const linkedPeople = computed(() =>
    (story.value?.personIds ?? [])
        .map((id) => graphIndex.value.personById.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
)

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function loadStory(): Promise<void> {
    loading.value = true
    errorMessage.value = null
    try {
        story.value = await fetchStory(props.storyId)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to load story'
    } finally {
        loading.value = false
    }
}

watch(
    () => props.storyId,
    () => {
        void loadStory()
    },
    { immediate: true },
)
</script>

<template>
    <div class="flex flex-col gap-5">
        <!-- Top Action Bar -->
        <div
            class="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm"
        >
            <BaseButton variant="secondary" @click="emit('back')">
                <ArrowLeft class="h-4 w-4" />
                Back to Stories
            </BaseButton>

            <BaseButton variant="primary" :disabled="loading || !story" @click="emit('edit', props.storyId)">
                <Pencil class="h-4 w-4" />
                Edit Story
            </BaseButton>
        </div>

        <p
            v-if="errorMessage"
            class="rounded-2xl border border-gemini-border bg-gemini-surface px-5 py-4 text-sm font-medium text-gemini-purple"
        >
            {{ errorMessage }}
        </p>

        <div
            v-else-if="loading"
            class="rounded-3xl border border-gemini-border bg-gemini-card p-8 text-sm text-gemini-subtext shadow-sm"
        >
            Loading story…
        </div>

        <template v-else-if="story">
            <!-- Reader Article Card -->
            <article class="flex flex-col gap-5 rounded-3xl border border-gemini-border bg-gemini-card p-8 shadow-sm">
                <header class="flex flex-col gap-3 border-b border-gemini-border pb-5">
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                            {{ story.title }}
                        </h1>
                        <span
                            class="shrink-0 rounded-full px-3 py-1 text-xs font-medium"
                            :class="story.isDraft
                                ? 'bg-gemini-surface text-gemini-subtext'
                                : 'bg-gemini-blue/10 text-gemini-blue'"
                        >
                            {{ story.isDraft ? 'Draft' : 'Published' }}
                        </span>
                    </div>

                    <div class="flex flex-wrap items-center gap-4 text-xs text-gemini-subtext">
                        <span v-if="story.eventDate" class="inline-flex items-center gap-1.5">
                            <Calendar class="h-3.5 w-3.5" />
                            {{ story.eventDate }}
                        </span>
                        <span v-if="linkedPeople.length > 0" class="inline-flex items-center gap-1.5">
                            <Users class="h-3.5 w-3.5" />
                            {{ linkedPeople.length }} linked
                            {{ linkedPeople.length === 1 ? 'person' : 'people' }}
                        </span>
                    </div>

                    <!-- Linked Family Member Chips -->
                    <div v-if="linkedPeople.length > 0" class="flex flex-wrap gap-2 pt-1">
                        <BaseButton
                            v-for="person in linkedPeople"
                            :key="person.id"
                            variant="secondary"
                            class="!rounded-full !px-3 !py-1 text-xs"
                            @click="emit('selectPerson', person.id)"
                        >
                            {{ person.displayName }}
                        </BaseButton>
                    </div>
                </header>

                <div
                    class="genealogy-md-preview text-base leading-relaxed text-gemini-text"
                    v-html="renderedHtml"
                />
            </article>

            <!-- Attachments (Read-only) -->
            <section
                v-if="story.attachments.length > 0"
                class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm"
            >
                <div class="flex items-center gap-2 text-sm font-semibold tracking-tight text-gemini-text">
                    <Paperclip class="h-4 w-4 text-gemini-blue" />
                    Attachments ({{ story.attachments.length }})
                </div>

                <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <a
                        v-for="att in story.attachments"
                        :key="att.id"
                        :href="att.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="flex items-center gap-3 rounded-xl border border-gemini-border bg-gemini-surface p-3 transition-colors hover:border-gemini-blue"
                    >
                        <img
                            v-if="att.kind === 'image'"
                            :src="att.url"
                            :alt="att.originalFilename"
                            class="h-14 w-14 shrink-0 rounded-lg object-cover"
                        />
                        <div
                            v-else
                            class="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-gemini-border bg-gemini-card text-gemini-subtext"
                        >
                            <FileText class="h-6 w-6" />
                        </div>

                        <div class="min-w-0 flex-1">
                            <p class="truncate text-sm font-medium text-gemini-text">
                                {{ att.originalFilename }}
                            </p>
                            <p class="text-xs text-gemini-subtext">
                                {{ formatBytes(att.sizeBytes) }} • {{ att.kind }}
                            </p>
                        </div>

                        <ExternalLink class="h-4 w-4 shrink-0 text-gemini-blue" />
                    </a>
                </div>
            </section>
        </template>
    </div>
</template>

<style scoped>
.genealogy-md-preview :deep(h1) {
    font-size: 1.5rem;
    font-weight: 600;
    margin-bottom: 0.75rem;
}

.genealogy-md-preview :deep(h2) {
    font-size: 1.25rem;
    font-weight: 600;
    margin-top: 1.25rem;
    margin-bottom: 0.5rem;
}

.genealogy-md-preview :deep(h3) {
    font-size: 1.05rem;
    font-weight: 600;
    margin-top: 1rem;
    margin-bottom: 0.5rem;
}

.genealogy-md-preview :deep(p) {
    margin-bottom: 0.85rem;
}

.genealogy-md-preview :deep(ul),
.genealogy-md-preview :deep(ol) {
    margin-left: 1.25rem;
    margin-bottom: 0.85rem;
    list-style-type: disc;
}

.genealogy-md-preview :deep(a) {
    color: var(--color-gemini-blue);
    text-decoration: underline;
}

.genealogy-md-preview :deep(img) {
    max-width: 100%;
    border-radius: 0.75rem;
    margin: 0.75rem 0;
}

.genealogy-md-preview :deep(table) {
    width: 100%;
    border-collapse: collapse;
    margin: 0.75rem 0;
}

.genealogy-md-preview :deep(th),
.genealogy-md-preview :deep(td) {
    border: 1px solid var(--color-gemini-border);
    padding: 0.5rem;
    text-align: left;
}

.genealogy-md-preview :deep(.genealogy-md-block) {
    border: 1px solid var(--color-gemini-border);
    border-left-width: 4px;
    border-radius: 0.75rem;
    padding: 0.75rem 1rem;
    margin: 0.75rem 0;
    background: var(--color-gemini-surface);
}

.genealogy-md-preview :deep(.genealogy-md-info) {
    border-left-color: var(--color-gemini-blue);
}

.genealogy-md-preview :deep(.genealogy-md-warning),
.genealogy-md-preview :deep(.genealogy-md-danger),
.genealogy-md-preview :deep(.genealogy-md-document) {
    border-left-color: var(--color-gemini-purple);
}

.genealogy-md-preview :deep(.genealogy-md-row) {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 0.75rem;
    border-left-width: 1px;
}
</style>
