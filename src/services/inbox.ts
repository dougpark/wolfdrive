import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { and, desc, eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import {
    appSettings,
    categories,
    fileTags,
    inboxItems,
    mediaDirectories,
    mediaFiles,
    tags as tagsTable,
    users,
} from '../db/schema'
import type { InboxCounts, InboxFiledTarget, InboxItem, InboxItemKind, InboxTokenInfo } from '../types/inbox'
import { convertHeicBufferToJpeg } from './cdPhotoChecker'
import { createBookmark } from './bookmarks'

type DbClient = typeof defaultDb

export const DEFAULT_INBOX_DIR = process.env.INBOX_DIR || './data/inbox'
export const DEFAULT_INBOX_LIBRARY_DIR = process.env.INBOX_LIBRARY_DIR || './data/inbox-library'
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

export function resolveInboxLibraryDir(customDir?: string): string {
    const dir = resolve(customDir || DEFAULT_INBOX_LIBRARY_DIR)
    mkdirSync(dir, { recursive: true })
    return dir
}

const EDITABLE_TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt'])

/**
 * Checks whether a file path lives inside the writable Inbox Library root
 * and is an editable Markdown/text document (never allows editing /media read-only archives).
 */
export function isWritableLibraryFile(filePath: string | null | undefined, customLibraryDir?: string): boolean {
    if (!filePath) return false
    const ext = extname(filePath).toLowerCase().replace(/^\./, '')
    if (!EDITABLE_TEXT_EXTENSIONS.has(ext)) return false

    const root = resolve(customLibraryDir || DEFAULT_INBOX_LIBRARY_DIR)
    const candidate = resolve(filePath)
    const rel = relative(root, candidate)
    if (!rel || rel.startsWith('..') || rel.startsWith(`..${sep}`) || rel === '..') {
        return false
    }

    try {
        accessSync(dirname(candidate), constants.W_OK)
        return true
    } catch {
        return false
    }
}

export function writeWritableLibraryFile(filePath: string, content: string, customLibraryDir?: string): { sizeBytes: number; mtimeMs: number } {
    if (!isWritableLibraryFile(filePath, customLibraryDir)) {
        throw new Error('This file is read-only and cannot be edited.')
    }
    const candidate = resolve(filePath)
    const tmpPath = `${candidate}.tmp-${randomBytes(4).toString('hex')}`
    writeFileSync(tmpPath, content, 'utf8')
    renameSync(tmpPath, candidate)
    const st = statSync(candidate)
    return { sizeBytes: st.size, mtimeMs: Math.round(st.mtimeMs) }
}

export async function saveMarkdownAttachment(
    mdFilePath: string,
    attachment: { bytes: Buffer; filename: string; mimeType?: string | null },
    customLibraryDir?: string,
): Promise<{ relativeRef: string; filename: string; markdown: string }> {
    if (!isWritableLibraryFile(mdFilePath, customLibraryDir)) {
        throw new Error('This document is read-only and cannot accept attachments.')
    }
    const mdDir = dirname(resolve(mdFilePath))
    const attachDir = join(mdDir, 'attachments')
    mkdirSync(attachDir, { recursive: true })

    const origName = basename(attachment.filename || 'image.jpg')
    const isImg = (attachment.mimeType || '').toLowerCase().startsWith('image/')
        || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(origName)

    let bytesToSave = attachment.bytes
    let ext = (extname(origName) || '.bin').toLowerCase()
    if (isImg) {
        const converted = await convertHeicBufferToJpeg(attachment.bytes, origName)
        bytesToSave = converted.bytes
        ext = converted.ext
    }

    const stem = slugifyForFilename(origName.replace(/\.[^.]+$/, ''))
    const dateStamp = new Date().toISOString().slice(0, 10)
    let filename = `${dateStamp}-${stem}${ext}`
    let destPath = join(attachDir, filename)
    if (existsSync(destPath)) {
        filename = `${dateStamp}-${stem}-${randomBytes(3).toString('hex')}${ext}`
        destPath = join(attachDir, filename)
    }

    writeFileSync(destPath, bytesToSave)
    const relativeRef = `./attachments/${filename}`
    const alt = origName.replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '') || 'attachment'
    const markdown = isImg ? `![${alt}](${relativeRef})` : `[${origName}](${relativeRef})`
    return { relativeRef, filename, markdown }
}

export function renameWritableLibraryFile(
    currentPath: string,
    rawNewName: string,
    options: { customLibraryDir?: string; updateFrontmatter?: boolean } = {},
): {
    newPath: string
    newFilename: string
    sizeBytes: number
    mtimeMs: number
    updatedContent?: string
} {
    if (!isWritableLibraryFile(currentPath, options.customLibraryDir)) {
        throw new Error('This file is read-only and cannot be renamed.')
    }

    const oldPath = resolve(currentPath)
    if (!existsSync(oldPath)) {
        throw new Error('File does not exist on disk.')
    }

    const oldFilename = basename(oldPath)
    const oldExt = extname(oldPath).toLowerCase() || '.md'
    const trimmed = rawNewName.trim().replace(/[\\/]+/g, ' ')
    if (!trimmed) {
        throw new Error('New filename cannot be empty.')
    }

    // Strip any trailing .md/.markdown/.txt the user typed so we normalize cleanly
    const stripped = trimmed.replace(/\.(md|markdown|txt)$/i, '').trim()
    if (!stripped) {
        throw new Error('New filename cannot be empty.')
    }

    // Preserve existing YYYY-MM-DD- date prefix unless the user explicitly supplied a date prefix
    const existingDatePrefix = oldFilename.match(/^(\d{4}-\d{2}-\d{2})-/)?.[1] || null
    const userHasDatePrefix = /^\d{4}-\d{2}-\d{2}[-\s]/.test(stripped)
    const slug = slugifyForFilename(stripped)
    const newFilename = existingDatePrefix && !userHasDatePrefix
        ? `${existingDatePrefix}-${slug}${oldExt}`
        : `${slug}${oldExt}`

    const newPath = join(dirname(oldPath), newFilename)
    if (newPath !== oldPath && existsSync(newPath)) {
        const err = new Error(`A file named "${newFilename}" already exists in this folder.`) as Error & { statusCode?: number }
        err.statusCode = 409
        throw err
    }

    if (newPath !== oldPath) {
        renameSync(oldPath, newPath)
    }

    let updatedContent: string | undefined
    if (options.updateFrontmatter && (oldExt === '.md' || oldExt === '.markdown')) {
        const humanTitle = stripped.replace(/^\d{4}-\d{2}-\d{2}[-\s]+/, '').trim() || stripped
        try {
            const current = readFileSync(newPath, 'utf8')
            let next = current
            if (/^---\r?\n[\s\S]*?\r?\n---/.test(next)) {
                next = next.replace(/^(---\r?\n[\s\S]*?^title:\s*).*$/m, `$1${yamlEscape(humanTitle)}`)
            }
            next = next.replace(/^#\s+.+$/m, `# ${humanTitle}`)
            if (next !== current) {
                const tmpPath = `${newPath}.tmp-${randomBytes(4).toString('hex')}`
                writeFileSync(tmpPath, next, 'utf8')
                renameSync(tmpPath, newPath)
                updatedContent = next
            }
        } catch {
            // Non-fatal if frontmatter update fails
        }
    }

    const st = statSync(newPath)
    return {
        newPath,
        newFilename,
        sizeBytes: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        updatedContent,
    }
}

function mapInboxRow(row: typeof inboxItems.$inferSelect): InboxItem {
    const fileUrl = row.storedFilename ? `/api/inbox/items/${encodeURIComponent(row.id)}/file` : null
    const filedPreview = row.filedMediaFileId && row.kind === 'image'
        ? `/api/files/${encodeURIComponent(row.filedMediaFileId)}/stream`
        : null
    return {
        id: row.id,
        kind: (row.kind as InboxItemKind) || 'bookmark',
        title: row.title ?? null,
        url: row.url ?? null,
        content: row.content ?? null,
        siteName: row.siteName ?? null,
        faviconUrl: row.faviconUrl ?? null,
        previewImageUrl: row.kind === 'image' && (fileUrl || filedPreview)
            ? (fileUrl || filedPreview)
            : (row.previewImageUrl ?? null),
        originalFilename: row.originalFilename ?? null,
        mimeType: row.mimeType ?? null,
        sizeBytes: row.sizeBytes ?? null,
        fileUrl,
        tags: Array.isArray(row.tags) ? row.tags : [],
        source: row.source || 'ios-shortcut',
        isPinned: Boolean(row.isPinned),
        isArchived: Boolean(row.isArchived),
        filedTarget: (row.filedTarget as InboxFiledTarget | null) ?? null,
        filedCategoryId: row.filedCategoryId ?? null,
        filedCategoryName: row.filedCategoryName ?? null,
        filedMediaFileId: row.filedMediaFileId ?? null,
        filedBookmarkId: row.filedBookmarkId ?? null,
        filedAt: row.filedAt ?? null,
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

function slugifyForFilename(raw: string): string {
    const cleaned = raw
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .replace(/[\s_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
    return (cleaned || 'item').slice(0, 72)
}

function resolveMediaCategoryFromMime(mimeType: string, ext: string): string {
    const m = mimeType.toLowerCase()
    const cleanExt = ext.replace(/^\./, '').toLowerCase()
    if (m.startsWith('image/')) return 'image'
    if (m.startsWith('video/')) return 'video'
    if (m.startsWith('audio/')) return 'audio'
    if (m === 'application/pdf' || cleanExt === 'pdf') return 'pdf'
    if (cleanExt === 'epub') return 'epub'
    if (
        cleanExt === 'md' ||
        cleanExt === 'markdown' ||
        m === 'text/markdown' ||
        m.startsWith('text/') ||
        ['txt', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf'].includes(cleanExt)
    ) {
        return 'document'
    }
    return 'other'
}

function yamlEscape(val: string): string {
    if (/[:#\[\]{},&*?|>!%@`"'\n\r]|^\s|\s$/.test(val)) {
        return JSON.stringify(val)
    }
    return val
}

function buildMarkdownDocument(input: {
    title: string
    createdDate: string
    tags: string[]
    sourceUrl?: string | null
    imageRef?: string | null
    body?: string | null
}): string {
    const lines: string[] = ['---']
    lines.push(`title: ${yamlEscape(input.title)}`)
    lines.push(`created: ${input.createdDate}`)
    if (input.tags.length > 0) {
        lines.push(`tags: [${input.tags.map(yamlEscape).join(', ')}]`)
    }
    if (input.sourceUrl) {
        lines.push(`source: ${yamlEscape(input.sourceUrl)}`)
    }
    lines.push('---', '', `# ${input.title}`, '')

    if (input.imageRef) {
        const alt = input.title.replace(/[\[\]]/g, '')
        lines.push(`![${alt}](${input.imageRef})`, '')
    }
    if (input.body && input.body.trim()) {
        lines.push(input.body.trim(), '')
    }
    return lines.join('\n')
}

async function resolveDefaultUserId(db: DbClient): Promise<string> {
    const [defUser] = await db.select({ id: users.id }).from(users).where(eq(users.isDefault, true)).limit(1)
    if (defUser) return defUser.id
    const [firstUser] = await db.select({ id: users.id }).from(users).limit(1)
    if (firstUser) return firstUser.id
    return 'usr_default'
}

async function ensureInboxLibraryDirectory(db: DbClient, userId: string, libraryDir: string): Promise<string> {
    const [existing] = await db
        .select({ id: mediaDirectories.id })
        .from(mediaDirectories)
        .where(eq(mediaDirectories.path, libraryDir))
        .limit(1)
    if (existing) return existing.id

    const dirId = `dir_inbox_${randomBytes(4).toString('hex')}`
    await db.insert(mediaDirectories).values({
        id: dirId,
        userId,
        path: libraryDir,
        label: 'Inbox Imports',
        enabled: true,
        lastScannedAt: new Date().toISOString(),
    })
    return dirId
}

async function attachTagsToMediaFile(db: DbClient, userId: string, fileId: string, tagNames: string[]): Promise<void> {
    const cleaned = Array.from(new Set(tagNames.map((t) => t.trim()).filter(Boolean)))
    for (const rawName of cleaned) {
        const slug = rawName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
        if (!slug) continue

        let [tagRow] = await db
            .select({ id: tagsTable.id })
            .from(tagsTable)
            .where(and(eq(tagsTable.userId, userId), eq(tagsTable.slug, slug)))
            .limit(1)

        if (!tagRow) {
            const newId = `tag_${randomBytes(6).toString('hex')}`
            await db.insert(tagsTable).values({
                id: newId,
                userId,
                name: rawName,
                slug,
            })
            tagRow = { id: newId }
        }

        await db
            .insert(fileTags)
            .values({ fileId, tagId: tagRow.id })
            .onConflictDoNothing()
    }
}

export interface FileInboxItemInput {
    target: InboxFiledTarget
    categoryId?: string | null
    folder?: string | null
    title?: string | null
    tags?: string[]
    asMarkdown?: boolean
    inboxDir?: string
    inboxLibraryDir?: string
}

export async function fileInboxItem(
    db: DbClient,
    id: string,
    input: FileInboxItemInput,
): Promise<{ item: InboxItem; bookmarkId?: string; mediaFileId?: string } | null> {
    const [row] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    if (!row) return null

    const now = new Date().toISOString()
    const finalTitle = (input.title !== undefined ? input.title?.trim() : row.title?.trim()) || row.title || row.url || row.originalFilename || 'Untitled'
    const finalTags = input.tags !== undefined
        ? Array.from(new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
        : (Array.isArray(row.tags) ? row.tags : [])

    if (input.target === 'bookmarks') {
        if (!row.url) {
            throw new Error('Only items with a URL can be filed to Bookmarks.')
        }
        const bmTags = row.kind === 'music' && !finalTags.includes('music')
            ? [...finalTags, 'music']
            : finalTags

        const created = await createBookmark(db, {
            url: row.url,
            title: finalTitle,
            description: row.content,
            siteName: row.siteName,
            faviconUrl: row.faviconUrl,
            previewImageUrl: row.previewImageUrl,
            folder: input.folder ?? null,
            tags: bmTags,
            source: 'inbox',
            inboxItemId: row.id,
            skipMetadataFetch: true,
        })

        await db
            .update(inboxItems)
            .set({
                title: finalTitle,
                tags: bmTags,
                isArchived: true,
                filedTarget: 'bookmarks',
                filedCategoryId: null,
                filedCategoryName: 'Bookmarks',
                filedBookmarkId: created.id,
                filedAt: now,
                updatedAt: now,
            })
            .where(eq(inboxItems.id, id))

        const [updated] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
        return { item: mapInboxRow(updated!), bookmarkId: created.id }
    }

    // Target === 'library': move/write physical file into INBOX_LIBRARY_DIR/<categorySlug>/<YYYY-MM>/ and index in media_files
    if (!input.categoryId) {
        throw new Error('A WolfDrive category is required to file into the library.')
    }
    const [cat] = await db
        .select({ id: categories.id, name: categories.name, slug: categories.slug, userId: categories.userId })
        .from(categories)
        .where(eq(categories.id, input.categoryId))
        .limit(1)
    if (!cat) {
        throw new Error('Selected category was not found.')
    }

    const userId = cat.userId || await resolveDefaultUserId(db)
    const libraryDir = resolveInboxLibraryDir(input.inboxLibraryDir)
    const directoryId = await ensureInboxLibraryDirectory(db, userId, libraryDir)

    const datePrefix = now.slice(0, 10) // YYYY-MM-DD
    const monthFolder = now.slice(0, 7) // YYYY-MM
    const subDir = join(cat.slug || 'uncategorized', monthFolder)
    const targetDir = join(libraryDir, subDir)
    mkdirSync(targetDir, { recursive: true })

    let destFilename: string
    let destPath: string
    let mimeType: string
    let extWithDot: string

    const isImageItem = row.kind === 'image' || (row.mimeType || '').toLowerCase().startsWith('image/')
    const fileAsMarkdown = input.asMarkdown !== undefined
        ? Boolean(input.asMarkdown)
        : (!row.storedFilename || isImageItem)

    if (row.storedFilename && fileAsMarkdown && isImageItem) {
        // Save the image into <targetDir>/attachments/ and create a Markdown note referencing it
        const stagingDir = resolveInboxDir(input.inboxDir)
        const srcPath = join(stagingDir, row.storedFilename)
        if (!existsSync(srcPath)) {
            throw new Error('Staging file for this inbox item is missing on disk.')
        }
        const imgExt = (extname(row.originalFilename || row.storedFilename) || '.jpg').toLowerCase()
        const baseSlug = slugifyForFilename(finalTitle.replace(/\.[^.]+$/, ''))

        const attachDir = join(targetDir, 'attachments')
        mkdirSync(attachDir, { recursive: true })
        let imgFilename = `${datePrefix}-${baseSlug}${imgExt}`
        let imgDestPath = join(attachDir, imgFilename)
        if (existsSync(imgDestPath)) {
            imgFilename = `${datePrefix}-${baseSlug}-${randomBytes(3).toString('hex')}${imgExt}`
            imgDestPath = join(attachDir, imgFilename)
        }
        copyFileSync(srcPath, imgDestPath)

        extWithDot = '.md'
        mimeType = 'text/markdown'
        destFilename = `${datePrefix}-${baseSlug}.md`
        destPath = join(targetDir, destFilename)
        if (existsSync(destPath)) {
            destFilename = `${datePrefix}-${baseSlug}-${randomBytes(3).toString('hex')}.md`
            destPath = join(targetDir, destFilename)
        }

        const mdContent = buildMarkdownDocument({
            title: finalTitle,
            createdDate: datePrefix,
            tags: finalTags,
            sourceUrl: row.url,
            imageRef: `./attachments/${imgFilename}`,
            body: row.content,
        })
        writeFileSync(destPath, mdContent, 'utf8')

        const stagingItemDir = join(stagingDir, row.id)
        if (existsSync(stagingItemDir)) {
            try {
                rmSync(stagingItemDir, { recursive: true, force: true })
            } catch {
                // ignore cleanup failure
            }
        }
    } else if (row.storedFilename) {
        const stagingDir = resolveInboxDir(input.inboxDir)
        const srcPath = join(stagingDir, row.storedFilename)
        if (!existsSync(srcPath)) {
            throw new Error('Staging file for this inbox item is missing on disk.')
        }
        extWithDot = (extname(row.originalFilename || row.storedFilename) || '.bin').toLowerCase()
        mimeType = row.mimeType || 'application/octet-stream'
        const baseSlug = slugifyForFilename(finalTitle.replace(/\.[^.]+$/, ''))
        destFilename = `${datePrefix}-${baseSlug}${extWithDot}`
        destPath = join(targetDir, destFilename)
        if (existsSync(destPath)) {
            destFilename = `${datePrefix}-${baseSlug}-${randomBytes(3).toString('hex')}${extWithDot}`
            destPath = join(targetDir, destFilename)
        }
        copyFileSync(srcPath, destPath)

        // Remove staging copy now that permanent file is safely written
        const stagingItemDir = join(stagingDir, row.id)
        if (existsSync(stagingItemDir)) {
            try {
                rmSync(stagingItemDir, { recursive: true, force: true })
            } catch {
                // ignore cleanup failure
            }
        }
    } else {
        // Text note or URL clip -> save as clean Markdown document with YAML frontmatter
        extWithDot = '.md'
        mimeType = 'text/markdown'
        const baseSlug = slugifyForFilename(finalTitle)
        destFilename = `${datePrefix}-${baseSlug}.md`
        destPath = join(targetDir, destFilename)
        if (existsSync(destPath)) {
            destFilename = `${datePrefix}-${baseSlug}-${randomBytes(3).toString('hex')}.md`
            destPath = join(targetDir, destFilename)
        }
        const mdContent = buildMarkdownDocument({
            title: finalTitle,
            createdDate: datePrefix,
            tags: finalTags,
            sourceUrl: row.url,
            body: row.content,
        })
        writeFileSync(destPath, mdContent, 'utf8')
    }

    const st = statSync(destPath)
    const relativePath = join(subDir, destFilename).replace(/\\/g, '/')
    const mediaFileId = `file_${randomBytes(8).toString('hex')}`
    const extNoDot = extWithDot.replace(/^\./, '')
    const mediaCategory = resolveMediaCategoryFromMime(mimeType, extNoDot)

    await db.insert(mediaFiles).values({
        id: mediaFileId,
        directoryId,
        userId,
        path: destPath,
        relativePath,
        filename: destFilename,
        extension: extNoDot,
        mimeType,
        mediaCategory,
        sizeBytes: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        indexedAt: now,
        categoryId: cat.id,
        categorySource: 'manual',
    })

    if (finalTags.length > 0) {
        await attachTagsToMediaFile(db, userId, mediaFileId, finalTags)
    }

    await db
        .update(inboxItems)
        .set({
            title: finalTitle,
            tags: finalTags,
            storedFilename: null,
            isArchived: true,
            filedTarget: 'library',
            filedCategoryId: cat.id,
            filedCategoryName: cat.name,
            filedMediaFileId: mediaFileId,
            filedAt: now,
            updatedAt: now,
        })
        .where(eq(inboxItems.id, id))

    const [updated] = await db.select().from(inboxItems).where(eq(inboxItems.id, id)).limit(1)
    return { item: mapInboxRow(updated!), mediaFileId }
}
