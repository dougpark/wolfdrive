<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { basicSetup, EditorView } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
    ArrowLeft,
    ExternalLink,
    FileText,
    Paperclip,
    Plus,
    Save,
    Trash2,
    Upload,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import GenealogyEditorToolbar from './GenealogyEditorToolbar.vue'
import { useGenealogy } from '@/composables/useGenealogy'
import {
    applyMarkdownCommand,
    renderGenealogyMarkdown,
    type MarkdownCommand,
} from '@/services/genealogyMarkdown'
import type { GenealogyAttachment } from '@/types/genealogy'

const props = defineProps<{
    storyId: string
}>()

const emit = defineEmits<{
    back: []
    deleted: [storyId: string]
    selectPerson: [personId: string]
}>()

const {
    people,
    graphIndex,
    fetchStory,
    updateStory,
    deleteStory,
    uploadAttachment,
    deleteAttachment,
} = useGenealogy()

const loading = ref(true)
const saving = ref(false)
const uploading = ref(false)
const dirty = ref(false)
const showPreview = ref(false)
const confirmingDelete = ref(false)
const errorMessage = ref<string | null>(null)
const statusMessage = ref<string | null>(null)

const title = ref('')
const slug = ref('')
const eventDate = ref('')
const isDraft = ref(true)
const bodyMd = ref('')
const linkedPersonIds = ref<string[]>([])
const attachments = ref<GenealogyAttachment[]>([])
const updatedAt = ref<string | null>(null)
const personPickerId = ref('')

const editorHost = ref<HTMLElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
let editorView: EditorView | null = null

const renderedPreview = computed(() => renderGenealogyMarkdown(bodyMd.value))

const availablePeople = computed(() =>
    people.value
        .filter((p) => !linkedPersonIds.value.includes(p.id))
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
)

const linkedPeople = computed(() =>
    linkedPersonIds.value
        .map((id) => graphIndex.value.personById.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
)

function markDirty(): void {
    dirty.value = true
    statusMessage.value = null
}

function insertAtCursor(text: string): void {
    if (!editorView) {
        bodyMd.value = `${bodyMd.value}\n${text}`
        markDirty()
        return
    }
    const { from, to } = editorView.state.selection.main
    editorView.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
    })
    editorView.focus()
}

async function handleUploadFiles(files: File[]): Promise<void> {
    if (!files.length) return
    uploading.value = true
    errorMessage.value = null
    try {
        for (const file of files) {
            const result = await uploadAttachment({ file, storyId: props.storyId })
            attachments.value = [result.attachment, ...attachments.value]
            insertAtCursor(`${result.snippet}\n`)
        }
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Upload failed'
    } finally {
        uploading.value = false
    }
}

function onFileInputChange(event: Event): void {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    void handleUploadFiles(files)
}

function mountEditor(initialDoc: string): void {
    if (editorView) {
        editorView.destroy()
        editorView = null
    }
    if (!editorHost.value) return

    const updateListener = EditorView.updateListener.of((update) => {
        if (update.docChanged) {
            bodyMd.value = update.state.doc.toString()
            markDirty()
        }
    })

    const domHandlers = EditorView.domEventHandlers({
        paste(event) {
            const files = Array.from(event.clipboardData?.files ?? [])
            if (files.length > 0) {
                event.preventDefault()
                void handleUploadFiles(files)
                return true
            }
            return false
        },
        drop(event, view) {
            const files = Array.from(event.dataTransfer?.files ?? [])
            if (files.length === 0) return false
            event.preventDefault()
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
            if (pos != null) view.dispatch({ selection: { anchor: pos } })
            void handleUploadFiles(files)
            return true
        },
    })

    editorView = new EditorView({
        state: EditorState.create({
            doc: initialDoc,
            extensions: [
                basicSetup,
                markdown({ base: markdownLanguage }),
                EditorView.lineWrapping,
                updateListener,
                domHandlers,
            ],
        }),
        parent: editorHost.value,
    })
}

async function loadStoryDetail(): Promise<void> {
    loading.value = true
    errorMessage.value = null
    try {
        const story = await fetchStory(props.storyId)
        title.value = story.title
        slug.value = story.slug
        eventDate.value = story.eventDate ?? ''
        isDraft.value = story.isDraft
        bodyMd.value = story.bodyMd
        linkedPersonIds.value = [...story.personIds]
        attachments.value = [...story.attachments]
        updatedAt.value = story.updatedAt
        dirty.value = false
        confirmingDelete.value = false
        mountEditor(story.bodyMd)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to load story'
    } finally {
        loading.value = false
    }
}

async function handleSave(): Promise<void> {
    if (saving.value) return
    if (!title.value.trim()) {
        errorMessage.value = 'Story title is required.'
        return
    }
    saving.value = true
    errorMessage.value = null
    try {
        const updated = await updateStory(props.storyId, {
            title: title.value.trim(),
            slug: slug.value.trim() || undefined,
            bodyMd: bodyMd.value,
            eventDate: eventDate.value.trim() || null,
            isDraft: isDraft.value,
            personIds: linkedPersonIds.value,
        })
        slug.value = updated.slug
        updatedAt.value = updated.updatedAt
        dirty.value = false
        statusMessage.value = 'Saved'
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to save story'
    } finally {
        saving.value = false
    }
}

async function handleDeleteStory(): Promise<void> {
    saving.value = true
    errorMessage.value = null
    try {
        await deleteStory(props.storyId)
        dirty.value = false
        emit('deleted', props.storyId)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to delete story'
    } finally {
        saving.value = false
    }
}

async function handleDeleteAttachment(attId: string): Promise<void> {
    errorMessage.value = null
    try {
        await deleteAttachment(attId)
        attachments.value = attachments.value.filter((a) => a.id !== attId)
    } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : 'Failed to remove attachment'
    }
}

function addLinkedPerson(): void {
    if (!personPickerId.value) return
    if (!linkedPersonIds.value.includes(personPickerId.value)) {
        linkedPersonIds.value = [...linkedPersonIds.value, personPickerId.value]
        markDirty()
    }
    personPickerId.value = ''
}

function removeLinkedPerson(personId: string): void {
    linkedPersonIds.value = linkedPersonIds.value.filter((id) => id !== personId)
    markDirty()
}

function onCommand(name: MarkdownCommand): void {
    if (editorView) applyMarkdownCommand(editorView, name)
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (dirty.value) event.preventDefault()
}

watch(
    () => props.storyId,
    () => {
        void loadStoryDetail()
    },
)

onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
    void loadStoryDetail()
})

onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    editorView?.destroy()
})
</script>

<template>
    <div class="flex flex-col gap-5">
        <!-- Top Action Bar -->
        <div
            class="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm"
        >
            <div class="flex items-center gap-3">
                <BaseButton variant="secondary" @click="emit('back')">
                    <ArrowLeft class="h-4 w-4" />
                    All Stories
                </BaseButton>
                <span v-if="dirty" class="text-xs font-medium text-gemini-purple">
                    Unsaved changes
                </span>
                <span v-else-if="statusMessage" class="text-xs font-medium text-gemini-blue">
                    {{ statusMessage }}
                </span>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <template v-if="!confirmingDelete">
                    <BaseButton variant="secondary" @click="confirmingDelete = true">
                        <Trash2 class="h-4 w-4" />
                        Delete
                    </BaseButton>
                </template>
                <template v-else>
                    <BaseButton variant="primary" :disabled="saving" @click="handleDeleteStory">
                        Confirm Delete
                    </BaseButton>
                    <BaseButton variant="secondary" @click="confirmingDelete = false">
                        Cancel
                    </BaseButton>
                </template>

                <BaseButton variant="primary" :disabled="saving" @click="handleSave">
                    <Save class="h-4 w-4" />
                    {{ saving ? 'Saving…' : 'Save Story' }}
                </BaseButton>
            </div>
        </div>

        <p
            v-if="errorMessage"
            class="rounded-2xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm font-medium text-gemini-purple"
        >
            {{ errorMessage }}
        </p>

        <!-- Metadata Card -->
        <div
            class="grid grid-cols-1 gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm md:grid-cols-12"
        >
            <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext md:col-span-6">
                Story Title
                <BaseInput
                    :model-value="title"
                    placeholder="e.g. Summers in Abilene"
                    @update:model-value="title = $event; markDirty()"
                />
            </label>

            <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext md:col-span-3">
                Event Date (optional)
                <BaseInput
                    :model-value="eventDate"
                    placeholder="YYYY-MM-DD, YYYY-MM, or YYYY"
                    @update:model-value="eventDate = $event; markDirty()"
                />
            </label>

            <label class="flex flex-col gap-1.5 text-xs font-medium text-gemini-subtext md:col-span-3">
                Status
                <select
                    :value="isDraft ? 'draft' : 'published'"
                    class="w-full rounded-xl border border-gemini-border bg-gemini-card px-3 py-2.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                    @change="isDraft = ($event.target as HTMLSelectElement).value === 'draft'; markDirty()"
                >
                    <option value="draft">Draft</option>
                    <option value="published">Published</option>
                </select>
            </label>

            <!-- Linked Family Members -->
            <div class="flex flex-col gap-2 md:col-span-12">
                <span class="text-xs font-medium text-gemini-subtext">
                    Linked Family Members ({{ linkedPeople.length }})
                </span>
                <div class="flex flex-wrap items-center gap-2">
                    <div
                        v-for="person in linkedPeople"
                        :key="person.id"
                        class="inline-flex items-center gap-1.5 rounded-full border border-gemini-border bg-gemini-surface px-3 py-1 text-xs font-medium text-gemini-text"
                    >
                        <button
                            type="button"
                            class="cursor-pointer hover:text-gemini-blue"
                            @click="emit('selectPerson', person.id)"
                        >
                            {{ person.displayName }}
                        </button>
                        <button
                            type="button"
                            aria-label="Unlink person"
                            class="cursor-pointer text-gemini-subtext hover:text-gemini-text"
                            @click="removeLinkedPerson(person.id)"
                        >
                            <X class="h-3 w-3" />
                        </button>
                    </div>

                    <div class="flex items-center gap-2">
                        <select
                            v-model="personPickerId"
                            aria-label="Link family member"
                            class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-1.5 text-xs text-gemini-text focus:border-gemini-blue focus:outline-none"
                        >
                            <option value="">Link family member…</option>
                            <option v-for="p in availablePeople" :key="p.id" :value="p.id">
                                {{ p.displayName }}{{ p.birthYear ? ` (${p.birthYear})` : '' }}
                            </option>
                        </select>
                        <BaseButton
                            variant="secondary"
                            :disabled="!personPickerId"
                            class="px-3 py-1.5 text-xs"
                            @click="addLinkedPerson"
                        >
                            <Plus class="h-3.5 w-3.5" />
                            Link
                        </BaseButton>
                    </div>
                </div>
            </div>
        </div>

        <!-- Editor + Preview Card -->
        <div class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
            <GenealogyEditorToolbar
                :show-preview="showPreview"
                @command="onCommand"
                @toggle-preview="showPreview = !showPreview"
                @insert-text="insertAtCursor"
            />

            <p class="text-xs text-gemini-subtext">
                Tip: Paste or drag-and-drop images and documents directly into the editor to upload local attachments.
            </p>

            <div class="grid grid-cols-1 gap-4" :class="showPreview ? 'lg:grid-cols-2' : ''">
                <div
                    ref="editorHost"
                    class="genealogy-cm-host min-h-96 overflow-hidden rounded-2xl border border-gemini-border bg-gemini-bg"
                />

                <article
                    v-if="showPreview"
                    class="genealogy-md-preview min-h-96 overflow-y-auto rounded-2xl border border-gemini-border bg-gemini-surface p-6 text-sm leading-relaxed text-gemini-text"
                    v-html="renderedPreview"
                />
            </div>
        </div>

        <!-- Local Attachments Panel -->
        <div class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2">
                    <Paperclip class="h-4 w-4 text-gemini-subtext" />
                    <h3 class="text-sm font-semibold tracking-tight text-gemini-text">
                        Attachments ({{ attachments.length }})
                    </h3>
                </div>

                <div>
                    <input
                        ref="fileInput"
                        type="file"
                        multiple
                        class="hidden"
                        @change="onFileInputChange"
                    />
                    <BaseButton
                        variant="secondary"
                        :disabled="uploading"
                        @click="fileInput?.click()"
                    >
                        <Upload class="h-4 w-4" />
                        {{ uploading ? 'Uploading…' : 'Upload File' }}
                    </BaseButton>
                </div>
            </div>

            <div v-if="attachments.length > 0" class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div
                    v-for="att in attachments"
                    :key="att.id"
                    class="flex items-center gap-3 rounded-xl border border-gemini-border bg-gemini-surface p-3"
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
                        <div class="mt-1.5 flex flex-wrap items-center gap-2">
                            <BaseButton
                                variant="secondary"
                                class="px-2.5 py-1 text-xs"
                                @click="insertAtCursor(`${att.snippet}\n`)"
                            >
                                Insert
                            </BaseButton>
                            <a
                                :href="att.url"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1 text-xs font-medium text-gemini-blue hover:underline"
                            >
                                Open
                                <ExternalLink class="h-3 w-3" />
                            </a>
                        </div>
                    </div>

                    <BaseButton
                        variant="secondary"
                        aria-label="Delete attachment"
                        @click="handleDeleteAttachment(att.id)"
                    >
                        <Trash2 class="h-3.5 w-3.5" />
                    </BaseButton>
                </div>
            </div>

            <p v-else class="text-xs text-gemini-subtext">
                No files attached to this story yet. Upload files here or drop them onto the editor.
            </p>
        </div>
    </div>
</template>

<style scoped>
.genealogy-cm-host :deep(.cm-editor) {
    min-height: 24rem;
    font-size: 0.9rem;
}

.genealogy-cm-host :deep(.cm-focused) {
    outline: none;
}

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
    margin-bottom: 0.75rem;
}

.genealogy-md-preview :deep(ul),
.genealogy-md-preview :deep(ol) {
    margin-left: 1.25rem;
    margin-bottom: 0.75rem;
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
    background: var(--color-gemini-card);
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
