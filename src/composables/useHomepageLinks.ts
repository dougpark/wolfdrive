import { ref, type Component } from 'vue'
import type { HomepageLink, HomepageLinkIcon, HomepageLinkInput } from '@/types/homepage'
import {
    Activity,
    ArrowLeftRight,
    BookOpen,
    Bookmark,
    Bot,
    Cloud,
    Folder,
    Gauge,
    Globe,
    Home,
    LayoutDashboard,
    Link2,
    Music,
    RefreshCw,
    Server,
    Shield,
    Terminal,
    Wrench,
} from 'lucide-vue-next'

export const HOMEPAGE_ICON_OPTIONS: Array<{ value: HomepageLinkIcon; label: string; component: Component }> = [
    { value: 'share', label: 'Share', component: ArrowLeftRight },
    { value: 'folder', label: 'Folder', component: Folder },
    { value: 'dashboard', label: 'Dashboard', component: LayoutDashboard },
    { value: 'bot', label: 'AI / Bot', component: Bot },
    { value: 'server', label: 'Server', component: Server },
    { value: 'terminal', label: 'Terminal', component: Terminal },
    { value: 'book', label: 'Library', component: BookOpen },
    { value: 'globe', label: 'Web', component: Globe },
    { value: 'gauge', label: 'Speed', component: Gauge },
    { value: 'activity', label: 'Monitor', component: Activity },
    { value: 'sync', label: 'Sync', component: RefreshCw },
    { value: 'music', label: 'Music', component: Music },
    { value: 'bookmark', label: 'Bookmark', component: Bookmark },
    { value: 'cloud', label: 'Cloud', component: Cloud },
    { value: 'shield', label: 'Network', component: Shield },
    { value: 'home', label: 'Home', component: Home },
    { value: 'wrench', label: 'Tools', component: Wrench },
    { value: 'link', label: 'Link', component: Link2 },
]

const ICON_MAP = new Map<HomepageLinkIcon, Component>(
    HOMEPAGE_ICON_OPTIONS.map((opt) => [opt.value, opt.component]),
)

export function resolveHomepageIcon(icon: HomepageLinkIcon | string): Component {
    return ICON_MAP.get(icon as HomepageLinkIcon) ?? Link2
}

/**
 * Resolves a stored link URL to a browser-navigable href:
 * - `/share` -> `/share`
 * - `:3000` or `:3030/dashboard` -> `http://<current-hostname>:3000`
 * - `http://...` / `https://...` -> as-is
 */
export function resolveHomepageHref(rawUrl: string): string {
    const trimmed = rawUrl.trim()
    if (trimmed.startsWith('/')) {
        return trimmed
    }
    if (/^:\d+(\/.*)?$/.test(trimmed)) {
        const host = typeof window !== 'undefined' && window.location.hostname
            ? window.location.hostname
            : 'localhost'
        const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
        return `http://${formattedHost}${trimmed}`
    }
    return trimmed
}

export function formatDisplayTarget(rawUrl: string): string {
    const trimmed = rawUrl.trim()
    if (trimmed.startsWith('/') || trimmed.startsWith(':')) {
        return trimmed
    }
    try {
        const parsed = new URL(trimmed)
        return parsed.host + (parsed.pathname !== '/' ? parsed.pathname : '')
    } catch {
        return trimmed
    }
}

export function useHomepageLinks() {
    const links = ref<HomepageLink[]>([])
    const loading = ref(false)
    const error = ref<string | null>(null)

    async function fetchLinks(includeHidden = false): Promise<HomepageLink[]> {
        loading.value = true
        error.value = null
        try {
            const query = includeHidden ? '?includeHidden=true' : ''
            const res = await fetch(`/api/homepage/links${query}`)
            if (!res.ok) {
                throw new Error(`Failed to load homepage links (${res.status})`)
            }
            const data = (await res.json()) as { links: HomepageLink[] }
            links.value = data.links
            return data.links
        } catch (err) {
            error.value = err instanceof Error ? err.message : 'Failed to load homepage links'
            return []
        } finally {
            loading.value = false
        }
    }

    async function createLink(input: HomepageLinkInput): Promise<HomepageLink | null> {
        error.value = null
        const res = await fetch('/api/homepage/links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || `Failed to create link (${res.status})`
            return null
        }
        const created = (await res.json()) as HomepageLink
        links.value = [...links.value, created].sort((a, b) => a.sortOrder - b.sortOrder)
        return created
    }

    async function updateLink(id: string, patch: Partial<HomepageLinkInput>): Promise<HomepageLink | null> {
        error.value = null
        const res = await fetch(`/api/homepage/links/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || `Failed to update link (${res.status})`
            return null
        }
        const updated = (await res.json()) as HomepageLink
        links.value = links.value
            .map((item) => (item.id === updated.id ? updated : item))
            .sort((a, b) => a.sortOrder - b.sortOrder)
        return updated
    }

    async function reorderLinks(orderedIds: string[]): Promise<boolean> {
        error.value = null
        const res = await fetch('/api/homepage/links/reorder', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderedIds }),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to reorder links'
            return false
        }
        const data = (await res.json()) as { links: HomepageLink[] }
        links.value = data.links
        return true
    }

    async function deleteLink(id: string): Promise<boolean> {
        error.value = null
        const res = await fetch(`/api/homepage/links/${encodeURIComponent(id)}`, {
            method: 'DELETE',
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to delete link'
            return false
        }
        links.value = links.value.filter((item) => item.id !== id)
        return true
    }

    async function importLinks(
        inputs: HomepageLinkInput[],
        skipDuplicates = true,
    ): Promise<{ importedCount: number; skipped: number } | null> {
        error.value = null
        const res = await fetch('/api/homepage/links/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ links: inputs, skipDuplicates }),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            error.value = body.error || 'Failed to import links'
            return null
        }
        const data = (await res.json()) as {
            imported: HomepageLink[]
            skipped: number
            links: HomepageLink[]
        }
        links.value = data.links
        return { importedCount: data.imported.length, skipped: data.skipped }
    }

    return {
        links,
        loading,
        error,
        fetchLinks,
        createLink,
        updateLink,
        reorderLinks,
        deleteLink,
        importLinks,
    }
}
