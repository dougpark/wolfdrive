<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    Archive,
    ArchiveRestore,
    Bookmark,
    Check,
    Copy,
    ExternalLink,
    Folder,
    Plus,
    RefreshCw,
    Star,
    Trash2,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useBookmarks, type BookmarkFilterTab } from '@/composables/useBookmarks'

const {
    bookmarks,
    counts,
    availableTags,
    availableFolders,
    activeTab,
    selectedTag,
    selectedFolder,
    searchQuery,
    isLoading,
    isCreating,
    errorMessage,
    fetchBookmarks,
    addBookmark,
    patchBookmark,
    removeBookmark,
} = useBookmarks()

const newUrl = ref('')
const newTitle = ref('')
const newFolder = ref('')
const newTags = ref('')
const copiedKey = ref<string | null>(null)

let searchTimer: ReturnType<typeof setTimeout> | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null

const tabs = computed<Array<{ id: BookmarkFilterTab; label: string; count: number }>>(() => [
    { id: 'all', label: 'All Bookmarks', count: counts.value.all },
    { id: 'favorites', label: 'Favorites', count: counts.value.favorites },
    { id: 'archived', label: 'Archived', count: counts.value.archived },
])

watch([activeTab, selectedTag, selectedFolder], () => {
    void fetchBookmarks()
})

watch(searchQuery, () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
        void fetchBookmarks()
    }, 220)
})

function formatDate(iso: string): string {
    try {
        return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso))
    } catch {
        return iso
    }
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
        const textarea = document.createElement('textarea')
        textarea.value = value
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.left = '-9999px'
        document.body.appendChild(textarea)
        textarea.focus()
        textarea.select()
        try {
            copied = document.execCommand('copy')
        } catch {
            copied = false
        } finally {
            document.body.removeChild(textarea)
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

async function handleAdd() {
    if (!newUrl.value.trim()) return
    const created = await addBookmark({
        url: newUrl.value.trim(),
        title: newTitle.value.trim() || undefined,
        folder: newFolder.value.trim() || undefined,
        tags: newTags.value.trim() || undefined,
    })
    if (created) {
        newUrl.value = ''
        newTitle.value = ''
        newFolder.value = ''
        newTags.value = ''
    }
}

onMounted(() => {
    void fetchBookmarks()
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
                        <Bookmark class="h-5 w-5" />
                    </div>
                    <div>
                        <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                            Bookmarks
                        </h1>
                        <p class="text-sm text-gemini-subtext">
                            Your permanent library of saved links, articles, and music references filed from Inbox or added directly.
                        </p>
                    </div>
                </div>

                <BaseButton variant="secondary" :disabled="isLoading" @click="fetchBookmarks">
                    <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isLoading }" />
                    Refresh
                </BaseButton>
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

            <!-- Add Bookmark Card -->
            <section class="rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm">
                <form class="flex flex-col gap-3" @submit.prevent="handleAdd">
                    <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <div class="sm:col-span-5">
                            <BaseInput v-model="newUrl" placeholder="https://…" />
                        </div>
                        <div class="sm:col-span-3">
                            <BaseInput v-model="newTitle" placeholder="Title (optional)" />
                        </div>
                        <div class="sm:col-span-2">
                            <BaseInput v-model="newFolder" placeholder="Folder" />
                        </div>
                        <div class="sm:col-span-2">
                            <BaseInput v-model="newTags" placeholder="Tags" />
                        </div>
                    </div>
                    <div class="flex justify-end">
                        <BaseButton type="submit" variant="primary" :disabled="isCreating || !newUrl.trim()">
                            <Plus class="h-4 w-4" />
                            {{ isCreating ? 'Saving…' : 'Add Bookmark' }}
                        </BaseButton>
                    </div>
                </form>
            </section>

            <!-- Tabs & Search -->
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
                    <BaseInput v-model="searchQuery" placeholder="Search bookmarks…" />
                </div>
            </div>

            <!-- Folder & Tag Filter Pills -->
            <div v-if="availableFolders.length > 0 || availableTags.length > 0" class="flex flex-wrap items-center gap-1.5">
                <button
                    v-if="selectedFolder || selectedTag"
                    type="button"
                    class="inline-flex items-center gap-1 rounded-full border border-gemini-blue bg-gemini-blue/10 px-2.5 py-1 text-xs font-medium text-gemini-blue cursor-pointer"
                    @click="selectedFolder = ''; selectedTag = ''"
                >
                    <X class="h-3 w-3" />
                    Clear filters
                </button>

                <button
                    v-for="f in availableFolders"
                    :key="`folder-${f.folder}`"
                    type="button"
                    class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
                    :class="selectedFolder === f.folder
                        ? 'bg-gemini-blue text-white'
                        : 'border border-gemini-border bg-gemini-surface text-gemini-subtext hover:text-gemini-text'"
                    @click="selectedFolder = selectedFolder === f.folder ? '' : f.folder"
                >
                    <Folder class="h-3 w-3" />
                    {{ f.folder }} ({{ f.count }})
                </button>

                <button
                    v-for="t in availableTags.slice(0, 15)"
                    :key="`tag-${t.tag}`"
                    type="button"
                    class="rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
                    :class="selectedTag === t.tag
                        ? 'bg-gemini-blue text-white'
                        : 'bg-gemini-surface text-gemini-subtext hover:text-gemini-text'"
                    @click="selectedTag = selectedTag === t.tag ? '' : t.tag"
                >
                    #{{ t.tag }} ({{ t.count }})
                </button>
            </div>

            <!-- Bookmark Cards -->
            <div v-if="isLoading && bookmarks.length === 0" class="rounded-3xl border border-gemini-border bg-gemini-card p-8 text-center text-sm text-gemini-subtext">
                Loading bookmarks…
            </div>

            <div v-else-if="bookmarks.length === 0" class="rounded-3xl border border-gemini-border bg-gemini-card p-10 text-center">
                <Bookmark class="mx-auto h-10 w-10 text-gemini-subtext opacity-60" />
                <p class="mt-3 text-base font-medium text-gemini-text">
                    No bookmarks yet
                </p>
                <p class="mt-1 text-sm text-gemini-subtext">
                    Add one above or file links from your <RouterLink to="/inbox" class="text-gemini-blue hover:underline">Inbox</RouterLink>.
                </p>
            </div>

            <div v-else class="grid grid-cols-1 gap-4">
                <article
                    v-for="bm in bookmarks"
                    :key="bm.id"
                    class="flex flex-col gap-3 rounded-3xl border bg-gemini-card p-5 shadow-sm transition-all sm:flex-row sm:items-start"
                    :class="bm.isFavorite ? 'border-amber-500/40' : 'border-gemini-border hover:border-gemini-blue/40'"
                >
                    <a
                        v-if="bm.previewImageUrl"
                        :href="bm.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="h-28 w-full shrink-0 overflow-hidden rounded-2xl border border-gemini-border bg-gemini-surface sm:h-24 sm:w-24"
                    >
                        <img
                            :src="bm.previewImageUrl"
                            :alt="bm.title"
                            loading="lazy"
                            class="h-full w-full object-cover"
                        />
                    </a>

                    <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-2 text-xs text-gemini-subtext">
                            <span v-if="bm.siteName" class="font-medium text-gemini-text">{{ bm.siteName }}</span>
                            <span
                                v-if="bm.folder"
                                class="inline-flex items-center gap-1 rounded-full bg-gemini-surface px-2.5 py-0.5 text-[11px] font-medium text-gemini-subtext"
                            >
                                <Folder class="h-3 w-3" />
                                {{ bm.folder }}
                            </span>
                            <span class="ml-auto text-[11px]">{{ formatDate(bm.createdAt) }}</span>
                        </div>

                        <h2 class="mt-1 text-base font-semibold tracking-tight text-gemini-text">
                            <a
                                :href="bm.url"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1.5 hover:text-gemini-blue hover:underline"
                            >
                                <span class="break-words">{{ bm.title }}</span>
                                <ExternalLink class="h-3.5 w-3.5 shrink-0 opacity-70" />
                            </a>
                        </h2>

                        <p class="mt-0.5 truncate text-xs text-gemini-blue/80">{{ bm.url }}</p>

                        <p
                            v-if="bm.description"
                            class="mt-2 line-clamp-3 text-sm leading-relaxed text-gemini-subtext"
                        >
                            {{ bm.description }}
                        </p>

                        <div v-if="bm.tags.length > 0" class="mt-2.5 flex flex-wrap gap-1.5">
                            <button
                                v-for="tag in bm.tags"
                                :key="tag"
                                type="button"
                                class="rounded-full bg-gemini-surface px-2.5 py-0.5 text-[11px] font-medium text-gemini-subtext hover:text-gemini-blue cursor-pointer"
                                @click="selectedTag = selectedTag === tag ? '' : tag"
                            >
                                #{{ tag }}
                            </button>
                        </div>

                        <div class="mt-3 flex flex-wrap items-center gap-2">
                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="copyText(bm.id, bm.url)"
                            >
                                <Check v-if="copiedKey === bm.id" class="h-3.5 w-3.5 text-emerald-600" />
                                <Copy v-else class="h-3.5 w-3.5" />
                                {{ copiedKey === bm.id ? 'Copied' : 'Copy URL' }}
                            </BaseButton>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="patchBookmark(bm.id, { isFavorite: !bm.isFavorite })"
                            >
                                <Star class="h-3.5 w-3.5" :class="bm.isFavorite ? 'fill-amber-400 text-amber-500' : ''" />
                                {{ bm.isFavorite ? 'Favorited' : 'Favorite' }}
                            </BaseButton>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                @click="patchBookmark(bm.id, { isArchived: !bm.isArchived })"
                            >
                                <ArchiveRestore v-if="bm.isArchived" class="h-3.5 w-3.5" />
                                <Archive v-else class="h-3.5 w-3.5" />
                                {{ bm.isArchived ? 'Restore' : 'Archive' }}
                            </BaseButton>

                            <BaseButton
                                variant="secondary"
                                class="px-3 py-1.5 text-xs"
                                aria-label="Delete bookmark"
                                @click="removeBookmark(bm.id)"
                            >
                                <Trash2 class="h-3.5 w-3.5" />
                            </BaseButton>
                        </div>
                    </div>
                </article>
            </div>
        </div>
    </main>
</template>
