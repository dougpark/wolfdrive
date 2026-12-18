<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import ModalShell from '@/components/ModalShell.vue'
import ShareDeviceModal from '@/components/share/ShareDeviceModal.vue'
import ShareSessionModal from '@/components/share/ShareSessionModal.vue'
import ShareItemCard from '@/components/share/ShareItemCard.vue'
import { copyTextToClipboard, formatBytes, useShare } from '@/composables/useShare'
import type { ShareSessionSummary } from '@/types/share'
import {
    ArrowLeftRight,
    Check,
    Eraser,
    HardDrive,
    Laptop,
    Link2,
    Pencil,
    Plus,
    Send,
    Trash2,
    Upload,
} from 'lucide-vue-next'

const route = useRoute()
const router = useRouter()

const {
    sessions,
    storage,
    activeSession,
    defaultSession,
    items,
    loading,
    uploading,
    uploadProgress,
    uploadLabel,
    error,
    isConnected,
    deviceName,
    needsDeviceSetup,
    saveDeviceName,
    loadSession,
    postText,
    uploadFiles,
    deleteItem,
    createSession,
    renameSession,
    clearSession,
    deleteSession,
} = useShare()

const textDraft = ref('')
const sendingText = ref(false)
const filterKind = ref<'all' | 'text' | 'file'>('all')
const isDragging = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const linkCopied = ref(false)

const showDeviceModal = ref(false)
const sessionModalMode = ref<'create' | 'rename' | null>(null)
const confirmAction = ref<'clear' | 'delete' | null>(null)

let dragDepth = 0
let linkCopiedTimer: ReturnType<typeof setTimeout> | null = null

const filteredItems = computed(() => {
    if (filterKind.value === 'all') return items.value
    return items.value.filter((item) => item.kind === filterKind.value)
})

const textCount = computed(() => items.value.filter((i) => i.kind === 'text').length)
const fileCount = computed(() => items.value.filter((i) => i.kind === 'file').length)

function syncDocumentTitle(session: ShareSessionSummary | null) {
    if (!session || session.isDefault) {
        document.title = 'Quick Share'
    } else {
        document.title = `${session.name} — Quick Share`
    }
}

async function openSessionByRoute() {
    const slug = typeof route.params.slug === 'string' ? route.params.slug : undefined
    const loaded = await loadSession(slug)
    syncDocumentTitle(loaded)
    // If an unknown slug was opened, normalize URL back to /share
    if (slug && loaded && loaded.slug !== slug && loaded.id !== slug) {
        await router.replace('/share')
    }
}

function selectSession(session: ShareSessionSummary) {
    const targetPath = session.isDefault ? '/share' : `/share/${encodeURIComponent(session.slug)}`
    if (route.path !== targetPath) {
        void router.push(targetPath)
    }
}

async function handleSendText() {
    const value = textDraft.value
    if (!value.trim() || sendingText.value) return
    sendingText.value = true
    try {
        const created = await postText(value)
        if (created) {
            textDraft.value = ''
        }
    } finally {
        sendingText.value = false
    }
}

function handleTextKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        void handleSendText()
    }
}

function triggerFilePicker() {
    fileInputRef.value?.click()
}

async function handleFileInputChange(event: Event) {
    const input = event.target as HTMLInputElement
    const files = input.files ? Array.from(input.files) : []
    input.value = ''
    if (files.length > 0) {
        await uploadFiles(files)
    }
}

function handleDragEnter(event: DragEvent) {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepth++
    isDragging.value = true
}

function handleDragOver(event: DragEvent) {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
}

function handleDragLeave(event: DragEvent) {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) {
        isDragging.value = false
    }
}

async function handleDrop(event: DragEvent) {
    event.preventDefault()
    dragDepth = 0
    isDragging.value = false
    const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
    if (files.length > 0) {
        await uploadFiles(files)
    }
}

function buildClipboardFilename(file: File): string {
    if (file.name && file.name !== 'image.png' && file.name !== 'blob') {
        return file.name
    }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const ext = file.type === 'image/jpeg'
        ? '.jpg'
        : file.type === 'image/webp'
            ? '.webp'
            : file.type === 'image/gif'
                ? '.gif'
                : '.png'
    return `screenshot-${stamp}${ext}`
}

async function handleWindowPaste(event: ClipboardEvent) {
    const clipboardFiles = event.clipboardData?.files
    if (!clipboardFiles || clipboardFiles.length === 0) return

    const filesToUpload: File[] = []
    for (const rawFile of Array.from(clipboardFiles)) {
        if (rawFile.size <= 0) continue
        const name = buildClipboardFilename(rawFile)
        const renamed = name === rawFile.name
            ? rawFile
            : new File([rawFile], name, { type: rawFile.type || 'image/png' })
        filesToUpload.push(renamed)
    }

    if (filesToUpload.length > 0) {
        event.preventDefault()
        await uploadFiles(filesToUpload)
    }
}

async function handleCopySessionLink() {
    if (typeof window === 'undefined') return
    const ok = await copyTextToClipboard(window.location.href)
    if (!ok) return
    linkCopied.value = true
    if (linkCopiedTimer) clearTimeout(linkCopiedTimer)
    linkCopiedTimer = setTimeout(() => {
        linkCopied.value = false
    }, 2000)
}

function handleSaveDeviceName(name: string) {
    saveDeviceName(name)
    showDeviceModal.value = false
}

async function handleSessionModalSubmit(name: string) {
    const mode = sessionModalMode.value
    sessionModalMode.value = null
    if (mode === 'create') {
        const created = await createSession(name)
        if (created) {
            await router.push(`/share/${encodeURIComponent(created.slug)}`)
        }
    } else if (mode === 'rename' && activeSession.value) {
        const updated = await renameSession(activeSession.value.id, name)
        if (updated) {
            syncDocumentTitle(updated)
        }
    }
}

async function handleConfirmAction() {
    const action = confirmAction.value
    confirmAction.value = null
    if (!activeSession.value) return

    if (action === 'clear') {
        await clearSession(activeSession.value.id)
    } else if (action === 'delete') {
        const deleted = await deleteSession(activeSession.value.id)
        if (deleted) {
            const fallback = defaultSession.value
            await router.push(fallback && !fallback.isDefault ? `/share/${encodeURIComponent(fallback.slug)}` : '/share')
        }
    }
}

watch(() => route.params.slug, () => {
    void openSessionByRoute()
})

watch(activeSession, (session) => {
    syncDocumentTitle(session)
})

onMounted(() => {
    void openSessionByRoute()
    window.addEventListener('paste', handleWindowPaste)
})

onUnmounted(() => {
    window.removeEventListener('paste', handleWindowPaste)
    document.title = 'WolfDrive'
})
</script>

<template>
    <div
        class="relative min-h-screen bg-gemini-surface text-gemini-text"
        @dragenter="handleDragEnter"
        @dragover="handleDragOver"
        @dragleave="handleDragLeave"
        @drop="handleDrop"
    >
        <!-- Full-screen Drag Overlay -->
        <div
            v-if="isDragging"
            class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-gemini-blue/10 p-8 backdrop-blur-xs"
        >
            <div class="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-gemini-blue bg-gemini-card p-10 shadow-sm">
                <Upload class="h-10 w-10 text-gemini-blue" />
                <p class="text-lg font-semibold tracking-tight text-gemini-text">
                    Drop files to share in {{ activeSession?.name || 'Quick Share' }}
                </p>
            </div>
        </div>

        <div class="mx-auto flex max-w-5xl flex-col gap-6 p-4 sm:p-8">
            <!-- Header -->
            <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                <div class="flex items-center gap-3.5">
                    <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                        <ArrowLeftRight class="h-5 w-5" />
                    </div>
                    <div>
                        <div class="flex items-center gap-2.5">
                            <h1 class="text-xl font-semibold tracking-tight text-gemini-text">
                                Quick Share
                            </h1>
                            <span
                                class="inline-flex items-center gap-1.5 rounded-full bg-gemini-surface px-2.5 py-0.5 text-xs font-medium text-gemini-subtext"
                                :title="isConnected ? 'Live sync connected' : 'Reconnecting live sync'"
                            >
                                <span
                                    class="h-2 w-2 rounded-full"
                                    :class="isConnected ? 'bg-gemini-blue' : 'bg-gemini-border'"
                                />
                                {{ isConnected ? 'Live' : 'Syncing' }}
                            </span>
                        </div>
                        <p class="text-xs text-gemini-subtext">
                            Instant text &amp; file drop between Mac, Windows, and mobile — bookmark this URL anytime.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <BaseButton variant="secondary" @click="showDeviceModal = true">
                        <Laptop class="h-4 w-4 text-gemini-blue" />
                        <span>{{ deviceName || 'Set Device' }}</span>
                    </BaseButton>
                    <BaseButton :variant="linkCopied ? 'primary' : 'secondary'" @click="handleCopySessionLink">
                        <Check v-if="linkCopied" class="h-4 w-4" />
                        <Link2 v-else class="h-4 w-4" />
                        <span>{{ linkCopied ? 'Link Copied' : 'Copy Link' }}</span>
                    </BaseButton>
                </div>
            </header>

            <!-- Session Switcher & Storage Meter -->
            <section class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex flex-wrap items-center gap-2">
                        <BaseButton
                            v-for="session in sessions"
                            :key="session.id"
                            :variant="activeSession?.id === session.id ? 'primary' : 'secondary'"
                            class="!rounded-full !px-4 !py-2 !text-xs"
                            @click="selectSession(session)"
                        >
                            <span>{{ session.name }}</span>
                            <span
                                class="rounded-full px-1.5 py-0.5 text-xs"
                                :class="activeSession?.id === session.id ? 'bg-white/20 text-white' : 'bg-gemini-surface text-gemini-subtext'"
                            >
                                {{ session.itemCount }}
                            </span>
                        </BaseButton>

                        <BaseButton
                            variant="secondary"
                            class="!rounded-full !px-3.5 !py-2 !text-xs"
                            @click="sessionModalMode = 'create'"
                        >
                            <Plus class="h-3.5 w-3.5" />
                            New Session
                        </BaseButton>
                    </div>

                    <div class="flex items-center gap-1.5 text-xs text-gemini-subtext">
                        <HardDrive class="h-3.5 w-3.5 shrink-0" />
                        <span>
                            {{ formatBytes(storage.totalBytes) }} · {{ storage.totalFiles }}
                            {{ storage.totalFiles === 1 ? 'file' : 'files' }} across {{ storage.sessionCount }}
                            {{ storage.sessionCount === 1 ? 'session' : 'sessions' }}
                        </span>
                    </div>
                </div>

                <!-- Active Session Actions -->
                <div
                    v-if="activeSession"
                    class="flex flex-wrap items-center justify-between gap-3 border-t border-gemini-border pt-4 text-xs text-gemini-subtext"
                >
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="font-medium text-gemini-text">{{ activeSession.name }}</span>
                        <span>·</span>
                        <span>{{ activeSession.itemCount }} {{ activeSession.itemCount === 1 ? 'item' : 'items' }}</span>
                        <span v-if="activeSession.totalBytes > 0">· {{ formatBytes(activeSession.totalBytes) }}</span>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <BaseButton
                            variant="secondary"
                            class="!px-3 !py-1.5 !text-xs"
                            @click="sessionModalMode = 'rename'"
                        >
                            <Pencil class="h-3.5 w-3.5" />
                            Rename
                        </BaseButton>
                        <BaseButton
                            variant="secondary"
                            class="!px-3 !py-1.5 !text-xs"
                            :disabled="items.length === 0"
                            @click="confirmAction = 'clear'"
                        >
                            <Eraser class="h-3.5 w-3.5" />
                            Clear Items
                        </BaseButton>
                        <BaseButton
                            v-if="!activeSession.isDefault"
                            variant="secondary"
                            class="!px-3 !py-1.5 !text-xs"
                            @click="confirmAction = 'delete'"
                        >
                            <Trash2 class="h-3.5 w-3.5" />
                            Delete Session
                        </BaseButton>
                    </div>
                </div>
            </section>

            <!-- Error Banner -->
            <div
                v-if="error"
                class="rounded-2xl border border-gemini-border bg-gemini-card px-5 py-3.5 text-sm text-gemini-text shadow-sm"
            >
                {{ error }}
            </div>

            <!-- Composer: Text + File Drop -->
            <section class="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <!-- Text Share Card -->
                <div class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                    <div class="flex items-center justify-between">
                        <h2 class="text-sm font-semibold tracking-tight text-gemini-text">Share Text</h2>
                        <span class="text-xs text-gemini-subtext">Ctrl / Cmd + Enter to send</span>
                    </div>
                    <textarea
                        v-model="textDraft"
                        rows="4"
                        placeholder="Paste a link, command, code snippet, or note..."
                        class="w-full resize-y rounded-xl border border-gemini-border bg-gemini-surface p-3.5 text-sm leading-relaxed text-gemini-text focus:border-gemini-blue focus:outline-none"
                        @keydown="handleTextKeydown"
                    />
                    <div class="flex justify-end">
                        <BaseButton
                            variant="primary"
                            :disabled="!textDraft.trim() || sendingText || !activeSession"
                            @click="handleSendText"
                        >
                            <Send class="h-4 w-4" />
                            {{ sendingText ? 'Sharing...' : 'Share Text' }}
                        </BaseButton>
                    </div>
                </div>

                <!-- File Upload Card -->
                <div class="flex flex-col justify-between gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                    <div class="flex items-center justify-between">
                        <h2 class="text-sm font-semibold tracking-tight text-gemini-text">Share Files</h2>
                        <span class="text-xs text-gemini-subtext">Paste screenshots with Ctrl / Cmd + V</span>
                    </div>

                    <input
                        ref="fileInputRef"
                        type="file"
                        multiple
                        class="hidden"
                        @change="handleFileInputChange"
                    />

                    <div
                        class="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-gemini-border bg-gemini-surface p-6 text-center transition-colors hover:border-gemini-blue"
                    >
                        <Upload class="h-7 w-7 text-gemini-blue" />
                        <div class="space-y-1">
                            <p class="text-sm font-medium text-gemini-text">
                                Drag &amp; drop files anywhere on this page
                            </p>
                            <p class="text-xs text-gemini-subtext">
                                Others can download immediately once uploaded
                            </p>
                        </div>
                        <BaseButton
                            variant="primary"
                            :disabled="uploading || !activeSession"
                            @click="triggerFilePicker"
                        >
                            <Upload class="h-4 w-4" />
                            {{ uploading ? 'Uploading...' : 'Choose Files' }}
                        </BaseButton>
                    </div>

                    <!-- Upload Progress -->
                    <div v-if="uploading" class="flex flex-col gap-1.5">
                        <div class="flex items-center justify-between text-xs text-gemini-subtext">
                            <span class="truncate">Uploading {{ uploadLabel }}...</span>
                            <span class="font-medium text-gemini-text">{{ uploadProgress ?? 0 }}%</span>
                        </div>
                        <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                            <div
                                class="h-full rounded-full bg-gemini-blue transition-all duration-150"
                                :style="{ width: `${uploadProgress ?? 0}%` }"
                            />
                        </div>
                    </div>
                </div>
            </section>

            <!-- Shared Feed -->
            <section class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <h2 class="text-base font-semibold tracking-tight text-gemini-text">
                        Shared in {{ activeSession?.name || 'Quick Share' }}
                    </h2>

                    <div class="flex items-center gap-1.5">
                        <BaseButton
                            :variant="filterKind === 'all' ? 'primary' : 'secondary'"
                            class="!rounded-full !px-3 !py-1.5 !text-xs"
                            @click="filterKind = 'all'"
                        >
                            All ({{ items.length }})
                        </BaseButton>
                        <BaseButton
                            :variant="filterKind === 'text' ? 'primary' : 'secondary'"
                            class="!rounded-full !px-3 !py-1.5 !text-xs"
                            @click="filterKind = 'text'"
                        >
                            Text ({{ textCount }})
                        </BaseButton>
                        <BaseButton
                            :variant="filterKind === 'file' ? 'primary' : 'secondary'"
                            class="!rounded-full !px-3 !py-1.5 !text-xs"
                            @click="filterKind = 'file'"
                        >
                            Files ({{ fileCount }})
                        </BaseButton>
                    </div>
                </div>

                <div v-if="loading" class="py-12 text-center text-sm text-gemini-subtext">
                    Loading shared items...
                </div>

                <div
                    v-else-if="filteredItems.length === 0"
                    class="rounded-2xl bg-gemini-surface px-6 py-12 text-center"
                >
                    <p class="text-sm font-medium text-gemini-text">Nothing shared here yet</p>
                    <p class="mt-1 text-xs text-gemini-subtext">
                        Paste text above, drop a file, or press Ctrl+V / Cmd+V to share a screenshot.
                    </p>
                </div>

                <div v-else class="flex flex-col gap-3">
                    <ShareItemCard
                        v-for="item in filteredItems"
                        :key="item.id"
                        :item="item"
                        @delete="deleteItem"
                    />
                </div>
            </section>
        </div>

        <!-- First-launch or Edit Device Name Modal -->
        <ShareDeviceModal
            v-if="needsDeviceSetup || showDeviceModal"
            :initial-name="deviceName"
            :is-first-launch="needsDeviceSetup"
            @save="handleSaveDeviceName"
            @close="showDeviceModal = false"
        />

        <!-- Create / Rename Session Modal -->
        <ShareSessionModal
            v-if="sessionModalMode"
            :mode="sessionModalMode"
            :initial-name="sessionModalMode === 'rename' ? (activeSession?.name || '') : ''"
            @submit="handleSessionModalSubmit"
            @close="sessionModalMode = null"
        />

        <!-- Clear / Delete Confirmation Modal -->
        <ModalShell
            v-if="confirmAction && activeSession"
            :title="confirmAction === 'clear' ? 'Clear Session Items?' : 'Delete Session?'"
            @close="confirmAction = null"
        >
            <template #body>
                <div class="flex flex-col gap-5">
                    <p class="text-sm leading-relaxed text-gemini-subtext">
                        <template v-if="confirmAction === 'clear'">
                            This will permanently delete all shared text and uploaded files in
                            <span class="font-medium text-gemini-text">{{ activeSession.name }}</span>.
                        </template>
                        <template v-else>
                            This will permanently delete the
                            <span class="font-medium text-gemini-text">{{ activeSession.name }}</span>
                            session and all files uploaded inside it.
                        </template>
                    </p>
                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="confirmAction = null">
                            Cancel
                        </BaseButton>
                        <BaseButton variant="primary" @click="handleConfirmAction">
                            {{ confirmAction === 'clear' ? 'Clear All Items' : 'Delete Session' }}
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </div>
</template>
