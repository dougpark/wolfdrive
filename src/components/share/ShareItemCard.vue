<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { copyTextToClipboard, formatBytes, formatRelativeTime } from '@/composables/useShare'
import type { ShareItem } from '@/types/share'
import {
    Check,
    Copy,
    Download,
    ExternalLink,
    File as FileIcon,
    FileArchive,
    FileAudio,
    FileCode,
    FileImage,
    FileText,
    FileVideo,
    Trash2,
} from 'lucide-vue-next'

const props = defineProps<{
    item: ShareItem
}>()

const emit = defineEmits<{
    delete: [itemId: string]
}>()

const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const detectedUrl = computed(() => {
    if (props.item.kind !== 'text' || !props.item.content) return null
    const trimmed = props.item.content.trim()
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
        return trimmed
    }
    return null
})

const fileIcon = computed(() => {
    const mime = (props.item.mimeType || '').toLowerCase()
    const name = (props.item.originalFilename || '').toLowerCase()
    if (mime.startsWith('image/')) return FileImage
    if (mime.startsWith('video/')) return FileVideo
    if (mime.startsWith('audio/')) return FileAudio
    if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip') || /\.(zip|rar|7z|tar|gz|dmg|pkg|exe|msi)$/.test(name)) {
        return FileArchive
    }
    if (mime.includes('json') || mime.includes('javascript') || mime.includes('typescript') || /\.(ts|js|py|sh|ps1|bat|json|yaml|yml|xml|html|css|sql)$/.test(name)) {
        return FileCode
    }
    if (mime.startsWith('text/') || mime.includes('pdf') || /\.(md|txt|pdf|doc|docx|csv)$/.test(name)) {
        return FileText
    }
    return FileIcon
})

async function handleCopy() {
    if (!props.item.content) return
    const ok = await copyTextToClipboard(props.item.content)
    if (!ok) return
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
        copied.value = false
    }, 2000)
}
</script>

<template>
    <article
        class="flex flex-col gap-3 rounded-xl border border-gemini-border bg-gemini-card p-4 shadow-sm transition-all hover:border-gemini-blue/50"
    >
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-gemini-subtext">
            <div class="flex items-center gap-2">
                <span
                    v-if="item.senderLabel"
                    class="rounded-full bg-gemini-surface px-2.5 py-0.5 font-medium text-gemini-text"
                >
                    {{ item.senderLabel }}
                </span>
                <span>{{ formatRelativeTime(item.createdAt) }}</span>
            </div>

            <div class="flex items-center gap-1.5">
                <template v-if="item.kind === 'text'">
                    <a
                        v-if="detectedUrl"
                        :href="detectedUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-gemini-border bg-gemini-card px-3 py-1.5 text-xs font-medium text-gemini-text transition-colors hover:bg-gemini-surface"
                    >
                        <ExternalLink class="h-3.5 w-3.5" />
                        Open
                    </a>
                    <BaseButton
                        :variant="copied ? 'primary' : 'secondary'"
                        class="!px-3 !py-1.5 !text-xs"
                        @click="handleCopy"
                    >
                        <Check v-if="copied" class="h-3.5 w-3.5" />
                        <Copy v-else class="h-3.5 w-3.5" />
                        {{ copied ? 'Copied' : 'Copy' }}
                    </BaseButton>
                </template>

                <template v-else-if="item.downloadUrl">
                    <a
                        :href="item.downloadUrl"
                        download
                        class="inline-flex items-center gap-1.5 rounded-xl bg-gemini-blue px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                    >
                        <Download class="h-3.5 w-3.5" />
                        Download
                    </a>
                </template>

                <BaseButton
                    variant="secondary"
                    aria-label="Delete item"
                    title="Delete item"
                    class="!px-2.5 !py-1.5 !text-xs"
                    @click="emit('delete', item.id)"
                >
                    <Trash2 class="h-3.5 w-3.5 text-gemini-subtext" />
                </BaseButton>
            </div>
        </div>

        <!-- Text Content -->
        <div
            v-if="item.kind === 'text'"
            class="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-gemini-surface p-3.5 font-mono text-sm leading-relaxed text-gemini-text"
        >
            {{ item.content }}
        </div>

        <!-- File Content -->
        <div v-else class="flex flex-col gap-3 sm:flex-row sm:items-center">
            <a
                v-if="item.previewUrl"
                :href="item.previewUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="block shrink-0 overflow-hidden rounded-xl border border-gemini-border bg-gemini-surface"
            >
                <img
                    :src="item.previewUrl"
                    :alt="item.originalFilename || 'Shared image'"
                    class="h-24 w-36 object-cover"
                    loading="lazy"
                />
            </a>
            <div
                v-else
                class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue"
            >
                <component :is="fileIcon" class="h-6 w-6" />
            </div>

            <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium text-gemini-text" :title="item.originalFilename || ''">
                    {{ item.originalFilename || 'Shared file' }}
                </p>
                <p class="text-xs text-gemini-subtext">
                    {{ formatBytes(item.sizeBytes) }}
                    <span v-if="item.mimeType"> · {{ item.mimeType }}</span>
                </p>
            </div>
        </div>
    </article>
</template>
