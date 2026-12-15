<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, useSlots, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useVirtualizer, type VirtualItem } from '@tanstack/vue-virtual'
import { useTheme } from '@/composables/useTheme'
import { useFilePreview } from '@/composables/useFilePreview'
import FileActionsMenu from '@/components/common/FileActionsMenu.vue'
import CategoryPickerModal from '@/components/common/CategoryPickerModal.vue'
import TagPickerModal from '@/components/common/TagPickerModal.vue'
import TagFilterDropdown from '@/components/common/TagFilterDropdown.vue'
import BatchTagPanel from '@/components/common/BatchTagPanel.vue'
import BatchCategoryPanel, { type BatchFilterPayload } from '@/components/common/BatchCategoryPanel.vue'
import PlaylistPickerModal from '@/components/common/PlaylistPickerModal.vue'
import SongInfoModal from '@/components/common/SongInfoModal.vue'
import FilePreviewOverlay from '@/components/viewers/FilePreviewOverlay.vue'
import StarRating from '@/components/common/StarRating.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { getRating, isRatingTag, setRating } from '@/composables/useFileRating'
import { useCategories } from '@/composables/useCategories'
import type { MediaFile } from '@/types/media'
import {
    MEDIA_FILTERS,
    getCategoryIcon,
    resolveCategoryIcon,
} from '@/config/libraryCategories'
import { Search, Grid, List as ListIcon, Filter, Eye, ArrowUp, ArrowDown, X, Tags as TagsIcon, Boxes, Folder, HelpCircle, ListPlus, ChevronDown, PlayCircle } from 'lucide-vue-next'

const props = withDefaults(defineProps<{
    categoryId?: string
    categorySlug?: string
    categoryLabel?: string
    defaultFilter?: string | null
    scopeTagIds?: string[]
}>(), {
    categoryId: undefined,
    categorySlug: undefined,
    categoryLabel: undefined,
    defaultFilter: null,
    scopeTagIds: () => [],
})

/** Views opt into extra list-view columns by providing the column-header/column-cell slots. */
const slots = useSlots()
const hasExtraColumns = computed(() => !!slots['column-header'] && !!slots['column-cell'])

const emit = defineEmits<{
    (e: 'files-loaded', files: MediaFile[]): void
    /** Bubbled from the preview overlay when a viewer reports final progress on close. */
    (e: 'progress', payload: Record<string, unknown> & { fileId: string }): void
}>()

type SortKey = 'name' | 'type' | 'modified' | 'size'

const SORT_COLUMNS: { key: SortKey; label: string; class: string }[] = [
    { key: 'type', label: 'Type', class: 'w-12 text-right' },
    { key: 'modified', label: 'Date Modified', class: 'hidden sm:block w-24 text-right' },
    { key: 'size', label: 'Size', class: 'w-20 text-right' },
]

const { fetchCategories } = useCategories()

const isCategoryView = computed(() => Boolean(props.categoryId || props.categorySlug))
/** The unfiltered Files view gets the media-type & uncategorized filter chips. */
const showFilters = computed(() => !isCategoryView.value)
const showHeader = computed(() => isCategoryView.value)
const viewLabel = computed(() => props.categoryLabel || 'Files')

interface DirectoryOption {
    id: string
    path: string
    label: string | null
}

const directories = ref<DirectoryOption[]>([])
const selectedDirectoryId = ref('')
const files = ref<MediaFile[]>([])
const categoryCounts = ref<Record<string, number>>({})
/** Total rows matching the current query, ignoring the 1000-row cap on `files`. */
const totalMatchCount = ref(0)
const isLoading = ref(true)
const fileLoadError = ref('')
const hasLoadedOnce = ref(false)
const searchQuery = ref('')
const defaultFilterPaused = ref(false)
const isDefaultFilterBarOpen = ref(false)
const activeDefaultFilter = computed(() => defaultFilterPaused.value ? null : props.defaultFilter?.trim() || null)
const defaultFilterToggleTitle = computed(() => {
    if (!props.defaultFilter?.trim()) return 'Set default filter'
    if (defaultFilterPaused.value) return `Default filter paused: ${props.defaultFilter}`
    return `Default filter active: ${props.defaultFilter}`
})
const isSearchHelpOpen = ref(false)
const searchBoxRef = ref<HTMLElement | null>(null)
const selectedFilter = ref<string>('all')
const selectedTagIds = ref<Set<string>>(new Set())
const excludedTagIds = ref<Set<string>>(new Set())
const tagMatchMode = ref<'all' | 'any'>('all')
const viewMode = ref<'grid' | 'list'>('list')
const sortKey = ref<SortKey>('modified')
const sortDirection = ref<'asc' | 'desc'>('desc')
const showSkeleton = computed(() => isLoading.value && !hasLoadedOnce.value)
const router = useRouter()
const { isDark } = useTheme()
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
    goNext,
    goPrevious,
} = useFilePreview()

/** True when the current view is scoped to a category, directory, or filter chip. */
const hasScope = computed(() => isCategoryView.value || selectedFilter.value !== 'all' || Boolean(selectedDirectoryId.value))

const totalFileCount = computed(() =>
    Object.entries(categoryCounts.value)
        .filter(([key]) => key !== 'uncategorized')
        .reduce((sum, [, count]) => sum + count, 0),
)

const scopedCount = computed(() => {
    if (isCategoryView.value || selectedDirectoryId.value) return totalMatchCount.value
    if (selectedFilter.value === 'all') return totalFileCount.value
    return categoryCounts.value[selectedFilter.value] ?? totalMatchCount.value
})

const scopeLabel = computed(() =>
    isCategoryView.value ? viewLabel.value.toLowerCase() : selectedFilter.value,
)

/** File currently being re-categorized, or null when the modal is closed. */
const editingFile = ref<MediaFile | null>(null)
/** File currently being re-tagged, or null when the modal is closed. */
const editingTagsFile = ref<MediaFile | null>(null)
/** Ids of files checked for batch actions. */
const selectedFileIds = ref<Set<string>>(new Set())
const lastSelectedIndex = ref<number | null>(null)
const activeFileId = ref<string | null>(null)
const isViewActive = ref(true)
const isMobile = ref(false)
let mobileMql: MediaQueryList | null = null
/** Expanded row ID for the mobile 2nd-row detail drawer. */
const expandedFileId = ref<string | null>(null)
const isMobileSelectionMode = ref(false)
const showMobileCheckboxes = computed(() => isMobileSelectionMode.value || selectedFileIds.value.size > 0)

function updateIsMobile(event?: MediaQueryListEvent) {
    isMobile.value = event ? event.matches : (mobileMql?.matches ?? false)
}

function toggleExpandRow(id: string) {
    expandedFileId.value = expandedFileId.value === id ? null : id
}

function toggleMobileSelectionMode() {
    if (showMobileCheckboxes.value) {
        deselectAll()
    } else {
        isMobileSelectionMode.value = true
    }
}

function handleRowClick(file: MediaFile, index: number, event: MouseEvent) {
    if (isMobile.value) {
        if (showMobileCheckboxes.value) {
            handleFileCheckboxClick(file.id, index, event)
        } else {
            activeFileId.value = file.id
            handlePreview(file, files.value)
        }
        return
    }
    activeFileId.value = file.id
}
/** True when user opted to apply batch actions to ALL matching rows beyond the 1000-row cap. */
const selectAllMatching = ref(false)
const isBatchTagPanelOpen = ref(false)
const isBatchCategoryPanelOpen = ref(false)
/** Audio file IDs currently being added to a playlist via PlaylistPickerModal. */
const playlistModalFileIds = ref<string[] | null>(null)
const playlistModalSubtitle = ref<string | undefined>(undefined)
/** Audio file currently inspected in SongInfoModal. */
const songInfoFile = ref<MediaFile | null>(null)

const selectedAudioFileIds = computed(() =>
    files.value
        .filter((f) => selectedFileIds.value.has(f.id) && f.mediaCategory === 'audio')
        .map((f) => f.id),
)

function openPlaylistPickerForFile(file: MediaFile) {
    playlistModalFileIds.value = [file.id]
    playlistModalSubtitle.value = file.audioTitle || file.filename
}

function openPlaylistPickerForSelection() {
    if (selectedAudioFileIds.value.length === 0) return
    playlistModalFileIds.value = [...selectedAudioFileIds.value]
    playlistModalSubtitle.value = undefined
}
const isAllSelected = computed(() =>
    files.value.length > 0 && selectedFileIds.value.size === files.value.length,
)
const isPartiallySelected = computed(() =>
    selectedFileIds.value.size > 0 && selectedFileIds.value.size < files.value.length,
)
const effectiveSelectedCount = computed(() =>
    selectAllMatching.value ? totalMatchCount.value : selectedFileIds.value.size,
)

const currentBatchFilter = computed<BatchFilterPayload>(() => {
    const scopedTags = [...new Set([...props.scopeTagIds, ...selectedTagIds.value])]
    return {
        categoryId: props.categoryId ?? (showFilters.value && selectedFilter.value === 'uncategorized' ? 'uncategorized' : null),
        categorySlug: !props.categoryId && props.categorySlug ? props.categorySlug : null,
        directoryId: selectedDirectoryId.value || null,
        mediaCategory: showFilters.value && selectedFilter.value !== 'all' && selectedFilter.value !== 'uncategorized'
            ? selectedFilter.value
            : null,
        search: searchQuery.value.trim() || null,
        defaultFilter: activeDefaultFilter.value,
        tagIds: scopedTags.length ? scopedTags : undefined,
        excludeTagIds: excludedTagIds.value.size ? [...excludedTagIds.value] : undefined,
        tagMode: tagMatchMode.value,
    }
})

const selectionCategorySummary = computed(() => {
    if (selectAllMatching.value) return ''
    const counts = new Map<string, number>()
    for (const file of files.value) {
        if (!selectedFileIds.value.has(file.id)) continue
        const label = file.category?.name ?? 'Uncategorized'
        counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([label, count]) => `${count} ${label}`)
        .join(', ')
})

function handleFileCheckboxClick(id: string, index: number, event: MouseEvent) {
    selectAllMatching.value = false
    const next = new Set(selectedFileIds.value)
    if (event.shiftKey && lastSelectedIndex.value !== null && lastSelectedIndex.value !== index) {
        const start = Math.min(lastSelectedIndex.value, index)
        const end = Math.max(lastSelectedIndex.value, index)
        const shouldSelect = !next.has(id)
        for (let i = start; i <= end; i++) {
            const item = files.value[i]
            if (!item) continue
            if (shouldSelect) next.add(item.id)
            else next.delete(item.id)
        }
    } else {
        if (next.has(id)) next.delete(id)
        else next.add(id)
    }
    lastSelectedIndex.value = index
    activeFileId.value = id
    selectedFileIds.value = next
}

function selectAll() {
    selectAllMatching.value = false
    selectedFileIds.value = new Set(files.value.map((f) => f.id))
}

function deselectAll() {
    selectAllMatching.value = false
    isMobileSelectionMode.value = false
    lastSelectedIndex.value = null
    activeFileId.value = null
    selectedFileIds.value = new Set()
}

async function handleCategoriesSaved() {
    editingFile.value = null
    await Promise.all([fetchFiles(), fetchStats(), fetchCategories(true)])
}

async function handleTagsSaved() {
    editingTagsFile.value = null
    await fetchFiles()
}

async function handleBatchTagsChanged() {
    await fetchFiles()
}

async function handleBatchCategoriesChanged() {
    deselectAll()
    await Promise.all([fetchFiles(), fetchStats(), fetchCategories(true)])
}

async function fetchDirectories() {
    try {
        const res = await fetch('/api/directories')
        if (res.ok) directories.value = await res.json()
    } catch (err) {
        console.error('Failed to load directories:', err)
    }
}

async function fetchStats() {
    try {
        const params = new URLSearchParams()
        if (props.scopeTagIds.length) {
            params.set('tags', props.scopeTagIds.join(','))
            params.set('tagMode', 'all')
        }
        const query = params.toString()
        const res = await fetch(`/api/stats${query ? `?${query}` : ''}`)
        if (res.ok) categoryCounts.value = await res.json()
    } catch (err) {
        console.error('Failed to load category stats:', err)
    }
}

let filesRequestId = 0
async function fetchFiles() {
    const requestId = ++filesRequestId
    isLoading.value = true
    fileLoadError.value = ''
    selectAllMatching.value = false
    try {
        const params = new URLSearchParams()
        if (props.categoryId) {
            params.append('categoryId', props.categoryId)
        } else if (props.categorySlug) {
            params.append('categorySlug', props.categorySlug)
        } else if (selectedFilter.value === 'uncategorized') {
            params.append('categoryId', 'uncategorized')
        } else if (selectedFilter.value !== 'all') {
            params.append('category', selectedFilter.value)
        }
        if (selectedDirectoryId.value) {
            params.append('directoryId', selectedDirectoryId.value)
        }
        if (searchQuery.value.trim()) params.append('search', searchQuery.value.trim())
        if (activeDefaultFilter.value) params.append('defaultFilter', activeDefaultFilter.value)
        const scopedTagIds = new Set([...props.scopeTagIds, ...selectedTagIds.value])
        if (scopedTagIds.size) {
            params.append('tags', [...scopedTagIds].join(','))
            params.append('tagMode', tagMatchMode.value)
        }
        if (excludedTagIds.value.size) {
            params.append('excludeTags', [...excludedTagIds.value].join(','))
        }
        params.append('sort', sortKey.value)
        params.append('dir', sortDirection.value)
        params.append('limit', '1000')

        const res = await fetch(`/api/files?${params.toString()}`)
        if (!res.ok) throw new Error(`File request failed: ${res.status}`)
        const loadedFiles: MediaFile[] = await res.json()
        if (requestId !== filesRequestId) return
        files.value = loadedFiles
        totalMatchCount.value = Number(res.headers.get('X-Total-Count') ?? files.value.length)
        emit('files-loaded', files.value)
        // Drop selections for files no longer in the result set (filter/search changed).
        selectAllMatching.value = false
        lastSelectedIndex.value = null
        const visibleIds = new Set(files.value.map((f) => f.id))
        selectedFileIds.value = new Set([...selectedFileIds.value].filter((id) => visibleIds.has(id)))
    } catch (err) {
        if (requestId === filesRequestId) {
            console.error('Failed to load files:', err)
            fileLoadError.value = 'Unable to load files. Try changing the filter or reloading the page.'
        }
    } finally {
        if (requestId === filesRequestId) {
            isLoading.value = false
            hasLoadedOnce.value = true
        }
    }
}

function formatBytes(bytes: number) {
    if (bytes === 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}

const dateFormatter = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
})

function formatDate(mtimeMs: number) {
    if (!mtimeMs) return '—'
    return dateFormatter.format(new Date(mtimeMs))
}

function formatCount(count: number | undefined) {
    if (!count) return '0'
    if (count >= 1000) return `${(count / 1000).toFixed(1)}k`
    return count.toLocaleString()
}

/** Non-rating tags for the row chip list; rating tags are already shown as stars. */
function visibleTags(file: MediaFile) {
    return (file.tags ?? []).filter((tag) => !isRatingTag(tag.name))
}

function getFilterCount(filterId: string) {
    return filterId === 'all' ? totalFileCount.value : categoryCounts.value[filterId]
}

function toggleSort(key: SortKey) {
    if (sortKey.value === key) {
        sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc'
    } else {
        sortKey.value = key
        sortDirection.value = key === 'name' || key === 'type' ? 'asc' : 'desc'
    }
    fetchFiles()
}

function handleMobileSortSelect(event: Event) {
    const key = (event.target as HTMLSelectElement).value as SortKey
    sortKey.value = key
    sortDirection.value = key === 'name' || key === 'type' ? 'asc' : 'desc'
    fetchFiles()
}

function toggleSortDirection() {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc'
    fetchFiles()
}

let searchTimeout: ReturnType<typeof setTimeout>
watch(searchQuery, () => {
    clearTimeout(searchTimeout)
    searchTimeout = setTimeout(() => fetchFiles(), 300)
})

function clearSearch() {
    if (!searchQuery.value) return
    searchQuery.value = ''
    // Cancel the debounce the watcher just queued so the refetch is immediate.
    nextTick(() => {
        clearTimeout(searchTimeout)
        fetchFiles()
    })
}

watch(
    () => [props.categoryId, props.categorySlug],
    () => {
        defaultFilterPaused.value = false
        isDefaultFilterBarOpen.value = false
        selectedFilter.value = 'all'
        expandedFileId.value = null
        deselectAll()
        savedScrollTop = 0
        if (scrollParentRef.value) scrollParentRef.value.scrollTop = 0
        fetchFiles()
    },
)

watch(activeDefaultFilter, () => {
    deselectAll()
    fetchFiles()
})

watch(() => props.scopeTagIds, () => {
    fetchStats()
    fetchFiles()
}, { deep: true })

watch(selectedFilter, fetchFiles)
watch(selectedDirectoryId, fetchFiles)
watch(selectedTagIds, fetchFiles, { deep: true })
watch(excludedTagIds, fetchFiles, { deep: true })
watch(tagMatchMode, () => {
    if (selectedTagIds.value.size) fetchFiles()
})

/** Audio files get a dedicated album playback view instead of the bare inline preview. */
function handlePreview(file: MediaFile, list: MediaFile[]) {
    if (file.mediaCategory === 'audio') {
        router.push(`/music/play/${file.id}`)
        return
    }
    openPreview(file, list)
}

async function handleRate(file: MediaFile, rating: number) {
    const previousTags = file.tags
    const updated = await setRating(file.id, rating)
    file.tags = updated ?? previousTags
}

function handleFileTagsUpdated(event: Event) {
    const { fileId, tags } = (event as CustomEvent<{ fileId: string; tags: MediaFile['tags'] }>).detail
    const matchingFile = files.value.find((file) => file.id === fileId)
    if (matchingFile) matchingFile.tags = tags
}

// The scrollable ancestor is AppLayout's <main>, not window; found lazily since
// this component doesn't own that element. Saved/restored across keep-alive toggles,
// and reused below as the row virtualizer's scroll element.
const rootEl = ref<HTMLElement | null>(null)
const scrollParentRef = ref<HTMLElement | null>(null)
let savedScrollTop = 0

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
    let node = el?.parentElement ?? null
    while (node) {
        const overflowY = getComputedStyle(node).overflowY
        // Identify the scrollable ancestor by its CSS alone — not whether it currently
        // overflows, since on first load (before the file list renders) it often doesn't
        // yet, which would otherwise leave the virtualizer permanently without a scroll element.
        if (overflowY === 'auto' || overflowY === 'scroll') return node
        node = node.parentElement
    }
    return null
}

onActivated(() => {
    isViewActive.value = true
    defaultFilterPaused.value = false
    isDefaultFilterBarOpen.value = false
    if (!scrollParentRef.value) scrollParentRef.value = findScrollParent(rootEl.value)
    if (scrollParentRef.value) scrollParentRef.value.scrollTop = savedScrollTop
    nextTick(updateScrollMargin)
})

onDeactivated(() => {
    isViewActive.value = false
    if (scrollParentRef.value) savedScrollTop = scrollParentRef.value.scrollTop
})

function isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    const tag = target.tagName
    return (
        target.isContentEditable ||
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        tag === 'A'
    )
}

function hasOpenModalOrOverlay(): boolean {
    return (
        isBatchCategoryPanelOpen.value ||
        isBatchTagPanelOpen.value ||
        Boolean(editingFile.value) ||
        Boolean(editingTagsFile.value) ||
        Boolean(previewFile.value) ||
        Boolean(playlistModalFileIds.value) ||
        Boolean(songInfoFile.value) ||
        isSearchHelpOpen.value ||
        Boolean(document.querySelector('[role="dialog"]'))
    )
}

function handleGlobalKeydown(event: KeyboardEvent) {
    if (!isViewActive.value) return

    if (event.key === 'Escape' && isSearchHelpOpen.value) {
        isSearchHelpOpen.value = false
        return
    }
    if (event.key === 'Escape' && (selectedFileIds.value.size > 0 || activeFileId.value) && !hasOpenModalOrOverlay()) {
        deselectAll()
        return
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (hasOpenModalOrOverlay() || isInteractiveTarget(event.target)) return

    if (event.code === 'Space' || event.key === ' ') {
        const targetFile =
            (activeFileId.value ? files.value.find((f) => f.id === activeFileId.value) : undefined) ??
            files.value.find((f) => selectedFileIds.value.has(f.id))
        if (!targetFile) return
        event.preventDefault()
        handlePreview(targetFile, files.value)
        return
    }

    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && files.value.length > 0) {
        const currentIndex = activeFileId.value
            ? files.value.findIndex((f) => f.id === activeFileId.value)
            : -1
        const nextIndex = event.key === 'ArrowDown'
            ? (currentIndex < 0 ? 0 : Math.min(files.value.length - 1, currentIndex + 1))
            : (currentIndex <= 0 ? 0 : currentIndex - 1)
        const nextFile = files.value[nextIndex]
        if (!nextFile) return
        event.preventDefault()
        activeFileId.value = nextFile.id
        if (viewMode.value === 'list') {
            rowVirtualizer.value.scrollToIndex(nextIndex, { align: 'auto' })
        }
    }
}

function handleDocumentClick(event: MouseEvent) {
    if (isSearchHelpOpen.value && !searchBoxRef.value?.contains(event.target as Node)) {
        isSearchHelpOpen.value = false
    }
}

onMounted(() => {
    mobileMql = window.matchMedia('(max-width: 767px)')
    updateIsMobile()
    mobileMql.addEventListener('change', updateIsMobile)
    window.addEventListener('wolfdrive:file-tags-updated', handleFileTagsUpdated)
    document.addEventListener('keydown', handleGlobalKeydown)
    document.addEventListener('click', handleDocumentClick)
})

onBeforeUnmount(() => {
    mobileMql?.removeEventListener('change', updateIsMobile)
    window.removeEventListener('wolfdrive:file-tags-updated', handleFileTagsUpdated)
    document.removeEventListener('keydown', handleGlobalKeydown)
    document.removeEventListener('click', handleDocumentClick)
})

// --- List-view row virtualization: up to 1000 rows would otherwise all mount at once ---

/** Wraps the sticky header (top bar, filters, batch action bar) and the subheader below it
 * (two separate elements now, since the sticky header's own parent must span the full scroll
 * range to stay pinned); both are observed so layout shifts (batch bar appearing, wrapped
 * filter chips, etc.) keep the virtualizer's scroll math correct. */
const aboveListEl = ref<HTMLElement | null>(null)
const belowStickyEl = ref<HTMLElement | null>(null)
const listBodyEl = ref<HTMLElement | null>(null)
const scrollMarginPx = ref(0)
let resizeObserver: ResizeObserver | null = null

function updateScrollMargin() {
    if (!listBodyEl.value || !scrollParentRef.value) return
    const listRect = listBodyEl.value.getBoundingClientRect()
    const scrollRect = scrollParentRef.value.getBoundingClientRect()
    scrollMarginPx.value = listRect.top - scrollRect.top + scrollParentRef.value.scrollTop
}

const rowVirtualizer = useVirtualizer(computed(() => ({
    count: files.value.length,
    getScrollElement: () => scrollParentRef.value,
    estimateSize: () => 57,
    overscan: 10,
    scrollMargin: scrollMarginPx.value,
    getItemKey: (index: number) => files.value[index]?.id ?? index,
})))

const totalRowsSize = computed(() => rowVirtualizer.value.getTotalSize())

const virtualRows = computed(() =>
    rowVirtualizer.value.getVirtualItems()
        .map((item) => ({ item, file: files.value[item.index] }))
        .filter((row): row is { item: VirtualItem; file: MediaFile } => !!row.file),
)

function measureRow(el: Element | null) {
    rowVirtualizer.value.measureElement(el)
}

watch(viewMode, async (mode) => {
    if (mode === 'list') {
        await nextTick()
        updateScrollMargin()
    }
})

watch(showSkeleton, async (isSkeleton) => {
    if (!isSkeleton) {
        await nextTick()
        updateScrollMargin()
    }
})

watch(listBodyEl, (el) => {
    if (el) nextTick(updateScrollMargin)
})

onMounted(() => {
    // Deep-link support: /files?tags=tag_id&excludeTags=tag_id2 from the tag manager's "view files" action.
    const route = useRoute()
    const routeTags = route.query.tags
    if (typeof routeTags === 'string') {
        selectedTagIds.value = new Set(routeTags.split(',').filter(Boolean))
    }
    const routeExcludeTags = route.query.excludeTags
    if (typeof routeExcludeTags === 'string') {
        excludedTagIds.value = new Set(routeExcludeTags.split(',').filter(Boolean))
    }
    scrollParentRef.value = findScrollParent(rootEl.value)
    fetchStats()
    fetchDirectories()
    fetchFiles()

    resizeObserver = new ResizeObserver(updateScrollMargin)
    if (aboveListEl.value) resizeObserver.observe(aboveListEl.value)
    if (belowStickyEl.value) resizeObserver.observe(belowStickyEl.value)
    nextTick(updateScrollMargin)
})

onBeforeUnmount(() => {
    resizeObserver?.disconnect()
})
</script>

<template>
    <div ref="rootEl" class="bg-gemini-bg text-gemini-text transition-colors duration-200">
        <main class="mx-auto w-full max-w-7xl px-3 py-4 sm:px-6 md:py-8 lg:px-8">

            <div class="sticky top-0 z-10 bg-gemini-bg pb-2">
                <div ref="aboveListEl">
                    <!-- Top Bar: Title, Search & View Toggles -->
                    <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 md:gap-4"
                        :class="categoryId && isDefaultFilterBarOpen ? 'mb-3' : 'mb-3 md:mb-8'">

                        <div class="flex flex-1 items-center gap-3 min-w-0">
                            <h1 v-if="showHeader"
                                class="shrink-0 text-xl font-semibold tracking-tight text-gemini-text">
                                {{ viewLabel }}
                            </h1>

                            <div ref="searchBoxRef" class="relative flex-1 max-w-lg">
                                <Search
                                    class="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gemini-subtext" />
                                <input v-model="searchQuery" type="text"
                                    :placeholder="`Search ${viewLabel.toLowerCase()}...`"
                                    :class="searchQuery ? 'pr-16' : 'pr-10'"
                                    class="w-full bg-gemini-card border border-gemini-border rounded-xl pl-10 py-2.5 text-sm text-gemini-text placeholder:text-gemini-subtext focus:outline-none focus:border-gemini-blue transition-colors"
                                    @keydown.esc="clearSearch" />
                                <div class="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                                    <button v-if="searchQuery" type="button" aria-label="Clear search" title="Clear search"
                                        class="cursor-pointer rounded-lg p-1 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                                        @click="clearSearch">
                                        <X class="h-4 w-4" />
                                    </button>
                                    <button type="button" aria-label="Search syntax help" title="Search syntax help"
                                        :aria-expanded="isSearchHelpOpen"
                                        class="cursor-pointer rounded-lg p-1 transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                                        :class="isSearchHelpOpen ? 'bg-gemini-surface text-gemini-blue' : 'text-gemini-subtext'"
                                        @click.stop="isSearchHelpOpen = !isSearchHelpOpen">
                                        <HelpCircle class="h-4 w-4" />
                                    </button>
                                </div>

                                <div v-if="isSearchHelpOpen"
                                    class="absolute left-0 top-full z-50 mt-2 w-80 sm:w-96 rounded-xl border border-gemini-border bg-gemini-card p-4 text-xs text-gemini-text shadow-[0_8px_24px_rgba(0,0,0,0.12)] space-y-3">
                                    <div class="flex items-center justify-between">
                                        <span class="font-semibold text-gemini-text">Search syntax</span>
                                        <span class="text-[11px] text-gemini-subtext">Operators must be UPPERCASE</span>
                                    </div>
                                    <div class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 items-baseline">
                                        <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] text-gemini-blue">a b</code>
                                        <span class="text-gemini-subtext">Match both (same as <code class="font-mono text-gemini-text">a AND b</code>)</span>
                                        <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] text-gemini-blue">a OR b</code>
                                        <span class="text-gemini-subtext">Match either term</span>
                                        <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] text-gemini-blue">-term</code>
                                        <span class="text-gemini-subtext">Exclude term (or <code class="font-mono text-gemini-text">NOT term</code>)</span>
                                        <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] text-gemini-blue">"exact phrase"</code>
                                        <span class="text-gemini-subtext">Match exact phrase</span>
                                        <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] text-gemini-blue">(a OR b) -c</code>
                                        <span class="text-gemini-subtext">Group boolean expressions</span>
                                    </div>
                                    <div class="border-t border-gemini-border pt-2.5 space-y-1">
                                        <div class="font-medium text-gemini-text">Field filters</div>
                                        <div class="flex flex-wrap gap-1.5 font-mono text-[11px] text-gemini-blue">
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">tag:5-Star</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">-tag:1-Star</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">ext:pdf</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">cat:books</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">path:2025</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">name:invoice</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">art:ai</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">art:missing</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">vocals:yes</code>
                                            <code class="rounded bg-gemini-surface px-1.5 py-0.5">vocals:no</code>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <button v-if="categoryId" type="button"
                                :aria-label="defaultFilterToggleTitle"
                                :title="defaultFilterToggleTitle"
                                :aria-expanded="isDefaultFilterBarOpen"
                                class="relative shrink-0 cursor-pointer rounded-xl border p-3 transition-colors"
                                :class="isDefaultFilterBarOpen || activeDefaultFilter
                                    ? 'border-gemini-blue/40 bg-gemini-surface text-gemini-blue'
                                    : 'border-gemini-border bg-gemini-card text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'"
                                @click="isDefaultFilterBarOpen = !isDefaultFilterBarOpen">
                                <Filter class="h-4 w-4" />
                                <span v-if="activeDefaultFilter"
                                    class="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-gemini-blue" />
                            </button>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 self-end sm:self-auto">
                            <select v-if="directories.length > 0" v-model="selectedDirectoryId"
                                aria-label="Filter by folder"
                                class="max-w-48 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none">
                                <option value="">All folders</option>
                                <option v-for="dir in directories" :key="dir.id" :value="dir.id">
                                    {{ dir.label || dir.path }}
                                </option>
                            </select>

                            <TagFilterDropdown v-model:selected-ids="selectedTagIds"
                                v-model:excluded-ids="excludedTagIds"
                                v-model:match-mode="tagMatchMode" />

                            <div
                                class="flex items-center gap-1 bg-gemini-card border border-gemini-border rounded-xl p-1">
                                <button @click="viewMode = 'grid'"
                                    class="p-2 rounded-lg transition-colors cursor-pointer"
                                    :class="viewMode === 'grid' ? 'bg-gemini-surface text-gemini-blue' : 'text-gemini-subtext hover:text-gemini-text'"
                                    title="Grid View">
                                    <Grid class="h-4 w-4" />
                                </button>
                                <button @click="viewMode = 'list'"
                                    class="p-2 rounded-lg transition-colors cursor-pointer"
                                    :class="viewMode === 'list' ? 'bg-gemini-surface text-gemini-blue' : 'text-gemini-subtext hover:text-gemini-text'"
                                    title="List View">
                                    <ListIcon class="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div v-if="categoryId && isDefaultFilterBarOpen" class="mb-4 flex flex-wrap items-center gap-2 text-sm text-gemini-subtext">
                        <template v-if="defaultFilter">
                            <span>{{ defaultFilterPaused ? 'Default filter paused:' : 'Default filter:' }}</span>
                            <code class="rounded-xl bg-gemini-surface px-3 py-2 text-gemini-text break-all">{{ defaultFilter }}</code>
                            <BaseButton :aria-label="defaultFilterPaused ? 'Resume default filter' : 'Pause default filter'"
                                @click="defaultFilterPaused = !defaultFilterPaused">
                                {{ defaultFilterPaused ? 'Resume' : 'Pause' }}
                            </BaseButton>
                        </template>
                        <BaseButton @click="router.push({ path: '/categories', query: { edit: categoryId } })">
                            {{ defaultFilter ? 'Edit filter' : 'Set default filter' }}
                        </BaseButton>
                    </div>

                    <!-- Quick media-type filters for the unfiltered Files view -->
                    <div v-if="showFilters" class="mb-2 md:mb-3 flex items-center gap-2 overflow-x-auto pb-2 md:pb-4 no-scrollbar">
                        <button v-for="filter in MEDIA_FILTERS" :key="filter.id" type="button"
                            class="flex shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition-all"
                            :class="selectedFilter === filter.id
                                ? 'border border-gemini-blue/30 bg-gemini-surface text-gemini-blue shadow-xs'
                                : 'border border-gemini-border bg-gemini-card text-gemini-subtext hover:border-gemini-subtext/40 hover:text-gemini-text'"
                            @click="selectedFilter = filter.id">
                            <component :is="filter.icon" class="h-4 w-4" />
                            <span>{{ filter.label }}</span>
                            <span class="rounded-md px-1.5 py-0.5 font-mono text-xs transition-colors"
                                :class="selectedFilter === filter.id ? 'bg-gemini-blue/15 font-semibold text-gemini-blue' : 'bg-gemini-surface/80 text-gemini-subtext/70'">
                                {{ formatCount(getFilterCount(filter.id)) }}
                            </span>
                        </button>
                    </div>

                    <!-- Batch Action Bar -->
                    <div v-if="selectedFileIds.size > 0 && !isLoading && !fileLoadError"
                        class="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5">
                        <div class="flex flex-wrap items-center gap-2 text-sm">
                            <span class="font-medium text-gemini-blue">
                                {{ effectiveSelectedCount.toLocaleString() }} selected
                            </span>
                            <button v-if="isAllSelected && totalMatchCount > files.length && !selectAllMatching"
                                type="button"
                                class="cursor-pointer text-xs font-medium text-gemini-blue underline hover:opacity-80"
                                @click="selectAllMatching = true">
                                Select all {{ totalMatchCount.toLocaleString() }} matching files
                            </button>
                            <span v-else-if="selectAllMatching" class="text-xs text-gemini-blue">
                                (All {{ totalMatchCount.toLocaleString() }} matching files selected)
                            </span>
                            <span class="hidden text-xs text-gemini-subtext sm:inline">
                                &bull; Tip: Shift+Click to select a range
                            </span>
                        </div>
                        <div class="flex items-center gap-2">
                            <button type="button"
                                class="flex cursor-pointer items-center gap-2 rounded-lg bg-gemini-card px-3 py-1.5 text-sm font-medium text-gemini-blue border border-gemini-blue/30 transition-colors hover:bg-gemini-surface"
                                @click="isBatchCategoryPanelOpen = true">
                                <Boxes class="h-4 w-4" />
                                Assign category
                            </button>
                            <button v-if="!selectAllMatching && selectedAudioFileIds.length > 0" type="button"
                                class="flex cursor-pointer items-center gap-2 rounded-lg bg-gemini-card px-3 py-1.5 text-sm font-medium text-gemini-blue border border-gemini-blue/30 transition-colors hover:bg-gemini-surface"
                                @click="openPlaylistPickerForSelection">
                                <ListPlus class="h-4 w-4" />
                                Add to playlist
                            </button>
                            <button v-if="!selectAllMatching" type="button"
                                class="flex cursor-pointer items-center gap-2 rounded-lg bg-gemini-card px-3 py-1.5 text-sm font-medium text-gemini-blue border border-gemini-blue/30 transition-colors hover:bg-gemini-surface"
                                @click="isBatchTagPanelOpen = true">
                                <TagsIcon class="h-4 w-4" />
                                Manage tags
                            </button>
                            <button type="button"
                                class="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-gemini-subtext transition-colors hover:text-gemini-text"
                                title="Clear selection (Esc)" aria-label="Clear selection" @click="deselectAll">
                                <X class="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Contextual Count Subheader -->
            <div ref="belowStickyEl">
                <p v-if="fileLoadError" role="alert" class="mb-4 text-sm text-gemini-subtext">{{ fileLoadError }}</p>
                <div class="flex items-center justify-between text-xs text-gemini-subtext mb-5 px-1 font-medium">
                    <div>
                        <span v-if="searchQuery.trim()">
                            Found <strong class="text-gemini-text font-semibold">{{ totalMatchCount.toLocaleString()
                            }}</strong> results
                            <span v-if="hasScope"> in {{ scopeLabel }}</span>
                            for "<span class="italic text-gemini-text">{{ searchQuery }}</span>"
                        </span>
                        <span v-else-if="hasScope">
                            <strong class="text-gemini-text font-semibold">{{ scopedCount.toLocaleString() }}</strong>
                            {{ scopeLabel }} files
                        </span>
                        <span v-else>
                            <strong class="text-gemini-text font-semibold">{{ totalFileCount.toLocaleString()
                            }}</strong>
                            total
                            indexed files
                        </span>
                    </div>

                    <span v-if="files.length >= 1000" class="text-amber-500 font-mono text-[11px]">
                        (Capped at 1000 items)
                    </span>
                </div>
            </div>

            <!-- Loading Skeleton: only before the first result set, so refetches don't flash a layout swap -->
            <div v-if="showSkeleton && viewMode === 'grid'"
                class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                <div v-for="n in 10" :key="n"
                    class="bg-gemini-card border border-gemini-border rounded-xl p-4 h-36 animate-pulse"></div>
            </div>

            <div v-else-if="showSkeleton"
                class="bg-gemini-card border border-gemini-border rounded-2xl overflow-hidden divide-y divide-gemini-border">
                <div v-for="n in 10" :key="n" class="h-[57px] animate-pulse px-5 py-3.5">
                    <div class="h-full w-1/3 rounded-lg bg-gemini-surface"></div>
                </div>
            </div>

            <!-- Empty State -->
            <div v-else-if="files.length === 0 && !isLoading"
                class="text-center py-16 bg-gemini-card border border-dashed border-gemini-border rounded-3xl p-8">
                <Filter class="h-10 w-10 text-gemini-subtext mx-auto mb-3 opacity-60" />
                <h3 class="text-base font-semibold text-gemini-text">No files found</h3>
                <p class="text-sm text-gemini-subtext mt-1">Try adjusting your search terms or scan additional folders
                    in
                    Settings.</p>
            </div>

            <!-- GRID VIEW -->
            <div v-else-if="viewMode === 'grid'"
                class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 transition-opacity duration-150"
                :class="{ 'opacity-50': isLoading }">
                <div v-for="(file, idx) in files" :key="file.id"
                    class="group relative bg-gemini-card border border-gemini-border hover:border-gemini-blue rounded-xl p-4 transition-all duration-200 hover:shadow-md cursor-pointer flex flex-col justify-between"
                    :class="selectedFileIds.has(file.id) || activeFileId === file.id ? 'border-gemini-blue bg-gemini-blue/5' : ''"
                    @click="handleRowClick(file, idx, $event)"
                    @dblclick="!isMobile && handlePreview(file, files)">
                    <input type="checkbox" :checked="selectedFileIds.has(file.id)" :disabled="isLoading || !!fileLoadError"
                        class="absolute left-3 top-3 z-10 h-4 w-4 cursor-pointer accent-gemini-blue"
                        :class="showMobileCheckboxes ? 'block' : 'hidden md:block'"
                        :aria-label="`Select ${file.filename}`" @click.stop="handleFileCheckboxClick(file.id, idx, $event)" />
                    <div
                        class="h-24 w-full bg-gemini-surface rounded-lg flex items-center justify-center mb-3 group-hover:scale-[1.02] transition-transform">
                        <component :is="getCategoryIcon(file.mediaCategory)"
                            class="h-8 w-8 text-gemini-subtext group-hover:text-gemini-blue transition-colors" />
                    </div>

                    <div class="min-w-0">
                        <span class="block text-sm font-medium text-gemini-text truncate" :title="file.filename">
                            {{ file.filename }}
                        </span>
                        <div class="flex items-center justify-between text-xs text-gemini-subtext mt-1">
                            <span class="uppercase font-mono text-[10px]">{{ file.extension }}</span>
                            <span>{{ formatBytes(file.sizeBytes) }}</span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- LIST VIEW -->
            <div v-else
                class="bg-gemini-card border border-gemini-border rounded-2xl overflow-hidden transition-opacity duration-150"
                :class="{ 'opacity-50': isLoading }">

                <!-- Mobile Sort & Selection Bar -->
                <div
                    class="flex md:hidden items-center justify-between gap-2 border-b border-gemini-border bg-gemini-surface/60 px-3.5 py-2 text-xs font-medium text-gemini-subtext">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <select :value="sortKey" aria-label="Sort files by"
                            class="cursor-pointer rounded-lg border border-gemini-border bg-gemini-card px-2 py-1 text-xs font-medium text-gemini-text focus:border-gemini-blue focus:outline-none"
                            @change="handleMobileSortSelect">
                            <option value="modified">Modified</option>
                            <option value="name">Name</option>
                            <option value="size">Size</option>
                            <option value="type">Type</option>
                        </select>
                        <button type="button"
                            class="cursor-pointer rounded-lg border border-gemini-border bg-gemini-card p-1.5 text-gemini-subtext transition-colors hover:text-gemini-text"
                            :aria-label="sortDirection === 'asc' ? 'Sort descending' : 'Sort ascending'"
                            :title="sortDirection === 'asc' ? 'Ascending' : 'Descending'"
                            @click="toggleSortDirection">
                            <component :is="sortDirection === 'asc' ? ArrowUp : ArrowDown" class="h-3.5 w-3.5" />
                        </button>
                    </div>

                    <div class="flex items-center gap-2 shrink-0">
                        <button v-if="showMobileCheckboxes" type="button"
                            class="cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-gemini-blue transition-colors hover:bg-gemini-blue/10"
                            @click="isAllSelected ? deselectAll() : selectAll()">
                            {{ isAllSelected ? 'Clear' : 'Select all' }}
                        </button>
                        <button type="button"
                            class="cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors"
                            :class="showMobileCheckboxes
                                ? 'border-gemini-blue/40 bg-gemini-blue/10 text-gemini-blue'
                                : 'border-gemini-border bg-gemini-card text-gemini-subtext hover:text-gemini-text'"
                            @click="toggleMobileSelectionMode">
                            {{ showMobileCheckboxes ? 'Done' : 'Select' }}
                        </button>
                    </div>
                </div>

                <!-- Desktop Column Headers -->
                <div
                    class="hidden md:flex items-center justify-between border-b border-gemini-border bg-gemini-surface/60 px-5 py-2 text-xs font-medium text-gemini-subtext">
                    <div class="flex min-w-0 flex-1 items-center gap-3.5 pr-4">
                        <input type="checkbox" :checked="isAllSelected" :indeterminate="isPartiallySelected" :disabled="isLoading || !!fileLoadError"
                            class="h-4 w-4 shrink-0 cursor-pointer accent-gemini-blue" aria-label="Select all"
                            @click="isAllSelected ? deselectAll() : selectAll()" />
                        <button type="button"
                            class="flex cursor-pointer items-center gap-1 transition-colors hover:text-gemini-text"
                            :class="{ 'font-semibold text-gemini-blue': sortKey === 'name' }"
                            @click="toggleSort('name')">
                            Name
                            <component v-if="sortKey === 'name'" :is="sortDirection === 'asc' ? ArrowUp : ArrowDown"
                                class="h-3 w-3" />
                        </button>
                    </div>

                    <div class="flex shrink-0 items-center gap-4">
                        <span class="w-24 text-right">Rating</span>
                        <slot name="column-header"></slot>
                        <button v-for="column in SORT_COLUMNS" :key="column.key" type="button" :class="[
                            column.class,
                            sortKey === column.key ? 'font-semibold text-gemini-blue' : '',
                        ]" class="cursor-pointer transition-colors hover:text-gemini-text"
                            @click="toggleSort(column.key)">
                            <span class="inline-flex items-center gap-1">
                                {{ column.label }}
                                <component v-if="sortKey === column.key"
                                    :is="sortDirection === 'asc' ? ArrowUp : ArrowDown" class="h-3 w-3" />
                            </span>
                        </button>
                        <span class="w-4"></span>
                        <span class="w-8"></span>
                    </div>
                </div>

                <div ref="listBodyEl" :style="{ height: `${totalRowsSize}px`, position: 'relative' }">
                    <div v-for="row in virtualRows" :key="row.item.key" :ref="measureRow" :data-index="row.item.index"
                        class="absolute top-0 left-0 flex w-full flex-col border-b border-gemini-border px-3.5 py-3 md:px-5 md:py-3.5 hover:bg-gemini-surface/60 transition-colors cursor-pointer"
                        :class="selectedFileIds.has(row.file.id) || activeFileId === row.file.id ? 'bg-gemini-blue/5' : ''"
                        :style="{ transform: `translateY(${row.item.start - scrollMarginPx}px)` }"
                        @click="handleRowClick(row.file, row.item.index, $event)"
                        @dblclick="!isMobile && handlePreview(row.file, files)">
                        <!-- Primary Row -->
                        <div class="flex w-full items-center justify-between">
                            <div class="flex items-center gap-3 md:gap-3.5 min-w-0 flex-1 pr-2 md:pr-4">
                                <input type="checkbox" :checked="selectedFileIds.has(row.file.id)" :disabled="isLoading || !!fileLoadError"
                                    class="h-4 w-4 shrink-0 cursor-pointer accent-gemini-blue"
                                    :class="showMobileCheckboxes ? 'block' : 'hidden md:block'"
                                    :aria-label="`Select ${row.file.filename}`"
                                    @click.stop="handleFileCheckboxClick(row.file.id, row.item.index, $event)" />
                                <button type="button"
                                    class="p-1.5 -m-1.5 rounded-lg text-gemini-blue hover:bg-gemini-blue/10 transition-colors cursor-pointer shrink-0"
                                    :aria-label="`Preview ${row.file.filename}`"
                                    :title="`Preview ${row.file.filename}`"
                                    @click.stop="isMobile && showMobileCheckboxes ? handleFileCheckboxClick(row.file.id, row.item.index, $event) : handlePreview(row.file, files)"
                                    @dblclick.stop>
                                    <component :is="getCategoryIcon(row.file.mediaCategory)" class="h-5 w-5" />
                                </button>
                                <div class="min-w-0 flex-1">
                                    <span class="block text-sm font-medium text-gemini-text truncate">
                                        {{ row.file.filename }}
                                    </span>
                                    <span class="block text-xs font-mono text-gemini-subtext truncate">
                                        {{ row.file.relativePath }}
                                    </span>
                                </div>
                                <span v-if="!isCategoryView"
                                    class="hidden shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium lg:inline-flex"
                                    :class="row.file.category
                                        ? 'border-gemini-border bg-gemini-surface text-gemini-text'
                                        : 'border-dashed border-gemini-border text-gemini-subtext'">
                                    <component :is="row.file.category ? resolveCategoryIcon(row.file.category.icon) : Folder"
                                        class="h-3 w-3 text-gemini-blue" />
                                    {{ row.file.category?.name ?? 'Uncategorized' }}
                                </span>
                                <div v-if="visibleTags(row.file).length" class="hidden shrink-0 items-center gap-1 md:flex">
                                    <span v-for="tag in visibleTags(row.file).slice(0, 3)" :key="tag.id"
                                        class="rounded-full bg-gemini-blue/10 px-2 py-0.5 text-[11px] font-medium text-gemini-blue">
                                        {{ tag.name }}
                                    </span>
                                    <span v-if="visibleTags(row.file).length > 3" class="text-[11px] text-gemini-subtext">
                                        +{{ visibleTags(row.file).length - 3 }}
                                    </span>
                                </div>
                            </div>

                            <!-- Desktop Metadata & Actions -->
                            <div class="hidden md:flex items-center gap-4 text-xs text-gemini-subtext shrink-0">
                                <div class="w-24 flex justify-end" @click.stop>
                                    <StarRating :rating="getRating(row.file)" interactive
                                        @rate="(v) => handleRate(row.file, v)" />
                                </div>
                                <slot v-if="hasExtraColumns" name="column-cell" :file="row.file"></slot>
                                <span class="uppercase font-mono w-12 text-right">{{ row.file.extension }}</span>
                                <span class="w-24 text-right">{{ formatDate(row.file.mtimeMs) }}</span>
                                <span class="w-20 text-right">{{ formatBytes(row.file.sizeBytes) }}</span>
                                <button type="button"
                                    class="p-2 -m-2 rounded-lg text-gemini-subtext hover:bg-gemini-card hover:text-gemini-blue transition-colors cursor-pointer"
                                    :title="`Preview ${row.file.filename}`" @click.stop="handlePreview(row.file, files)">
                                    <Eye class="h-4 w-4" />
                                </button>
                                <FileActionsMenu :file="row.file" @edit-categories="editingFile = row.file"
                                    @edit-tags="editingTagsFile = row.file"
                                    @add-to-playlist="openPlaylistPickerForFile(row.file)"
                                    @show-song-info="songInfoFile = row.file" />
                            </div>

                            <!-- Mobile Expand & Actions -->
                            <div class="flex md:hidden items-center gap-0.5 shrink-0" @click.stop>
                                <button type="button"
                                    class="cursor-pointer rounded-lg p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                                    :aria-expanded="expandedFileId === row.file.id"
                                    :aria-label="expandedFileId === row.file.id ? `Hide details for ${row.file.filename}` : `Show details for ${row.file.filename}`"
                                    @click="toggleExpandRow(row.file.id)">
                                    <ChevronDown class="h-4 w-4 transition-transform duration-150"
                                        :class="{ 'rotate-180 text-gemini-blue': expandedFileId === row.file.id }" />
                                </button>
                                <FileActionsMenu :file="row.file" @edit-categories="editingFile = row.file"
                                    @edit-tags="editingTagsFile = row.file"
                                    @add-to-playlist="openPlaylistPickerForFile(row.file)"
                                    @show-song-info="songInfoFile = row.file" />
                            </div>
                        </div>

                        <!-- Mobile Expanded Detail Row -->
                        <div v-if="isMobile && expandedFileId === row.file.id"
                            class="mt-2.5 space-y-2.5 border-t border-gemini-border/70 pt-2.5 pl-8 text-xs text-gemini-subtext cursor-default"
                            @click.stop>
                            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span v-if="row.file.extension"
                                    class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-[11px] uppercase text-gemini-text">
                                    {{ row.file.extension }}
                                </span>
                                <span>{{ formatBytes(row.file.sizeBytes) }}</span>
                                <span>&bull;</span>
                                <span>{{ formatDate(row.file.mtimeMs) }}</span>
                                <template v-if="hasExtraColumns">
                                    <span>&bull;</span>
                                    <slot name="column-cell" :file="row.file"></slot>
                                </template>
                            </div>

                            <div v-if="!isCategoryView || visibleTags(row.file).length > 0"
                                class="flex flex-wrap items-center gap-1.5">
                                <span v-if="!isCategoryView"
                                    class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
                                    :class="row.file.category
                                        ? 'border-gemini-border bg-gemini-surface text-gemini-text'
                                        : 'border-dashed border-gemini-border text-gemini-subtext'">
                                    <component :is="row.file.category ? resolveCategoryIcon(row.file.category.icon) : Folder"
                                        class="h-3 w-3 text-gemini-blue" />
                                    {{ row.file.category?.name ?? 'Uncategorized' }}
                                </span>
                                <span v-for="tag in visibleTags(row.file)" :key="tag.id"
                                    class="rounded-full bg-gemini-blue/10 px-2 py-0.5 text-[11px] font-medium text-gemini-blue">
                                    {{ tag.name }}
                                </span>
                            </div>

                            <div class="flex items-center justify-between gap-2 pt-0.5">
                                <StarRating :rating="getRating(row.file)" interactive size="md"
                                    @rate="(v) => handleRate(row.file, v)" />
                                <button type="button"
                                    class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gemini-border bg-gemini-surface px-3 py-1.5 text-xs font-medium text-gemini-text transition-colors hover:border-gemini-blue hover:text-gemini-blue"
                                    @click="handlePreview(row.file, files)">
                                    <component :is="row.file.mediaCategory === 'audio' ? PlayCircle : Eye" class="h-3.5 w-3.5" />
                                    <span>{{ row.file.mediaCategory === 'audio' ? 'Play' : 'Preview' }}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

        </main>

        <FilePreviewOverlay v-if="previewFile" :file="previewFile" :is-dark="isDark" :is-markdown="isMarkdownPreview"
            :is-text="isTextPreview" :is-text-loading="isTextPreviewLoading" :text-content="textContent"
            :has-previous="hasPrevious" :has-next="hasNext" @close="closePreview" @previous="goPrevious" @next="goNext"
            @progress="(p) => emit('progress', p)" />

        <CategoryPickerModal v-if="editingFile" :file="editingFile" @close="editingFile = null"
            @saved="handleCategoriesSaved" />

        <TagPickerModal v-if="editingTagsFile" :file="editingTagsFile" @close="editingTagsFile = null"
            @saved="handleTagsSaved" />

        <BatchTagPanel v-if="isBatchTagPanelOpen" :file-ids="[...selectedFileIds]" @close="isBatchTagPanelOpen = false"
            @changed="handleBatchTagsChanged" />

        <BatchCategoryPanel v-if="isBatchCategoryPanelOpen"
            :file-ids="[...selectedFileIds]"
            :filter="selectAllMatching ? currentBatchFilter : null"
            :target-count="effectiveSelectedCount"
            :distribution-summary="selectionCategorySummary"
            @close="isBatchCategoryPanelOpen = false" @changed="handleBatchCategoriesChanged" />

        <PlaylistPickerModal v-if="playlistModalFileIds"
            :file-ids="playlistModalFileIds"
            :subtitle="playlistModalSubtitle"
            @close="playlistModalFileIds = null" />

        <SongInfoModal v-if="songInfoFile"
            :file="songInfoFile"
            @close="songInfoFile = null" />
    </div>
</template>
