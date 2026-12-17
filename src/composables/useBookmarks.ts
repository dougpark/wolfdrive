import { ref } from 'vue'
import type { BookmarkCounts, BookmarkItem } from '@/types/bookmarks'

export type BookmarkFilterTab = 'all' | 'favorites' | 'archived'

export function useBookmarks() {
    const bookmarks = ref<BookmarkItem[]>([])
    const counts = ref<BookmarkCounts>({ all: 0, favorites: 0, archived: 0 })
    const availableTags = ref<Array<{ tag: string; count: number }>>([])
    const availableFolders = ref<Array<{ folder: string; count: number }>>([])

    const activeTab = ref<BookmarkFilterTab>('all')
    const selectedTag = ref('')
    const selectedFolder = ref('')
    const searchQuery = ref('')

    const isLoading = ref(false)
    const isCreating = ref(false)
    const errorMessage = ref('')

    async function fetchBookmarks() {
        isLoading.value = true
        errorMessage.value = ''
        try {
            const params = new URLSearchParams()
            if (activeTab.value === 'archived') params.set('archived', 'true')
            if (activeTab.value === 'favorites') params.set('favorites', 'true')
            if (selectedTag.value) params.set('tag', selectedTag.value)
            if (selectedFolder.value) params.set('folder', selectedFolder.value)
            if (searchQuery.value.trim()) params.set('q', searchQuery.value.trim())

            const res = await fetch(`/api/bookmarks?${params.toString()}`)
            if (!res.ok) throw new Error(`Failed to load bookmarks (${res.status})`)
            const data = await res.json() as {
                bookmarks: BookmarkItem[]
                counts: BookmarkCounts
                tags: Array<{ tag: string; count: number }>
                folders: Array<{ folder: string; count: number }>
            }
            bookmarks.value = data.bookmarks || []
            counts.value = data.counts || counts.value
            availableTags.value = data.tags || []
            availableFolders.value = data.folders || []
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load bookmarks'
        } finally {
            isLoading.value = false
        }
    }

    async function addBookmark(input: { url: string; title?: string; folder?: string; tags?: string }) {
        isCreating.value = true
        errorMessage.value = ''
        try {
            const res = await fetch('/api/bookmarks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            })
            const data = await res.json() as BookmarkItem & { error?: string }
            if (!res.ok) throw new Error(data.error || `Failed to save bookmark (${res.status})`)
            await fetchBookmarks()
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to save bookmark'
            return null
        } finally {
            isCreating.value = false
        }
    }

    async function patchBookmark(
        id: string,
        updates: {
            title?: string
            url?: string
            description?: string | null
            folder?: string | null
            tags?: string[] | string
            isFavorite?: boolean
            isArchived?: boolean
        },
    ) {
        try {
            const res = await fetch(`/api/bookmarks/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates),
            })
            if (!res.ok) return null
            const updated = await res.json() as BookmarkItem
            await fetchBookmarks()
            return updated
        } catch {
            return null
        }
    }

    async function removeBookmark(id: string) {
        try {
            const res = await fetch(`/api/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' })
            if (!res.ok) return false
            await fetchBookmarks()
            return true
        } catch {
            return false
        }
    }

    return {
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
    }
}
