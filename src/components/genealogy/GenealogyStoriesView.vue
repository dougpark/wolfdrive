<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, Paperclip, Plus, Search, Users } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import GenealogyPersonPickerModal from './GenealogyPersonPickerModal.vue'
import GenealogyStoryEditor from './GenealogyStoryEditor.vue'
import GenealogyStoryReader from './GenealogyStoryReader.vue'
import { useGenealogy } from '@/composables/useGenealogy'

const props = defineProps<{
    initialStoryId?: string | null
}>()

const emit = defineEmits<{
    selectPerson: [personId: string]
    clearInitialStory: []
}>()

const { people, stories, graphIndex, createStory } = useGenealogy()

const activeStoryId = ref<string | null>(props.initialStoryId ?? null)
const storyMode = ref<'read' | 'edit'>('read')
const search = ref('')
const personFilter = ref('')
const personPickerOpen = ref(false)
const statusFilter = ref<'all' | 'published' | 'draft'>('all')
const creating = ref(false)
const createError = ref<string | null>(null)

watch(
    () => props.initialStoryId,
    (next) => {
        if (next) {
            activeStoryId.value = next
            storyMode.value = 'read'
        }
    },
)

const selectedFilterPersonName = computed(() =>
    personFilter.value
        ? (graphIndex.value.personById.get(personFilter.value)?.displayName ?? 'All Family Members')
        : 'All Family Members',
)

const filteredStories = computed(() => {
    const q = search.value.trim().toLowerCase()
    return stories.value.filter((story) => {
        if (statusFilter.value === 'published' && story.isDraft) return false
        if (statusFilter.value === 'draft' && !story.isDraft) return false
        if (personFilter.value && !story.personIds.includes(personFilter.value)) return false
        if (!q) return true
        return (
            story.title.toLowerCase().includes(q) ||
            story.excerpt.toLowerCase().includes(q) ||
            story.personIds.some((id) =>
                graphIndex.value.personById.get(id)?.displayName.toLowerCase().includes(q),
            )
        )
    })
})

function personNames(ids: string[]): string[] {
    return ids
        .map((id) => graphIndex.value.personById.get(id)?.displayName)
        .filter((name): name is string => Boolean(name))
}

async function handleCreateStory(): Promise<void> {
    creating.value = true
    createError.value = null
    try {
        const created = await createStory({
            title: 'Untitled Family Story',
            bodyMd: '',
            isDraft: true,
            personIds: personFilter.value ? [personFilter.value] : [],
        })
        activeStoryId.value = created.id
        storyMode.value = 'edit'
    } catch (err) {
        createError.value = err instanceof Error ? err.message : 'Failed to create story'
    } finally {
        creating.value = false
    }
}

function openStoryReader(storyId: string): void {
    activeStoryId.value = storyId
    storyMode.value = 'read'
}

function closeToList(): void {
    activeStoryId.value = null
    storyMode.value = 'read'
    emit('clearInitialStory')
}

function handlePersonFilterConfirm(personId: string | null): void {
    personFilter.value = personId ?? ''
    personPickerOpen.value = false
}
</script>

<template>
    <GenealogyStoryReader
        v-if="activeStoryId && storyMode === 'read'"
        :story-id="activeStoryId"
        @back="closeToList"
        @edit="storyMode = 'edit'"
        @select-person="emit('selectPerson', $event)"
    />

    <GenealogyStoryEditor
        v-else-if="activeStoryId && storyMode === 'edit'"
        :story-id="activeStoryId"
        @back="storyMode = 'read'"
        @deleted="closeToList"
        @select-person="emit('selectPerson', $event)"
    />

    <div v-else class="flex flex-col gap-5">
        <!-- Toolbar -->
        <div
            class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        >
            <div class="flex flex-1 flex-wrap items-center gap-3">
                <div class="relative min-w-60 flex-1">
                    <Search
                        class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext"
                    />
                    <BaseInput
                        v-model="search"
                        placeholder="Search stories by title, text, or family member…"
                        class="pl-9"
                    />
                </div>

                <BaseButton
                    variant="secondary"
                    aria-label="Filter by family member"
                    @click="personPickerOpen = true"
                >
                    <Users class="h-4 w-4 text-gemini-subtext" />
                    {{ selectedFilterPersonName }}
                </BaseButton>

                <select
                    v-model="statusFilter"
                    aria-label="Filter by status"
                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                >
                    <option value="all">All Statuses</option>
                    <option value="published">Published</option>
                    <option value="draft">Drafts</option>
                </select>
            </div>

            <BaseButton variant="primary" :disabled="creating" @click="handleCreateStory">
                <Plus class="h-4 w-4" />
                {{ creating ? 'Creating…' : 'New Story' }}
            </BaseButton>
        </div>

        <p
            v-if="createError"
            class="rounded-2xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm font-medium text-gemini-purple"
        >
            {{ createError }}
        </p>

        <!-- Story Cards -->
        <div v-if="filteredStories.length > 0" class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div
                v-for="story in filteredStories"
                :key="story.id"
                class="flex cursor-pointer flex-col justify-between gap-3 rounded-2xl border border-gemini-border bg-gemini-card p-5 transition-all hover:border-gemini-blue hover:shadow-md"
                @click="openStoryReader(story.id)"
            >
                <div>
                    <div class="flex items-start justify-between gap-2">
                        <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                            {{ story.title }}
                        </h3>
                        <span
                            class="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium"
                            :class="
                                story.isDraft
                                    ? 'bg-gemini-surface text-gemini-subtext'
                                    : 'bg-gemini-blue/10 text-gemini-blue'
                            "
                        >
                            {{ story.isDraft ? 'Draft' : 'Published' }}
                        </span>
                    </div>

                    <p
                        v-if="story.excerpt"
                        class="mt-2 line-clamp-3 text-sm leading-relaxed text-gemini-subtext"
                    >
                        {{ story.excerpt }}
                    </p>
                    <p v-else class="mt-2 text-xs italic text-gemini-subtext">
                        No content yet — click to open editor.
                    </p>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-gemini-subtext">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <Users class="h-3.5 w-3.5" />
                        <span v-if="personNames(story.personIds).length > 0">
                            {{ personNames(story.personIds).slice(0, 3).join(', ') }}
                            <template v-if="story.personIds.length > 3">
                                +{{ story.personIds.length - 3 }}
                            </template>
                        </span>
                        <span v-else>Unlinked</span>
                    </div>

                    <div class="flex items-center gap-3">
                        <span v-if="story.eventDate">{{ story.eventDate }}</span>
                        <span v-if="story.attachmentCount > 0" class="inline-flex items-center gap-1">
                            <Paperclip class="h-3.5 w-3.5" />
                            {{ story.attachmentCount }}
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <div
            v-else
            class="flex flex-col items-center gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-12 text-center shadow-sm"
        >
            <BookOpen class="h-8 w-8 text-gemini-subtext" />
            <p class="text-sm font-medium text-gemini-text">No stories yet</p>
            <p class="max-w-md text-xs text-gemini-subtext">
                Write family memories, biographical essays, or historical notes in Markdown, attach photos or documents, and link them to one or more relatives.
            </p>
            <BaseButton variant="primary" :disabled="creating" @click="handleCreateStory">
                <Plus class="h-4 w-4" />
                Write First Story
            </BaseButton>
        </div>

        <GenealogyPersonPickerModal
            v-if="personPickerOpen"
            title="Filter Stories by Family Member"
            :people="people"
            :selected-id="personFilter || null"
            allow-clear
            clear-label="All Family Members"
            @close="personPickerOpen = false"
            @confirm="handlePersonFilterConfirm"
        />
    </div>
</template>
