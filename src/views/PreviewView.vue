<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTheme } from '@/composables/useTheme'
import { useFilePreview } from '@/composables/useFilePreview'
import FilePreviewOverlay from '@/components/viewers/FilePreviewOverlay.vue'
import type { MediaFile } from '@/types/media'

const route = useRoute()
const router = useRouter()
const { isDark } = useTheme()
const isLoading = ref(true)
const errorMessage = ref('')
const originalTitle = document.title
const customStreamUrl = ref<string | undefined>(undefined)
const attachmentText = ref('')
const isAttachmentTextLoading = ref(false)
const {
    previewFile,
    hasPrevious,
    hasNext,
    textContent,
    isTextPreviewLoading,
    isTextPreview,
    isMarkdownPreview,
    open: openPreview,
    close: closePreview,
} = useFilePreview()

function inferCategoryFromExt(ext: string): MediaFile['mediaCategory'] {
    const lower = ext.toLowerCase()
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico', 'heic', 'heif'].includes(lower)) return 'image'
    if (lower === 'pdf') return 'pdf'
    if (lower === 'epub') return 'epub'
    if (['md', 'markdown', 'txt', 'srt', 'vtt'].includes(lower)) return 'document'
    return 'other'
}

async function loadPreview() {
    isLoading.value = true
    errorMessage.value = ''
    customStreamUrl.value = undefined
    attachmentText.value = ''

    try {
        if (route.path === '/preview/attachment') {
            const sourceId = typeof route.query.sourceId === 'string' ? route.query.sourceId : ''
            const refParam = typeof route.query.ref === 'string' ? route.query.ref : ''
            if (!sourceId || !refParam) throw new Error('Missing attachment parameters')

            const filename = refParam.replace(/\\/g, '/').split('/').pop() || refParam
            const dotIdx = filename.lastIndexOf('.')
            const extension = dotIdx >= 0 ? filename.slice(dotIdx + 1).toLowerCase() : ''
            const assetUrl = `/api/files/${encodeURIComponent(sourceId)}/asset?ref=${encodeURIComponent(refParam)}`

            const headRes = await fetch(assetUrl, { method: 'HEAD' })
            if (!headRes.ok) throw new Error(`Attachment not found: ${headRes.status}`)

            const syntheticFile: MediaFile = {
                id: sourceId,
                filename,
                relativePath: refParam,
                extension,
                mimeType: headRes.headers.get('content-type') || 'application/octet-stream',
                mediaCategory: inferCategoryFromExt(extension),
                sizeBytes: Number(headRes.headers.get('content-length') || 0),
                mtimeMs: Date.now(),
            }
            customStreamUrl.value = assetUrl
            document.title = filename
            openPreview(syntheticFile, [syntheticFile])

            if (['md', 'markdown', 'txt', 'srt', 'vtt'].includes(extension)) {
                isAttachmentTextLoading.value = true
                try {
                    const textRes = await fetch(assetUrl)
                    if (textRes.ok) attachmentText.value = await textRes.text()
                } finally {
                    isAttachmentTextLoading.value = false
                }
            }
            return
        }

        const id = String(route.params.id || '')
        const response = await fetch(`/api/files/${encodeURIComponent(id)}`)
        if (!response.ok) throw new Error(`Preview metadata request failed: ${response.status}`)

        const file = await response.json() as MediaFile
        document.title = file.filename
        openPreview(file, [file])
    } catch (error) {
        console.error('Failed to load preview:', error)
        document.title = 'Preview unavailable'
        errorMessage.value = 'Unable to load this file preview.'
    } finally {
        isLoading.value = false
    }
}

function closePreviewTab() {
    closePreview()
    window.close()
    router.push('/files')
}

onMounted(loadPreview)

onBeforeUnmount(() => {
    document.title = originalTitle
})
</script>

<template>
    <main class="min-h-screen bg-gemini-bg p-8 text-gemini-text">
        <div v-if="isLoading" class="rounded-3xl border border-gemini-border bg-gemini-card p-8 shadow-sm">
            Loading preview...
        </div>
        <div v-else-if="errorMessage" class="rounded-3xl border border-gemini-border bg-gemini-card p-8 shadow-sm">
            {{ errorMessage }}
        </div>

        <FilePreviewOverlay v-if="previewFile" :file="previewFile" :is-dark="isDark" :is-markdown="isMarkdownPreview"
            :is-text="isTextPreview" :is-text-loading="customStreamUrl ? isAttachmentTextLoading : isTextPreviewLoading"
            :text-content="customStreamUrl ? attachmentText : textContent"
            :stream-url="customStreamUrl"
            :initial-edit="route.query.edit === '1'"
            :has-previous="hasPrevious" :has-next="hasNext"
            @content-updated="textContent = $event"
            @renamed="({ filename }) => { document.title = filename }"
            @close="closePreviewTab" />
    </main>
</template>