import { computed, onUnmounted, ref } from 'vue'
import type {
    ShareItem,
    ShareSessionItemsResponse,
    ShareSessionSummary,
    ShareSessionsResponse,
    ShareSseEvent,
    ShareStorageSummary,
} from '@/types/share'

const DEVICE_NAME_STORAGE_KEY = 'wolfdrive_share_device_name'

export function detectDefaultDeviceName(): string {
    if (typeof navigator === 'undefined') return 'This Device'
    const ua = navigator.userAgent || ''
    if (/iPhone/i.test(ua)) return 'iPhone'
    if (/iPad/i.test(ua)) return 'iPad'
    if (/Android/i.test(ua)) return 'Android'
    if (/Windows/i.test(ua)) return 'Windows PC'
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac'
    if (/Linux/i.test(ua)) return 'Linux'
    return 'This Device'
}

export function formatBytes(bytes: number | null | undefined): string {
    const value = Number(bytes) || 0
    if (value < 1024) return `${value} B`
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
    if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
    return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatRelativeTime(iso: string): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    const diffMs = Date.now() - date.getTime()
    const diffSec = Math.max(0, Math.floor(diffMs / 1000))
    if (diffSec < 15) return 'Just now'
    if (diffSec < 60) return `${diffSec}s ago`
    const diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHr = Math.floor(diffMin / 60)
    if (diffHr < 24) return `${diffHr}h ago`
    return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * Copies text to clipboard, falling back to a temporary textarea + execCommand
 * so one-click copy still works on plain HTTP LAN URLs like http://aistation.local.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text)
            return true
        } catch {
            // Fall through to legacy textarea fallback.
        }
    }

    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    let copied = false
    try {
        copied = document.execCommand('copy')
    } catch {
        copied = false
    } finally {
        document.body.removeChild(textarea)
    }
    return copied
}

export function useShare() {
    const sessions = ref<ShareSessionSummary[]>([])
    const storage = ref<ShareStorageSummary>({
        totalBytes: 0,
        totalFiles: 0,
        totalItems: 0,
        sessionCount: 0,
    })
    const activeSession = ref<ShareSessionSummary | null>(null)
    const items = ref<ShareItem[]>([])
    const loading = ref(false)
    const uploading = ref(false)
    const uploadProgress = ref<number | null>(null)
    const uploadLabel = ref('')
    const error = ref<string | null>(null)
    const isConnected = ref(false)

    const storedDevice = typeof window !== 'undefined'
        ? (window.localStorage.getItem(DEVICE_NAME_STORAGE_KEY) || '').trim()
        : ''
    const deviceName = ref(storedDevice)
    const needsDeviceSetup = ref(!storedDevice)

    let eventSource: EventSource | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null

    const defaultSession = computed(
        () => sessions.value.find((s) => s.isDefault) ?? sessions.value[0] ?? null,
    )

    function saveDeviceName(name: string) {
        const cleaned = name.trim().slice(0, 60) || detectDefaultDeviceName()
        deviceName.value = cleaned
        needsDeviceSetup.value = false
        if (typeof window !== 'undefined') {
            window.localStorage.setItem(DEVICE_NAME_STORAGE_KEY, cleaned)
        }
    }

    async function fetchSessions(): Promise<ShareSessionSummary[]> {
        const res = await fetch('/api/share/sessions')
        if (!res.ok) {
            throw new Error(`Failed to load sessions (${res.status})`)
        }
        const data = (await res.json()) as ShareSessionsResponse
        sessions.value = data.sessions
        storage.value = data.storage
        return data.sessions
    }

    function disconnectEvents() {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer)
            reconnectTimer = null
        }
        if (eventSource) {
            eventSource.close()
            eventSource = null
        }
        isConnected.value = false
    }

    function connectEvents(sessionId: string) {
        disconnectEvents()
        if (typeof EventSource === 'undefined') return

        const es = new EventSource(`/api/share/sessions/${encodeURIComponent(sessionId)}/events`)
        eventSource = es

        es.addEventListener('connected', () => {
            isConnected.value = true
        })

        es.addEventListener('item_added', (evt) => {
            const payload = JSON.parse((evt as MessageEvent).data) as Extract<ShareSseEvent, { type: 'item_added' }>
            if (activeSession.value?.id !== payload.sessionId) return
            if (!items.value.some((i) => i.id === payload.item.id)) {
                items.value = [payload.item, ...items.value]
            }
            void fetchSessions().catch(() => {})
        })

        es.addEventListener('item_deleted', (evt) => {
            const payload = JSON.parse((evt as MessageEvent).data) as Extract<ShareSseEvent, { type: 'item_deleted' }>
            if (activeSession.value?.id !== payload.sessionId) return
            items.value = items.value.filter((i) => i.id !== payload.itemId)
            void fetchSessions().catch(() => {})
        })

        es.addEventListener('session_cleared', (evt) => {
            const payload = JSON.parse((evt as MessageEvent).data) as Extract<ShareSseEvent, { type: 'session_cleared' }>
            if (activeSession.value?.id !== payload.sessionId) return
            items.value = []
            void fetchSessions().catch(() => {})
        })

        es.addEventListener('session_updated', (evt) => {
            const payload = JSON.parse((evt as MessageEvent).data) as Extract<ShareSseEvent, { type: 'session_updated' }>
            if (activeSession.value?.id === payload.session.id) {
                activeSession.value = payload.session
            }
            void fetchSessions().catch(() => {})
        })

        es.addEventListener('session_deleted', (evt) => {
            const payload = JSON.parse((evt as MessageEvent).data) as Extract<ShareSseEvent, { type: 'session_deleted' }>
            if (activeSession.value?.id === payload.sessionId) {
                disconnectEvents()
                void loadSession().catch(() => {})
            } else {
                void fetchSessions().catch(() => {})
            }
        })

        es.onerror = () => {
            isConnected.value = false
            es.close()
            if (eventSource === es) {
                eventSource = null
                reconnectTimer = setTimeout(() => {
                    if (activeSession.value?.id === sessionId) {
                        connectEvents(sessionId)
                        void refreshActiveItems().catch(() => {})
                    }
                }, 3000)
            }
        }
    }

    async function refreshActiveItems() {
        if (!activeSession.value) return
        const res = await fetch(`/api/share/sessions/${encodeURIComponent(activeSession.value.id)}/items`)
        if (!res.ok) return
        const data = (await res.json()) as ShareSessionItemsResponse
        activeSession.value = data.session
        items.value = data.items
    }

    async function loadSession(slugOrId?: string): Promise<ShareSessionSummary | null> {
        loading.value = true
        error.value = null
        try {
            const list = await fetchSessions()
            let target = slugOrId
                ? list.find((s) => s.slug === slugOrId || s.id === slugOrId) ?? null
                : list.find((s) => s.isDefault) ?? list[0] ?? null

            if (!target && list.length > 0) {
                target = list.find((s) => s.isDefault) ?? list[0]!
            }
            if (!target) {
                activeSession.value = null
                items.value = []
                return null
            }

            const res = await fetch(`/api/share/sessions/${encodeURIComponent(target.id)}/items`)
            if (!res.ok) {
                throw new Error(`Failed to load session items (${res.status})`)
            }
            const data = (await res.json()) as ShareSessionItemsResponse
            activeSession.value = data.session
            items.value = data.items
            connectEvents(data.session.id)
            return data.session
        } catch (err) {
            error.value = err instanceof Error ? err.message : 'Failed to load Quick Share'
            return null
        } finally {
            loading.value = false
        }
    }

    async function postText(content: string): Promise<ShareItem | null> {
        if (!activeSession.value || !content.trim()) return null
        error.value = null
        const res = await fetch(`/api/share/sessions/${encodeURIComponent(activeSession.value.id)}/text`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content,
                senderLabel: deviceName.value || detectDefaultDeviceName(),
            }),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || `Failed to share text (${res.status})`
            return null
        }
        const item = (await res.json()) as ShareItem
        if (!items.value.some((i) => i.id === item.id)) {
            items.value = [item, ...items.value]
        }
        await fetchSessions().catch(() => {})
        return item
    }

    async function uploadFiles(files: File[]): Promise<ShareItem[]> {
        if (!activeSession.value || files.length === 0) return []
        error.value = null
        uploading.value = true
        uploadProgress.value = 0
        uploadLabel.value = files.length === 1 ? files[0]!.name : `${files.length} files`

        const formData = new FormData()
        formData.append('senderLabel', deviceName.value || detectDefaultDeviceName())
        for (const file of files) {
            formData.append('files', file, file.name || 'pasted-file')
        }

        const url = `/api/share/sessions/${encodeURIComponent(activeSession.value.id)}/files`

        try {
            const result = await new Promise<{ items: ShareItem[] }>((resolvePromise, rejectPromise) => {
                const xhr = new XMLHttpRequest()
                xhr.open('POST', url)
                xhr.upload.onprogress = (evt) => {
                    if (evt.lengthComputable && evt.total > 0) {
                        uploadProgress.value = Math.round((evt.loaded / evt.total) * 100)
                    }
                }
                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        try {
                            resolvePromise(JSON.parse(xhr.responseText) as { items: ShareItem[] })
                        } catch {
                            rejectPromise(new Error('Invalid server response'))
                        }
                    } else {
                        try {
                            const parsed = JSON.parse(xhr.responseText) as { error?: string }
                            rejectPromise(new Error(parsed.error || `Upload failed (${xhr.status})`))
                        } catch {
                            rejectPromise(new Error(`Upload failed (${xhr.status})`))
                        }
                    }
                }
                xhr.onerror = () => rejectPromise(new Error('Network error while uploading file'))
                xhr.send(formData)
            })

            for (const item of result.items) {
                if (!items.value.some((i) => i.id === item.id)) {
                    items.value = [item, ...items.value]
                }
            }
            await fetchSessions().catch(() => {})
            return result.items
        } catch (err) {
            error.value = err instanceof Error ? err.message : 'Upload failed'
            return []
        } finally {
            uploading.value = false
            uploadProgress.value = null
            uploadLabel.value = ''
        }
    }

    async function deleteItem(itemId: string): Promise<boolean> {
        error.value = null
        const res = await fetch(`/api/share/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to delete item'
            return false
        }
        items.value = items.value.filter((i) => i.id !== itemId)
        await fetchSessions().catch(() => {})
        return true
    }

    async function createSession(name: string): Promise<ShareSessionSummary | null> {
        error.value = null
        const res = await fetch('/api/share/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to create session'
            return null
        }
        const created = (await res.json()) as ShareSessionSummary
        await fetchSessions().catch(() => {})
        return created
    }

    async function renameSession(id: string, name: string): Promise<ShareSessionSummary | null> {
        error.value = null
        const res = await fetch(`/api/share/sessions/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to rename session'
            return null
        }
        const updated = (await res.json()) as ShareSessionSummary
        if (activeSession.value?.id === updated.id) {
            activeSession.value = updated
        }
        await fetchSessions().catch(() => {})
        return updated
    }

    async function clearSession(id: string): Promise<boolean> {
        error.value = null
        const res = await fetch(`/api/share/sessions/${encodeURIComponent(id)}/clear`, { method: 'POST' })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to clear session'
            return false
        }
        if (activeSession.value?.id === id) {
            items.value = []
        }
        await fetchSessions().catch(() => {})
        return true
    }

    async function deleteSession(id: string): Promise<boolean> {
        error.value = null
        const res = await fetch(`/api/share/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to delete session'
            return false
        }
        await fetchSessions().catch(() => {})
        return true
    }

    onUnmounted(() => {
        disconnectEvents()
    })

    return {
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
        refreshActiveItems,
        postText,
        uploadFiles,
        deleteItem,
        createSession,
        renameSession,
        clearSession,
        deleteSession,
    }
}
