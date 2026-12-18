import { randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { appSettings, homepageLinks } from '../db/schema'
import type { HomepageLink, HomepageLinkIcon, HomepageLinkInput } from '../types/homepage'

type DbClient = typeof defaultDb

const HOMEPAGE_SEEDED_KEY = 'homepage_links_seeded'

export const VALID_HOMEPAGE_ICONS: readonly HomepageLinkIcon[] = [
    'share',
    'folder',
    'bot',
    'book',
    'globe',
    'gauge',
    'activity',
    'sync',
    'server',
    'dashboard',
    'music',
    'terminal',
    'bookmark',
    'cloud',
    'shield',
    'home',
    'wrench',
    'link',
]

const VALID_ICON_SET = new Set<string>(VALID_HOMEPAGE_ICONS)

const DEFAULT_SEED_LINKS: Array<Omit<HomepageLinkInput, 'sortOrder'>> = [
    {
        title: 'Quick Share',
        url: '/share',
        description: 'Instant text & file drop between Mac, Windows, and mobile',
        category: 'Essentials',
        icon: 'share',
        openInNewTab: false,
        isPinned: true,
        isVisible: true,
    },
    {
        title: 'WolfDrive',
        url: '/files',
        description: 'Browse local media, music, books, and documents',
        category: 'Essentials',
        icon: 'folder',
        openInNewTab: false,
        isPinned: true,
        isVisible: true,
    },
    {
        title: 'WolfDrive Dashboard',
        url: '/dashboard',
        description: 'Homelab schedules and live status screen',
        category: 'Essentials',
        icon: 'dashboard',
        openInNewTab: true,
        isPinned: true,
        isVisible: true,
    },
    {
        title: 'Open WebUI',
        url: ':3000',
        description: 'Web interface for local Ollama AI models',
        category: 'AIStation Services',
        icon: 'bot',
        openInNewTab: true,
        isPinned: true,
        isVisible: true,
    },
    {
        title: 'Lumin Gopher',
        url: ':3030',
        description: 'Lumin Gopher dashboard',
        category: 'AIStation Services',
        icon: 'server',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Gopher Scheduler',
        url: ':3030/dashboard',
        description: 'Lumin Gopher scheduler',
        category: 'AIStation Services',
        icon: 'terminal',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Kavita',
        url: ':8200',
        description: 'Digital library manager',
        category: 'AIStation Services',
        icon: 'book',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Kiwix',
        url: ':8100',
        description: 'Offline Wikipedia reader',
        category: 'AIStation Services',
        icon: 'globe',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'OpenSpeedTest',
        url: ':3020',
        description: 'Local network speed test',
        category: 'AIStation Services',
        icon: 'gauge',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Bun Monitor',
        url: ':90',
        description: 'System and LLM monitor',
        category: 'AIStation Services',
        icon: 'activity',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Glances',
        url: ':61208',
        description: 'System monitoring dashboard',
        category: 'AIStation Services',
        icon: 'activity',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
    {
        title: 'Syncthing',
        url: ':8384',
        description: 'File synchronization service',
        category: 'AIStation Services',
        icon: 'sync',
        openInNewTab: true,
        isPinned: false,
        isVisible: true,
    },
]

export class HomepageLinkError extends Error {
    status: number
    constructor(message: string, status = 400) {
        super(message)
        this.name = 'HomepageLinkError'
        this.status = status
    }
}

export function normalizeHomepageUrl(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) {
        throw new HomepageLinkError('URL is required', 400)
    }
    if (trimmed.startsWith('/') || /^:\d+(\/.*)?$/.test(trimmed)) {
        return trimmed
    }
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed
    }
    throw new HomepageLinkError(
        'URL must start with /, :port (e.g. :3000), http://, or https://',
        400,
    )
}

function normalizeIcon(raw: unknown): HomepageLinkIcon {
    if (typeof raw === 'string' && VALID_ICON_SET.has(raw)) {
        return raw as HomepageLinkIcon
    }
    return 'link'
}

function toHomepageLink(row: typeof homepageLinks.$inferSelect): HomepageLink {
    return {
        id: row.id,
        title: row.title,
        url: row.url,
        description: row.description ?? null,
        category: row.category,
        icon: normalizeIcon(row.icon),
        openInNewTab: Boolean(row.openInNewTab),
        isPinned: Boolean(row.isPinned),
        isVisible: Boolean(row.isVisible),
        sortOrder: row.sortOrder,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

function nowIso(): string {
    return new Date().toISOString()
}

export async function ensureInitialHomepageLinks(db: DbClient): Promise<void> {
    const [existingFlag] = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, HOMEPAGE_SEEDED_KEY))
        .limit(1)

    if (existingFlag) return

    const [countRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(homepageLinks)

    if ((Number(countRow?.count) || 0) === 0) {
        const now = nowIso()
        await db.insert(homepageLinks).values(
            DEFAULT_SEED_LINKS.map((item, idx) => ({
                id: randomUUID(),
                title: item.title,
                url: item.url,
                description: item.description ?? null,
                category: item.category || 'Homelab',
                icon: normalizeIcon(item.icon),
                openInNewTab: item.openInNewTab ?? true,
                isPinned: item.isPinned ?? false,
                isVisible: item.isVisible ?? true,
                sortOrder: idx,
                createdAt: now,
                updatedAt: now,
            })),
        )
    }

    await db
        .insert(appSettings)
        .values({
            key: HOMEPAGE_SEEDED_KEY,
            value: JSON.stringify({ seededAt: nowIso() }),
            updatedAt: nowIso(),
        })
        .onConflictDoNothing()
}

export async function listHomepageLinks(
    db: DbClient,
    options: { includeHidden?: boolean } = {},
): Promise<HomepageLink[]> {
    await ensureInitialHomepageLinks(db)

    const rows = options.includeHidden
        ? await db
            .select()
            .from(homepageLinks)
            .orderBy(asc(homepageLinks.sortOrder), asc(homepageLinks.createdAt))
        : await db
            .select()
            .from(homepageLinks)
            .where(eq(homepageLinks.isVisible, true))
            .orderBy(asc(homepageLinks.sortOrder), asc(homepageLinks.createdAt))

    return rows.map(toHomepageLink)
}

export async function createHomepageLink(
    db: DbClient,
    input: HomepageLinkInput,
): Promise<HomepageLink> {
    await ensureInitialHomepageLinks(db)

    const title = (input.title || '').trim().slice(0, 80)
    if (!title) {
        throw new HomepageLinkError('Title is required', 400)
    }
    const url = normalizeHomepageUrl(input.url || '')
    const description = typeof input.description === 'string' && input.description.trim()
        ? input.description.trim().slice(0, 200)
        : null
    const category = typeof input.category === 'string' && input.category.trim()
        ? input.category.trim().slice(0, 48)
        : 'Homelab'

    let sortOrder = input.sortOrder
    if (typeof sortOrder !== 'number' || !Number.isFinite(sortOrder)) {
        const [maxRow] = await db
            .select({ maxSort: sql<number>`coalesce(max(${homepageLinks.sortOrder}), -1)` })
            .from(homepageLinks)
        sortOrder = (Number(maxRow?.maxSort) ?? -1) + 1
    }

    const now = nowIso()
    const [created] = await db
        .insert(homepageLinks)
        .values({
            id: randomUUID(),
            title,
            url,
            description,
            category,
            icon: normalizeIcon(input.icon),
            openInNewTab: input.openInNewTab ?? !url.startsWith('/'),
            isPinned: input.isPinned ?? false,
            isVisible: input.isVisible ?? true,
            sortOrder,
            createdAt: now,
            updatedAt: now,
        })
        .returning()

    return toHomepageLink(created!)
}

export async function updateHomepageLink(
    db: DbClient,
    id: string,
    patch: Partial<HomepageLinkInput>,
): Promise<HomepageLink | null> {
    const [existing] = await db
        .select()
        .from(homepageLinks)
        .where(eq(homepageLinks.id, id))
        .limit(1)

    if (!existing) return null

    const nextTitle = patch.title !== undefined ? patch.title.trim().slice(0, 80) : existing.title
    if (!nextTitle) {
        throw new HomepageLinkError('Title cannot be empty', 400)
    }
    const nextUrl = patch.url !== undefined ? normalizeHomepageUrl(patch.url) : existing.url
    const nextDescription = patch.description !== undefined
        ? (patch.description && patch.description.trim() ? patch.description.trim().slice(0, 200) : null)
        : existing.description
    const nextCategory = patch.category !== undefined
        ? (patch.category && patch.category.trim() ? patch.category.trim().slice(0, 48) : 'Homelab')
        : existing.category

    const [updated] = await db
        .update(homepageLinks)
        .set({
            title: nextTitle,
            url: nextUrl,
            description: nextDescription,
            category: nextCategory,
            icon: patch.icon !== undefined ? normalizeIcon(patch.icon) : existing.icon,
            openInNewTab: patch.openInNewTab !== undefined ? Boolean(patch.openInNewTab) : existing.openInNewTab,
            isPinned: patch.isPinned !== undefined ? Boolean(patch.isPinned) : existing.isPinned,
            isVisible: patch.isVisible !== undefined ? Boolean(patch.isVisible) : existing.isVisible,
            sortOrder: typeof patch.sortOrder === 'number' && Number.isFinite(patch.sortOrder)
                ? Math.trunc(patch.sortOrder)
                : existing.sortOrder,
            updatedAt: nowIso(),
        })
        .where(eq(homepageLinks.id, id))
        .returning()

    return updated ? toHomepageLink(updated) : null
}

export async function reorderHomepageLinks(
    db: DbClient,
    orderedIds: string[],
): Promise<HomepageLink[]> {
    const now = nowIso()
    for (let i = 0; i < orderedIds.length; i++) {
        const id = orderedIds[i]
        if (!id) continue
        await db
            .update(homepageLinks)
            .set({ sortOrder: i, updatedAt: now })
            .where(eq(homepageLinks.id, id))
    }
    return listHomepageLinks(db, { includeHidden: true })
}

export async function deleteHomepageLink(db: DbClient, id: string): Promise<boolean> {
    const [existing] = await db
        .select({ id: homepageLinks.id })
        .from(homepageLinks)
        .where(eq(homepageLinks.id, id))
        .limit(1)

    if (!existing) return false
    await db.delete(homepageLinks).where(eq(homepageLinks.id, id))
    return true
}

function canonicalUrlKey(raw: string): string {
    const trimmed = raw.trim().replace(/\/+$/, '')
    if (trimmed.startsWith('/') || trimmed.startsWith(':')) {
        return trimmed.toLowerCase()
    }
    try {
        const parsed = new URL(trimmed)
        const path = parsed.pathname.replace(/\/+$/, '')
        return `${parsed.hostname.toLowerCase()}${parsed.port ? ':' + parsed.port : ''}${path}${parsed.search}`
    } catch {
        return trimmed.toLowerCase()
    }
}

function extractPortPathKey(raw: string): string | null {
    const trimmed = raw.trim().replace(/\/+$/, '')
    if (/^:\d+(\/.*)?$/.test(trimmed)) {
        return trimmed.toLowerCase()
    }
    try {
        const parsed = new URL(trimmed)
        if (parsed.port) {
            const path = parsed.pathname.replace(/\/+$/, '')
            return `:${parsed.port}${path}`.toLowerCase()
        }
    } catch {
        return null
    }
    return null
}

export async function importHomepageLinks(
    db: DbClient,
    inputs: HomepageLinkInput[],
    options: { skipDuplicates?: boolean } = {},
): Promise<{ imported: HomepageLink[]; skipped: number; links: HomepageLink[] }> {
    const skipDuplicates = options.skipDuplicates ?? true
    const existing = await listHomepageLinks(db, { includeHidden: true })

    const existingKeys = new Set<string>()
    const existingPortKeys = new Set<string>()
    for (const item of existing) {
        existingKeys.add(canonicalUrlKey(item.url))
        if (item.url.startsWith(':')) {
            const portKey = extractPortPathKey(item.url)
            if (portKey) existingPortKeys.add(portKey)
        }
    }

    const imported: HomepageLink[] = []
    let skipped = 0

    for (const entry of inputs) {
        let normalizedUrl: string
        try {
            normalizedUrl = normalizeHomepageUrl(entry.url || '')
        } catch {
            skipped++
            continue
        }
        const title = (entry.title || '').trim()
        if (!title) {
            skipped++
            continue
        }

        const key = canonicalUrlKey(normalizedUrl)
        const portKey = extractPortPathKey(normalizedUrl)
        if (skipDuplicates && (existingKeys.has(key) || (portKey && existingPortKeys.has(portKey)))) {
            skipped++
            continue
        }

        const created = await createHomepageLink(db, {
            ...entry,
            title,
            url: normalizedUrl,
        })
        imported.push(created)
        existingKeys.add(key)
        if (created.url.startsWith(':') && portKey) {
            existingPortKeys.add(portKey)
        }
    }

    const links = await listHomepageLinks(db, { includeHidden: true })
    return { imported, skipped, links }
}
