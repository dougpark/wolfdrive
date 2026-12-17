import { ref } from 'vue'
import type { InboxCounts, InboxItem, InboxTokenInfo } from '@/types/inbox'

export type InboxFilterTab = 'all' | 'bookmark' | 'music' | 'image' | 'text' | 'file' | 'archived'

export function useInbox() {
    const items = ref<InboxItem[]>([])
    const counts = ref<InboxCounts>({
        all: 0,
        bookmark: 0,
        music: 0,
        image: 0,
        text: 0,
        file: 0,
        archived: 0,
    })
    const activeTab = ref<InboxFilterTab>('all')
    const searchQuery = ref('')
    const tokenInfo = ref<InboxTokenInfo | null>(null)

    const isLoading = ref(false)
    const isCreating = ref(false)
    const isRotatingToken = ref(false)
    const errorMessage = ref('')

    async function fetchItems() {
        isLoading.value = true
        errorMessage.value = ''
        try {
            const params = new URLSearchParams()
            if (activeTab.value === 'archived') {
                params.set('archived', 'true')
            } else if (activeTab.value !== 'all') {
                params.set('kind', activeTab.value)
            }
            if (searchQuery.value.trim()) {
                params.set('q', searchQuery.value.trim())
            }
            const res = await fetch(`/api/inbox/items?${params.toString()}`)
            if (!res.ok) throw new Error(`Failed to load inbox (${res.status})`)
            const data = await res.json() as { items: InboxItem[]; counts: InboxCounts }
            items.value = data.items || []
            counts.value = data.counts || counts.value
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load inbox'
        } finally {
            isLoading.value = false
        }
    }

    async function quickAdd(input: { text?: string; title?: string; tags?: string; file?: File | null }) {
        isCreating.value = true
        errorMessage.value = ''
        try {
            let res: Response
            if (input.file) {
                const form = new FormData()
                form.append('file', input.file)
                if (input.title?.trim()) form.append('title', input.title.trim())
                if (input.text?.trim()) form.append('text', input.text.trim())
                if (input.tags?.trim()) form.append('tags', input.tags.trim())
                res = await fetch('/api/inbox/items', { method: 'POST', body: form })
            } else {
                res = await fetch('/api/inbox/items', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        title: input.title?.trim() || undefined,
                        text: input.text?.trim() || undefined,
                        tags: input.tags?.trim() || undefined,
                    }),
                })
            }
            const data = await res.json() as InboxItem & { error?: string }
            if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`)
            await fetchItems()
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to save item'
            return null
        } finally {
            isCreating.value = false
        }
    }

    async function patchItem(
        id: string,
        updates: {
            title?: string | null
            url?: string | null
            content?: string | null
            tags?: string[]
            isPinned?: boolean
            isArchived?: boolean
        },
    ) {
        try {
            const res = await fetch(`/api/inbox/items/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates),
            })
            if (!res.ok) return null
            const updated = await res.json() as InboxItem
            await fetchItems()
            return updated
        } catch {
            return null
        }
    }

    async function fileItem(
        id: string,
        payload: {
            target: 'bookmarks' | 'library'
            categoryId?: string | null
            folder?: string | null
            title?: string | null
            tags?: string[] | string
            asMarkdown?: boolean
        },
    ) {
        errorMessage.value = ''
        try {
            const res = await fetch(`/api/inbox/items/${encodeURIComponent(id)}/file`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            })
            const data = await res.json() as { item?: InboxItem; bookmarkId?: string; mediaFileId?: string; error?: string }
            if (!res.ok) throw new Error(data.error || `Filing failed (${res.status})`)
            await fetchItems()
            return data
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to file item'
            return null
        }
    }

    async function removeItem(id: string) {
        try {
            const res = await fetch(`/api/inbox/items/${encodeURIComponent(id)}`, {
                method: 'DELETE',
            })
            if (!res.ok) return false
            await fetchItems()
            return true
        } catch {
            return false
        }
    }

    async function fetchToken() {
        try {
            const res = await fetch('/api/inbox/token')
            if (!res.ok) return null
            const data = await res.json() as InboxTokenInfo
            tokenInfo.value = data
            return data
        } catch {
            return null
        }
    }

    async function rotateToken() {
        isRotatingToken.value = true
        try {
            const res = await fetch('/api/inbox/token/regenerate', { method: 'POST' })
            if (!res.ok) return null
            const data = await res.json() as InboxTokenInfo
            tokenInfo.value = data
            return data
        } finally {
            isRotatingToken.value = false
        }
    }

    return {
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
    }
}
