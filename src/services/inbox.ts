import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { desc, eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { appSettings, inboxItems } from '../db/schema'
import type { InboxCounts, InboxItem, InboxItemKind, InboxTokenInfo } from '../types/inbox'
import { convertHeicBufferToJpeg } from './cdPhotoChecker'

type DbClient = typeof defaultDb

export const DEFAULT_INBOX_DIR = process.env.INBOX_DIR || './data/inbox'
const INBOX_TOKEN_SETTING_KEY = 'inbox_api_token'

const MUSIC_DOMAINS = [
    'music.apple.com',
    'open.spotify.com',
    'spotify.link',
    'bandcamp.com',
    'tidal.com',
    'qobuz.com',
    'soundcloud.com',
    'music.youtube.com',
    'song.link',
    'album.link',
    'odesli.co',
]

function generateToken(): string {
    return `wd_inbox_${randomBytes(24).toString('hex')}`
}

export async function getOrCreateInboxToken(db: DbClient): Promise<InboxTokenInfo> {
    const [existing] = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, INBOX_TOKEN_SETTING_KEY))
        .limit(1)

    if (existing?.value) {
        try {
            const parsed = JSON.parse(existing.value) as { token?: string }
            if (typeof parsed.token === 'string' && parsed.token.length >= 16) {
                return {
                    token: parsed.token,
                    endpointPath: '/api/inbox',
                    updatedAt: existing.updatedAt ?? null,
                }
            }
        } catch {
            if (existing.value.length >= 16) {
                return {
                    token: existing.value,
                    endpointPath: '/api/inbox',
                    updatedAt: existing.updatedAt ?? null,
                }
            }
        }
    }

    return regenerateInboxToken(db)
}

export async function regenerateInboxToken(db: DbClient): Promise<InboxTokenInfo> {
    const token = generateToken()
    const now = new Date().toISOString()
    const serialized = JSON.stringify({ token })

    await db
        .insert(appSettings)
        .values({
            key: INBOX_TOKEN_SETTING_KEY,
            value: serialized,
            updatedAt: now,
        })
        .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: serialized, updatedAt: now },
        })

    return {
        token,
        endpointPath: '/api/inbox',
        updatedAt: now,
    }
}

export async function verifyInboxToken(db: DbClient, provided: string | null | undefined): Promise<boolean> {
    const candidate = provided?.trim()
    if (!candidate) return false
    const { token } = await getOrCreateInboxToken(db)
    const a = Buffer.from(candidate, 'utf8')
    const b = Buffer.from(token, 'utf8')
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
}

export function extractBearerToken(authHeader: string | null | undefined, altHeader?: string | null): string | null {
    if (altHeader && altHeader.trim()) return altHeader.trim()
    if (!authHeader) return null
    const match = authHeader.trim().match(/^Bearer\s+(.+)$/i)
    return match?.[1]?.trim() || null
}

export function extractFirstUrl(text: string | null | undefined): string | null {
    if (!text) return null
    const match = text.match(/https?:\/\/[^\s<>"'`)\]]+/i)
    if (!match) return null
    return match[0].replace(/[.,;:!?]+$/, '')
}

export function isMusicUrl(urlStr: string): boolean {
    try {
        const host = new URL(urlStr).hostname.toLowerCase()
        return MUSIC_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
    } catch {
        return false
    }
}

export function classifyInboxItem(input: {
    url?: string | null
    content?: string | null
    hasFile?: boolean
    mimeType?: string | null
    filename?: string | null
}): { kind: InboxItemKind; resolvedUrl: string | null; siteName: string | null } {
    if (input.hasFile) {
        const mime = (input.mimeType || '').toLowerCase()
        const fname = (input.filename || '').toLowerCase()
        if (mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif|avif)$/i.test(fname)) {
            return { kind: 'image', resolvedUrl: input.url?.trim() || null, siteName: null }
        }
        return { kind: 'file', resolvedUrl: input.url?.trim() || null, siteName: null }
    }

    const resolvedUrl = extractFirstUrl(input.url) || extractFirstUrl(input.content)
    if (resolvedUrl) {
        let siteName: string | null = null
        try {
            siteName = new URL(resolvedUrl).hostname.replace(/^www\./, '')
        } catch {
            siteName = null
        }
        const kind: InboxItemKind = isMusicUrl(resolvedUrl) ? 'music' : 'bookmark'
        return { kind, resolvedUrl, siteName }
    }

    return { kind: 'text', resolvedUrl: null, siteName: null }
}

function decodeHtmlEntities(str: string): string {
    return str
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/&#x2F;/g, '/')
        .replace(/\s+/g, ' ')
        .trim()
}

function extractMetaContent(html: string, attrName: string, attrValue: string): string | null {
    const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const patterns = [
        new RegExp(`<meta[^>]+${attrName}=["']${escaped}["'][^>]+content="([^"]+)"`, 'i'),
        new RegExp(`<meta[^>]+${attrName}=["']${escaped}["'][^>]+content='([^']+)'`, 'i'),
        new RegExp(`<meta[^>]+content="([^"]+)"[^>]+${attrName}=["']${escaped}["']`, 'i'),
        new RegExp(`<meta[^>]+content='([^']+)'[^>]+${attrName}=["']${escaped}["']`, 'i'),
    ]
    for (const re of patterns) {
        const m = html.match(re)
        if (m?.[1]) return decodeHtmlEntities(m[1])
    }
    return null
}

export async function fetchUrlMetadata(
    urlStr: string,
    fetchFn: typeof fetch = fetch,
): Promise<{
    title: string | null
    description: string | null
    siteName: string | null
    previewImageUrl: string | null
    faviconUrl: string | null
}> {
    let origin = ''
    let hostname = ''
    try {
        const u = new URL(urlStr)
        origin = u.origin
        hostname = u.hostname.replace(/^www\./, '')
    } catch {
        return { title: null, description: null, siteName: null, previewImageUrl: null, faviconUrl: null }
    }

    const fallbackFavicon = `${origin}/favicon.ico`
    try {
        const res = await fetchFn(urlStr, {
            redirect: 'follow',
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; WolfDriveBot/1.0)',
                Accept: 'text/html,application/xhtml+xml',
            },
            signal: AbortSignal.timeout(5000),
        })
        if (!res.ok) {
            return { title: null, description: null, siteName: hostname, previewImageUrl: null, faviconUrl: fallbackFavicon }
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase()
        if (!ct.includes('text/html') && !ct.includes('application/xhtml')) {
            return { title: null, description: null, siteName: hostname, previewImageUrl: null, faviconUrl: fallbackFavicon }
        }
        const html = (await res.text()).slice(0, 120_000)

        const ogTitle = extractMetaContent(html, 'property', 'og:title')
            || extractMetaContent(html, 'name', 'twitter:title')
        const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
        const title = ogTitle || (titleTag ? decodeHtmlEntities(titleTag) : null)

        const description = extractMetaContent(html, 'property', 'og:description')
            || extractMetaContent(html, 'name', 'description')
            || extractMetaContent(html, 'name', 'twitter:description')

        const siteName = extractMetaContent(html, 'property', 'og:site_name') || hostname

        let previewImageUrl = extractMetaContent(html, 'property', 'og:image')
            || extractMetaContent(html, 'name', 'twitter:image')
        if (previewImageUrl) {
            try {
                previewImageUrl = new URL(previewImageUrl, urlStr).href
            } catch {
                previewImageUrl = null
            }
        }

        return {
            title,
            description,
            siteName,
            previewImageUrl,
            faviconUrl: fallbackFavicon,
        }
    } catch {
        return { title: null, description: null, siteName: hostname, previewImageUrl: null, faviconUrl: fallbackFavicon }
    }
}

export function extractBookmarkFromHtmlOrWebloc(
    bytes: Buffer,
    filename: string,
    mimeType?: string | null,
): {
    url: string
    title: string | null
    description: string | null
    siteName: string | null
    previewImageUrl: string | null
    faviconUrl: string | null
} | null {
    const lowerName = filename.toLowerCase()
    const lowerMime = (mimeType || '').toLowerCase()
    const isWebloc = lowerName.endsWith('.webloc')
    const isHtml = lowerName.endsWith('.html') || lowerName.endsWith('.htm') || lowerMime.includes('text/html')
    if (!isWebloc && !isHtml) return null

    const text = bytes.toString('utf8', 0, Math.min(bytes.byteLength, 200_000))

    if (isWebloc) {
        const m = text.match(/<string>(https?:\/\/[^<]+)<\/string>/i)
        const url = m?.[1]?.trim()
        if (!url) return null
        let hostname: string | null = null
        let origin = ''
        try {
            const u = new URL(url)
            hostname = u.hostname.replace(/^www\./, '')
            origin = u.origin
        } catch {
            return null
        }
        return {
            url,
            title: null,
            description: null,
            siteName: hostname,
            previewImageUrl: null,
            faviconUrl: origin ? `${origin}/favicon.ico` : null,
        }
    }

    const ogUrl = extractMetaContent(text, 'property', 'og:url')
        || extractMetaContent(text, 'name', 'twitter:url')
    const canonicalMatch = text.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i)
        || text.match(/<link[^>]+href=["'](https?:\/\/[^"']+)["'][^>]+rel=["']canonical["']/i)
    const baseMatch = text.match(/<base[^>]+href=["'](https?:\/\/[^"']+)["']/i)
    const rawUrl = ogUrl || canonicalMatch?.[1] || baseMatch?.[1] || null
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null

    let origin = ''
    let hostname: string | null = null
    try {
        const u = new URL(rawUrl)
        origin = u.origin
        hostname = u.hostname.replace(/^www\./, '')
    } catch {
        return null
    }

    const ogTitle = extractMetaContent(text, 'property', 'og:title')
        || extractMetaContent(text, 'name', 'twitter:title')
    const titleTag = text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
    const title = ogTitle || (titleTag ? decodeHtmlEntities(titleTag) : null)

    const description = extractMetaContent(text, 'property', 'og:description')
        || extractMetaContent(text, 'name', 'description')
        || extractMetaContent(text, 'name', 'twitter:description')

    const siteName = extractMetaContent(text, 'property', 'og:site_name') || hostname

    let previewImageUrl = extractMetaContent(text, 'property', 'og:image')
        || extractMetaContent(text, 'name', 'twitter:image')
    if (previewImageUrl) {
        try {
            previewImageUrl = new URL(previewImageUrl, rawUrl).href
        } catch {
            previewImageUrl = null
        }
    }

    return {
        url: rawUrl,
        title,
        description,
        siteName,
        previewImageUrl,
        faviconUrl: origin ? `${origin}/favicon.ico` : null,
    }
}

export function resolveInboxDir(customDir?: string): string {
    const dir = resolve(customDir || DEFAULT_INBOX_DIR)
    mkdirSync(dir, { recursive: true })
    return dir
}

function mapInboxRow(row: typeof inboxItems.$inferSelect): InboxItem {
    const fileUrl = row.storedFilename ? `/api/inbox/items/${encodeURIComponent(row.id)}/file` : null
    return {
        id: row.id,
        kind: (row.kind as InboxItemKind) || 'bookmark',
        title: row.title ?? null,
        url: row.url ?? null,
        content: row.content ?? null,
        siteName: row.siteName ?? null,
        faviconUrl: row.faviconUrl ?? null,
        previewImageUrl: row.kind === 'image' && fileUrl ? fileUrl : (row.previewImageUrl ?? null),
        originalFilename: row.originalFilename ?? null,
        mimeType: row.mimeType ?? null,
        sizeBytes: row.sizeBytes ?? null,
        fileUrl,
        tags: Array.isArray(row.tags) ? row.tags : [],
        source: row.source || 'ios-shortcut',
        isPinned: Boolean(row.isPinned),
        isArchived: Boolean(row.isArchived),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

export interface CreateInboxItemInput {
    title?: string | null
    url?: string | null
    content?: string | null
    tags?: string[]
    source?: string
    file?: { bytes: Buffer; filename: string; mimeType?: string | null } | null
    skipMetadataFetch?: boolean
    inboxDir?: string
    fetchFn?: typeof fetch
}

const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024

function looksLikeImageUrl(urlStr: string): boolean {
    try {
        const pathname = new URL(urlStr).pathname.toLowerCase()
        return /\.(jpe?g|png|gif|webp|avif)$/i.test(pathname)
    } catch {
        return false
    }
}

async function downloadRemoteImage(
    urlStr: string,
    fetchFn: typeof fetch = fetch,
): Promise<{ bytes: Buffer; filename: string; mimeType: string } | null> {
    try {
        const res = await fetchFn(urlStr, {
            redirect: 'follow',
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WolfDriveBot/1.0)' },
            signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) return null
        const ct = (res.headers.get('content-type') || '').toLowerCase().split(';')[0]?.trim() || ''
        if (!ct.startsWith('image/')) return null
        const cl = Number(res.headers.get('content-length') || 0)
        if (cl > MAX_REMOTE_IMAGE_BYTES) return null
        const arr = await res.arrayBuffer()
        if (arr.byteLength === 0 || arr.byteLength > MAX_REMOTE_IMAGE_BYTES) return null

        let filename = 'image.jpg'
        try {
            const base = basename(new URL(urlStr).pathname)
            if (base && base.includes('.')) filename = base
        } catch {
            // keep fallback
        }
        return { bytes: Buffer.from(arr), filename, mimeType: ct }
    } catch {
        return null
    }
}

export async function createInboxItem(db: DbClient, input: CreateInboxItemInput): Promise<InboxItem> {
    const id = randomUUID()
    const now = new Date().toISOString()

    let storedFilename: string | null = null
    let originalFilename: string | null = null
    let mimeType: string | null = null
    let sizeBytes: number | null = null

    // If iOS Safari shared a direct image URL (long-press image -> Share), download the image bytes
    // so it is stored locally as a real Image item while preserving the source URL.
    let effectiveFile = input.file ?? null
    const candidateUrl = extractFirstUrl(input.url) || extractFirstUrl(input.content)
    if (!effectiveFile && candidateUrl && looksLikeImageUrl(candidateUrl) && !input.skipMetadataFetch) {
        const downloaded = await downloadRemoteImage(candidateUrl, input.fetchFn)
        if (downloaded) {
            effectiveFile = downloaded
        }
    }

    // macOS Safari Share Sheet -> Run Shell Script exports web pages as .html (or .webloc) files;
    // unwrap them into clean bookmarks with URL + OG metadata extracted straight from the HTML.
    let unwrappedHtmlBookmark: ReturnType<typeof extractBookmarkFromHtmlOrWebloc> = null
    if (effectiveFile && effectiveFile.bytes.byteLength > 0) {
        unwrappedHtmlBookmark = extractBookmarkFromHtmlOrWebloc(
            effectiveFile.bytes,
            basename(effectiveFile.filename || 'attachment.bin'),
            effectiveFile.mimeType,
        )
    }

    if (effectiveFile && effectiveFile.bytes.byteLength > 0 && !unwrappedHtmlBookmark) {
        const dir = resolveInboxDir(input.inboxDir)
        const itemDir = join(dir, id)
        mkdirSync(itemDir, { recursive: true })
        originalFilename = basename(effectiveFile.filename || 'attachment.bin')

        const isImg = (effectiveFile.mimeType || '').toLowerCase().startsWith('image/')
            || /\.(jpe?g|png|webp|heic|heif)$/i.test(originalFilename)
        let bytesToSave = effectiveFile.bytes
        let ext = extname(originalFilename).toLowerCase() || '.bin'
        mimeType = effectiveFile.mimeType || 'application/octet-stream'

        if (isImg) {
            const converted = await convertHeicBufferToJpeg(effectiveFile.bytes, originalFilename)
            bytesToSave = converted.bytes
            mimeType = converted.mimeType
            ext = converted.ext
        }

        storedFilename = `${id}/file${ext}`
        writeFileSync(join(dir, storedFilename), bytesToSave)
        sizeBytes = bytesToSave.byteLength
    }

    const { kind, resolvedUrl, siteName: initialSiteName } = classifyInboxItem({
        url: unwrappedHtmlBookmark?.url ?? input.url ?? (effectiveFile && candidateUrl ? candidateUrl : null),
        content: input.content,
        hasFile: Boolean(storedFilename),
        mimeType,
        filename: originalFilename,
    })

    let title = input.title?.trim() || unwrappedHtmlBookmark?.title || null
    let content = input.content?.trim() || unwrappedHtmlBookmark?.description || null
    let siteName = unwrappedHtmlBookmark?.siteName || initialSiteName
    let faviconUrl: string | null = unwrappedHtmlBookmark?.faviconUrl || null
    let previewImageUrl: string | null = unwrappedHtmlBookmark?.previewImageUrl || null

    // If content was literally just the URL itself, don't duplicate it as description
    if (resolvedUrl && content && content.trim() === resolvedUrl.trim()) {
        content = null
    }

    if (resolvedUrl && (kind === 'bookmark' || kind === 'music') && !input.skipMetadataFetch && !unwrappedHtmlBookmark) {
        const meta = await fetchUrlMetadata(resolvedUrl, input.fetchFn)
        if (!title && meta.title) title = meta.title
        if (!content && meta.description) content = meta.description
        if (meta.siteName) siteName = meta.siteName
        faviconUrl = meta.faviconUrl
        previewImageUrl = meta.previewImageUrl
    }

    if (!title) {
        if (originalFilename) title = originalFilename
        else if (resolvedUrl) title = resolvedUrl
        else if (content) title = content.slice(0, 80) + (content.length > 80 ? '…' : '')
    }

    const cleanedTags = Array.from(
        new Set(
            (input.tags || [])
                .map((t) => t.trim().toLowerCase())
                .filter(Boolean),
        ),
    )

    await db.insert(inboxItems).values({
        id,
        kind,
        title,
        url: resolvedUrl,
        content,
        siteName,
        faviconUrl,
        previewImageUrl,
        storedFilename,
        originalFilename,
        mimeType,
        sizeBytes,
        tags: cleanedTags,
        source: input.source?.trim() || 'ios-shortcut',
        isPinned: false,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
    })

    const [row] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    if (!row) throw new Error('Failed to load created inbox item.')
    return mapInboxRow(row)
}

export async function listInboxItems(
    db: DbClient,
    filters: { kind?: string; archived?: boolean; q?: string; limit?: number } = {},
): Promise<{ items: InboxItem[]; counts: InboxCounts }> {
    const allRows = await db
        .select()
        .from(inboxItems)
        .orderBy(desc(inboxItems.isPinned), desc(inboxItems.createdAt))

    const counts: InboxCounts = {
        all: 0,
        bookmark: 0,
        music: 0,
        image: 0,
        text: 0,
        file: 0,
        archived: 0,
    }

    for (const r of allRows) {
        if (r.isArchived) {
            counts.archived++
            continue
        }
        counts.all++
        if (r.kind === 'bookmark') counts.bookmark++
        else if (r.kind === 'music') counts.music++
        else if (r.kind === 'image') counts.image++
        else if (r.kind === 'text') counts.text++
        else if (r.kind === 'file') counts.file++
    }

    const wantArchived = Boolean(filters.archived)
    const kindFilter = filters.kind && filters.kind !== 'all' ? filters.kind : null
    const q = filters.q?.trim().toLowerCase() || ''
    const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500)

    const filtered = allRows
        .filter((r) => Boolean(r.isArchived) === wantArchived)
        .filter((r) => (!kindFilter ? true : r.kind === kindFilter))
        .filter((r) => {
            if (!q) return true
            const hay = [
                r.title || '',
                r.url || '',
                r.content || '',
                r.siteName || '',
                r.originalFilename || '',
                ...(Array.isArray(r.tags) ? r.tags : []),
            ]
                .join(' ')
                .toLowerCase()
            return hay.includes(q)
        })
        .slice(0, limit)
        .map(mapInboxRow)

    return { items: filtered, counts }
}

export async function updateInboxItem(
    db: DbClient,
    id: string,
    updates: {
        title?: string | null
        url?: string | null
        content?: string | null
        tags?: string[]
        isPinned?: boolean
        isArchived?: boolean
    },
): Promise<InboxItem | null> {
    const [existing] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    if (!existing) return null

    const patch: Partial<typeof inboxItems.$inferInsert> = {
        updatedAt: new Date().toISOString(),
    }
    if (updates.title !== undefined) patch.title = updates.title?.trim() || null
    if (updates.url !== undefined) patch.url = updates.url?.trim() || null
    if (updates.content !== undefined) patch.content = updates.content?.trim() || null
    if (updates.tags !== undefined) {
        patch.tags = Array.from(new Set(updates.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
    }
    if (updates.isPinned !== undefined) patch.isPinned = Boolean(updates.isPinned)
    if (updates.isArchived !== undefined) patch.isArchived = Boolean(updates.isArchived)

    await db.update(inboxItems).set(patch).where(eq(inboxItems.id, id))
    const [updated] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    return updated ? mapInboxRow(updated) : null
}

export async function deleteInboxItem(db: DbClient, id: string, customDir?: string): Promise<boolean> {
    const [existing] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    if (!existing) return false
    await db.delete(inboxItems).where(eq(inboxItems.id, id))
    if (existing.storedFilename) {
        const dir = resolveInboxDir(customDir)
        const itemDir = join(dir, id)
        if (existsSync(itemDir)) {
            try {
                rmSync(itemDir, { recursive: true, force: true })
            } catch {
                // ignore
            }
        }
    }
    return true
}

export async function readInboxItemFile(
    db: DbClient,
    id: string,
    customDir?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
    const [row] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    if (!row?.storedFilename) return null
    const dir = resolveInboxDir(customDir)
    const full = join(dir, row.storedFilename)
    if (!existsSync(full)) return null
    return {
        bytes: readFileSync(full),
        mimeType: row.mimeType || 'application/octet-stream',
        filename: row.originalFilename || basename(full),
    }
}
