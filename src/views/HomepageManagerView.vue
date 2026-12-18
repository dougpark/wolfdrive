<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import {
    formatDisplayTarget,
    HOMEPAGE_ICON_OPTIONS,
    resolveHomepageHref,
    resolveHomepageIcon,
    useHomepageLinks,
} from '@/composables/useHomepageLinks'
import type { HomepageLink, HomepageLinkIcon, HomepageLinkInput } from '@/types/homepage'
import {
    ArrowDown,
    ArrowUp,
    ExternalLink,
    Eye,
    EyeOff,
    Home,
    Pencil,
    Pin,
    Plus,
    Trash2,
    Upload,
} from 'lucide-vue-next'

const {
    links,
    loading,
    error,
    fetchLinks,
    createLink,
    updateLink,
    reorderLinks,
    deleteLink,
    importLinks,
} = useHomepageLinks()

const selectedCategory = ref<string>('All')

const showEditor = ref(false)
const editingId = ref<string | null>(null)
const formTitle = ref('')
const formUrl = ref('')
const formDescription = ref('')
const formCategory = ref('Homelab')
const showCategorySuggestions = ref(false)
const formIcon = ref<HomepageLinkIcon>('link')
const formOpenInNewTab = ref(true)
const formIsPinned = ref(false)
const formIsVisible = ref(true)
const saving = ref(false)
const formError = ref<string | null>(null)

const showImportModal = ref(false)
const importText = ref('')
const importSkipDuplicates = ref(true)
const importing = ref(false)
const importStatus = ref<string | null>(null)

const deletingLink = ref<HomepageLink | null>(null)

const categories = computed(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const item of links.value) {
        const cat = item.category || 'Homelab'
        if (!seen.has(cat)) {
            seen.add(cat)
            list.push(cat)
        }
    }
    return list
})

const pinnedGroup = computed(() => links.value.filter((item) => item.isPinned))

const categoryGroups = computed(() => {
    const groups: Array<{ category: string; items: HomepageLink[] }> = []
    const byCategory = new Map<string, HomepageLink[]>()
    for (const item of links.value) {
        if (item.isPinned) continue
        const key = item.category || 'Homelab'
        let bucket = byCategory.get(key)
        if (!bucket) {
            bucket = []
            byCategory.set(key, bucket)
            groups.push({ category: key, items: bucket })
        }
        bucket.push(item)
    }
    return groups
})

interface ManagerGroup {
    key: string
    label: string
    isPinnedGroup: boolean
    categoryIndex: number
    items: HomepageLink[]
}

const visibleGroups = computed<ManagerGroup[]>(() => {
    const result: ManagerGroup[] = []
    const filter = selectedCategory.value

    if (filter === 'All') {
        if (pinnedGroup.value.length > 0) {
            result.push({
                key: '__pinned__',
                label: 'Pinned (Top Row)',
                isPinnedGroup: true,
                categoryIndex: -1,
                items: pinnedGroup.value,
            })
        }
        categoryGroups.value.forEach((group, idx) => {
            result.push({
                key: group.category,
                label: group.category,
                isPinnedGroup: false,
                categoryIndex: idx,
                items: group.items,
            })
        })
        return result
    }

    const pinnedInCategory = pinnedGroup.value.filter((item) => (item.category || 'Homelab') === filter)
    if (pinnedInCategory.length > 0) {
        result.push({
            key: '__pinned__',
            label: `Pinned · ${filter}`,
            isPinnedGroup: true,
            categoryIndex: -1,
            items: pinnedInCategory,
        })
    }
    const catIdx = categoryGroups.value.findIndex((g) => g.category === filter)
    if (catIdx >= 0) {
        const group = categoryGroups.value[catIdx]!
        result.push({
            key: group.category,
            label: group.category,
            isPinnedGroup: false,
            categoryIndex: catIdx,
            items: group.items,
        })
    }
    return result
})

function buildOrderedIds(
    pinnedIds: string[],
    groups: Array<{ category: string; items: HomepageLink[] }>,
): string[] {
    return [
        ...pinnedIds,
        ...groups.flatMap((g) => g.items.map((item) => item.id)),
    ]
}

async function handleMoveCategory(categoryIndex: number, direction: -1 | 1) {
    const target = categoryIndex + direction
    if (categoryIndex < 0 || target < 0 || target >= categoryGroups.value.length) return
    const nextGroups = [...categoryGroups.value]
    const [moved] = nextGroups.splice(categoryIndex, 1)
    if (!moved) return
    nextGroups.splice(target, 0, moved)
    const orderedIds = buildOrderedIds(
        pinnedGroup.value.map((item) => item.id),
        nextGroups,
    )
    await reorderLinks(orderedIds)
}

async function handleMoveInGroup(group: ManagerGroup, itemId: string, direction: -1 | 1) {
    if (group.isPinnedGroup) {
        const ids = pinnedGroup.value.map((item) => item.id)
        const index = ids.indexOf(itemId)
        const target = index + direction
        if (index < 0 || target < 0 || target >= ids.length) return
        const [moved] = ids.splice(index, 1)
        if (!moved) return
        ids.splice(target, 0, moved)
        await reorderLinks(buildOrderedIds(ids, categoryGroups.value))
        return
    }

    const nextGroups = categoryGroups.value.map((g) => ({
        category: g.category,
        items: [...g.items],
    }))
    const targetGroup = nextGroups[group.categoryIndex]
    if (!targetGroup) return
    const index = targetGroup.items.findIndex((item) => item.id === itemId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= targetGroup.items.length) return
    const [moved] = targetGroup.items.splice(index, 1)
    if (!moved) return
    targetGroup.items.splice(target, 0, moved)

    await reorderLinks(
        buildOrderedIds(
            pinnedGroup.value.map((item) => item.id),
            nextGroups,
        ),
    )
}

const filteredCategorySuggestions = computed(() => {
    const q = formCategory.value.trim().toLowerCase()
    if (!q) return categories.value
    const matches = categories.value.filter((cat) => cat.toLowerCase().includes(q))
    // When editing a link whose category is already an exact match, still show all existing
    // categories so switching to another existing category is one click away.
    const isExactMatch = categories.value.some((cat) => cat.toLowerCase() === q)
    if (isExactMatch && matches.length === 1) {
        return categories.value
    }
    return matches
})

const isNewCategory = computed(() => {
    const q = formCategory.value.trim().toLowerCase()
    if (!q) return false
    return !categories.value.some((cat) => cat.toLowerCase() === q)
})

function selectCategory(cat: string) {
    formCategory.value = cat
    showCategorySuggestions.value = false
}

function handleCategoryBlur() {
    setTimeout(() => {
        showCategorySuggestions.value = false
    }, 120)
}

function openCreateModal() {
    editingId.value = null
    formTitle.value = ''
    formUrl.value = ''
    formDescription.value = ''
    formCategory.value = selectedCategory.value !== 'All' ? selectedCategory.value : 'Homelab'
    formIcon.value = 'link'
    formOpenInNewTab.value = true
    formIsPinned.value = false
    formIsVisible.value = true
    formError.value = null
    showEditor.value = true
}

function openEditModal(item: HomepageLink) {
    editingId.value = item.id
    formTitle.value = item.title
    formUrl.value = item.url
    formDescription.value = item.description || ''
    formCategory.value = item.category || 'Homelab'
    formIcon.value = item.icon
    formOpenInNewTab.value = item.openInNewTab
    formIsPinned.value = item.isPinned
    formIsVisible.value = item.isVisible
    formError.value = null
    showEditor.value = true
}

async function handleSave() {
    if (!formTitle.value.trim() || !formUrl.value.trim()) {
        formError.value = 'Title and URL are required.'
        return
    }
    saving.value = true
    formError.value = null
    try {
        const payload = {
            title: formTitle.value.trim(),
            url: formUrl.value.trim(),
            description: formDescription.value.trim() || null,
            category: formCategory.value.trim() || 'Homelab',
            icon: formIcon.value,
            openInNewTab: formOpenInNewTab.value,
            isPinned: formIsPinned.value,
            isVisible: formIsVisible.value,
        }
        const result = editingId.value
            ? await updateLink(editingId.value, payload)
            : await createLink(payload)
        if (result) {
            showEditor.value = false
        } else {
            formError.value = error.value || 'Failed to save link'
        }
    } finally {
        saving.value = false
    }
}

async function handleTogglePinned(item: HomepageLink) {
    await updateLink(item.id, { isPinned: !item.isPinned })
}

async function handleToggleVisible(item: HomepageLink) {
    await updateLink(item.id, { isVisible: !item.isVisible })
}

function parseImportText(raw: string): HomepageLinkInput[] {
    const trimmed = raw.trim()
    if (!trimmed) return []

    if (trimmed.startsWith('[')) {
        const parsed = JSON.parse(trimmed) as unknown
        if (!Array.isArray(parsed)) return []
        return parsed
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map((item) => ({
                title: String(item.title || '').trim(),
                url: String(item.url || '').trim(),
                description: typeof item.description === 'string' ? item.description.trim() : null,
                category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'Homelab',
                icon: typeof item.icon === 'string' ? (item.icon as HomepageLinkIcon) : undefined,
                isPinned: typeof item.isPinned === 'boolean' ? item.isPinned : false,
            }))
            .filter((item) => item.title && item.url)
    }

    const results: HomepageLinkInput[] = []
    for (const line of trimmed.split(/\r?\n/)) {
        const clean = line.trim()
        if (!clean || clean.startsWith('#')) continue
        const parts = clean.split('|').map((p) => p.trim())
        if (parts.length < 2 || !parts[0] || !parts[1]) continue
        results.push({
            title: parts[0],
            url: parts[1],
            category: parts[2] || 'Homelab',
            description: parts[3] || null,
        })
    }
    return results
}

async function handleBulkImport() {
    importStatus.value = null
    let parsed: HomepageLinkInput[]
    try {
        parsed = parseImportText(importText.value)
    } catch {
        importStatus.value = 'Invalid JSON format. Paste a JSON array or Title | URL | Category | Description lines.'
        return
    }
    if (parsed.length === 0) {
        importStatus.value = 'No valid links found. Use JSON or "Title | URL | Category | Description" per line.'
        return
    }

    importing.value = true
    try {
        const res = await importLinks(parsed, importSkipDuplicates.value)
        if (res) {
            importStatus.value = `Imported ${res.importedCount} link${res.importedCount === 1 ? '' : 's'}${res.skipped > 0 ? ` (${res.skipped} duplicate/invalid skipped)` : ''}.`
            if (res.importedCount > 0) {
                importText.value = ''
            }
        }
    } finally {
        importing.value = false
    }
}

async function handleConfirmDelete() {
    if (!deletingLink.value) return
    const id = deletingLink.value.id
    deletingLink.value = null
    await deleteLink(id)
}

onMounted(() => {
    void fetchLinks(true)
})
</script>

<template>
    <div class="mx-auto flex max-w-5xl flex-col gap-6 p-6 sm:p-8">
        <!-- Header -->
        <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div class="flex items-center gap-3.5">
                <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                    <Home class="h-5 w-5" />
                </div>
                <div>
                    <h1 class="text-xl font-semibold tracking-tight text-gemini-text">
                        Homepage Links
                    </h1>
                    <p class="text-xs text-gemini-subtext">
                        Manage the link cards shown on the isolated <span class="font-mono">/</span> start page.
                    </p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <a
                    href="/"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex items-center justify-center gap-2 rounded-xl border border-gemini-border bg-gemini-card px-4 py-2.5 text-sm font-medium text-gemini-text transition-colors hover:bg-gemini-surface"
                >
                    <ExternalLink class="h-4 w-4" />
                    Open Start Page
                </a>
                <BaseButton variant="secondary" @click="showImportModal = true; importStatus = null">
                    <Upload class="h-4 w-4" />
                    Bulk Import
                </BaseButton>
                <BaseButton variant="primary" @click="openCreateModal">
                    <Plus class="h-4 w-4" />
                    Add Link
                </BaseButton>
            </div>
        </header>

        <!-- Error Banner -->
        <div
            v-if="error"
            class="rounded-2xl border border-gemini-border bg-gemini-card px-5 py-3.5 text-sm text-gemini-text shadow-sm"
        >
            {{ error }}
        </div>

        <!-- Links List -->
        <section class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
            <!-- Category Filter Pills -->
            <div v-if="categories.length > 1" class="flex flex-wrap items-center gap-1.5">
                <BaseButton
                    :variant="selectedCategory === 'All' ? 'primary' : 'secondary'"
                    class="!rounded-full !px-3.5 !py-1.5 !text-xs"
                    @click="selectedCategory = 'All'"
                >
                    All ({{ links.length }})
                </BaseButton>
                <BaseButton
                    v-for="cat in categories"
                    :key="cat"
                    :variant="selectedCategory === cat ? 'primary' : 'secondary'"
                    class="!rounded-full !px-3.5 !py-1.5 !text-xs"
                    @click="selectedCategory = cat"
                >
                    {{ cat }}
                </BaseButton>
            </div>

            <div v-if="loading" class="py-12 text-center text-sm text-gemini-subtext">
                Loading homepage links...
            </div>

            <div
                v-else-if="visibleGroups.length === 0"
                class="rounded-2xl bg-gemini-surface px-6 py-12 text-center"
            >
                <p class="text-sm font-medium text-gemini-text">No links yet</p>
                <p class="mt-1 text-xs text-gemini-subtext">
                    Click "Add Link" or "Bulk Import" to populate your start page.
                </p>
            </div>

            <div v-else class="flex flex-col gap-6">
                <div
                    v-for="group in visibleGroups"
                    :key="group.key"
                    class="flex flex-col gap-2.5 rounded-2xl border border-gemini-border bg-gemini-surface p-4"
                >
                    <!-- Group Header with Whole-Category Reorder -->
                    <div class="flex flex-wrap items-center justify-between gap-2 px-1">
                        <div class="flex items-center gap-2">
                            <Pin v-if="group.isPinnedGroup" class="h-3.5 w-3.5 text-gemini-blue" />
                            <h2 class="text-xs font-semibold uppercase tracking-wider text-gemini-text">
                                {{ group.label }}
                            </h2>
                            <span class="rounded-full bg-gemini-card px-2 py-0.5 text-xs text-gemini-subtext">
                                {{ group.items.length }}
                            </span>
                        </div>

                        <div
                            v-if="!group.isPinnedGroup && selectedCategory === 'All' && categoryGroups.length > 1"
                            class="flex items-center gap-1.5"
                        >
                            <span class="text-xs text-gemini-subtext">Move category</span>
                            <BaseButton
                                variant="secondary"
                                aria-label="Move category up"
                                title="Move entire category up"
                                class="!px-2.5 !py-1 !text-xs"
                                :disabled="group.categoryIndex === 0"
                                @click="handleMoveCategory(group.categoryIndex, -1)"
                            >
                                <ArrowUp class="h-3.5 w-3.5" />
                            </BaseButton>
                            <BaseButton
                                variant="secondary"
                                aria-label="Move category down"
                                title="Move entire category down"
                                class="!px-2.5 !py-1 !text-xs"
                                :disabled="group.categoryIndex === categoryGroups.length - 1"
                                @click="handleMoveCategory(group.categoryIndex, 1)"
                            >
                                <ArrowDown class="h-3.5 w-3.5" />
                            </BaseButton>
                        </div>
                    </div>

                    <!-- Links in Group -->
                    <div class="flex flex-col gap-2">
                        <div
                            v-for="(item, itemIdx) in group.items"
                            :key="item.id"
                            class="flex flex-col gap-3 rounded-xl border border-gemini-border bg-gemini-card p-3.5 transition-colors hover:border-gemini-blue/40 sm:flex-row sm:items-center sm:justify-between"
                            :class="{ 'opacity-60': !item.isVisible }"
                        >
                            <div class="flex min-w-0 flex-1 items-center gap-3.5">
                                <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue">
                                    <component :is="resolveHomepageIcon(item.icon)" class="h-4 w-4" />
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="truncate text-sm font-medium text-gemini-text">
                                            {{ item.title }}
                                        </span>
                                        <span
                                            v-if="group.isPinnedGroup"
                                            class="rounded-full bg-gemini-surface px-2 py-0.5 text-xs text-gemini-subtext"
                                        >
                                            {{ item.category }}
                                        </span>
                                        <span
                                            v-if="!item.isVisible"
                                            class="rounded-full bg-gemini-surface px-2 py-0.5 text-xs font-medium text-gemini-subtext"
                                        >
                                            Hidden
                                        </span>
                                    </div>
                                    <p v-if="item.description" class="truncate text-xs text-gemini-subtext">
                                        {{ item.description }}
                                    </p>
                                    <a
                                        :href="resolveHomepageHref(item.url)"
                                        :title="item.url"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="block max-w-full truncate font-mono text-xs text-gemini-blue hover:underline"
                                    >
                                        {{ formatDisplayTarget(item.url) }}
                                    </a>
                                </div>
                            </div>

                            <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                                <BaseButton
                                    :variant="item.isPinned ? 'primary' : 'secondary'"
                                    :aria-label="item.isPinned ? 'Unpin link' : 'Pin link to top row'"
                                    :title="item.isPinned ? 'Unpin from top row' : 'Pin to top row'"
                                    class="!px-2.5 !py-1.5"
                                    @click="handleTogglePinned(item)"
                                >
                                    <Pin class="h-3.5 w-3.5" />
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    aria-label="Move link up"
                                    title="Move up within group"
                                    class="!px-2.5 !py-1.5"
                                    :disabled="itemIdx === 0"
                                    @click="handleMoveInGroup(group, item.id, -1)"
                                >
                                    <ArrowUp class="h-3.5 w-3.5" />
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    aria-label="Move link down"
                                    title="Move down within group"
                                    class="!px-2.5 !py-1.5"
                                    :disabled="itemIdx === group.items.length - 1"
                                    @click="handleMoveInGroup(group, item.id, 1)"
                                >
                                    <ArrowDown class="h-3.5 w-3.5" />
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    :aria-label="item.isVisible ? 'Hide link' : 'Show link'"
                                    :title="item.isVisible ? 'Hide from start page' : 'Show on start page'"
                                    class="!px-2.5 !py-1.5"
                                    @click="handleToggleVisible(item)"
                                >
                                    <Eye v-if="item.isVisible" class="h-3.5 w-3.5" />
                                    <EyeOff v-else class="h-3.5 w-3.5" />
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    aria-label="Edit link"
                                    title="Edit link"
                                    class="!px-2.5 !py-1.5"
                                    @click="openEditModal(item)"
                                >
                                    <Pencil class="h-3.5 w-3.5" />
                                </BaseButton>
                                <BaseButton
                                    variant="secondary"
                                    aria-label="Delete link"
                                    title="Delete link"
                                    class="!px-2.5 !py-1.5"
                                    @click="deletingLink = item"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                </BaseButton>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <!-- Add / Edit Link Modal -->
        <ModalShell
            v-if="showEditor"
            :title="editingId ? 'Edit Homepage Link' : 'Add Homepage Link'"
            @close="showEditor = false"
        >
            <template #body>
                <form class="flex flex-col gap-5" @submit.prevent="handleSave">
                    <div
                        v-if="formError"
                        class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-2.5 text-xs text-gemini-text"
                    >
                        {{ formError }}
                    </div>

                    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div class="flex flex-col gap-1.5">
                            <label for="hp-title" class="text-sm font-medium text-gemini-text">Title</label>
                            <BaseInput id="hp-title" v-model="formTitle" placeholder="e.g. Open WebUI" autofocus />
                        </div>

                        <div class="relative flex flex-col gap-1.5">
                            <label for="hp-category" class="text-sm font-medium text-gemini-text">Category</label>
                            <BaseInput
                                id="hp-category"
                                v-model="formCategory"
                                placeholder="e.g. Essentials, Homelab"
                                autocomplete="off"
                                @focus="showCategorySuggestions = true"
                                @input="showCategorySuggestions = true"
                                @blur="handleCategoryBlur"
                                @keydown.escape.stop="showCategorySuggestions = false"
                            />
                            <div
                                v-if="showCategorySuggestions && (filteredCategorySuggestions.length > 0 || isNewCategory)"
                                class="absolute top-full right-0 left-0 z-30 mt-1 flex max-h-52 flex-col gap-1 overflow-y-auto rounded-xl border border-gemini-border bg-gemini-card p-1.5 shadow-md"
                            >
                                <div
                                    v-if="filteredCategorySuggestions.length > 0"
                                    class="px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-gemini-subtext"
                                >
                                    Existing categories
                                </div>
                                <BaseButton
                                    v-for="cat in filteredCategorySuggestions"
                                    :key="cat"
                                    :variant="cat.toLowerCase() === formCategory.trim().toLowerCase() ? 'primary' : 'secondary'"
                                    class="!justify-start !border-0 !px-2.5 !py-1.5 !text-xs"
                                    @mousedown.prevent="selectCategory(cat)"
                                >
                                    {{ cat }}
                                </BaseButton>
                                <div
                                    v-if="isNewCategory"
                                    class="mt-0.5 border-t border-gemini-border px-2.5 pt-1.5 pb-1 text-xs text-gemini-subtext"
                                >
                                    Create new category:
                                    <span class="font-medium text-gemini-text">{{ formCategory.trim() }}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label for="hp-url" class="text-sm font-medium text-gemini-text">URL</label>
                        <BaseInput
                            id="hp-url"
                            v-model="formUrl"
                            placeholder="/share, :3000, :3030/dashboard, or https://example.com"
                        />
                        <p class="text-xs text-gemini-subtext">
                            Use <span class="font-mono">:port</span> (like <span class="font-mono">:8200</span>) to auto-match <span class="font-mono">aistation.local</span>, Tailscale, or LAN IP.
                        </p>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label for="hp-desc" class="text-sm font-medium text-gemini-text">Short Description</label>
                        <BaseInput
                            id="hp-desc"
                            v-model="formDescription"
                            placeholder="Brief description shown on the card"
                        />
                    </div>

                    <div class="flex flex-col gap-2">
                        <span class="text-sm font-medium text-gemini-text">Icon</span>
                        <div class="grid grid-cols-4 gap-2 sm:grid-cols-7">
                            <BaseButton
                                v-for="opt in HOMEPAGE_ICON_OPTIONS"
                                :key="opt.value"
                                :variant="formIcon === opt.value ? 'primary' : 'secondary'"
                                class="!flex-col !gap-1 !px-2 !py-2 !text-xs"
                                @click="formIcon = opt.value"
                            >
                                <component :is="opt.component" class="h-4 w-4" />
                                <span class="truncate">{{ opt.label }}</span>
                            </BaseButton>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-6 text-sm text-gemini-text">
                        <label class="flex cursor-pointer items-center gap-2">
                            <input v-model="formIsPinned" type="checkbox" class="h-4 w-4 rounded" />
                            <span>Pin to top row</span>
                        </label>
                        <label class="flex cursor-pointer items-center gap-2">
                            <input v-model="formOpenInNewTab" type="checkbox" class="h-4 w-4 rounded" />
                            <span>Open in new tab</span>
                        </label>
                        <label class="flex cursor-pointer items-center gap-2">
                            <input v-model="formIsVisible" type="checkbox" class="h-4 w-4 rounded" />
                            <span>Visible on start page</span>
                        </label>
                    </div>

                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="showEditor = false">
                            Cancel
                        </BaseButton>
                        <BaseButton type="submit" variant="primary" :disabled="saving">
                            {{ saving ? 'Saving...' : (editingId ? 'Save Changes' : 'Add Link') }}
                        </BaseButton>
                    </div>
                </form>
            </template>
        </ModalShell>

        <!-- Bulk Import Modal -->
        <ModalShell
            v-if="showImportModal"
            title="Bulk Import Homepage Links"
            @close="showImportModal = false"
        >
            <template #body>
                <div class="flex flex-col gap-4">
                    <p class="text-xs leading-relaxed text-gemini-subtext">
                        Paste a JSON array or one link per line using
                        <span class="font-mono text-gemini-text">Title | URL | Category | Description</span>.
                    </p>

                    <textarea
                        v-model="importText"
                        rows="8"
                        placeholder="Pi-hole | http://pihole.local/admin | Home Network | DNS ad blocker"
                        class="w-full resize-y rounded-xl border border-gemini-border bg-gemini-surface p-3.5 font-mono text-xs leading-relaxed text-gemini-text focus:border-gemini-blue focus:outline-none"
                    />

                    <label class="flex cursor-pointer items-center gap-2 text-sm text-gemini-text">
                        <input v-model="importSkipDuplicates" type="checkbox" class="h-4 w-4 rounded" />
                        <span>Skip duplicate URLs &amp; overlapping :port links</span>
                    </label>

                    <div
                        v-if="importStatus"
                        class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-2.5 text-xs text-gemini-text"
                    >
                        {{ importStatus }}
                    </div>

                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="showImportModal = false">
                            Close
                        </BaseButton>
                        <BaseButton variant="primary" :disabled="importing || !importText.trim()" @click="handleBulkImport">
                            {{ importing ? 'Importing...' : 'Import Links' }}
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>

        <!-- Delete Confirmation Modal -->
        <ModalShell
            v-if="deletingLink"
            title="Delete Homepage Link?"
            @close="deletingLink = null"
        >
            <template #body>
                <div class="flex flex-col gap-5">
                    <p class="text-sm leading-relaxed text-gemini-subtext">
                        Remove <span class="font-medium text-gemini-text">{{ deletingLink.title }}</span>
                        from the start page?
                    </p>
                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="deletingLink = null">
                            Cancel
                        </BaseButton>
                        <BaseButton variant="primary" @click="handleConfirmDelete">
                            Delete Link
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </div>
</template>
