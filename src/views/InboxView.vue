<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    Archive,
    ArchiveRestore,
    Bookmark,
    Check,
    CheckCircle2,
    Copy,
    Download,
    ExternalLink,
    Eye,
    EyeOff,
    FileText,
    FolderInput,
    Image as ImageIcon,
    Inbox,
    Loader2,
    Music,
    Paperclip,
    Pin,
    Plus,
    RefreshCw,
    Smartphone,
    StickyNote,
    Trash2,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import { useInbox, type InboxFilterTab } from '@/composables/useInbox'
import { useCategories } from '@/composables/useCategories'
import type { InboxItem, InboxItemKind } from '@/types/inbox'

const {
    items,
    counts,
    activeTab,
    searchQuery,
    tokenInfo,
    isLoading,
    isCreating,
    isRotatingToken,
    errorMessage,
    fetchItems,
    quickAdd,
    patchItem,
    fileItem,
    removeItem,
    fetchToken,
    rotateToken,
} = useInbox()

const { allCategories, fetchCategories } = useCategories()

const quickText = ref('')
const quickTags = ref('')
const quickFile = ref<File | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const showShortcutModal = ref(false)
const revealToken = ref(false)
const copiedKey = ref<string | null>(null)
const lightboxItem = ref<InboxItem | null>(null)

// Per-item filing state (keyed by item.id)
// Destination format: 'bookmarks' or 'cat:<categoryId>'
const selectedDestination = ref<Record<string, string>>({})
const selectedImageMode = ref<Record<string, 'markdown' | 'raw'>>({})
const draftTitle = ref<Record<string, string>>({})
const draftTags = ref<Record<string, string>>({})
const filingIds = ref<Set<string>>(new Set())
const filedNotice = ref<{ text: string; linkTo?: string; linkLabel?: string; editTo?: string } | null>(null)

const sortedCategoryOptions = computed(() => {
    const byId = new Map(allCategories.value.map((c) => [c.id, c]))
    return allCategories.value
        .map((c) => {
            const parent = c.parentId ? byId.get(c.parentId) : null
            return {
                id: c.id,
                slug: c.slug,
                name: c.name,
                label: parent ? `${parent.name} / ${c.name}` : c.name,
            }
        })
        .sort((a, b) => a.label.localeCompare(b.label))
})

function findCategoryBySlugs(slugs: string[]) {
    return allCategories.value.find(
        (c) => slugs.includes(c.slug.toLowerCase()) || slugs.includes(c.name.toLowerCase()),
    )
}

function getImageMode(item: InboxItem): 'markdown' | 'raw' {
    return selectedImageMode.value[item.id] ?? 'markdown'
}

function setImageMode(item: InboxItem, mode: 'markdown' | 'raw') {
    selectedImageMode.value = { ...selectedImageMode.value, [item.id]: mode }
    // Auto-switch category suggestion between Documents (Markdown note) and Photos (raw image)
    const targetCat = mode === 'raw'
        ? findCategoryBySlugs(['photos', 'photo', 'images'])
        : findCategoryBySlugs(['documents', 'docs'])
    if (targetCat) {
        selectedDestination.value = { ...selectedDestination.value, [item.id]: `cat:${targetCat.id}` }
    }
}

function suggestDestination(item: InboxItem): string {
    if ((item.kind === 'bookmark' || item.kind === 'music') && item.url) {
        return 'bookmarks'
    }
    if (item.kind === 'image') {
        const mode = getImageMode(item)
        if (mode === 'raw') {
            const photos = findCategoryBySlugs(['photos', 'photo', 'images'])
            if (photos) return `cat:${photos.id}`
        } else {
            const docs = findCategoryBySlugs(['documents', 'docs'])
            if (docs) return `cat:${docs.id}`
        }
    }
    if (item.originalFilename?.toLowerCase().endsWith('.epub')) {
        const books = findCategoryBySlugs(['books', 'ebooks'])
        if (books) return `cat:${books.id}`
    }
    const docs = findCategoryBySlugs(['documents', 'docs'])
    if (docs) return `cat:${docs.id}`
    if (allCategories.value[0]) return `cat:${allCategories.value[0].id}`
    return item.url ? 'bookmarks' : ''
}

function getDestination(item: InboxItem): string {
    return selectedDestination.value[item.id] ?? suggestDestination(item)
}

function setDestination(itemId: string, val: string) {
    selectedDestination.value = { ...selectedDestination.value, [itemId]: val }
}

function getDraftTitle(item: InboxItem): string {
    if (draftTitle.value[item.id] !== undefined) return draftTitle.value[item.id]!
    return item.title || item.originalFilename?.replace(/\.[^.]+$/, '') || ''
}

function setDraftTitle(itemId: string, val: string) {
    draftTitle.value = { ...draftTitle.value, [itemId]: val }
}

function getDraftTags(item: InboxItem): string {
    if (draftTags.value[item.id] !== undefined) return draftTags.value[item.id]!
    return item.tags.join(', ')
}

function setDraftTags(itemId: string, val: string) {
    draftTags.value = { ...draftTags.value, [itemId]: val }
}

async function handleFileItem(item: InboxItem) {
    const dest = getDestination(item)
    if (!dest) return

    const next = new Set(filingIds.value)
    next.add(item.id)
    filingIds.value = next
    filedNotice.value = null

    try {
        const titleVal = getDraftTitle(item).trim() || undefined
        const tagsVal = getDraftTags(item)
        if (dest === 'bookmarks') {
            const res = await fileItem(item.id, {
                target: 'bookmarks',
                title: titleVal,
                tags: tagsVal,
            })
            if (res?.bookmarkId) {
                filedNotice.value = {
                    text: `Filed "${titleVal || item.title || item.url}" to Bookmarks.`,
                    linkTo: '/bookmarks',
                    linkLabel: 'View Bookmarks',
                }
            }
        } else if (dest.startsWith('cat:')) {
            const categoryId = dest.slice(4)
            const cat = allCategories.value.find((c) => c.id === categoryId)
            const asMarkdown = item.kind === 'image'
                ? getImageMode(item) === 'markdown'
                : item.kind === 'text'
            const res = await fileItem(item.id, {
                target: 'library',
                categoryId,
                title: titleVal,
                tags: tagsVal,
                asMarkdown,
            })
            if (res?.mediaFileId) {
                filedNotice.value = {
                    text: `Filed "${titleVal || item.title || item.originalFilename || 'item'}" to ${cat?.name || 'Library'}${asMarkdown ? ' as Markdown' : ''}.`,
                    linkTo: cat ? `/categories/${cat.slug}` : `/preview/${res.mediaFileId}`,
                    linkLabel: cat ? `Open ${cat.name}` : 'Open File',
                    editTo: asMarkdown ? `/preview/${res.mediaFileId}?edit=1` : undefined,
                }
            }
        }
    } finally {
        const after = new Set(filingIds.value)
        after.delete(item.id)
        filingIds.value = after
    }
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null

const tabs = computed<Array<{ id: InboxFilterTab; label: string; count: number }>>(() => [
    { id: 'all', label: 'All', count: counts.value.all },
    { id: 'bookmark', label: 'Bookmarks', count: counts.value.bookmark },
    { id: 'music', label: 'Music', count: counts.value.music },
    { id: 'image', label: 'Images', count: counts.value.image },
    { id: 'text', label: 'Notes', count: counts.value.text },
    { id: 'file', label: 'Files', count: counts.value.file },
    { id: 'archived', label: 'Archived', count: counts.value.archived },
])

const fullEndpointUrl = computed(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://aistation.local:3005'
    return `${origin}${tokenInfo.value?.endpointPath || '/api/inbox'}`
})

const maskedToken = computed(() => {
    const t = tokenInfo.value?.token || ''
    if (!t) return 'Loading…'
    if (revealToken.value) return t
    return `${t.slice(0, 12)}${'•'.repeat(20)}${t.slice(-6)}`
})

const curlExample = computed(() => {
    const token = tokenInfo.value?.token || '<YOUR_TOKEN>'
    return `curl -X POST "${fullEndpointUrl.value}" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"url":"https://example.com","title":"Test Bookmark"}'`
})

watch(activeTab, () => {
    void fetchItems()
})

watch(searchQuery, () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
        void fetchItems()
    }, 220)
})

function kindMeta(kind: InboxItemKind) {
    switch (kind) {
        case 'bookmark': return { label: 'Bookmark', icon: Bookmark, classes: 'bg-gemini-blue/10 text-gemini-blue' }
        case 'music': return { label: 'Music', icon: Music, classes: 'bg-purple-500/10 text-purple-600 dark:text-purple-300' }
        case 'image': return { label: 'Image', icon: ImageIcon, classes: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
        case 'text': return { label: 'Note', icon: StickyNote, classes: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' }
        default: return { label: 'File', icon: FileText, classes: 'bg-gemini-surface text-gemini-subtext' }
    }
}

function formatDate(iso: string): string {
    try {
        return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
    } catch {
        return iso
    }
}

function formatSize(bytes: number | null): string {
    if (!bytes || bytes <= 0) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function copyText(key: string, value: string) {
    let copied = false
    try {
        if (window.isSecureContext && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value)
            copied = true
        }
    } catch {
        copied = false
    }

    if (!copied) {
        // Fallback for non-HTTPS LAN/Tailscale origins (and inside top-layer <dialog> modals)
        const host = (document.querySelector('dialog[open]') as HTMLElement | null) || document.body
        const textarea = document.createElement('textarea')
        textarea.value = value
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.top = '0'
        textarea.style.left = '-9999px'
        textarea.style.opacity = '0'
        host.appendChild(textarea)
        textarea.focus()
        textarea.select()
        textarea.setSelectionRange(0, value.length)
        try {
            copied = document.execCommand('copy')
        } catch {
            copied = false
        } finally {
            host.removeChild(textarea)
        }
    }

    if (copied) {
        copiedKey.value = key
        if (copyTimer) clearTimeout(copyTimer)
        copyTimer = setTimeout(() => {
            copiedKey.value = null
        }, 1800)
    }
}

function onQuickFileSelected(event: Event) {
    const input = event.target as HTMLInputElement
    quickFile.value = input.files?.[0] ?? null
    input.value = ''
}

async function handleQuickAdd() {
    if (!quickText.value.trim() && !quickFile.value) return
    const created = await quickAdd({
        text: quickText.value,
        tags: quickTags.value,
        file: quickFile.value,
    })
    if (created) {
        quickText.value = ''
        quickTags.value = ''
        quickFile.value = null
    }
}

async function openShortcutSetup() {
    showShortcutModal.value = true
    if (!tokenInfo.value) {
        await fetchToken()
    }
}

onMounted(() => {
    void fetchItems()
    void fetchCategories()
})

onBeforeUnmount(() => {
    if (searchTimer) clearTimeout(searchTimer)
    if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
    <main class="min-h-screen bg-gemini-bg px-4 py-5 text-gemini-text sm:px-6 md:p-8">
        <div class="mx-auto flex max-w-5xl flex-col gap-6">
            <!-- Header -->
            <header class="flex flex-wrap items-start justify-between gap-4">
                <div class="flex items-center gap-3">
                    <div class="flex h-10 w-10 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                        <Inbox class="h-5 w-5" />
                    </div>
                    <div>
                        <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                            Inbox &amp; Bookmarks
                        </h1>
                        <p class="text-sm text-gemini-subtext">
                            Share bookmarks, notes, songs, photos, or files straight from iOS Share Sheet into WolfDrive.
                        </p>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    <BaseButton variant="primary" @click="openShortcutSetup">
                        <Smartphone class="h-4 w-4" />
                        iOS Shortcut Setup
                    </BaseButton>
                    <BaseButton variant="secondary" :disabled="isLoading" @click="fetchItems">
                        <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isLoading }" />
                    </BaseButton>
                </div>
            </header>

            <!-- Error Banner -->
            <div
                v-if="errorMessage"
                role="alert"
                class="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
            >
                <span>{{ errorMessage }}</span>
                <BaseButton variant="secondary" @click="errorMessage = ''">
                    <X class="h-4 w-4" />
                </BaseButton>
            </div>

            <!-- Filed Confirmation Banner -->
            <div
                v-if="filedNotice"
                role="status"
                class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
            >
                <div class="flex items-center gap-2">
                    <CheckCircle2 class="h-4 w-4 shrink-0" />
                    <span>{{ filedNotice.text }}</span>
                </div>
                <div class="flex items-center gap-2">
                    <RouterLink
                        v-if="filedNotice.editTo"
                        :to="filedNotice.editTo"
                        class="rounded-xl bg-gemini-blue px-3 py-1 text-xs font-medium text-white hover:opacity-90"
                    >
                        Edit Doc →
                    </RouterLink>
                    <RouterLink
                        v-if="filedNotice.linkTo"
                        :to="filedNotice.linkTo"
                        class="rounded-xl border border-emerald-500/40 bg-gemini-card px-3 py-1 text-xs font-medium text-gemini-text hover:bg-gemini-surface"
                    >
                        {{ filedNotice.linkLabel }}
                    </RouterLink>
                    <BaseButton variant="secondary" class="px-2 py-1 text-xs" @click="filedNotice = null">
                        <X class="h-3.5 w-3.5" />
                    </BaseButton>
                </div>
            </div>

            <!-- Quick Add Card -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm">
                <form class="flex flex-col gap-3" @submit.prevent="handleQuickAdd">
                    <div class="flex flex-col gap-2 sm:flex-row">
                        <div class="flex-1">
                            <BaseInput
                                v-model="quickText"
                                placeholder="Paste a URL, song link, or quick note…"
                            />
                        </div>
                        <div class="sm:w-44">
                            <BaseInput
                                v-model="quickTags"
                                placeholder="Tags (comma-sep)"
                            />
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-2">
                            <input
                                ref="fileInputRef"
                                type="file"
                                class="hidden"
                                @change="onQuickFileSelected"
                            />
                            <BaseButton variant="secondary" @click="fileInputRef?.click()">
                                <Paperclip class="h-4 w-4" />
                                {{ quickFile ? quickFile.name : 'Attach Image / File' }}
                            </BaseButton>
                            <BaseButton
                                v-if="quickFile"
                                variant="secondary"
                                aria-label="Remove attachment"
                                class="px-2.5"
                                @click="quickFile = null"
                            >
                                <X class="h-4 w-4" />
                            </BaseButton>
                        </div>

                        <BaseButton
                            type="submit"
                            variant="primary"
                            :disabled="isCreating || (!quickText.trim() && !quickFile)"
                        >
                            <Plus class="h-4 w-4" />
                            {{ isCreating ? 'Saving…' : 'Save to Inbox' }}
                        </BaseButton>
                    </div>
                </form>
            </section>

            <!-- Filter Tabs & Search -->
            <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div class="flex flex-wrap items-center gap-1.5">
                    <button
                        v-for="tab in tabs"
                        :key="tab.id"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer"
                        :class="activeTab === tab.id
                            ? 'bg-gemini-blue text-white'
                            : 'border border-gemini-border bg-gemini-card text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'"
                        @click="activeTab = tab.id"
                    >
                        <span>{{ tab.label }}</span>
                        <span class="opacity-75">{{ tab.count }}</span>
                    </button>
                </div>

                <div class="sm:w-64">
                    <BaseInput v-model="searchQuery" placeholder="Search inbox…" />
                </div>
            </div>

            <!-- Items List -->
            <div v-if="isLoading && items.length === 0" class="rounded-3xl border border-gemini-border bg-gemini-card p-8 text-center text-sm text-gemini-subtext">
                Loading inbox…
            </div>

            <div v-else-if="items.length === 0" class="rounded-3xl border border-gemini-border bg-gemini-card p-10 text-center">
                <Inbox class="mx-auto h-10 w-10 text-gemini-subtext opacity-60" />
                <p class="mt-3 text-base font-medium text-gemini-text">
                    Nothing here yet
                </p>
                <p class="mt-1 text-sm text-gemini-subtext">
                    Paste a link above or click <strong>iOS Shortcut Setup</strong> to send bookmarks, photos, songs, and notes directly from your iPhone.
                </p>
            </div>

            <div v-else class="grid grid-cols-1 gap-4">
                <article
                    v-for="item in items"
                    :key="item.id"
                    class="flex flex-col gap-3 rounded-3xl border bg-gemini-card p-5 shadow-sm transition-all sm:flex-row sm:items-start"
                    :class="item.isPinned ? 'border-gemini-blue/50' : 'border-gemini-border hover:border-gemini-blue/40'"
                >
                    <!-- Optional Thumbnail -->
                    <button
                        v-if="item.previewImageUrl"
                        type="button"
                        class="h-28 w-full shrink-0 overflow-hidden rounded-2xl border border-gemini-border bg-gemini-surface sm:h-24 sm:w-24 cursor-pointer"
                        @click="lightboxItem = item"
                    >
                        <img
                            :src="item.previewImageUrl"
                            :alt="item.title || 'Preview'"
                            loading="lazy"
                            class="h-full w-full object-cover"
                        />
                    </button>

                    <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <span
                                class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                                :class="kindMeta(item.kind).classes"
                            >
                                <component :is="kindMeta(item.kind).icon" class="h-3 w-3" />
                                {{ kindMeta(item.kind).label }}
                            </span>
                            <span v-if="item.siteName" class="text-xs text-gemini-subtext">
                                {{ item.siteName }}
                            </span>
                            <span v-if="item.isPinned" class="text-xs font-medium text-gemini-blue">
                                · Pinned
                            </span>
                            <span class="ml-auto text-[11px] text-gemini-subtext">
                                {{ formatDate(item.createdAt) }}
                            </span>
                        </div>

                        <h2 class="mt-1.5 text-base font-semibold tracking-tight text-gemini-text">
                            <a
                                v-if="item.url"
                                :href="item.url"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1.5 hover:text-gemini-blue hover:underline"
                            >
                                <span class="break-words">{{ item.title || item.url }}</span>
                                <ExternalLink class="h-3.5 w-3.5 shrink-0 opacity-70" />
                            </a>
                            <span v-else class="break-words">{{ item.title || item.originalFilename || 'Shared Item' }}</span>
                        </h2>

                        <p v-if="item.url" class="mt-0.5 truncate text-xs text-gemini-blue/80">
                            {{ item.url }}
                        </p>

                        <p
                            v-if="item.content"
                            class="mt-2 line-clamp-6 whitespace-pre-wrap break-words text-sm leading-relaxed text-gemini-subtext"
                        >
                            {{ item.content }}
                        </p>

                        <div v-if="item.tags.length > 0 || item.sizeBytes" class="mt-2.5 flex flex-wrap items-center gap-1.5">
                            <span
                                v-for="tag in item.tags"
                                :key="tag"
                                class="rounded-full bg-gemini-surface px-2.5 py-0.5 text-[11px] font-medium text-gemini-subtext"
                            >
                                #{{ tag }}
                            </span>
                            <span v-if="item.sizeBytes" class="text-[11px] text-gemini-subtext">
                                {{ formatSize(item.sizeBytes) }}
                            </span>
                        </div>

                        <!-- Filed Audit Badge (Archived / History view) -->
                        <div
                            v-if="item.filedTarget"
                            class="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                        >
                            <CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
                            <span>
                                Filed to <strong>{{ item.filedCategoryName || (item.filedTarget === 'bookmarks' ? 'Bookmarks' : 'Library') }}</strong>
                            </span>
                            <RouterLink
                                v-if="item.filedTarget === 'bookmarks'"
                                to="/bookmarks"
                                class="ml-auto font-medium underline"
                            >
                                Open Bookmarks →
                            </RouterLink>
                            <RouterLink
                                v-else-if="item.filedMediaFileId"
                                :to="`/preview/${item.filedMediaFileId}`"
                                class="ml-auto font-medium underline"
                            >
                                Open File →
                            </RouterLink>
                        </div>

                        <!-- Triage Filing Bar (untriaged items) -->
                        <div
                            v-else-if="!item.isArchived"
                            class="mt-3 flex flex-col gap-2 rounded-2xl border border-gemini-border bg-gemini-surface/70 p-2.5"
                        >
                            <div class="flex flex-wrap items-center gap-2">
                                <div class="min-w-44 flex-1">
                                    <BaseInput
                                        :model-value="getDraftTitle(item)"
                                        placeholder="Document / Bookmark title"
                                        class="!py-1.5 !text-xs"
                                        @update:model-value="(val) => setDraftTitle(item.id, val)"
                                    />
                                </div>
                                <div class="min-w-36 flex-1 sm:max-w-52">
                                    <BaseInput
                                        :model-value="getDraftTags(item)"
                                        placeholder="Tags (comma-sep)"
                                        class="!py-1.5 !text-xs"
                                        @update:model-value="(val) => setDraftTags(item.id, val)"
                                    />
                                </div>
                            </div>

                            <div class="flex flex-wrap items-center gap-2">
                                <select
                                    v-if="item.kind === 'image'"
                                    :value="getImageMode(item)"
                                    aria-label="Image filing format"
                                    class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-xs font-medium text-gemini-text focus:border-gemini-blue focus:outline-none"
                                    @change="setImageMode(item, ($event.target as HTMLSelectElement).value as 'markdown' | 'raw')"
                                >
                                    <option value="markdown">New Markdown Doc (.md + image)</option>
                                    <option value="raw">Raw Image File</option>
                                </select>

                                <select
                                    :value="getDestination(item)"
                                    aria-label="Destination category"
                                    class="min-w-44 flex-1 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-xs font-medium text-gemini-text focus:border-gemini-blue focus:outline-none sm:flex-none"
                                    @change="setDestination(item.id, ($event.target as HTMLSelectElement).value)"
                                >
                                    <option v-if="item.url" value="bookmarks">Bookmarks</option>
                                    <option v-for="cat in sortedCategoryOptions" :key="cat.id" :value="`cat:${cat.id}`">
                                        {{ cat.label }}
                                    </option>
                                </select>

                                <BaseButton
                                    variant="primary"
                                    class="ml-auto px-3.5 py-2 text-xs"
                                    :disabled="filingIds.has(item.id) || !getDestination(item)"
                                    @click="handleFileItem(item)"
                                >
                                    <Loader2 v-if="filingIds.has(item.id)" class="h-3.5 w-3.5 animate-spin" />
                                    <FolderInput v-else class="h-3.5 w-3.5" />
                                    {{ filingIds.has(item.id) ? 'Filing…' : 'File' }}
                                </BaseButton>
                            </div>
                        </div>

                        <!-- Actions -->
                        <div class="mt-3 flex flex-wrap items-center gap-2">
                            <BaseButton
                                v-if="item.url || item.content"
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="copyText(item.id, item.url || item.content || '')"
                            >
                                <Check v-if="copiedKey === item.id" class="h-3.5 w-3.5 text-emerald-600" />
                                <Copy v-else class="h-3.5 w-3.5" />
                                {{ copiedKey === item.id ? 'Copied' : 'Copy' }}
                            </BaseButton>

                            <a
                                v-if="item.fileUrl"
                                :href="item.fileUrl"
                                :download="item.originalFilename || undefined"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1.5 rounded-xl border border-gemini-border bg-gemini-card px-3 py-1.5 text-xs font-medium text-gemini-text transition-colors hover:bg-gemini-surface"
                            >
                                <Download class="h-3.5 w-3.5" />
                                Download
                            </a>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="patchItem(item.id, { isPinned: !item.isPinned })"
                            >
                                <Pin class="h-3.5 w-3.5" />
                                {{ item.isPinned ? 'Unpin' : 'Pin' }}
                            </BaseButton>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="patchItem(item.id, { isArchived: !item.isArchived })"
                            >
                                <ArchiveRestore v-if="item.isArchived" class="h-3.5 w-3.5" />
                                <Archive v-else class="h-3.5 w-3.5" />
                                {{ item.isArchived ? 'Restore' : 'Archive' }}
                            </BaseButton>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                aria-label="Delete item"
                                @click="removeItem(item.id)"
                            >
                                <Trash2 class="h-3.5 w-3.5" />
                            </BaseButton>
                        </div>
                    </div>
                </article>
            </div>
        </div>

        <!-- iOS Shortcut Setup Modal -->
        <ModalShell v-if="showShortcutModal" title="Apple Shortcut Setup (iOS Share Sheet)" @close="showShortcutModal = false">
            <template #body>
                <div class="flex flex-col gap-5 text-sm">
                    <p class="leading-relaxed text-gemini-subtext">
                        Send bookmarks, copied text, Apple Music/Spotify links, photos, or files straight from your iPhone's Share Sheet over Tailscale into WolfDrive.
                    </p>

                    <!-- Endpoint -->
                    <div class="rounded-2xl border border-gemini-border bg-gemini-surface p-4">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                Endpoint URL (POST)
                            </span>
                            <BaseButton variant="secondary" class="px-3 py-1 text-xs" @click="copyText('url', fullEndpointUrl)">
                                <Check v-if="copiedKey === 'url'" class="h-3.5 w-3.5 text-emerald-600" />
                                <Copy v-else class="h-3.5 w-3.5" />
                                {{ copiedKey === 'url' ? 'Copied' : 'Copy URL' }}
                            </BaseButton>
                        </div>
                        <p class="mt-1.5 break-all font-mono text-xs text-gemini-text">{{ fullEndpointUrl }}</p>
                    </div>

                    <!-- Bearer Token -->
                    <div class="rounded-2xl border border-gemini-border bg-gemini-surface p-4">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                Bearer Token
                            </span>
                            <div class="flex items-center gap-1.5">
                                <BaseButton variant="secondary" class="px-2.5 py-1 text-xs" @click="revealToken = !revealToken">
                                    <EyeOff v-if="revealToken" class="h-3.5 w-3.5" />
                                    <Eye v-else class="h-3.5 w-3.5" />
                                    {{ revealToken ? 'Hide' : 'Show' }}
                                </BaseButton>
                                <BaseButton
                                    variant="primary"
                                    class="px-3 py-1 text-xs"
                                    :disabled="!tokenInfo?.token"
                                    @click="copyText('token', `Bearer ${tokenInfo!.token}`)"
                                >
                                    <Check v-if="copiedKey === 'token'" class="h-3.5 w-3.5" />
                                    <Copy v-else class="h-3.5 w-3.5" />
                                    {{ copiedKey === 'token' ? 'Copied Header Value' : 'Copy "Bearer …"' }}
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    class="px-2.5 py-1 text-xs"
                                    :disabled="isRotatingToken"
                                    @click="rotateToken"
                                >
                                    <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isRotatingToken }" />
                                    Rotate
                                </BaseButton>
                            </div>
                        </div>
                        <p class="mt-2 break-all font-mono text-xs text-gemini-text">{{ maskedToken }}</p>
                    </div>

                    <!-- Step-by-Step Apple Shortcuts Instructions -->
                    <div class="rounded-2xl border border-gemini-border bg-gemini-card p-4">
                        <h3 class="text-sm font-semibold text-gemini-text">4-Step iPhone Shortcut</h3>
                        <ol class="mt-2.5 list-decimal space-y-2 pl-5 text-xs leading-relaxed text-gemini-subtext">
                            <li>Open the <strong class="text-gemini-text">Shortcuts</strong> app → tap <strong class="text-gemini-text">+</strong> → name it <strong class="text-gemini-text">Save to WolfDrive</strong>.</li>
                            <li>Tap the <strong class="text-gemini-text">ⓘ</strong> info button → enable <strong class="text-gemini-text">Show in Share Sheet</strong>. At the top, set "Receive <strong class="text-gemini-text">Any</strong> input from Share Sheet".</li>
                            <li>
                                Add action <strong class="text-gemini-text">Get Contents of URL</strong>:
                                <ul class="mt-1 list-disc space-y-1 pl-4">
                                    <li><strong class="text-gemini-text">URL:</strong> paste the Endpoint URL above (use your Tailscale hostname/IP)</li>
                                    <li><strong class="text-gemini-text">Method:</strong> <code>POST</code></li>
                                    <li><strong class="text-gemini-text">Headers:</strong> key <code>Authorization</code> → value: tap <em>Copy "Bearer …"</em> above</li>
                                    <li><strong class="text-gemini-text">Request Body:</strong> <code>Form</code> → tap <em>Add new field</em> → choose <strong class="text-gemini-text">Text</strong> → Key: <code>item</code> → Value: <strong class="text-gemini-text">Shortcut Input</strong> (handles bookmarks, music links &amp; copied text).</li>
                                    <li><strong class="text-gemini-text">Optional (for Photos/Files too):</strong> wrap in an <em>If</em> checking whether <code>Shortcut Input</code>'s <em>Type</em> is <code>Image</code> — if so, use a <strong class="text-gemini-text">File</strong> field with Key: <code>file</code> and Value: <strong class="text-gemini-text">Shortcut Input</strong>; otherwise use the <strong class="text-gemini-text">Text</strong> field above.</li>
                                </ul>
                            </li>
                            <li>Add action <strong class="text-gemini-text">Show Notification</strong> with text <code>Saved to WolfDrive</code>. Done!</li>
                        </ol>
                    </div>

                    <!-- Quick curl Test -->
                    <div class="rounded-2xl border border-gemini-border bg-gemini-surface p-4">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                Quick Test (curl)
                            </span>
                            <BaseButton variant="secondary" class="px-3 py-1 text-xs" @click="copyText('curl', curlExample)">
                                <Check v-if="copiedKey === 'curl'" class="h-3.5 w-3.5 text-emerald-600" />
                                <Copy v-else class="h-3.5 w-3.5" />
                                {{ copiedKey === 'curl' ? 'Copied' : 'Copy' }}
                            </BaseButton>
                        </div>
                        <pre class="mt-2 overflow-x-auto font-mono text-[11px] leading-relaxed text-gemini-text">{{ curlExample }}</pre>
                    </div>
                </div>
            </template>
        </ModalShell>

        <!-- Image Lightbox -->
        <ModalShell
            v-if="lightboxItem && lightboxItem.previewImageUrl"
            :title="lightboxItem.title || 'Preview'"
            @close="lightboxItem = null"
        >
            <template #body>
                <div class="flex max-h-[75vh] items-center justify-center overflow-hidden rounded-2xl bg-gemini-surface">
                    <img
                        :src="lightboxItem.previewImageUrl"
                        :alt="lightboxItem.title || 'Preview'"
                        class="max-h-[75vh] w-auto object-contain"
                    />
                </div>
            </template>
        </ModalShell>
    </main>
</template>
