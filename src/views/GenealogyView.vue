<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
    BookOpen,
    Clock3,
    Crosshair,
    Download,
    GitFork,
    RefreshCw,
    Users,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import GenealogyManageView from '@/components/genealogy/GenealogyManageView.vue'
import GenealogyStoriesView from '@/components/genealogy/GenealogyStoriesView.vue'
import GenealogyTimelineView from '@/components/genealogy/GenealogyTimelineView.vue'
import GenealogyTreeView from '@/components/genealogy/GenealogyTreeView.vue'
import GenealogyPersonInspector from '@/components/genealogy/GenealogyPersonInspector.vue'
import GenealogyPersonEditorModal from '@/components/genealogy/GenealogyPersonEditorModal.vue'
import GenealogyPersonPickerModal from '@/components/genealogy/GenealogyPersonPickerModal.vue'
import GenealogyExportModal from '@/components/genealogy/GenealogyExportModal.vue'
import { useGenealogy } from '@/composables/useGenealogy'

type GenealogyTab = 'manage' | 'stories' | 'timeline' | 'tree'

const VALID_TABS: GenealogyTab[] = ['manage', 'stories', 'timeline', 'tree']

const route = useRoute()
const router = useRouter()

const {
    people,
    unions,
    stories,
    graphIndex,
    loading,
    loaded,
    error,
    selectedPersonId,
    focusPersonId,
    loadGraph,
} = useGenealogy()

const activeTab = computed<GenealogyTab>(() => {
    const raw = typeof route.params.tab === 'string' ? route.params.tab : 'manage'
    return VALID_TABS.includes(raw as GenealogyTab) ? (raw as GenealogyTab) : 'manage'
})

const editorOpen = ref(false)
const editingPersonId = ref<string | null>(null)
const pendingStoryId = ref<string | null>(null)
const exportOpen = ref(false)
const focusPickerOpen = ref(false)

const focusPersonLabel = computed(() => {
    const person = focusPersonId.value ? graphIndex.value.personById.get(focusPersonId.value) : null
    if (!person) return 'Select Focus Person…'
    return person.birthYear ? `${person.displayName} (${person.birthYear})` : person.displayName
})

function handleFocusConfirm(personId: string | null): void {
    if (personId) focusPersonId.value = personId
    focusPickerOpen.value = false
}

function switchTab(tab: GenealogyTab): void {
    void router.push(tab === 'manage' ? '/genealogy' : `/genealogy/${tab}`)
}

function openAddPerson(): void {
    editingPersonId.value = null
    editorOpen.value = true
}

function openEditPerson(id: string): void {
    editingPersonId.value = id
    editorOpen.value = true
}

function handlePersonSaved(id: string): void {
    editorOpen.value = false
    selectedPersonId.value = id
}

function handlePersonDeleted(): void {
    editorOpen.value = false
}

function handleOpenStory(storyId: string): void {
    pendingStoryId.value = storyId
    switchTab('stories')
}

onMounted(() => {
    if (!loaded.value) {
        void loadGraph()
    }
})
</script>

<template>
    <div class="flex min-h-full flex-col gap-6 bg-gemini-bg p-6 md:p-8">
        <!-- Module Header -->
        <header
            class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm lg:flex-row lg:items-center lg:justify-between"
        >
            <div>
                <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                    Genealogy
                </h1>
                <p class="mt-1 text-sm text-gemini-subtext">
                    {{ people.length }} family members • {{ unions.length }} unions •
                    {{ stories.length }} stories
                </p>
            </div>

            <div class="flex flex-wrap items-center gap-3">
                <div class="flex items-center gap-2 text-xs font-medium text-gemini-subtext">
                    <span>Focus Person</span>
                    <BaseButton variant="secondary" @click="focusPickerOpen = true">
                        <Crosshair class="h-4 w-4 text-gemini-blue" />
                        {{ focusPersonLabel }}
                    </BaseButton>
                </div>

                <BaseButton variant="secondary" @click="exportOpen = true">
                    <Download class="h-4 w-4" />
                    Export Archive
                </BaseButton>

                <BaseButton :disabled="loading" @click="loadGraph()">
                    <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />
                    Refresh
                </BaseButton>
            </div>
        </header>

        <!-- Sub-navigation Tabs -->
        <nav class="flex flex-wrap items-center gap-2" aria-label="Genealogy views">
            <BaseButton
                :variant="activeTab === 'manage' ? 'primary' : 'secondary'"
                @click="switchTab('manage')"
            >
                <Users class="h-4 w-4" />
                Manage
            </BaseButton>
            <BaseButton
                :variant="activeTab === 'stories' ? 'primary' : 'secondary'"
                @click="switchTab('stories')"
            >
                <BookOpen class="h-4 w-4" />
                Stories
            </BaseButton>
            <BaseButton
                :variant="activeTab === 'timeline' ? 'primary' : 'secondary'"
                @click="switchTab('timeline')"
            >
                <Clock3 class="h-4 w-4" />
                Timeline
            </BaseButton>
            <BaseButton
                :variant="activeTab === 'tree' ? 'primary' : 'secondary'"
                @click="switchTab('tree')"
            >
                <GitFork class="h-4 w-4" />
                Tree
            </BaseButton>
        </nav>

        <!-- Error Banner -->
        <div
            v-if="error"
            class="rounded-2xl border border-gemini-border bg-gemini-surface px-5 py-4 text-sm font-medium text-gemini-purple"
        >
            {{ error }}
        </div>

        <!-- Main Workspace + Shared Inspector Drawer -->
        <div class="grid flex-1 grid-cols-1 gap-6 xl:grid-cols-12">
            <div :class="selectedPersonId ? 'xl:col-span-8' : 'xl:col-span-12'">
                <GenealogyManageView
                    v-if="activeTab === 'manage'"
                    @select-person="selectedPersonId = $event"
                    @edit-person="openEditPerson"
                    @add-person="openAddPerson"
                />

                <GenealogyStoriesView
                    v-else-if="activeTab === 'stories'"
                    :initial-story-id="pendingStoryId"
                    @select-person="selectedPersonId = $event"
                    @clear-initial-story="pendingStoryId = null"
                />

                <GenealogyTimelineView
                    v-else-if="activeTab === 'timeline'"
                    @select-person="selectedPersonId = $event"
                />

                <GenealogyTreeView
                    v-else
                    @select-person="selectedPersonId = $event"
                    @set-focus="focusPersonId = $event"
                />
            </div>

            <div v-if="selectedPersonId" class="xl:col-span-4">
                <GenealogyPersonInspector
                    :person-id="selectedPersonId"
                    @close="selectedPersonId = null"
                    @select-person="selectedPersonId = $event"
                    @edit-person="openEditPerson"
                    @set-focus="focusPersonId = $event"
                    @open-story="handleOpenStory"
                />
            </div>
        </div>

        <!-- Person Create / Edit Modal -->
        <GenealogyPersonEditorModal
            v-if="editorOpen"
            :person-id="editingPersonId"
            @close="editorOpen = false"
            @saved="handlePersonSaved"
            @deleted="handlePersonDeleted"
        />

        <!-- Focus Person Picker Modal -->
        <GenealogyPersonPickerModal
            v-if="focusPickerOpen"
            title="Select Focus Person"
            :people="people"
            :selected-id="focusPersonId"
            @close="focusPickerOpen = false"
            @confirm="handleFocusConfirm"
        />

        <!-- Self-Contained HTML Archive Export Modal -->
        <GenealogyExportModal
            v-if="exportOpen"
            @close="exportOpen = false"
        />
    </div>
</template>
