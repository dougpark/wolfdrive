<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { MdEditor, MdPreview } from 'md-editor-v3'
import 'md-editor-v3/lib/preview.css'
import 'md-editor-v3/lib/style.css'
import { Check, ChevronLeft, ChevronRight, Copy, Download, Eye, File, FileCode2, Loader2, Lock, Pencil, Save, X } from 'lucide-vue-next'
import FileActionsMenu from '@/components/common/FileActionsMenu.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SubtitlePreview from '@/components/viewers/SubtitlePreview.vue'
import { rewriteMarkdownImageLinks } from '@/services/markdownAssets'
import type { MediaFile } from '@/types/media'

const EpubPreview = defineAsyncComponent(() => import('@/components/viewers/EpubPreview.vue'))

const KINDLE_DRM_EXTENSIONS = new Set(['azw', 'azw3'])
const SUBTITLE_EXTENSIONS = new Set(['srt', 'vtt'])

const props = defineProps<{
    file: MediaFile
    isDark: boolean
    isMarkdown: boolean
    isText: boolean
    isTextLoading: boolean
    textContent: string
    hasPrevious: boolean
    hasNext: boolean
    streamUrl?: string
    initialEdit?: boolean
}>()

const emit = defineEmits<{
    (e: 'close'): void
    (e: 'previous'): void
    (e: 'next'): void
    (e: 'content-updated', content: string): void
    (e: 'renamed', payload: { filename: string; relativePath: string }): void
    /** Bubbled up from the active viewer when the preview closes. */
    (e: 'progress', payload: Record<string, unknown> & { fileId: string }): void
}>()

const rootEl = ref<HTMLElement | null>(null)
const markdownViewMode = ref<'preview' | 'raw' | 'edit'>('preview')
const markdownCopied = ref(false)
const localContent = ref(props.textContent)
const editDraft = ref(props.textContent)
const isSaving = ref(false)
const saveError = ref('')
const justSaved = ref(false)

// Inline rename state (writable library docs only)
const isRenaming = ref(false)
const renameDraft = ref('')
const isSavingRename = ref(false)
const renameError = ref('')

function startInlineRename() {
    if (!canEditMarkdown.value) return
    renameDraft.value = props.file.filename.replace(/\.(md|markdown|txt)$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')
    renameError.value = ''
    isRenaming.value = true
}

function cancelInlineRename() {
    isRenaming.value = false
    renameError.value = ''
}

async function submitInlineRename() {
    const nextName = renameDraft.value.trim()
    if (!nextName || isSavingRename.value) return
    isSavingRename.value = true
    renameError.value = ''
    try {
        const res = await fetch(`/api/files/${encodeURIComponent(props.file.id)}/rename`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: nextName, updateFrontmatter: true }),
        })
        const data = await res.json().catch(() => ({})) as {
            filename?: string
            relativePath?: string
            updatedContent?: string
            error?: string
        }
        if (!res.ok) throw new Error(data.error || `Rename failed (${res.status})`)
        if (data.filename && data.relativePath) {
            props.file.filename = data.filename
            props.file.relativePath = data.relativePath
            emit('renamed', { filename: data.filename, relativePath: data.relativePath })
        }
        if (typeof data.updatedContent === 'string') {
            localContent.value = data.updatedContent
            editDraft.value = data.updatedContent
            emit('content-updated', data.updatedContent)
        }
        isRenaming.value = false
    } catch (err) {
        renameError.value = err instanceof Error ? err.message : 'Rename failed'
    } finally {
        isSavingRename.value = false
    }
}

const canEditMarkdown = computed(() =>
    props.isMarkdown && Boolean(props.file.isWritable) && !props.streamUrl,
)
const hasUnsavedChanges = computed(() =>
    markdownViewMode.value === 'edit' && editDraft.value !== localContent.value,
)
const isKindleDrmFile = computed(() => KINDLE_DRM_EXTENSIONS.has(props.file.extension.toLowerCase()))
const isSubtitleFile = computed(() => SUBTITLE_EXTENSIONS.has(props.file.extension.toLowerCase()))
const isPdfFile = computed(() =>
    props.file.mediaCategory === 'pdf' ||
    props.file.extension.toLowerCase() === 'pdf' ||
    props.file.mimeType?.toLowerCase() === 'application/pdf',
)
const effectiveStreamUrl = computed(() => props.streamUrl || `/api/stream/${props.file.id}`)
const downloadUrl = computed(() => {
    const base = effectiveStreamUrl.value
    return base.includes('?') ? `${base}&download=1` : `${base}?download=1`
})
const renderedMarkdown = computed(() =>
    props.isMarkdown ? rewriteMarkdownImageLinks(localContent.value, props.file.id) : localContent.value,
)

function downloadFile() {
    const link = document.createElement('a')
    link.href = downloadUrl.value
    link.download = props.file.filename
    document.body.append(link)
    link.click()
    link.remove()
}

watch(() => props.textContent, (val) => {
    localContent.value = val
    if (markdownViewMode.value !== 'edit') {
        editDraft.value = val
    }
})

watch(() => props.file.id, () => {
    markdownViewMode.value = props.initialEdit && canEditMarkdown.value ? 'edit' : 'preview'
    markdownCopied.value = false
    saveError.value = ''
    justSaved.value = false
    localContent.value = props.textContent
    editDraft.value = props.textContent
}, { immediate: true })

function enterEditMode() {
    if (!canEditMarkdown.value) return
    editDraft.value = localContent.value
    saveError.value = ''
    markdownViewMode.value = 'edit'
}

async function saveMarkdownChanges() {
    if (!canEditMarkdown.value || isSaving.value) return
    isSaving.value = true
    saveError.value = ''
    try {
        const res = await fetch(`/api/files/${encodeURIComponent(props.file.id)}/content`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: editDraft.value }),
        })
        const data = await res.json().catch(() => ({})) as { error?: string }
        if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`)
        localContent.value = editDraft.value
        emit('content-updated', editDraft.value)
        justSaved.value = true
        setTimeout(() => { justSaved.value = false }, 2000)
    } catch (err) {
        saveError.value = err instanceof Error ? err.message : 'Failed to save document'
    } finally {
        isSaving.value = false
    }
}

async function handleEditorUploadImg(files: File[], callback: (urls: string[]) => void) {
    if (!canEditMarkdown.value || files.length === 0) return
    const uploadedRefs: string[] = []
    for (const f of files) {
        try {
            const form = new FormData()
            form.append('file', f)
            const res = await fetch(`/api/files/${encodeURIComponent(props.file.id)}/attachments`, {
                method: 'POST',
                body: form,
            })
            if (!res.ok) continue
            const data = await res.json() as { relativeRef?: string }
            if (data.relativeRef) uploadedRefs.push(data.relativeRef)
        } catch {
            // ignore individual upload failure
        }
    }
    if (uploadedRefs.length > 0) {
        callback(uploadedRefs)
    }
}

async function copyMarkdownSource() {
    try {
        await navigator.clipboard.writeText(localContent.value)
        markdownCopied.value = true
        setTimeout(() => { markdownCopied.value = false }, 1800)
    } catch {
        // Ignore clipboard denial
    }
}

function handleMarkdownClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    if (!href || href.startsWith('#')) return

    if (href.includes('/open-attachment?')) {
        event.preventDefault()
        // Same-origin tab without noopener so Esc / X (window.close()) closes the tab cleanly
        window.open(anchor.href, '_blank')
    } else if (/^https?:\/\//i.test(href)) {
        event.preventDefault()
        window.open(anchor.href, '_blank', 'noopener,noreferrer')
    }
}

function handleKeydown(event: KeyboardEvent) {
    if (isRenaming.value) {
        if (event.key === 'Escape') {
            event.preventDefault()
            cancelInlineRename()
        }
        return
    }
    if (markdownViewMode.value === 'edit') {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            void saveMarkdownChanges()
        }
        return
    }

    if (event.key === 'Escape') {
        emit('close')
    } else if (event.key === 'ArrowLeft') {
        emit('previous')
    } else if (event.key === 'ArrowRight') {
        emit('next')
    } else if ((event.code === 'Space' || event.key === ' ') && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (props.file.mediaCategory === 'video' || props.file.mediaCategory === 'audio') return
        const target = event.target
        if (target instanceof HTMLElement) {
            const tag = target.tagName
            if (target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A') {
                return
            }
        }
        event.preventDefault()
        emit('close')
    }
}

onMounted(() => {
    rootEl.value?.focus()
})
</script>

<template>
    <div ref="rootEl" class="fixed inset-0 z-50 flex h-screen w-screen flex-col bg-gemini-bg text-gemini-text"
        role="dialog" aria-modal="true" :aria-label="`Preview ${props.file.filename}`" tabindex="-1"
        @keydown="handleKeydown">
        <header class="flex shrink-0 items-center justify-between gap-4 border-b border-gemini-border px-6 py-4">
            <div class="min-w-0 flex-1">
                <form v-if="isRenaming" class="flex flex-wrap items-center gap-2" @submit.prevent="submitInlineRename">
                    <input
                        v-model="renameDraft"
                        type="text"
                        aria-label="New document name"
                        placeholder="New document title"
                        class="w-full max-w-sm rounded-xl border border-gemini-blue bg-gemini-card px-3 py-1.5 text-sm font-medium text-gemini-text focus:outline-none"
                    />
                    <BaseButton type="submit" variant="primary" class="px-3 py-1.5 text-xs" :disabled="isSavingRename || !renameDraft.trim()">
                        {{ isSavingRename ? 'Renaming…' : 'Save' }}
                    </BaseButton>
                    <BaseButton variant="secondary" class="px-3 py-1.5 text-xs" :disabled="isSavingRename" @click="cancelInlineRename">
                        Cancel
                    </BaseButton>
                    <span v-if="renameError" class="text-xs text-rose-600 dark:text-rose-400">{{ renameError }}</span>
                </form>
                <template v-else>
                    <div class="flex items-center gap-1.5">
                        <h2 class="truncate text-base font-semibold">{{ props.file.filename }}</h2>
                        <button
                            v-if="canEditMarkdown"
                            type="button"
                            class="shrink-0 cursor-pointer rounded-lg p-1 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
                            title="Rename document"
                            aria-label="Rename document"
                            @click="startInlineRename"
                        >
                            <Pencil class="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <p class="truncate text-xs text-gemini-subtext">{{ props.file.relativePath }}</p>
                </template>
            </div>
            <div class="flex shrink-0 items-center gap-1">
                <FileActionsMenu :file="props.file" />
                <button type="button"
                    class="cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                    title="Close preview" @click="emit('close')">
                    <X class="h-5 w-5" />
                </button>
            </div>
        </header>

        <div class="relative min-h-0 flex-1 bg-gemini-surface">
            <button v-if="hasPrevious" type="button"
                class="absolute left-4 top-1/2 z-10 -translate-y-1/2 cursor-pointer rounded-full bg-gemini-card/90 p-3 text-gemini-text shadow-md transition-colors hover:bg-gemini-card"
                title="Previous file" @click="emit('previous')">
                <ChevronLeft class="h-5 w-5" />
            </button>
            <button v-if="hasNext" type="button"
                class="absolute right-4 top-1/2 z-10 -translate-y-1/2 cursor-pointer rounded-full bg-gemini-card/90 p-3 text-gemini-text shadow-md transition-colors hover:bg-gemini-card"
                title="Next file" @click="emit('next')">
                <ChevronRight class="h-5 w-5" />
            </button>

            <div class="h-full w-full p-4">
                <img v-if="props.file.mediaCategory === 'image'" :src="effectiveStreamUrl"
                    :alt="props.file.filename" class="h-full w-full object-contain" />
                <video v-else-if="props.file.mediaCategory === 'video'" :src="effectiveStreamUrl" controls
                    class="h-full w-full"></video>
                <audio v-else-if="props.file.mediaCategory === 'audio'" :src="effectiveStreamUrl" controls
                    class="h-full w-full"></audio>
                <div v-else-if="props.isMarkdown"
                    class="flex h-full flex-col overflow-hidden rounded-xl border border-gemini-border bg-gemini-card shadow-sm">
                    <div class="flex shrink-0 items-center justify-between gap-3 border-b border-gemini-border px-4 py-2.5">
                        <div class="flex items-center gap-1 rounded-xl bg-gemini-surface p-1 text-xs font-medium">
                            <BaseButton
                                class="border-0 px-3 py-1.5 text-xs shadow-none"
                                :class="markdownViewMode === 'preview'
                                    ? 'bg-gemini-card text-gemini-blue shadow-xs'
                                    : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                                @click="markdownViewMode = 'preview'"
                            >
                                <Eye class="h-3.5 w-3.5" />
                                Preview
                            </BaseButton>
                            <BaseButton
                                class="border-0 px-3 py-1.5 text-xs shadow-none"
                                :class="markdownViewMode === 'raw'
                                    ? 'bg-gemini-card text-gemini-blue shadow-xs'
                                    : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                                @click="markdownViewMode = 'raw'"
                            >
                                <FileCode2 class="h-3.5 w-3.5" />
                                Raw
                            </BaseButton>
                            <BaseButton
                                v-if="canEditMarkdown"
                                class="border-0 px-3 py-1.5 text-xs shadow-none"
                                :class="markdownViewMode === 'edit'
                                    ? 'bg-gemini-card text-gemini-blue shadow-xs'
                                    : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                                @click="enterEditMode"
                            >
                                <Pencil class="h-3.5 w-3.5" />
                                Edit
                            </BaseButton>
                        </div>

                        <div class="flex items-center gap-2">
                            <span v-if="saveError" class="text-xs text-rose-600 dark:text-rose-400">
                                {{ saveError }}
                            </span>
                            <span v-else-if="justSaved" class="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                Saved
                            </span>
                            <span v-else-if="hasUnsavedChanges" class="text-xs text-amber-600 dark:text-amber-400">
                                Unsaved changes
                            </span>

                            <BaseButton
                                v-if="markdownViewMode === 'edit'"
                                variant="primary"
                                class="px-3.5 py-1.5 text-xs"
                                :disabled="isSaving || !hasUnsavedChanges"
                                @click="saveMarkdownChanges"
                            >
                                <Loader2 v-if="isSaving" class="h-3.5 w-3.5 animate-spin" />
                                <Save v-else class="h-3.5 w-3.5" />
                                {{ isSaving ? 'Saving…' : 'Save' }}
                            </BaseButton>

                            <BaseButton v-else class="px-3 py-1.5 text-xs" @click="copyMarkdownSource">
                                <Check v-if="markdownCopied" class="h-3.5 w-3.5 text-gemini-blue" />
                                <Copy v-else class="h-3.5 w-3.5" />
                                {{ markdownCopied ? 'Copied' : 'Copy raw' }}
                            </BaseButton>
                        </div>
                    </div>
                    <div v-if="props.isTextLoading" class="min-h-0 flex-1 overflow-auto p-6 text-sm text-gemini-subtext">
                        Loading preview...
                    </div>
                    <div v-else-if="markdownViewMode === 'edit'" class="markdown-preview-shell min-h-0 flex-1 overflow-hidden">
                        <MdEditor
                            v-model="editDraft"
                            language="en-US"
                            previewTheme="github"
                            :theme="props.isDark ? 'dark' : 'light'"
                            style="height: 100%"
                            @onSave="saveMarkdownChanges"
                            @onUploadImg="handleEditorUploadImg"
                        />
                    </div>
                    <div v-else-if="markdownViewMode === 'raw'"
                        class="min-h-0 flex-1 overflow-auto overscroll-contain p-6 md:p-8">
                        <pre class="mx-auto max-w-4xl font-mono text-sm leading-relaxed text-gemini-text whitespace-pre-wrap">{{ localContent }}</pre>
                    </div>
                    <div v-else
                        class="markdown-preview-shell min-h-0 flex-1 overflow-auto overscroll-contain p-6 md:p-8"
                        @click="handleMarkdownClick">
                        <MdPreview :modelValue="renderedMarkdown" previewTheme="github"
                            :theme="props.isDark ? 'dark' : 'light'" />
                    </div>
                </div>
                <SubtitlePreview v-else-if="isSubtitleFile" :content="props.textContent"
                    :is-loading="props.isTextLoading" />
                <pre v-else-if="props.isText"
                    class="h-full overflow-auto overscroll-contain rounded-xl bg-gemini-surface p-4 font-mono text-sm text-gemini-text whitespace-pre-wrap">{{ props.isTextLoading ? 'Loading preview...' : props.textContent }}</pre>
                <EpubPreview v-else-if="props.file.mediaCategory === 'epub'" :url="effectiveStreamUrl"
                    :file-id="props.file.id" :isDark="props.isDark" @progress="(p) => emit('progress', p)" />
                <div v-else-if="isKindleDrmFile"
                    class="flex h-full w-full items-center justify-center rounded-xl border border-gemini-border bg-gemini-card p-8">
                    <div class="max-w-md text-center space-y-3">
                        <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gemini-surface text-gemini-subtext">
                            <Lock class="h-6 w-6" />
                        </div>
                        <h3 class="text-lg font-semibold tracking-tight text-gemini-text">
                            This file has DRM and can't be viewed
                        </h3>
                        <p class="text-sm leading-relaxed text-gemini-subtext">
                            Kindle <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-xs text-gemini-text">.{{ props.file.extension.toLowerCase() }}</code>
                            files are protected by DRM and cannot be previewed in WolfDrive. You can still download the file from the actions menu above.
                        </p>
                    </div>
                </div>
                <iframe v-else-if="isPdfFile" :src="effectiveStreamUrl" :title="props.file.filename"
                    class="h-full w-full rounded-xl border border-gemini-border bg-gemini-card"
                    style="color-scheme: light"></iframe>
                <div v-else
                    class="flex h-full w-full items-center justify-center rounded-xl border border-gemini-border bg-gemini-card p-8">
                    <div class="max-w-md text-center space-y-4">
                        <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gemini-surface text-gemini-subtext">
                            <File class="h-6 w-6" />
                        </div>
                        <div class="space-y-2">
                            <h3 class="text-lg font-semibold tracking-tight text-gemini-text">
                                Preview not supported
                            </h3>
                            <p class="text-sm leading-relaxed text-gemini-subtext">
                                <template v-if="props.file.extension">
                                    <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-xs text-gemini-text">.{{ props.file.extension.toLowerCase() }}</code>
                                    files cannot be previewed in the browser.
                                </template>
                                <template v-else>
                                    This file type cannot be previewed in the browser.
                                </template>
                            </p>
                        </div>
                        <div class="pt-1">
                            <BaseButton variant="primary" @click="downloadFile">
                                <Download class="h-4 w-4" />
                                <span>Download file</span>
                            </BaseButton>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.markdown-preview-shell :deep(.md-editor),
.markdown-preview-shell :deep(.md-editor-dark) {
    --md-color: var(--color-gemini-text);
    --md-hover-color: var(--color-gemini-text);
    --md-bk-color: var(--color-gemini-card);
    --md-bk-color-outstand: var(--color-gemini-surface);
    --md-bk-hover-color: var(--color-gemini-surface);
    --md-border-color: var(--color-gemini-border);
    --md-border-hover-color: var(--color-gemini-border);
    --md-border-active-color: var(--color-gemini-blue);
    --md-scrollbar-bg-color: var(--color-gemini-surface);
    --md-scrollbar-thumb-color: var(--color-gemini-border);
    --md-scrollbar-thumb-hover-color: var(--color-gemini-subtext);
    --md-scrollbar-thumb-active-color: var(--color-gemini-subtext);
    min-height: 100%;
    background-color: var(--color-gemini-card);
    border: 0;
    color: var(--color-gemini-text);
    font-family: Inter, Roboto, sans-serif;
}

.markdown-preview-shell :deep(.md-editor-preview-wrapper) {
    min-height: 100%;
}

.markdown-preview-shell :deep(.md-editor-preview) {
    box-sizing: border-box;
    width: 100%;
    max-width: 920px;
    margin: 0 auto;
    min-height: 100%;
    padding: 0;
    color: var(--color-gemini-text);
    line-height: 1.6;
    word-break: normal;
    overflow-wrap: anywhere;
}

.markdown-preview-shell :deep(.md-editor-preview h1),
.markdown-preview-shell :deep(.md-editor-preview h2),
.markdown-preview-shell :deep(.md-editor-preview h3),
.markdown-preview-shell :deep(.md-editor-preview h4),
.markdown-preview-shell :deep(.md-editor-preview h5),
.markdown-preview-shell :deep(.md-editor-preview h6) {
    color: var(--color-gemini-text);
    font-weight: 600;
    letter-spacing: 0;
}

.markdown-preview-shell :deep(.md-editor-preview p),
.markdown-preview-shell :deep(.md-editor-preview li),
.markdown-preview-shell :deep(.md-editor-preview blockquote) {
    color: var(--color-gemini-text);
}

.markdown-preview-shell :deep(.md-editor-preview a) {
    color: var(--color-gemini-blue);
}

.markdown-preview-shell :deep(.md-editor-preview code),
.markdown-preview-shell :deep(.md-editor-preview pre) {
    background-color: var(--color-gemini-surface);
    color: var(--color-gemini-text);
}
</style>
