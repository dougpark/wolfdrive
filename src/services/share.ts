import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, unlinkSync } from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'
import { desc, eq, or, sql } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import { shareItems, shareSessions } from '../db/schema'
import type {
    ShareItem,
    ShareSessionItemsResponse,
    ShareSessionSummary,
    ShareSessionsResponse,
    ShareSseEvent,
    ShareStorageSummary,
} from '../types/share'

type DbClient = typeof defaultDb

export const DEFAULT_SHARE_DIR = process.env.SHARE_DIR || './data/share'
export const DEFAULT_SHARE_MAX_FILE_BYTES =
    Number(process.env.SHARE_MAX_FILE_BYTES) || 512 * 1024 * 1024 // 512 MB
export const MAX_TEXT_LENGTH = 500_000
export const DEFAULT_SESSION_SLUG = 'quick-share'
export const DEFAULT_SESSION_NAME = 'Quick Share'

const SAFE_INLINE_IMAGE_MIMES = new Set([
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/avif',
])

export class ShareError extends Error {
    status: number
    constructor(message: string, status = 400) {
        super(message)
        this.name = 'ShareError'
        this.status = status
    }
}

export type ShareEventListener = (event: ShareSseEvent) => void

export class ShareBroadcaster {
    private listeners = new Map<string, Set<ShareEventListener>>()

    subscribe(sessionId: string, listener: ShareEventListener): () => void {
        let set = this.listeners.get(sessionId)
        if (!set) {
            set = new Set()
            this.listeners.set(sessionId, set)
        }
        set.add(listener)
        return () => {
            const current = this.listeners.get(sessionId)
            if (!current) return
            current.delete(listener)
            if (current.size === 0) {
                this.listeners.delete(sessionId)
            }
        }
    }

    publish(sessionId: string, event: ShareSseEvent): void {
        const targets = this.listeners.get(sessionId)
        if (!targets || targets.size === 0) return
        for (const listener of targets) {
            try {
                listener(event)
            } catch {
                // Ignore subscriber callback errors so other clients still receive updates.
            }
        }
    }
}

export function isSafeInlineImageMime(mimeType: string | null | undefined): boolean {
    if (!mimeType) return false
    return SAFE_INLINE_IMAGE_MIMES.has(mimeType.toLowerCase().split(';')[0]!.trim())
}

export function sanitizeFilename(raw: string | null | undefined): string {
    const base = basename((raw || '').replaceAll('\\', '/')).trim()
    const cleaned = base
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
    if (!cleaned || cleaned === '.' || cleaned === '..') {
        return 'shared-file'
    }
    return cleaned.slice(0, 180)
}

export function slugifySessionName(name: string): string {
    const base = name
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48)
    return base || 'session'
}

export function sanitizeSenderLabel(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null
    const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60)
    return cleaned || null
}

function resolveSessionDir(shareDir: string, sessionId: string): string {
    const root = resolve(shareDir)
    const dir = resolve(root, sessionId)
    if (dir !== root && !dir.startsWith(root + sep)) {
        throw new ShareError('Invalid session storage path', 400)
    }
    return dir
}

function resolveItemFilePath(shareDir: string, sessionId: string, storedFilename: string): string {
    const sessionDir = resolveSessionDir(shareDir, sessionId)
    const full = resolve(sessionDir, storedFilename)
    if (!full.startsWith(sessionDir + sep)) {
        throw new ShareError('Invalid file storage path', 400)
    }
    return full
}

function toShareItem(row: typeof shareItems.$inferSelect): ShareItem {
    const isFile = row.kind === 'file'
    const downloadUrl = isFile ? `/api/share/items/${row.id}/download` : null
    const previewUrl = isFile && isSafeInlineImageMime(row.mimeType)
        ? `/api/share/items/${row.id}/download?inline=1`
        : null

    return {
        id: row.id,
        sessionId: row.sessionId,
        kind: row.kind,
        content: row.content ?? null,
        originalFilename: row.originalFilename ?? null,
        mimeType: row.mimeType ?? null,
        sizeBytes: row.sizeBytes ?? null,
        senderLabel: row.senderLabel ?? null,
        downloadUrl,
        previewUrl,
        createdAt: row.createdAt,
    }
}

function nowIso(): string {
    return new Date().toISOString()
}

export async function ensureDefaultShareSession(db: DbClient): Promise<typeof shareSessions.$inferSelect> {
    const existingDefault = await db
        .select()
        .from(shareSessions)
        .where(eq(shareSessions.isDefault, true))
        .limit(1)

    if (existingDefault[0]) return existingDefault[0]

    const existingSlug = await db
        .select()
        .from(shareSessions)
        .where(eq(shareSessions.slug, DEFAULT_SESSION_SLUG))
        .limit(1)

    if (existingSlug[0]) {
        const [updated] = await db
            .update(shareSessions)
            .set({ isDefault: true })
            .where(eq(shareSessions.id, existingSlug[0].id))
            .returning()
        return updated ?? existingSlug[0]
    }

    const now = nowIso()
    const [created] = await db
        .insert(shareSessions)
        .values({
            id: randomUUID(),
            slug: DEFAULT_SESSION_SLUG,
            name: DEFAULT_SESSION_NAME,
            isDefault: true,
            createdAt: now,
            updatedAt: now,
        })
        .returning()

    return created!
}

async function getSessionStatsMap(db: DbClient) {
    const rows = await db
        .select({
            sessionId: shareItems.sessionId,
            itemCount: sql<number>`count(*)`,
            fileCount: sql<number>`sum(case when ${shareItems.kind} = 'file' then 1 else 0 end)`,
            totalBytes: sql<number>`coalesce(sum(case when ${shareItems.kind} = 'file' then coalesce(${shareItems.sizeBytes}, 0) else 0 end), 0)`,
        })
        .from(shareItems)
        .groupBy(shareItems.sessionId)

    const map = new Map<string, { itemCount: number; fileCount: number; totalBytes: number }>()
    for (const row of rows) {
        map.set(row.sessionId, {
            itemCount: Number(row.itemCount) || 0,
            fileCount: Number(row.fileCount) || 0,
            totalBytes: Number(row.totalBytes) || 0,
        })
    }
    return map
}

function toSessionSummary(
    row: typeof shareSessions.$inferSelect,
    stats?: { itemCount: number; fileCount: number; totalBytes: number },
): ShareSessionSummary {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        isDefault: Boolean(row.isDefault),
        itemCount: stats?.itemCount ?? 0,
        fileCount: stats?.fileCount ?? 0,
        totalBytes: stats?.totalBytes ?? 0,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

export async function listShareSessions(db: DbClient): Promise<ShareSessionsResponse> {
    await ensureDefaultShareSession(db)

    const [rows, statsMap] = await Promise.all([
        db
            .select()
            .from(shareSessions)
            .orderBy(desc(shareSessions.isDefault), desc(shareSessions.updatedAt)),
        getSessionStatsMap(db),
    ])

    let totalBytes = 0
    let totalFiles = 0
    let totalItems = 0

    const sessions = rows.map((row) => {
        const stats = statsMap.get(row.id)
        const summary = toSessionSummary(row, stats)
        totalBytes += summary.totalBytes
        totalFiles += summary.fileCount
        totalItems += summary.itemCount
        return summary
    })

    const storage: ShareStorageSummary = {
        totalBytes,
        totalFiles,
        totalItems,
        sessionCount: sessions.length,
    }

    return { sessions, storage }
}

export async function getShareSessionByIdOrSlug(
    db: DbClient,
    idOrSlug: string,
): Promise<ShareSessionSummary | null> {
    const trimmed = idOrSlug.trim()
    if (!trimmed) return null

    const [row] = await db
        .select()
        .from(shareSessions)
        .where(or(eq(shareSessions.id, trimmed), eq(shareSessions.slug, trimmed)))
        .limit(1)

    if (!row) return null

    const statsRows = await db
        .select({
            itemCount: sql<number>`count(*)`,
            fileCount: sql<number>`sum(case when ${shareItems.kind} = 'file' then 1 else 0 end)`,
            totalBytes: sql<number>`coalesce(sum(case when ${shareItems.kind} = 'file' then coalesce(${shareItems.sizeBytes}, 0) else 0 end), 0)`,
        })
        .from(shareItems)
        .where(eq(shareItems.sessionId, row.id))

    const stat = statsRows[0]
    return toSessionSummary(row, {
        itemCount: Number(stat?.itemCount) || 0,
        fileCount: Number(stat?.fileCount) || 0,
        totalBytes: Number(stat?.totalBytes) || 0,
    })
}

export async function createShareSession(
    db: DbClient,
    input: { name?: string | null },
): Promise<ShareSessionSummary> {
    await ensureDefaultShareSession(db)

    const rawName = typeof input.name === 'string' ? input.name.trim() : ''
    const name = (rawName || `Session ${new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`).slice(0, 80)

    const baseSlug = slugifySessionName(name)
    let slug = baseSlug
    for (let attempt = 0; attempt < 10; attempt++) {
        const existing = await db
            .select({ id: shareSessions.id })
            .from(shareSessions)
            .where(eq(shareSessions.slug, slug))
            .limit(1)
        if (!existing[0]) break
        slug = `${baseSlug}-${randomUUID().slice(0, 6)}`
    }

    const now = nowIso()
    const [created] = await db
        .insert(shareSessions)
        .values({
            id: randomUUID(),
            slug,
            name,
            isDefault: false,
            createdAt: now,
            updatedAt: now,
        })
        .returning()

    return toSessionSummary(created!)
}

export async function renameShareSession(
    db: DbClient,
    id: string,
    rawName: string,
): Promise<ShareSessionSummary | null> {
    const name = rawName.trim().slice(0, 80)
    if (!name) {
        throw new ShareError('Session name is required', 400)
    }

    const [updated] = await db
        .update(shareSessions)
        .set({ name, updatedAt: nowIso() })
        .where(eq(shareSessions.id, id))
        .returning()

    if (!updated) return null
    return getShareSessionByIdOrSlug(db, updated.id)
}

export async function clearShareSession(
    db: DbClient,
    id: string,
    shareDir = DEFAULT_SHARE_DIR,
): Promise<ShareSessionSummary | null> {
    const [existing] = await db
        .select()
        .from(shareSessions)
        .where(eq(shareSessions.id, id))
        .limit(1)

    if (!existing) return null

    await db.delete(shareItems).where(eq(shareItems.sessionId, id))
    await db
        .update(shareSessions)
        .set({ updatedAt: nowIso() })
        .where(eq(shareSessions.id, id))

    const sessionDir = resolveSessionDir(shareDir, id)
    if (existsSync(sessionDir)) {
        rmSync(sessionDir, { recursive: true, force: true })
    }

    return getShareSessionByIdOrSlug(db, id)
}

export async function deleteShareSession(
    db: DbClient,
    id: string,
    shareDir = DEFAULT_SHARE_DIR,
): Promise<{ deleted: boolean; sessionId: string }> {
    const [existing] = await db
        .select()
        .from(shareSessions)
        .where(eq(shareSessions.id, id))
        .limit(1)

    if (!existing) return { deleted: false, sessionId: id }
    if (existing.isDefault) {
        throw new ShareError('The default Quick Share session cannot be deleted. Use Clear instead.', 400)
    }

    await db.delete(shareSessions).where(eq(shareSessions.id, id))

    const sessionDir = resolveSessionDir(shareDir, id)
    if (existsSync(sessionDir)) {
        rmSync(sessionDir, { recursive: true, force: true })
    }

    return { deleted: true, sessionId: id }
}

export async function listShareSessionItems(
    db: DbClient,
    idOrSlug: string,
): Promise<ShareSessionItemsResponse | null> {
    const session = await getShareSessionByIdOrSlug(db, idOrSlug)
    if (!session) return null

    const rows = await db
        .select()
        .from(shareItems)
        .where(eq(shareItems.sessionId, session.id))
        .orderBy(desc(shareItems.createdAt))

    return {
        session,
        items: rows.map(toShareItem),
    }
}

export async function createShareTextItem(
    db: DbClient,
    sessionId: string,
    input: { content: string; senderLabel?: string | null },
): Promise<ShareItem> {
    const session = await getShareSessionByIdOrSlug(db, sessionId)
    if (!session) {
        throw new ShareError('Session not found', 404)
    }

    const content = input.content
    if (!content || !content.trim()) {
        throw new ShareError('Text content cannot be empty', 400)
    }
    if (content.length > MAX_TEXT_LENGTH) {
        throw new ShareError(`Text exceeds maximum length of ${MAX_TEXT_LENGTH} characters`, 400)
    }

    const now = nowIso()
    const [created] = await db
        .insert(shareItems)
        .values({
            id: randomUUID(),
            sessionId: session.id,
            kind: 'text',
            content,
            senderLabel: sanitizeSenderLabel(input.senderLabel),
            createdAt: now,
        })
        .returning()

    await db
        .update(shareSessions)
        .set({ updatedAt: now })
        .where(eq(shareSessions.id, session.id))

    return toShareItem(created!)
}

export async function createShareFileItem(
    db: DbClient,
    sessionId: string,
    input: {
        file: File
        senderLabel?: string | null
        shareDir?: string
        maxFileBytes?: number
    },
): Promise<ShareItem> {
    const session = await getShareSessionByIdOrSlug(db, sessionId)
    if (!session) {
        throw new ShareError('Session not found', 404)
    }

    const maxBytes = input.maxFileBytes ?? DEFAULT_SHARE_MAX_FILE_BYTES
    const shareDir = input.shareDir ?? DEFAULT_SHARE_DIR
    const file = input.file

    if (!file || file.size <= 0) {
        throw new ShareError('Uploaded file is empty', 400)
    }
    if (file.size > maxBytes) {
        const mb = Math.round(maxBytes / (1024 * 1024))
        throw new ShareError(`File exceeds the ${mb} MB limit`, 413)
    }

    const originalFilename = sanitizeFilename(file.name)
    const ext = extname(originalFilename).slice(0, 20)
    const id = randomUUID()
    const storedFilename = `${id}${ext}`

    const sessionDir = resolveSessionDir(shareDir, session.id)
    mkdirSync(sessionDir, { recursive: true })
    const destPath = resolveItemFilePath(shareDir, session.id, storedFilename)

    await Bun.write(destPath, file)

    const now = nowIso()
    const mimeType = file.type?.trim() || 'application/octet-stream'

    const [created] = await db
        .insert(shareItems)
        .values({
            id,
            sessionId: session.id,
            kind: 'file',
            originalFilename,
            storedFilename,
            mimeType,
            sizeBytes: file.size,
            senderLabel: sanitizeSenderLabel(input.senderLabel),
            createdAt: now,
        })
        .returning()

    await db
        .update(shareSessions)
        .set({ updatedAt: now })
        .where(eq(shareSessions.id, session.id))

    return toShareItem(created!)
}

export async function getShareItemFile(
    db: DbClient,
    itemId: string,
    shareDir = DEFAULT_SHARE_DIR,
): Promise<{
    filePath: string
    originalFilename: string
    mimeType: string
    sizeBytes: number
} | null> {
    const [row] = await db
        .select()
        .from(shareItems)
        .where(eq(shareItems.id, itemId))
        .limit(1)

    if (!row || row.kind !== 'file' || !row.storedFilename) {
        return null
    }

    const filePath = resolveItemFilePath(shareDir, row.sessionId, row.storedFilename)
    if (!existsSync(filePath)) {
        return null
    }

    return {
        filePath,
        originalFilename: row.originalFilename || 'download',
        mimeType: row.mimeType || 'application/octet-stream',
        sizeBytes: row.sizeBytes ?? 0,
    }
}

export async function deleteShareItem(
    db: DbClient,
    itemId: string,
    shareDir = DEFAULT_SHARE_DIR,
): Promise<{ deleted: boolean; sessionId?: string; itemId: string }> {
    const [row] = await db
        .select()
        .from(shareItems)
        .where(eq(shareItems.id, itemId))
        .limit(1)

    if (!row) {
        return { deleted: false, itemId }
    }

    await db.delete(shareItems).where(eq(shareItems.id, itemId))

    if (row.kind === 'file' && row.storedFilename) {
        const filePath = resolveItemFilePath(shareDir, row.sessionId, row.storedFilename)
        if (existsSync(filePath)) {
            try {
                unlinkSync(filePath)
            } catch {
                // Best-effort file cleanup.
            }
        }
    }

    await db
        .update(shareSessions)
        .set({ updatedAt: nowIso() })
        .where(eq(shareSessions.id, row.sessionId))

    return { deleted: true, sessionId: row.sessionId, itemId }
}
