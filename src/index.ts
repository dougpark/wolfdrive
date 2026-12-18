import { Hono } from 'hono'
import { serveStatic } from 'hono/bun'
import { basename, dirname, relative } from 'node:path'
import { parseFile } from 'music-metadata'
import { db } from './db'
import { eq, and, like, or, sql, inArray, asc, desc, isNull, type SQL } from 'drizzle-orm'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import { getIgnorePatterns, scanDirectory, scanAllUserDirectories } from './services/scanner'
import {
    applyAutoCategoriesForUser,
    getOrderedCategoryRules,
    normalizeCategorySlug,
    normalizeRulePattern,
    resolveAutoCategory,
} from './services/categoryResolver'
import {
    appSettings,
    artistRelations,
    artworkAiMeta,
    audioProfiles,
    categories,
    categoryRules,
    entityArtwork,
    fileTags,
    mediaDirectories,
    mediaFiles,
    playHistory,
    playlists,
    playlistTracks,
    projects,
    readingState,
    researchAddresses,
    researchDeeds,
    researchDeedLookups,
    researchEvents,
    researchPropertyOwners,
    researchSources,
    tags,
    type CategoryRuleMatchType,
} from './db/schema'
import { createStatusApi } from './services/statusApi'
import { createScanScheduler } from './services/scanScheduler'
import { acceptIgnorePreview, createIgnorePreview, discardIgnorePreview, getIgnorePreviewPage, IgnoreReviewError } from './services/ignoreReview'
import { buildCombinedSearchCondition, parseSearchQuery } from './services/searchQuery'
import {
    extractAudioMetadataForIndex,
    isGenericAlbumArtist,
    parsePathAudioFallback,
    sortAlbumTracks,
    sortArtistTracks,
} from './services/audioMetadata'
import {
    createOpenSubsonicApi,
    createSubsonicAccount,
    deleteSubsonicAccount,
    getOpenSubsonicConfig,
    listSubsonicAccounts,
    recordAudioPlay,
    saveOpenSubsonicConfig,
    updateSubsonicAccount,
} from './services/opensubsonic'
import { autoTagHolidayTracks } from './services/holidayMusic'
import {
    cosineSimilarity,
    createMusicEnricher,
    decodeEmbedding,
    DEFAULT_MUSIC_EMBED_MODEL,
    DEFAULT_MUSIC_LLM_MODEL,
} from './services/musicEnricher'
import { createAcousticAnalyzer } from './services/acousticAnalyzer'
import { createReplayGainAnalyzer } from './services/replayGainAnalyzer'
import { createGenealogyApp } from './routes/genealogy'
import { createVoiceApp } from './routes/voice'
import { createCdCheckApp } from './routes/cdCheck'
import { createInboxApp } from './routes/inbox'
import { createBookmarksApp } from './routes/bookmarks'
import { createShareApp } from './routes/share'
import { createHomepageApp } from './routes/homepage'
import { DEFAULT_SHARE_MAX_FILE_BYTES } from './services/share'
import { isWritableLibraryFile, renameWritableLibraryFile, saveMarkdownAttachment, writeWritableLibraryFile } from './services/inbox'
import { createMusicBrainzSyncer } from './services/musicBrainzGraph'
import { computeTrackEntityIds, createArtworkManager } from './services/artworkStore'
import { createArtworkFetcher } from './services/artworkFetcher'
import { createArtworkGenerator, DEFAULT_COVER_GEN_URL } from './services/artworkGenerator'
import { createVocalAnalyzer, DEFAULT_VOCAL_ANALYZER_URL } from './services/vocalAnalyzer'
import { createLyricsFetcher } from './services/lyricsFetcher'
import { createAlbumCompleter } from './services/albumCompleter'
import { getAssetMimeType, isDownloadOnlyAsset, resolveMarkdownAssetPath } from './services/markdownAssetResolver'
import { createHeicConverter, isHeicPath } from './services/heicConverter'

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL
    ? process.env.OLLAMA_BASE_URL.replace(/\/+$/, '')
    : 'http://127.0.0.1:11434';

const OLLAMA_URL = `${OLLAMA_BASE_URL}/api/generate`;
// const OLLAMA_URL = process.env.OLLAMA_BASE_URL ? `${process.env.OLLAMA_BASE_URL}/api/generate` : 'http://127.0.0.1:11434/api/generate'
const MODEL_NAME = 'gemma4:e4b'
const AI_ATTACHMENT_MAX_BYTES = 200_000
const AI_TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'json', 'csv', 'log', 'xml', 'yaml', 'yml', 'srt', 'vtt', 'lrc'])

/** Whitelist of sortable columns for GET /api/files. */
const FILE_SORT_COLUMNS: Record<string, AnySQLiteColumn> = {
    name: mediaFiles.filename,
    type: mediaFiles.extension,
    modified: mediaFiles.mtimeMs,
    size: mediaFiles.sizeBytes,
}

function canAttachFileContent(file: typeof mediaFiles.$inferSelect) {
    return file.mimeType?.startsWith('text/') || AI_TEXT_EXTENSIONS.has(file.extension.toLowerCase())
}

/** Headers only accept ISO-8859-1, so non-ASCII names need the RFC 5987 `filename*` form. */
function contentDisposition(filename: string, disposition: 'inline' | 'attachment' = 'inline') {
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '')
    return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

/** Small LRU-ish cache so repeated album/track visits don't re-parse tags off disk every time. */
const AUDIO_METADATA_CACHE_LIMIT = 100
const audioMetadataCache = new Map<string, Awaited<ReturnType<typeof parseFile>>>()

async function getAudioMetadata(fileId: string, path: string) {
    const cached = audioMetadataCache.get(fileId)
    if (cached) return cached

    const parsed = await parseFile(path, { duration: true, skipCovers: false })
    if (audioMetadataCache.size >= AUDIO_METADATA_CACHE_LIMIT) {
        const oldestKey = audioMetadataCache.keys().next().value
        if (oldestKey) audioMetadataCache.delete(oldestKey)
    }
    audioMetadataCache.set(fileId, parsed)
    return parsed
}

/** Natural sort so "2 - Track.m4a" sorts before "10 - Track.m4a". */
function naturalCompare(a: string, b: string) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

async function buildFileAttachment(fileId: string, userId: string) {
    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) return ''

    const diskFile = Bun.file(file.path)
    const exists = await diskFile.exists()
    const header = [
        'Attached file metadata:',
        `Filename: ${file.filename}`,
        `Relative path: ${file.relativePath}`,
        `MIME type: ${file.mimeType || 'unknown'}`,
        `Size: ${file.sizeBytes} bytes`,
    ].join('\n')

    if (!exists) return `${header}\n\nFile contents are unavailable because the file is no longer on disk.`
    if (!canAttachFileContent(file)) {
        return `${header}\n\nFile contents were not attached because this file type is not text-readable yet.`
    }
    if (file.sizeBytes > AI_ATTACHMENT_MAX_BYTES) {
        return `${header}\n\nFile contents were not attached because the file is larger than ${AI_ATTACHMENT_MAX_BYTES} bytes.`
    }

    const content = await diskFile.text()
    return `${header}\n\nAttached file contents:\n\n${content}`
}

// Define custom environment variables type for context storage
type Env = {
    Variables: {
        userId: string
    }
}

// Instantiate Hono with the custom Env type
const app = new Hono<Env>()
const scanScheduler = createScanScheduler(db, () => scanAllUserDirectories('usr_default'))

// Middleware inside Hono
app.use('/api/*', async (c, next) => {
    // Hardcoded default user context for now
    c.set('userId', 'usr_default')
    await next()
})

// Simple API Hello World endpoint
app.get('/api/hello', (c) => {
    return c.json({
        message: 'WolfDrive backend is live on Bun!',
        status: 'ok',
    })
})

// POST /api/ai/chat - Send a prompt to the local Ollama model
app.post('/api/ai/chat', async (c) => {
    const userId = c.get('userId')
    const { message, fileId } = await c.req.json<{ message?: string; fileId?: string }>()
    const trimmedMessage = message?.trim()

    if (!trimmedMessage) {
        return c.json({ error: 'Message is required' }, 400)
    }

    const attachment = fileId ? await buildFileAttachment(fileId, userId) : ''
    const prompt = [
        'You are WolfDrive local AI, a helpful assistant for a personal media library.',
        'Answer clearly and concisely. If an attached file is provided, use it as context for the user request.',
        attachment,
        `User request:\n${trimmedMessage}`,
    ].filter(Boolean).join('\n\n')

    try {
        const response = await fetch(OLLAMA_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: MODEL_NAME,
                prompt,
                stream: false,
                options: {
                    temperature: 0.2,
                },
            }),
        })

        if (!response.ok) {
            return c.json({ error: `Ollama request failed: ${response.status}` }, 502)
        }

        const data = await response.json() as { response?: string }
        return c.json({ response: data.response ?? '' })
    } catch (error) {
        console.error('Ollama request failed:', error)
        return c.json({ error: 'Unable to reach local AI service' }, 502)
    }
})

// Add future backend API endpoints here
// app.get('/api/files', ...)

// GET /api/directories - Fetch user directories with aggregated stats & default category
app.get('/api/directories', async (c) => {
    const userId = c.get('userId')

    const [dirs, stats, uncategorizedRows, userCategories] = await Promise.all([
        db
            .select()
            .from(mediaDirectories)
            .where(eq(mediaDirectories.userId, userId))
            .orderBy(asc(mediaDirectories.label), asc(mediaDirectories.path)),
        db
            .select({
                directoryId: mediaFiles.directoryId,
                category: mediaFiles.mediaCategory,
                count: sql<number>`count(*)`,
            })
            .from(mediaFiles)
            .where(eq(mediaFiles.userId, userId))
            .groupBy(mediaFiles.directoryId, mediaFiles.mediaCategory),
        db
            .select({
                directoryId: mediaFiles.directoryId,
                count: sql<number>`count(*)`,
            })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.userId, userId), isNull(mediaFiles.categoryId)))
            .groupBy(mediaFiles.directoryId),
        db
            .select({ id: categories.id, name: categories.name, slug: categories.slug, icon: categories.icon })
            .from(categories)
            .where(eq(categories.userId, userId)),
    ])

    const categoryById = new Map(userCategories.map((cat) => [cat.id, cat]))
    const uncategorizedByDir = new Map(uncategorizedRows.map((row) => [row.directoryId, Number(row.count)]))

    const result = dirs.map((dir) => {
        const dirStats = stats.filter((s) => s.directoryId === dir.id)
        const breakdown = dirStats.reduce((acc, row) => {
            acc[row.category] = Number(row.count)
            return acc
        }, {} as Record<string, number>)

        const totalFiles = Object.values(breakdown).reduce((a, b) => a + b, 0)

        return {
            ...dir,
            totalFiles,
            uncategorizedCount: uncategorizedByDir.get(dir.id) ?? 0,
            breakdown,
            defaultCategory: dir.defaultCategoryId ? (categoryById.get(dir.defaultCategoryId) ?? null) : null,
        }
    })

    return c.json(result)
})

// PATCH /api/directories/:id/category - Set or clear a directory's default category
app.patch('/api/directories/:id/category', async (c) => {
    const userId = c.get('userId')
    const directoryId = c.req.param('id')
    const body = await c.req.json<{ defaultCategoryId?: unknown; applyToUncategorized?: unknown }>()

    const [directory] = await db
        .select({ id: mediaDirectories.id })
        .from(mediaDirectories)
        .where(and(eq(mediaDirectories.id, directoryId), eq(mediaDirectories.userId, userId)))
        .limit(1)
    if (!directory) return c.json({ error: 'Directory not found' }, 404)

    let defaultCategoryId: string | null = null
    if (body.defaultCategoryId !== null && body.defaultCategoryId !== undefined && body.defaultCategoryId !== '') {
        if (typeof body.defaultCategoryId !== 'string') {
            return c.json({ error: 'defaultCategoryId must be a string or null' }, 400)
        }
        const [ownedCat] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, body.defaultCategoryId), eq(categories.userId, userId)))
            .limit(1)
        if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)
        defaultCategoryId = ownedCat.id
    }

    await db
        .update(mediaDirectories)
        .set({ defaultCategoryId })
        .where(and(eq(mediaDirectories.id, directoryId), eq(mediaDirectories.userId, userId)))

    let appliedCount = 0
    if (body.applyToUncategorized === true && defaultCategoryId) {
        const res = await applyAutoCategoriesForUser(userId, { scope: 'uncategorized', directoryId })
        appliedCount = res.updatedCount
    }

    return c.json({ success: true, defaultCategoryId, appliedCount })
})

// POST /api/directories - Register a new directory
app.post('/api/directories', async (c) => {
    const userId = c.get('userId')
    const { path, label, defaultCategoryId = null } = await c.req.json<{
        path: string
        label?: string
        defaultCategoryId?: string | null
    }>()

    if (!path || !path.trim()) {
        return c.json({ error: 'Directory path is required' }, 400)
    }

    let resolvedCategoryId: string | null = null
    if (defaultCategoryId !== null && defaultCategoryId !== undefined && defaultCategoryId !== '') {
        if (typeof defaultCategoryId !== 'string') {
            return c.json({ error: 'defaultCategoryId must be a string or null' }, 400)
        }
        const [ownedCat] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, defaultCategoryId), eq(categories.userId, userId)))
            .limit(1)
        if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)
        resolvedCategoryId = ownedCat.id
    }

    const newDir = {
        id: `dir_${crypto.randomUUID().slice(0, 8)}`,
        userId,
        path: path.trim(),
        label: label?.trim() || null,
        defaultCategoryId: resolvedCategoryId,
        enabled: true,
    }

    await db.insert(mediaDirectories).values(newDir)
    return c.json(newDir, 201)
})

// DELETE /api/directories/:id - Remove a directory
app.delete('/api/directories/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [directory] = await db.select({ id: mediaDirectories.id }).from(mediaDirectories)
        .where(and(eq(mediaDirectories.id, id), eq(mediaDirectories.userId, userId))).limit(1)
    if (!directory) return c.json({ error: 'Directory not found' }, 404)
    db.transaction((tx) => {
        tx.delete(mediaFiles).where(eq(mediaFiles.directoryId, id)).run()
        tx.delete(mediaDirectories).where(and(eq(mediaDirectories.id, id), eq(mediaDirectories.userId, userId))).run()
    })

    return c.json({ success: true })
})

// POST /api/scan - Scan all user directories
app.post('/api/scan', async (c) => {
    const userId = c.get('userId')
    const run = await scanScheduler.run(() => scanAllUserDirectories(userId))
    if (!run.started) return c.json({ error: 'A scan is already running' }, 409)
    return c.json({ success: true, ...run.result })
})

// POST /api/scan/:id - Scan a specific directory
app.post('/api/scan/:id', async (c) => {
    const dirId = c.req.param('id')
    const [directory] = await db.select({ id: mediaDirectories.id }).from(mediaDirectories)
        .where(and(eq(mediaDirectories.id, dirId), eq(mediaDirectories.userId, c.get('userId')))).limit(1)
    if (!directory) return c.json({ error: 'Directory not found' }, 404)
    const run = await scanScheduler.run(() => scanDirectory(dirId))
    if (!run.started) return c.json({ error: 'A scan is already running' }, 409)
    return c.json({ success: true, ...run.result })
})

app.get('/api/settings/storage', (c) => c.json({
    hostPath: process.env.MEDIA_HOST_PATH || null,
    containerPath: process.env.MEDIA_CONTAINER_PATH || null,
    schedule: scanScheduler.getSchedule(),
}))

app.put('/api/settings/scan-schedule', async (c) => {
    const body = await c.req.json<{ intervalSeconds?: unknown }>()
    const interval = body.intervalSeconds
    if (interval !== null && (typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval < 60 || interval > 31536000)) {
        return c.json({ error: 'Interval must be null or between 60 and 31536000 seconds' }, 400)
    }
    return c.json(scanScheduler.configure(interval))
})

/** Normalizes a tag name into a case/whitespace-insensitive lookup key. */
function slugifyTag(name: string): string {
    return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** The five mutually-exclusive star-rating tags, keyed by rating (1-5). */
const RATING_TAG_NAMES = ['1-star', '2-star', '3-star', '4-star', '5-star']

/** Idempotent find-or-create by name, shared by the tag picker and the star-rating endpoint. */
async function findOrCreateTag(userId: string, name: string) {
    const slug = slugifyTag(name)
    const [existing] = await db
        .select()
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.slug, slug)))
        .limit(1)
    if (existing) return existing

    const [created] = await db
        .insert(tags)
        .values({ id: `tag_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`, userId, name, slug })
        .returning()
    return created!
}

/**
 * Batch-fetches tags for a page of file ids and groups them by file id. Always called
 * *after* the primary query has paginated, never joined before LIMIT, so a to-many
 * relation never inflates the row count of a filtered/sorted/limited result set.
 */
async function attachTags(fileIds: string[]): Promise<Map<string, { id: string; name: string; color: string | null }[]>> {
    const byFile = new Map<string, { id: string; name: string; color: string | null }[]>()
    if (fileIds.length === 0) return byFile

    const rows = await db
        .select({
            fileId: fileTags.fileId,
            id: tags.id,
            name: tags.name,
            color: tags.color,
        })
        .from(fileTags)
        .innerJoin(tags, eq(fileTags.tagId, tags.id))
        .where(inArray(fileTags.fileId, fileIds))

    for (const row of rows) {
        const list = byFile.get(row.fileId) ?? []
        list.push({ id: row.id, name: row.name, color: row.color })
        byFile.set(row.fileId, list)
    }
    return byFile
}

interface FileFilterInput {
    categoryId?: string | null
    categorySlug?: string | null
    directoryId?: string | null
    mediaCategory?: string | null
    search?: string | null
    defaultFilter?: string | null
    tagIds?: string[]
    excludeTagIds?: string[]
    tagMode?: 'all' | 'any'
}

async function buildFileFilterConditions(
    userId: string,
    filter: FileFilterInput,
): Promise<{ conditions: SQL[]; error?: { message: string; status: 400 | 404 } }> {
    const conditions: SQL[] = [eq(mediaFiles.userId, userId)]

    let resolvedCategoryId = filter.categoryId?.trim() || ''
    const requestedSlug = filter.categorySlug?.trim() || ''
    if (!resolvedCategoryId && requestedSlug) {
        if (requestedSlug === 'uncategorized') {
            resolvedCategoryId = 'uncategorized'
        } else {
            const [cat] = await db
                .select({ id: categories.id })
                .from(categories)
                .where(and(eq(categories.userId, userId), eq(categories.slug, requestedSlug)))
                .limit(1)
            if (!cat) {
                return { conditions, error: { message: `Unknown category: ${requestedSlug}`, status: 404 } }
            }
            resolvedCategoryId = cat.id
        }
    }

    if (resolvedCategoryId === 'uncategorized') {
        conditions.push(isNull(mediaFiles.categoryId))
    } else if (resolvedCategoryId) {
        conditions.push(eq(mediaFiles.categoryId, resolvedCategoryId))
    }

    const directoryId = filter.directoryId?.trim()
    if (directoryId) {
        conditions.push(eq(mediaFiles.directoryId, directoryId))
    }

    const requestedMediaCategories = (filter.mediaCategory ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0 && value !== 'all')

    if (requestedMediaCategories.length === 1) {
        conditions.push(eq(mediaFiles.mediaCategory, requestedMediaCategories[0]!))
    } else if (requestedMediaCategories.length > 1) {
        conditions.push(inArray(mediaFiles.mediaCategory, requestedMediaCategories))
    }

    const searchCondition = buildCombinedSearchCondition(userId, filter.defaultFilter, filter.search)
    if (searchCondition) conditions.push(searchCondition)

    const requestedTagIds = (filter.tagIds ?? []).map((v) => v.trim()).filter(Boolean)
    const tagMode = filter.tagMode === 'any' ? 'any' : 'all'
    if (requestedTagIds.length > 0) {
        if (tagMode === 'any') {
            conditions.push(
                sql`EXISTS (SELECT 1 FROM ${fileTags} WHERE ${fileTags.fileId} = ${mediaFiles.id} AND ${fileTags.tagId} IN ${requestedTagIds})`,
            )
        } else {
            for (const tagId of requestedTagIds) {
                conditions.push(
                    sql`EXISTS (SELECT 1 FROM ${fileTags} WHERE ${fileTags.fileId} = ${mediaFiles.id} AND ${fileTags.tagId} = ${tagId})`,
                )
            }
        }
    }

    const excludedTagIds = (filter.excludeTagIds ?? []).map((v) => v.trim()).filter(Boolean)
    if (excludedTagIds.length > 0) {
        conditions.push(
            sql`NOT EXISTS (SELECT 1 FROM ${fileTags} WHERE ${fileTags.fileId} = ${mediaFiles.id} AND ${fileTags.tagId} IN ${excludedTagIds})`,
        )
    }

    return { conditions }
}

// --- Dynamic Categories & File-Type Rules ---

// GET /api/categories - List user's dynamic categories with file counts and rules
app.get('/api/categories', async (c) => {
    const userId = c.get('userId')

    const [catRows, countRows, ruleRows] = await Promise.all([
        db
            .select()
            .from(categories)
            .where(eq(categories.userId, userId))
            .orderBy(asc(categories.sortOrder), asc(categories.name)),
        db
            .select({
                categoryId: mediaFiles.categoryId,
                count: sql<number>`count(*)`,
            })
            .from(mediaFiles)
            .where(eq(mediaFiles.userId, userId))
            .groupBy(mediaFiles.categoryId),
        db
            .select()
            .from(categoryRules)
            .where(eq(categoryRules.userId, userId))
            .orderBy(asc(categoryRules.priority), asc(categoryRules.id)),
    ])

    const countByCat = new Map<string, number>()
    for (const row of countRows) {
        if (row.categoryId) countByCat.set(row.categoryId, Number(row.count))
    }

    const rulesByCat = new Map<string, typeof ruleRows>()
    for (const rule of ruleRows) {
        const list = rulesByCat.get(rule.categoryId) ?? []
        list.push(rule)
        rulesByCat.set(rule.categoryId, list)
    }

    return c.json(
        catRows.map((cat) => ({
            ...cat,
            fileCount: countByCat.get(cat.id) ?? 0,
            rules: rulesByCat.get(cat.id) ?? [],
        })),
    )
})

// POST /api/categories - Create a new category
app.post('/api/categories', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ name?: unknown; icon?: unknown; color?: unknown; sortOrder?: unknown; parentId?: unknown }>()
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return c.json({ error: 'Category name is required' }, 400)

    const slug = normalizeCategorySlug(name)
    if (!slug || slug === 'uncategorized') {
        return c.json({ error: 'Category name produces an invalid or reserved slug' }, 400)
    }

    const [existing] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.userId, userId), eq(categories.slug, slug)))
        .limit(1)
    if (existing) {
        return c.json({ error: 'A category with that name already exists' }, 409)
    }

    let parentId: string | null = null
    if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
        if (typeof body.parentId !== 'string') {
            return c.json({ error: 'parentId must be a string or null' }, 400)
        }
        const [parent] = await db
            .select({ id: categories.id, parentId: categories.parentId })
            .from(categories)
            .where(and(eq(categories.id, body.parentId), eq(categories.userId, userId)))
            .limit(1)
        if (!parent) {
            return c.json({ error: 'Parent category not found' }, 404)
        }
        if (parent.parentId !== null) {
            return c.json({ error: 'Subcategories cannot be nested more than one level deep' }, 400)
        }
        parentId = parent.id
    }

    const [maxSort] = await db
        .select({ maxOrder: sql<number>`coalesce(max(${categories.sortOrder}), -1)` })
        .from(categories)
        .where(eq(categories.userId, userId))

    const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : 'folder'
    const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : null
    const sortOrder = typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
        ? Math.trunc(body.sortOrder)
        : Number(maxSort?.maxOrder ?? -1) + 1

    const record = {
        id: `cat_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        userId,
        parentId,
        name,
        slug,
        icon,
        color,
        defaultFilter: null,
        sortOrder,
    }

    await db.insert(categories).values(record)
    return c.json({ ...record, fileCount: 0, rules: [] }, 201)
})

// PUT /api/categories/reorder - Batch update category order and parent hierarchy
app.put('/api/categories/reorder', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ items?: unknown }>()

    if (!Array.isArray(body.items) || body.items.length === 0) {
        return c.json({ error: 'items must be a non-empty array' }, 400)
    }

    const normalized: Array<{ id: string; parentId: string | null; sortOrder: number }> = []
    const seenIds = new Set<string>()

    for (const raw of body.items) {
        if (!raw || typeof raw !== 'object') {
            return c.json({ error: 'Each reorder item must be an object' }, 400)
        }
        const item = raw as { id?: unknown; parentId?: unknown; sortOrder?: unknown }
        if (typeof item.id !== 'string' || !item.id.trim()) {
            return c.json({ error: 'Each reorder item must include a valid id' }, 400)
        }
        const id = item.id.trim()
        if (seenIds.has(id)) {
            return c.json({ error: `Duplicate category id in reorder payload: ${id}` }, 400)
        }
        seenIds.add(id)

        if (item.parentId !== null && item.parentId !== undefined && typeof item.parentId !== 'string') {
            return c.json({ error: 'parentId must be a string or null' }, 400)
        }
        const parentId = typeof item.parentId === 'string' && item.parentId.trim() ? item.parentId.trim() : null
        if (parentId === id) {
            return c.json({ error: 'A category cannot be its own parent' }, 400)
        }

        if (typeof item.sortOrder !== 'number' || !Number.isFinite(item.sortOrder)) {
            return c.json({ error: 'Each reorder item must include a finite numeric sortOrder' }, 400)
        }

        normalized.push({ id, parentId, sortOrder: Math.trunc(item.sortOrder) })
    }

    const existingRows = await db
        .select({ id: categories.id, parentId: categories.parentId })
        .from(categories)
        .where(eq(categories.userId, userId))

    const existingById = new Map(existingRows.map((row) => [row.id, row.parentId]))
    const nextParentById = new Map(existingById)

    for (const item of normalized) {
        if (!existingById.has(item.id)) {
            return c.json({ error: `Category not found: ${item.id}` }, 404)
        }
        if (item.parentId !== null && !existingById.has(item.parentId)) {
            return c.json({ error: `Parent category not found: ${item.parentId}` }, 404)
        }
        nextParentById.set(item.id, item.parentId)
    }

    // Enforce single-level nesting (no cycles and no depth > 1)
    for (const [id, parentId] of nextParentById) {
        if (parentId === null) continue
        if (parentId === id) {
            return c.json({ error: 'A category cannot be its own parent' }, 400)
        }
        const grandParentId = nextParentById.get(parentId) ?? null
        if (grandParentId !== null) {
            return c.json({ error: 'Subcategories cannot be nested more than one level deep' }, 400)
        }
    }

    db.transaction((tx) => {
        for (const item of normalized) {
            tx.update(categories)
                .set({ parentId: item.parentId, sortOrder: item.sortOrder })
                .where(and(eq(categories.id, item.id), eq(categories.userId, userId)))
                .run()
        }
    })

    return c.json({ success: true })
})

// PATCH /api/categories/:id - Edit category settings
app.patch('/api/categories/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ name?: unknown; icon?: unknown; color?: unknown; sortOrder?: unknown; defaultFilter?: unknown; parentId?: unknown }>()

    const [existing] = await db
        .select()
        .from(categories)
        .where(and(eq(categories.id, id), eq(categories.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Category not found' }, 404)

    const patch: Partial<typeof categories.$inferInsert> = {}

    if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (!name) return c.json({ error: 'Category name cannot be empty' }, 400)
        const slug = normalizeCategorySlug(name)
        if (!slug || slug === 'uncategorized') {
            return c.json({ error: 'Category name produces an invalid or reserved slug' }, 400)
        }
        const [conflict] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.userId, userId), eq(categories.slug, slug)))
            .limit(1)
        if (conflict && conflict.id !== id) {
            return c.json({ error: 'A category with that name already exists' }, 409)
        }
        patch.name = name
        patch.slug = slug
    }

    if (body.icon !== undefined) {
        patch.icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : 'folder'
    }
    if (body.color !== undefined) {
        patch.color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : null
    }
    if (body.defaultFilter !== undefined) {
        if (body.defaultFilter !== null && typeof body.defaultFilter !== 'string') {
            return c.json({ error: 'defaultFilter must be a string or null' }, 400)
        }
        const defaultFilter = body.defaultFilter?.trim() || null
        if (defaultFilter && !parseSearchQuery(defaultFilter)) {
            return c.json({ error: 'Default filter must contain a search term' }, 400)
        }
        patch.defaultFilter = defaultFilter
    }
    if (body.sortOrder !== undefined) {
        if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
            return c.json({ error: 'sortOrder must be a number' }, 400)
        }
        patch.sortOrder = Math.trunc(body.sortOrder)
    }
    if (body.parentId !== undefined) {
        if (body.parentId !== null && typeof body.parentId !== 'string') {
            return c.json({ error: 'parentId must be a string or null' }, 400)
        }
        const parentId = typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId.trim() : null
        if (parentId === id) {
            return c.json({ error: 'A category cannot be its own parent' }, 400)
        }
        if (parentId !== null) {
            const [parent] = await db
                .select({ id: categories.id, parentId: categories.parentId })
                .from(categories)
                .where(and(eq(categories.id, parentId), eq(categories.userId, userId)))
                .limit(1)
            if (!parent) {
                return c.json({ error: 'Parent category not found' }, 404)
            }
            if (parent.parentId !== null) {
                return c.json({ error: 'Subcategories cannot be nested more than one level deep' }, 400)
            }
            const [hasChild] = await db
                .select({ id: categories.id })
                .from(categories)
                .where(and(eq(categories.userId, userId), eq(categories.parentId, id)))
                .limit(1)
            if (hasChild) {
                return c.json({ error: 'Cannot make a category with subcategories into a subcategory' }, 400)
            }
        }
        patch.parentId = parentId
    }

    const [updated] = await db
        .update(categories)
        .set(patch)
        .where(and(eq(categories.id, id), eq(categories.userId, userId)))
        .returning()

    return c.json(updated)
})

// DELETE /api/categories/:id - Delete a category (clears file assignments, folder defaults, rules, and promotes children)
app.delete('/api/categories/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [existing] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.id, id), eq(categories.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Category not found' }, 404)

    db.transaction((tx) => {
        tx.update(categories)
            .set({ parentId: null })
            .where(and(eq(categories.userId, userId), eq(categories.parentId, id)))
            .run()
        tx.update(mediaFiles)
            .set({ categoryId: null, categorySource: null })
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.categoryId, id)))
            .run()
        tx.update(mediaDirectories)
            .set({ defaultCategoryId: null })
            .where(and(eq(mediaDirectories.userId, userId), eq(mediaDirectories.defaultCategoryId, id)))
            .run()
        tx.delete(categoryRules)
            .where(and(eq(categoryRules.userId, userId), eq(categoryRules.categoryId, id)))
            .run()
        tx.delete(categories)
            .where(and(eq(categories.id, id), eq(categories.userId, userId)))
            .run()
    })

    return c.json({ success: true })
})

// POST /api/categories/:id/merge - Merge source category into targetCategoryId
app.post('/api/categories/:id/merge', async (c) => {
    const userId = c.get('userId')
    const sourceId = c.req.param('id')
    const body = await c.req.json<{ targetCategoryId?: unknown }>()
    const targetId = typeof body.targetCategoryId === 'string' ? body.targetCategoryId.trim() : ''

    if (!targetId || targetId === sourceId) {
        return c.json({ error: 'A different targetCategoryId is required' }, 400)
    }

    const owned = await db
        .select({ id: categories.id, parentId: categories.parentId })
        .from(categories)
        .where(and(eq(categories.userId, userId), inArray(categories.id, [sourceId, targetId])))
    if (owned.length !== 2) {
        return c.json({ error: 'Source or target category not found' }, 404)
    }

    const targetRow = owned.find((row) => row.id === targetId)!
    const promotedTarget = targetRow.parentId === sourceId
    const reassignedChildParentId = promotedTarget ? targetId : (targetRow.parentId ?? targetId)

    db.transaction((tx) => {
        if (promotedTarget) {
            tx.update(categories)
                .set({ parentId: null })
                .where(and(eq(categories.userId, userId), eq(categories.id, targetId)))
                .run()
        }
        tx.update(categories)
            .set({ parentId: reassignedChildParentId })
            .where(and(eq(categories.userId, userId), eq(categories.parentId, sourceId)))
            .run()
        tx.update(mediaFiles)
            .set({ categoryId: targetId })
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.categoryId, sourceId)))
            .run()
        tx.update(mediaDirectories)
            .set({ defaultCategoryId: targetId })
            .where(and(eq(mediaDirectories.userId, userId), eq(mediaDirectories.defaultCategoryId, sourceId)))
            .run()
        tx.update(categoryRules)
            .set({ categoryId: targetId })
            .where(and(eq(categoryRules.userId, userId), eq(categoryRules.categoryId, sourceId)))
            .run()
        tx.delete(categories)
            .where(and(eq(categories.id, sourceId), eq(categories.userId, userId)))
            .run()
    })

    return c.json({ success: true, targetCategoryId: targetId })
})

// POST /api/category-rules - Create a file-type rule
app.post('/api/category-rules', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{
        categoryId?: unknown
        matchType?: unknown
        pattern?: unknown
        priority?: unknown
    }>()

    const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : ''
    const matchType: CategoryRuleMatchType | null =
        body.matchType === 'extension' || body.matchType === 'mime_prefix' || body.matchType === 'path_contains'
            ? body.matchType
            : null
    const rawPattern = typeof body.pattern === 'string' ? body.pattern : ''

    if (!categoryId || !matchType) {
        return c.json({ error: 'categoryId and matchType (extension | mime_prefix | path_contains) are required' }, 400)
    }

    const pattern = normalizeRulePattern(matchType, rawPattern)
    if (!pattern) return c.json({ error: 'A valid pattern is required' }, 400)

    const [ownedCat] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
        .limit(1)
    if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)

    const [conflict] = await db
        .select({ id: categoryRules.id })
        .from(categoryRules)
        .where(and(
            eq(categoryRules.userId, userId),
            eq(categoryRules.matchType, matchType),
            eq(categoryRules.pattern, pattern),
        ))
        .limit(1)
    if (conflict) {
        const displayPattern = matchType === 'extension'
            ? `.${pattern}`
            : matchType === 'path_contains'
                ? `/${pattern}/`
                : pattern
        return c.json({ error: `A rule for ${displayPattern} already exists` }, 409)
    }

    const defaultPriority = matchType === 'path_contains' ? 5 : matchType === 'extension' ? 10 : 30
    const priority = typeof body.priority === 'number' && Number.isFinite(body.priority)
        ? Math.trunc(body.priority)
        : defaultPriority

    const rule = {
        id: `rule_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        userId,
        categoryId,
        matchType,
        pattern,
        priority,
    }
    await db.insert(categoryRules).values(rule)
    return c.json(rule, 201)
})

// PATCH /api/category-rules/:id - Update a file-type rule
app.patch('/api/category-rules/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{
        categoryId?: unknown
        matchType?: unknown
        pattern?: unknown
        priority?: unknown
    }>()

    const [existing] = await db
        .select()
        .from(categoryRules)
        .where(and(eq(categoryRules.id, id), eq(categoryRules.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Rule not found' }, 404)

    const nextMatchType: CategoryRuleMatchType =
        body.matchType === 'extension' || body.matchType === 'mime_prefix' || body.matchType === 'path_contains'
            ? body.matchType
            : existing.matchType
    const nextPattern = body.pattern !== undefined
        ? normalizeRulePattern(nextMatchType, typeof body.pattern === 'string' ? body.pattern : '')
        : existing.pattern
    if (!nextPattern) return c.json({ error: 'A valid pattern is required' }, 400)

    let nextCategoryId = existing.categoryId
    if (body.categoryId !== undefined) {
        if (typeof body.categoryId !== 'string' || !body.categoryId.trim()) {
            return c.json({ error: 'Invalid categoryId' }, 400)
        }
        const [ownedCat] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, body.categoryId.trim()), eq(categories.userId, userId)))
            .limit(1)
        if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)
        nextCategoryId = ownedCat.id
    }

    const [conflict] = await db
        .select({ id: categoryRules.id })
        .from(categoryRules)
        .where(and(
            eq(categoryRules.userId, userId),
            eq(categoryRules.matchType, nextMatchType),
            eq(categoryRules.pattern, nextPattern),
        ))
        .limit(1)
    if (conflict && conflict.id !== id) {
        return c.json({ error: 'A rule with that type and pattern already exists' }, 409)
    }

    const nextPriority = typeof body.priority === 'number' && Number.isFinite(body.priority)
        ? Math.trunc(body.priority)
        : existing.priority

    const [updated] = await db
        .update(categoryRules)
        .set({
            categoryId: nextCategoryId,
            matchType: nextMatchType,
            pattern: nextPattern,
            priority: nextPriority,
        })
        .where(and(eq(categoryRules.id, id), eq(categoryRules.userId, userId)))
        .returning()

    return c.json(updated)
})

// DELETE /api/category-rules/:id - Delete a file-type rule
app.delete('/api/category-rules/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [deleted] = await db
        .delete(categoryRules)
        .where(and(eq(categoryRules.id, id), eq(categoryRules.userId, userId)))
        .returning({ id: categoryRules.id })
    if (!deleted) return c.json({ error: 'Rule not found' }, 404)
    return c.json({ success: true })
})

// POST /api/category-rules/apply - Apply folder defaults + rules to uncategorized or non-manual files
app.post('/api/category-rules/apply', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ scope?: unknown; directoryId?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const scope = body.scope === 'non_manual' ? 'non_manual' : 'uncategorized'
    const directoryId = typeof body.directoryId === 'string' && body.directoryId.trim() ? body.directoryId.trim() : undefined

    const result = await applyAutoCategoriesForUser(userId, { scope, directoryId })
    return c.json({ success: true, ...result })
})

// GET /api/files - Fetch indexed media files
app.get('/api/files', async (c) => {
    const userId = c.get('userId')
    const limitParam = c.req.query('limit')
    const limit = limitParam ? parseInt(limitParam) : 1000

    const { conditions, error } = await buildFileFilterConditions(userId, {
        categoryId: c.req.query('categoryId'),
        categorySlug: c.req.query('categorySlug'),
        directoryId: c.req.query('directoryId'),
        mediaCategory: c.req.query('category') ?? c.req.query('mediaCategory'),
        search: c.req.query('search'),
        defaultFilter: c.req.query('defaultFilter'),
        tagIds: (c.req.query('tags') ?? '').split(','),
        excludeTagIds: (c.req.query('excludeTags') ?? '').split(','),
        tagMode: c.req.query('tagMode') === 'any' ? 'any' : 'all',
    })

    if (error) {
        return c.json({ error: error.message }, error.status)
    }

    const sortColumn = FILE_SORT_COLUMNS[c.req.query('sort') ?? ''] ?? mediaFiles.mtimeMs
    const sortDirection = c.req.query('dir') === 'asc' ? 'asc' : 'desc'

    const [totalRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(mediaFiles)
        .where(and(...conditions))

    const [files, userCategories] = await Promise.all([
        db
            .select()
            .from(mediaFiles)
            .where(and(...conditions))
            .orderBy(sortDirection === 'asc' ? asc(sortColumn) : desc(sortColumn))
            .limit(limit),
        db
            .select({ id: categories.id, name: categories.name, slug: categories.slug, icon: categories.icon })
            .from(categories)
            .where(eq(categories.userId, userId)),
    ])

    const categoryById = new Map(userCategories.map((cat) => [cat.id, cat]))
    const tagsByFile = await attachTags(files.map((f) => f.id))
    const filesWithMeta = files.map((f) => ({
        ...f,
        category: f.categoryId ? (categoryById.get(f.categoryId) ?? null) : null,
        tags: tagsByFile.get(f.id) ?? [],
        isWritable: isWritableLibraryFile(f.path),
    }))

    c.header('X-Total-Count', String(totalRow?.count ?? filesWithMeta.length))
    return c.json(filesWithMeta)
})

// GET /api/files/:id - Fetch metadata for a single indexed file
app.get('/api/files/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    let category = null
    if (file.categoryId) {
        const [cat] = await db
            .select({ id: categories.id, name: categories.name, slug: categories.slug, icon: categories.icon })
            .from(categories)
            .where(and(eq(categories.id, file.categoryId), eq(categories.userId, userId)))
            .limit(1)
        category = cat ?? null
    }

    return c.json({ ...file, category, isWritable: isWritableLibraryFile(file.path) })
})

// PUT /api/files/:id/content - Save edited Markdown/text content for writable Inbox Library documents
app.put('/api/files/:id/content', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) return c.json({ error: 'File not found' }, 404)
    if (!isWritableLibraryFile(file.path)) {
        return c.json({ error: 'This file is read-only and cannot be edited.' }, 403)
    }

    const body = await c.req.json().catch(() => null) as { content?: unknown } | null
    if (!body || typeof body.content !== 'string') {
        return c.json({ error: 'Request body must include string "content".' }, 400)
    }

    try {
        const { sizeBytes, mtimeMs } = writeWritableLibraryFile(file.path, body.content)
        const now = new Date().toISOString()
        await db
            .update(mediaFiles)
            .set({ sizeBytes, mtimeMs, indexedAt: now })
            .where(eq(mediaFiles.id, file.id))
        return c.json({ ok: true, id: file.id, sizeBytes, mtimeMs, updatedAt: now })
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save file'
        return c.json({ error: message }, 500)
    }
})

// PATCH /api/files/:id/rename - Rename a writable Inbox Library Markdown/text file in place
app.patch('/api/files/:id/rename', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) return c.json({ error: 'File not found' }, 404)
    if (!isWritableLibraryFile(file.path)) {
        return c.json({ error: 'This file is read-only and cannot be renamed.' }, 403)
    }

    const body = await c.req.json().catch(() => null) as { filename?: unknown; updateFrontmatter?: unknown } | null
    const rawName = typeof body?.filename === 'string' ? body.filename.trim() : ''
    if (!rawName) return c.json({ error: 'Provide a non-empty "filename".' }, 400)

    const [dir] = await db
        .select({ path: mediaDirectories.path })
        .from(mediaDirectories)
        .where(eq(mediaDirectories.id, file.directoryId))
        .limit(1)

    try {
        const renamed = renameWritableLibraryFile(file.path, rawName, {
            updateFrontmatter: body?.updateFrontmatter !== false,
        })
        const nextRelPath = dir?.path
            ? relative(dir.path, renamed.newPath).replace(/\\/g, '/')
            : file.relativePath.replace(/[^/]+$/, renamed.newFilename)
        const now = new Date().toISOString()

        await db
            .update(mediaFiles)
            .set({
                path: renamed.newPath,
                relativePath: nextRelPath,
                filename: renamed.newFilename,
                sizeBytes: renamed.sizeBytes,
                mtimeMs: renamed.mtimeMs,
                indexedAt: now,
            })
            .where(eq(mediaFiles.id, file.id))

        return c.json({
            ok: true,
            id: file.id,
            filename: renamed.newFilename,
            relativePath: nextRelPath,
            sizeBytes: renamed.sizeBytes,
            mtimeMs: renamed.mtimeMs,
            updatedContent: renamed.updatedContent,
        })
    } catch (err) {
        const status = (err as { statusCode?: number }).statusCode === 409 ? 409 : 400
        const message = err instanceof Error ? err.message : 'Failed to rename file'
        return c.json({ error: message }, status)
    }
})

// POST /api/files/:id/attachments - Upload an image/file attachment into ./attachments/ next to a writable Markdown doc
app.post('/api/files/:id/attachments', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) return c.json({ error: 'File not found' }, 404)
    if (!isWritableLibraryFile(file.path)) {
        return c.json({ error: 'This document is read-only and cannot accept attachments.' }, 403)
    }

    try {
        const form = await c.req.formData()
        const entry = form.get('file') || form.get('image')
        if (!entry || typeof entry !== 'object' || typeof (entry as File).arrayBuffer !== 'function') {
            return c.json({ error: 'Upload a file in field "file".' }, 400)
        }
        const f = entry as File
        const bytes = Buffer.from(await f.arrayBuffer())
        if (bytes.byteLength === 0) return c.json({ error: 'Uploaded file is empty.' }, 400)

        const saved = await saveMarkdownAttachment(file.path, {
            bytes,
            filename: f.name || 'image.jpg',
            mimeType: f.type || null,
        })
        return c.json({
            ok: true,
            ...saved,
            assetUrl: `/api/files/${encodeURIComponent(file.id)}/asset?ref=${encodeURIComponent(saved.relativeRef)}`,
        }, 201)
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to upload attachment'
        return c.json({ error: message }, 500)
    }
})

const heicConverter = createHeicConverter()

async function resolveMarkdownAttachmentForFile(userId: string, fileId: string, ref: string) {
    const [row] = await db
        .select({
            filePath: mediaFiles.path,
            directoryId: mediaFiles.directoryId,
            dirPath: mediaDirectories.path,
        })
        .from(mediaFiles)
        .innerJoin(mediaDirectories, eq(mediaDirectories.id, mediaFiles.directoryId))
        .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!row) return null

    let resolvedPath = resolveMarkdownAssetPath(row.filePath, row.dirPath, ref)
    let indexedFileId: string | null = null

    if (resolvedPath) {
        const [matched] = await db
            .select({ id: mediaFiles.id })
            .from(mediaFiles)
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.path, resolvedPath)))
            .limit(1)
        indexedFileId = matched?.id ?? null
    } else {
        const targetFilename = ref.replace(/\\/g, '/').split('/').pop()?.trim()
        if (targetFilename) {
            const [indexed] = await db
                .select({ id: mediaFiles.id, path: mediaFiles.path })
                .from(mediaFiles)
                .where(and(
                    eq(mediaFiles.userId, userId),
                    eq(mediaFiles.directoryId, row.directoryId),
                    sql`lower(${mediaFiles.filename}) = ${targetFilename.toLowerCase()}`,
                ))
                .limit(1)
            if (indexed?.path) {
                const bunFile = Bun.file(indexed.path)
                if (await bunFile.exists()) {
                    resolvedPath = indexed.path
                    indexedFileId = indexed.id
                }
            }
        }
    }

    return { resolvedPath, indexedFileId }
}

// GET /api/files/:id/asset?ref=... - Resolve & serve local images/documents embedded in Markdown/Obsidian notes
app.get('/api/files/:id/asset', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const ref = c.req.query('ref') || ''
    const forceDownload = c.req.query('download') === '1' || c.req.query('download') === 'true'

    if (!ref.trim()) {
        return c.json({ error: 'Missing asset reference' }, 400)
    }

    const resolved = await resolveMarkdownAttachmentForFile(userId, id, ref)
    if (!resolved) {
        return c.json({ error: 'File not found' }, 404)
    }
    if (!resolved.resolvedPath) {
        return c.json({ error: 'Attachment not found' }, 404)
    }

    const assetFile = Bun.file(resolved.resolvedPath)
    if (!(await assetFile.exists())) {
        return c.json({ error: 'Attachment not found' }, 404)
    }

    if (!forceDownload && isHeicPath(resolved.resolvedPath)) {
        const jpegPath = await heicConverter.convertToJpeg(resolved.resolvedPath)
        if (jpegPath) {
            return new Response(Bun.file(jpegPath), {
                headers: {
                    'Content-Type': 'image/jpeg',
                    'Cache-Control': 'private, max-age=3600',
                },
            })
        }
    }

    const filename = basename(resolved.resolvedPath).replace(/["\r\n]/g, '')
    const headers: Record<string, string> = {
        'Content-Type': getAssetMimeType(resolved.resolvedPath),
        'Cache-Control': 'private, max-age=3600',
    }
    if (forceDownload || isDownloadOnlyAsset(resolved.resolvedPath)) {
        headers['Content-Disposition'] = `attachment; filename="${filename}"`
    }

    return new Response(assetFile, { headers })
})

// GET /api/files/:id/open-attachment?ref=... - Open a linked PDF/document in WolfDrive's viewer
app.get('/api/files/:id/open-attachment', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const ref = c.req.query('ref') || ''

    if (!ref.trim()) {
        return c.json({ error: 'Missing asset reference' }, 400)
    }

    const resolved = await resolveMarkdownAttachmentForFile(userId, id, ref)
    if (!resolved || !resolved.resolvedPath) {
        return c.json({ error: 'Attachment not found' }, 404)
    }

    if (isDownloadOnlyAsset(resolved.resolvedPath)) {
        return c.redirect(`/api/files/${encodeURIComponent(id)}/asset?ref=${encodeURIComponent(ref)}&download=1`)
    }

    if (resolved.indexedFileId) {
        return c.redirect(`/preview/${encodeURIComponent(resolved.indexedFileId)}`)
    }

    return c.redirect(`/preview/attachment?sourceId=${encodeURIComponent(id)}&ref=${encodeURIComponent(ref)}`)
})

// PUT /api/files/:id/category - Set, clear, or reset to auto a single file's category
app.put('/api/files/:id/category', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ categoryId?: unknown; mode?: unknown }>()

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)
    if (!file) return c.json({ error: 'File not found' }, 404)

    if (body.mode === 'auto') {
        const [[dir], rules] = await Promise.all([
            db
                .select({ defaultCategoryId: mediaDirectories.defaultCategoryId })
                .from(mediaDirectories)
                .where(eq(mediaDirectories.id, file.directoryId))
                .limit(1),
            getOrderedCategoryRules(userId),
        ])
        const resolved = resolveAutoCategory({
            defaultCategoryId: dir?.defaultCategoryId ?? null,
            rules,
            extension: file.extension,
            mimeType: file.mimeType,
            filePath: file.path,
        })
        const [updated] = await db
            .update(mediaFiles)
            .set({ categoryId: resolved.categoryId, categorySource: resolved.categorySource })
            .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
            .returning()
        return c.json(updated)
    }

    let nextCategoryId: string | null = null
    if (body.categoryId !== null && body.categoryId !== undefined && body.categoryId !== '') {
        if (typeof body.categoryId !== 'string') {
            return c.json({ error: 'categoryId must be a string or null' }, 400)
        }
        const [ownedCat] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, body.categoryId), eq(categories.userId, userId)))
            .limit(1)
        if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)
        nextCategoryId = ownedCat.id
    }

    const [updated] = await db
        .update(mediaFiles)
        .set({
            categoryId: nextCategoryId,
            categorySource: nextCategoryId ? 'manual' : null,
        })
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .returning()

    return c.json(updated)
})

// POST /api/files/category/batch - Assign, clear, or auto-reset category for selected fileIds or a full filter query
app.post('/api/files/category/batch', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{
        fileIds?: unknown
        filter?: FileFilterInput
        categoryId?: unknown
        mode?: unknown
    }>()

    const hasFileIds = Array.isArray(body.fileIds) && body.fileIds.length > 0
    const hasFilter = body.filter && typeof body.filter === 'object'
    if (!hasFileIds && !hasFilter) {
        return c.json({ error: 'Either fileIds or filter is required' }, 400)
    }

    let whereClause: SQL
    if (hasFileIds) {
        const ids = (body.fileIds as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
        if (ids.length === 0) return c.json({ error: 'fileIds must contain valid ids' }, 400)
        whereClause = and(eq(mediaFiles.userId, userId), inArray(mediaFiles.id, ids))!
    } else {
        const { conditions, error } = await buildFileFilterConditions(userId, body.filter!)
        if (error) return c.json({ error: error.message }, error.status)
        whereClause = and(...conditions)!
    }

    if (body.mode === 'auto') {
        const [dirs, rules, rows] = await Promise.all([
            db
                .select({ id: mediaDirectories.id, defaultCategoryId: mediaDirectories.defaultCategoryId })
                .from(mediaDirectories)
                .where(eq(mediaDirectories.userId, userId)),
            getOrderedCategoryRules(userId),
            db
                .select({
                    id: mediaFiles.id,
                    directoryId: mediaFiles.directoryId,
                    path: mediaFiles.path,
                    extension: mediaFiles.extension,
                    mimeType: mediaFiles.mimeType,
                })
                .from(mediaFiles)
                .where(whereClause),
        ])
        const defaultByDir = new Map(dirs.map((d) => [d.id, d.defaultCategoryId ?? null]))
        db.transaction((tx) => {
            for (const row of rows) {
                const resolved = resolveAutoCategory({
                    defaultCategoryId: defaultByDir.get(row.directoryId) ?? null,
                    rules,
                    extension: row.extension,
                    mimeType: row.mimeType,
                    filePath: row.path,
                })
                tx.update(mediaFiles)
                    .set({ categoryId: resolved.categoryId, categorySource: resolved.categorySource })
                    .where(eq(mediaFiles.id, row.id))
                    .run()
            }
        })
        return c.json({ success: true, fileCount: rows.length })
    }

    let nextCategoryId: string | null = null
    if (body.categoryId !== null && body.categoryId !== undefined && body.categoryId !== '') {
        if (typeof body.categoryId !== 'string') {
            return c.json({ error: 'categoryId must be a string or null' }, 400)
        }
        const [ownedCat] = await db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, body.categoryId), eq(categories.userId, userId)))
            .limit(1)
        if (!ownedCat) return c.json({ error: 'Unknown category id' }, 400)
        nextCategoryId = ownedCat.id
    }

    const updated = await db
        .update(mediaFiles)
        .set({
            categoryId: nextCategoryId,
            categorySource: nextCategoryId ? 'manual' : null,
        })
        .where(whereClause)
        .returning({ id: mediaFiles.id })

    return c.json({ success: true, fileCount: updated.length })
})

// GET /api/tags - List all tags for the user with usage counts (drives the tag manager + autocomplete)
app.get('/api/tags', async (c) => {
    const userId = c.get('userId')

    const rows = await db
        .select({
            id: tags.id,
            name: tags.name,
            color: tags.color,
            fileCount: sql<number>`count(${fileTags.fileId})`,
        })
        .from(tags)
        .leftJoin(fileTags, eq(fileTags.tagId, tags.id))
        .where(eq(tags.userId, userId))
        .groupBy(tags.id)
        .orderBy(asc(tags.name))

    return c.json(rows.map((row) => ({ ...row, fileCount: Number(row.fileCount) })))
})

// POST /api/tags - Find-or-create a tag by name (idempotent, used by inline tag creation in the picker)
app.post('/api/tags', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ name?: unknown }>()

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) {
        return c.json({ error: 'name is required' }, 400)
    }

    const tag = await findOrCreateTag(userId, name)
    return c.json(tag)
})

// PATCH /api/tags/:id - Rename a tag
app.patch('/api/tags/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ name?: unknown }>()

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) {
        return c.json({ error: 'name is required' }, 400)
    }
    const slug = slugifyTag(name)

    const [conflict] = await db
        .select()
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.slug, slug)))
        .limit(1)
    if (conflict && conflict.id !== id) {
        return c.json({ error: 'A tag with that name already exists' }, 409)
    }

    const [updated] = await db
        .update(tags)
        .set({ name, slug })
        .where(and(eq(tags.id, id), eq(tags.userId, userId)))
        .returning()

    if (!updated) {
        return c.json({ error: 'Tag not found' }, 404)
    }
    return c.json(updated)
})

// DELETE /api/tags/:id - Delete a tag (cascades file_tags rows)
app.delete('/api/tags/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [tag] = await db.select({ id: tags.id }).from(tags)
        .where(and(eq(tags.id, id), eq(tags.userId, userId))).limit(1)
    if (!tag) {
        return c.json({ error: 'Tag not found' }, 404)
    }
    db.transaction((tx) => {
        tx.delete(tags).where(and(eq(tags.id, id), eq(tags.userId, userId))).run()
    })
    return c.json({ success: true })
})

const PROJECT_STATUSES = ['active', 'paused', 'completed', 'archived'] as const
type ProjectStatus = typeof PROJECT_STATUSES[number]

function isProjectStatus(value: unknown): value is ProjectStatus {
    return typeof value === 'string' && PROJECT_STATUSES.includes(value as ProjectStatus)
}

async function findProject(tagId: string, userId: string) {
    const [project] = await db
        .select({
            tagId: projects.tagId,
            name: tags.name,
            slug: tags.slug,
            description: projects.description,
            status: projects.status,
            dueDate: projects.dueDate,
            customMetadata: projects.customMetadata,
            fileCount: sql<number>`count(distinct ${fileTags.fileId})`,
            createdAt: projects.createdAt,
            updatedAt: projects.updatedAt,
        })
        .from(projects)
        .innerJoin(tags, eq(projects.tagId, tags.id))
        .leftJoin(fileTags, eq(fileTags.tagId, projects.tagId))
        .where(and(eq(projects.tagId, tagId), eq(projects.userId, userId)))
        .groupBy(projects.tagId, tags.id)
        .limit(1)

    return project ? { ...project, fileCount: Number(project.fileCount) } : null
}

// GET /api/projects - List project metadata with file counts
app.get('/api/projects', async (c) => {
    const userId = c.get('userId')
    const search = c.req.query('search')?.trim()
    const status = c.req.query('status')
    const conditions = [eq(projects.userId, userId)]

    if (isProjectStatus(status)) conditions.push(eq(projects.status, status))
    if (search) {
        const pattern = `%${search}%`
        conditions.push(or(like(tags.name, pattern), like(projects.description, pattern))!)
    }

    const rows = await db
        .select({
            tagId: projects.tagId,
            name: tags.name,
            slug: tags.slug,
            description: projects.description,
            status: projects.status,
            dueDate: projects.dueDate,
            customMetadata: projects.customMetadata,
            fileCount: sql<number>`count(distinct ${fileTags.fileId})`,
            createdAt: projects.createdAt,
            updatedAt: projects.updatedAt,
        })
        .from(projects)
        .innerJoin(tags, eq(projects.tagId, tags.id))
        .leftJoin(fileTags, eq(fileTags.tagId, projects.tagId))
        .where(and(...conditions))
        .groupBy(projects.tagId, tags.id)
        .orderBy(asc(tags.name))

    return c.json(rows.map((row) => ({ ...row, fileCount: Number(row.fileCount) })))
})

// POST /api/projects - Create a project and its backing tag atomically
app.post('/api/projects', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ name?: unknown; description?: unknown; status?: unknown; dueDate?: unknown }>()
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const slug = slugifyTag(name)
    const status = body.status ?? 'active'

    if (!name || !slug) return c.json({ error: 'name is required' }, 400)
    if (!isProjectStatus(status)) return c.json({ error: 'Invalid project status' }, 400)

    const [existingTag] = await db.select().from(tags).where(and(eq(tags.userId, userId), eq(tags.slug, slug))).limit(1)
    if (existingTag) {
        const existingProject = await findProject(existingTag.id, userId)
        if (existingProject) return c.json({ error: 'A project with that name already exists' }, 409)
    }

    const tagId = existingTag?.id ?? `tag_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    db.transaction((tx) => {
        if (!existingTag) tx.insert(tags).values({ id: tagId, userId, name, slug }).run()
        tx.insert(projects).values({
            tagId,
            userId,
            description: typeof body.description === 'string' ? body.description.trim() || null : null,
            status,
            dueDate: typeof body.dueDate === 'string' && body.dueDate ? body.dueDate : null,
        }).run()
    })

    return c.json(await findProject(tagId, userId), 201)
})

// GET /api/projects/:id - Fetch one project with its current file count
app.get('/api/projects/:id', async (c) => {
    const project = await findProject(c.req.param('id'), c.get('userId'))
    return project ? c.json(project) : c.json({ error: 'Project not found' }, 404)
})

// GET /api/research/addresses - Search imported properties and return research counts.
app.get('/api/research/addresses', async (c) => {
    const search = c.req.query('search')?.trim().toLowerCase()
    const eventType = c.req.query('eventType')?.trim()
    const addresses = await db.select().from(researchAddresses).orderBy(asc(researchAddresses.address))
    const searchPattern = search ? `%${search}%` : null

    const [matchingOwners, matchingDeeds, matchingEvents, matchingTypeEvents, ownerCounts, eventCounts] = await Promise.all([
        searchPattern
            ? db.selectDistinct({ addressId: researchPropertyOwners.addressId })
                .from(researchPropertyOwners)
                .where(like(researchPropertyOwners.ownerName, searchPattern))
            : Promise.resolve([]),
        searchPattern
            ? db.selectDistinct({ addressId: researchDeeds.addressId })
                .from(researchDeeds)
                .where(or(like(researchDeeds.grantor, searchPattern), like(researchDeeds.grantee, searchPattern)))
            : Promise.resolve([]),
        searchPattern
            ? db.selectDistinct({ addressId: researchEvents.addressId })
                .from(researchEvents)
                .where(or(
                    like(researchEvents.eventType, searchPattern),
                    like(researchEvents.title, searchPattern),
                    like(researchEvents.summary, searchPattern),
                    like(researchEvents.excerpt, searchPattern),
                ))
            : Promise.resolve([]),
        eventType
            ? db.selectDistinct({ addressId: researchEvents.addressId })
                .from(researchEvents)
                .where(eq(researchEvents.eventType, eventType))
            : Promise.resolve([]),
        db.select({
            addressId: researchPropertyOwners.addressId,
            count: sql<number>`count(*)`,
        }).from(researchPropertyOwners).groupBy(researchPropertyOwners.addressId),
        db.select({
            addressId: researchEvents.addressId,
            count: sql<number>`count(*)`,
        }).from(researchEvents).groupBy(researchEvents.addressId),
    ])

    const ownerIds = new Set(matchingOwners.map((row) => row.addressId))
    const deedIds = new Set(matchingDeeds.map((row) => row.addressId))
    const eventIds = new Set(matchingEvents.map((row) => row.addressId))
    const typeIds = new Set(matchingTypeEvents.map((row) => row.addressId))
    const ownersByAddress = new Map(ownerCounts.map((row) => [row.addressId, Number(row.count)]))
    const eventsByAddress = new Map(eventCounts.map((row) => [row.addressId, Number(row.count)]))

    const results = addresses.filter((address) => {
        const addressMatchesSearch = !search || [
            address.address,
            address.shortAddress,
            address.importedResident1,
            address.importedResident2,
        ].some((value) => value?.toLowerCase().includes(search)) || ownerIds.has(address.id) || deedIds.has(address.id) || eventIds.has(address.id)
        return addressMatchesSearch && (!eventType || typeIds.has(address.id))
    }).map((address) => ({
        ...address,
        ownerCount: ownersByAddress.get(address.id) ?? 0,
        eventCount: eventsByAddress.get(address.id) ?? 0,
    }))

    return c.json(results)
})

// GET /api/research/addresses/:id - Fetch sourced ownership claims and research events.
app.get('/api/research/addresses/:id', async (c) => {
    const id = c.req.param('id')
    const [address] = await db.select().from(researchAddresses)
        .where(eq(researchAddresses.id, id)).limit(1)
    if (!address) return c.json({ error: 'Research address not found' }, 404)

    const [owners, events, deeds, deedLookups] = await Promise.all([
        db.select({
            id: researchPropertyOwners.id,
            ownerName: researchPropertyOwners.ownerName,
            startDate: researchPropertyOwners.startDate,
            endDate: researchPropertyOwners.endDate,
            recordedDeedDate: researchPropertyOwners.recordedDeedDate,
            parcelId: researchPropertyOwners.parcelId,
            deedReference: researchPropertyOwners.deedReference,
            appraisalYear: researchPropertyOwners.appraisalYear,
            supplementNumber: researchPropertyOwners.supplementNumber,
            supplementAction: researchPropertyOwners.supplementAction,
            legalDescription: researchPropertyOwners.legalDescription,
            verificationStatus: researchPropertyOwners.verificationStatus,
            notes: researchPropertyOwners.notes,
            source: {
                id: researchSources.id,
                name: researchSources.name,
                sourceType: researchSources.sourceType,
                url: researchSources.url,
                citation: researchSources.citation,
            },
        }).from(researchPropertyOwners)
            .leftJoin(researchSources, eq(researchPropertyOwners.sourceId, researchSources.id))
            .where(eq(researchPropertyOwners.addressId, id))
            .orderBy(asc(researchPropertyOwners.startDate)),
        db.select({
            id: researchEvents.id,
            eventDate: researchEvents.eventDate,
            eventType: researchEvents.eventType,
            title: researchEvents.title,
            summary: researchEvents.summary,
            excerpt: researchEvents.excerpt,
            verificationStatus: researchEvents.verificationStatus,
            source: {
                id: researchSources.id,
                name: researchSources.name,
                sourceType: researchSources.sourceType,
                url: researchSources.url,
                citation: researchSources.citation,
            },
        }).from(researchEvents)
            .leftJoin(researchSources, eq(researchEvents.sourceId, researchSources.id))
            .where(eq(researchEvents.addressId, id))
            .orderBy(desc(researchEvents.eventDate)),
        db.select({
            id: researchDeeds.id,
            deedDate: researchDeeds.deedDate,
            deedType: researchDeeds.deedType,
            description: researchDeeds.description,
            grantor: researchDeeds.grantor,
            grantee: researchDeeds.grantee,
            book: researchDeeds.book,
            volume: researchDeeds.volume,
            page: researchDeeds.page,
            instrumentNumber: researchDeeds.instrumentNumber,
            verificationStatus: researchDeeds.verificationStatus,
            source: {
                name: researchSources.name,
                url: researchSources.url,
                citation: researchSources.citation,
            },
        }).from(researchDeeds)
            .leftJoin(researchSources, eq(researchDeeds.sourceId, researchSources.id))
            .where(eq(researchDeeds.addressId, id))
            .orderBy(desc(researchDeeds.deedDate)),
        db.select({ retrievedAt: researchDeedLookups.retrievedAt })
            .from(researchDeedLookups).where(eq(researchDeedLookups.addressId, id)).limit(1),
    ])

    return c.json({ address, owners, events, deeds, deedLookup: deedLookups[0] ?? null })
})

// PATCH /api/projects/:id - Update project metadata and rename its backing tag
app.patch('/api/projects/:id', async (c) => {
    const userId = c.get('userId')
    const tagId = c.req.param('id')
    const body = await c.req.json<{ name?: unknown; description?: unknown; status?: unknown; dueDate?: unknown }>()
    const current = await findProject(tagId, userId)
    if (!current) return c.json({ error: 'Project not found' }, 404)

    const name = body.name === undefined ? current.name : typeof body.name === 'string' ? body.name.trim() : ''
    const status = body.status === undefined ? current.status : body.status
    if (!name || !isProjectStatus(status)) return c.json({ error: 'Invalid project update' }, 400)

    const slug = slugifyTag(name)
    const [conflict] = await db.select({ id: tags.id }).from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.slug, slug))).limit(1)
    if (conflict && conflict.id !== tagId) return c.json({ error: 'A tag with that name already exists' }, 409)

    db.transaction((tx) => {
        tx.update(tags).set({ name, slug }).where(and(eq(tags.id, tagId), eq(tags.userId, userId))).run()
        tx.update(projects).set({
            description: body.description === undefined ? current.description : typeof body.description === 'string' ? body.description.trim() || null : null,
            status,
            dueDate: body.dueDate === undefined ? current.dueDate : typeof body.dueDate === 'string' && body.dueDate ? body.dueDate : null,
            updatedAt: sql`CURRENT_TIMESTAMP`,
        }).where(and(eq(projects.tagId, tagId), eq(projects.userId, userId))).run()
    })

    return c.json(await findProject(tagId, userId))
})

// DELETE /api/projects/:id - Archive instead of removing file memberships
app.delete('/api/projects/:id', async (c) => {
    const userId = c.get('userId')
    const tagId = c.req.param('id')
    const [updated] = await db.update(projects)
        .set({ status: 'archived', updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(and(eq(projects.tagId, tagId), eq(projects.userId, userId)))
        .returning({ tagId: projects.tagId })
    return updated ? c.json({ success: true }) : c.json({ error: 'Project not found' }, 404)
})

// GET /api/files/:id/tags - List tags assigned to a file
app.get('/api/files/:id/tags', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)
    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    const rows = await db
        .select({ id: tags.id, name: tags.name, color: tags.color })
        .from(fileTags)
        .innerJoin(tags, eq(fileTags.tagId, tags.id))
        .where(eq(fileTags.fileId, id))
        .orderBy(asc(tags.name))

    return c.json(rows)
})

// PUT /api/files/:id/tags - Replace the full set of tags assigned to a file
app.put('/api/files/:id/tags', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ tagIds?: unknown }>()

    if (!Array.isArray(body.tagIds)) {
        return c.json({ error: 'tagIds must be an array of tag ids' }, 400)
    }
    const requestedIds = [...new Set(body.tagIds.filter((v): v is string => typeof v === 'string'))]

    const [file] = await db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)
    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    // Only assign tags that belong to this user.
    const ownedTags = requestedIds.length
        ? await db.select({ id: tags.id }).from(tags).where(and(eq(tags.userId, userId), inArray(tags.id, requestedIds)))
        : []
    const ownedIds = ownedTags.map((t) => t.id)

    db.transaction((tx) => {
        tx.delete(fileTags).where(eq(fileTags.fileId, id)).run()
        for (const tagId of ownedIds) {
            tx.insert(fileTags).values({ fileId: id, tagId }).run()
        }
    })

    const rows = await db
        .select({ id: tags.id, name: tags.name, color: tags.color })
        .from(fileTags)
        .innerJoin(tags, eq(fileTags.tagId, tags.id))
        .where(eq(fileTags.fileId, id))
        .orderBy(asc(tags.name))

    return c.json(rows)
})

// PUT /api/files/:id/rating - Set a 0-5 star rating, stored as a mutually-exclusive "N-star" tag
app.put('/api/files/:id/rating', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ rating?: unknown }>()

    const rating = typeof body.rating === 'number' ? Math.trunc(body.rating) : NaN
    if (!Number.isInteger(rating) || rating < 0 || rating > 5) {
        return c.json({ error: 'rating must be an integer between 0 and 5' }, 400)
    }

    const [file] = await db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)
    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    // Exact-name match only — never LIKE '%-star', so a legitimately-named tag can't be swept up.
    const ratingTags = await db
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, userId), inArray(tags.name, RATING_TAG_NAMES)))
    const ratingTagIds = ratingTags.map((t) => t.id)

    const targetTag = rating > 0 ? await findOrCreateTag(userId, `${rating}-star`) : null

    db.transaction((tx) => {
        if (ratingTagIds.length) {
            tx.delete(fileTags).where(and(eq(fileTags.fileId, id), inArray(fileTags.tagId, ratingTagIds))).run()
        }
        if (targetTag) {
            tx.insert(fileTags).values({ fileId: id, tagId: targetTag.id }).run()
        }
    })

    const updatedTags = await db
        .select({ id: tags.id, name: tags.name, color: tags.color })
        .from(fileTags)
        .innerJoin(tags, eq(fileTags.tagId, tags.id))
        .where(eq(fileTags.fileId, id))
        .orderBy(asc(tags.name))

    return c.json(updatedTags)
})

// GET /api/tags/usage?ids=a,b,c - Per-tag usage counts across a batch of files (drives the tri-state batch tag panel)
app.get('/api/tags/usage', async (c) => {
    const userId = c.get('userId')
    const fileIds = (c.req.query('ids') ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)

    if (fileIds.length === 0) {
        return c.json([])
    }

    const rows = await db
        .select({
            id: tags.id,
            name: tags.name,
            color: tags.color,
            fileCount: sql<number>`count(distinct ${fileTags.fileId})`,
        })
        .from(fileTags)
        .innerJoin(tags, eq(fileTags.tagId, tags.id))
        .innerJoin(mediaFiles, eq(fileTags.fileId, mediaFiles.id))
        .where(and(eq(mediaFiles.userId, userId), inArray(fileTags.fileId, fileIds)))
        .groupBy(tags.id)
        .orderBy(asc(tags.name))

    return c.json(rows.map((row) => ({ ...row, fileCount: Number(row.fileCount) })))
})

// POST /api/files/tags/add - Add one tag to every file in a batch (idempotent, skips files that already have it)
app.post('/api/files/tags/add', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ fileIds?: unknown; tagId?: unknown }>()

    const tagId = typeof body.tagId === 'string' ? body.tagId : ''
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds.filter((v): v is string => typeof v === 'string') : []
    if (!tagId || fileIds.length === 0) {
        return c.json({ error: 'tagId and fileIds are required' }, 400)
    }

    const [tag] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.id, tagId), eq(tags.userId, userId))).limit(1)
    if (!tag) {
        return c.json({ error: 'Tag not found' }, 404)
    }

    const ownedFiles = await db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.userId, userId), inArray(mediaFiles.id, fileIds)))
    const ownedIds = ownedFiles.map((f) => f.id)

    if (ownedIds.length) {
        db.insert(fileTags).values(ownedIds.map((fileId) => ({ fileId, tagId }))).onConflictDoNothing().run()
    }

    return c.json({ success: true, fileCount: ownedIds.length })
})

// POST /api/audio/auto-tag-holiday - Detect and tag Christmas/holiday audio tracks idempotently
app.post('/api/audio/auto-tag-holiday', async (c) => {
    const userId = c.get('userId')
    const result = await autoTagHolidayTracks(db, userId)
    return c.json(result)
})

// POST /api/files/tags/remove - Remove one tag from every file in a batch
app.post('/api/files/tags/remove', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ fileIds?: unknown; tagId?: unknown }>()

    const tagId = typeof body.tagId === 'string' ? body.tagId : ''
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds.filter((v): v is string => typeof v === 'string') : []
    if (!tagId || fileIds.length === 0) {
        return c.json({ error: 'tagId and fileIds are required' }, 400)
    }

    const [tag] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.id, tagId), eq(tags.userId, userId))).limit(1)
    if (!tag) {
        return c.json({ error: 'Tag not found' }, 404)
    }

    const ownedFiles = await db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.userId, userId), inArray(mediaFiles.id, fileIds)))
    const ownedIds = ownedFiles.map((f) => f.id)

    if (ownedIds.length) {
        db.delete(fileTags).where(and(eq(fileTags.tagId, tagId), inArray(fileTags.fileId, ownedIds))).run()
    }

    return c.json({ success: true, fileCount: ownedIds.length })
})

// GET /api/stream/:id - Stream an indexed file for browser previews
app.get('/api/stream/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId)))
        .limit(1)

    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    const diskFile = Bun.file(file.path)
    if (!(await diskFile.exists())) {
        return c.json({ error: 'File is no longer available' }, 404)
    }

    const forceDownload = c.req.query('download') === '1' || c.req.query('download') === 'true'
    if (!forceDownload && isHeicPath(file.path)) {
        const jpegPath = await heicConverter.convertToJpeg(file.path)
        if (jpegPath) {
            return new Response(Bun.file(jpegPath), {
                headers: {
                    'Content-Type': 'image/jpeg',
                    'Content-Disposition': contentDisposition(file.filename.replace(/\.heic$/i, '.jpg').replace(/\.heif$/i, '.jpg')),
                    'Cache-Control': 'private, max-age=3600',
                },
            })
        }
    }

    return new Response(diskFile, {
        headers: {
            'Content-Type': file.mimeType || 'application/octet-stream',
            'Content-Disposition': contentDisposition(file.filename),
        },
    })
})

// GET /api/audio/:id/profile - Full AI enrichment profile, ReplayGain, cover art, MBIDs, and top semantic neighbors
app.get('/api/audio/:id/profile', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!file) {
        return c.json({ error: 'Audio file not found' }, 404)
    }

    const [profile] = await db
        .select()
        .from(audioProfiles)
        .where(eq(audioProfiles.fileId, file.id))
        .limit(1)

    const { fallbackTitle, fallbackArtist, fallbackAlbum } = parsePathAudioFallback(file.relativePath, file.filename)
    const seedVec = decodeEmbedding(profile?.embedding)
    const embeddingPreview = seedVec ? Array.from(seedVec.slice(0, 8), (v) => Number(v.toFixed(4))) : []

    let nearestNeighbors: {
        id: string
        title: string
        artist: string
        album: string
        similarity: number
    }[] = []

    if (seedVec) {
        const otherProfiles = await db
            .select({
                fileId: audioProfiles.fileId,
                embedding: audioProfiles.embedding,
                filename: mediaFiles.filename,
                relativePath: mediaFiles.relativePath,
                audioTitle: mediaFiles.audioTitle,
                audioArtist: mediaFiles.audioArtist,
                audioAlbumArtist: mediaFiles.audioAlbumArtist,
                audioAlbum: mediaFiles.audioAlbum,
            })
            .from(audioProfiles)
            .innerJoin(mediaFiles, eq(mediaFiles.id, audioProfiles.fileId))
            .where(and(eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))

        const scored: {
            id: string
            title: string
            artist: string
            album: string
            similarity: number
        }[] = []

        for (const row of otherProfiles) {
            if (row.fileId === file.id) continue
            const vec = decodeEmbedding(row.embedding)
            if (!vec) continue
            const sim = cosineSimilarity(seedVec, vec)
            const fb = parsePathAudioFallback(row.relativePath, row.filename)
            scored.push({
                id: row.fileId,
                title: row.audioTitle?.trim() || fb.fallbackTitle,
                artist: row.audioArtist?.trim() || row.audioAlbumArtist?.trim() || fb.fallbackArtist || 'Unknown Artist',
                album: row.audioAlbum?.trim() || fb.fallbackAlbum || 'Unknown Album',
                similarity: Number(sim.toFixed(4)),
            })
        }

        nearestNeighbors = scored
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 5)
    }

    let relatedArtists: {
        mbid: string
        name: string
        relationType: string
        weight: number
    }[] = []

    if (profile?.mbArtistId) {
        const relRows = await db
            .select({
                targetMbid: artistRelations.targetMbid,
                targetName: artistRelations.targetName,
                relationType: artistRelations.relationType,
                weight: artistRelations.weight,
            })
            .from(artistRelations)
            .where(eq(artistRelations.sourceMbid, profile.mbArtistId))
            .orderBy(desc(artistRelations.weight))
            .limit(25)

        const seenMbids = new Set<string>()
        for (const r of relRows) {
            if (seenMbids.has(r.targetMbid)) continue
            seenMbids.add(r.targetMbid)
            relatedArtists.push({
                mbid: r.targetMbid,
                name: r.targetName || r.targetMbid,
                relationType: r.relationType,
                weight: r.weight,
            })
            if (relatedArtists.length >= 10) break
        }
    }

    const { albumId } = computeTrackEntityIds(file)
    const [trackArtRow, albumArtRow] = await Promise.all([
        db
            .select({ source: entityArtwork.source, blobHash: entityArtwork.blobHash })
            .from(entityArtwork)
            .where(and(
                eq(entityArtwork.entityType, 'track'),
                eq(entityArtwork.entityId, file.id),
                eq(entityArtwork.role, 'cover'),
            ))
            .limit(1),
        db
            .select({ source: entityArtwork.source, blobHash: entityArtwork.blobHash })
            .from(entityArtwork)
            .where(and(
                eq(entityArtwork.entityType, 'album'),
                eq(entityArtwork.entityId, albumId),
                eq(entityArtwork.role, 'cover'),
            ))
            .limit(1),
    ])
    const resolvedArt = trackArtRow[0] ?? albumArtRow[0] ?? null
    let aiArtworkMeta: { prompt: string; style: string | null; llmModel: string | null; imageModel: string | null; seed: number | null } | null = null
    if (resolvedArt && resolvedArt.source === 'ai') {
        const [meta] = await db
            .select({
                prompt: artworkAiMeta.prompt,
                style: artworkAiMeta.style,
                llmModel: artworkAiMeta.llmModel,
                imageModel: artworkAiMeta.imageModel,
                seed: artworkAiMeta.seed,
            })
            .from(artworkAiMeta)
            .where(eq(artworkAiMeta.blobHash, resolvedArt.blobHash))
            .limit(1)
        aiArtworkMeta = meta ?? null
    }

    return c.json({
        artwork: resolvedArt
            ? { source: resolvedArt.source, blobHash: resolvedArt.blobHash, aiMeta: aiArtworkMeta }
            : null,
        track: {
            id: file.id,
            title: file.audioTitle?.trim() || fallbackTitle,
            artist: file.audioArtist?.trim() || file.audioAlbumArtist?.trim() || fallbackArtist || 'Unknown Artist',
            albumArtist: file.audioAlbumArtist?.trim() || null,
            album: file.audioAlbum?.trim() || fallbackAlbum || 'Unknown Album',
            trackNumber: file.audioTrackNumber ?? null,
            discNumber: file.audioDiscNumber ?? null,
            year: file.audioYear ?? null,
            durationSec: file.audioDurationSec ?? null,
            playCount: file.playCount ?? 0,
            lastPlayedAt: file.lastPlayedAt ?? null,
            filename: file.filename,
            relativePath: file.relativePath,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
        },
        profile: profile
            ? {
                genres: Array.isArray(profile.genres) ? profile.genres : [],
                moodSummary: profile.moodSummary ?? null,
                mbArtistId: profile.mbArtistId ?? null,
                mbReleaseId: profile.mbReleaseId ?? null,
                hasEmbeddedArt: profile.hasEmbeddedArt ?? null,
                hasFolderArt: profile.hasFolderArt ?? null,
                replayGainTrackDb: profile.replayGainTrackDb ?? null,
                replayGainAlbumDb: profile.replayGainAlbumDb ?? null,
                replayGainTrackPeak: profile.replayGainTrackPeak ?? null,
                replayGainAlbumPeak: profile.replayGainAlbumPeak ?? null,
                embeddingDim: profile.embeddingDim ?? null,
                embeddingPreview,
                llmModel: profile.llmModel ?? null,
                embeddingModel: profile.embeddingModel ?? null,
                bpm: profile.bpm ?? null,
                energy: profile.energy ?? null,
                brightness: profile.brightness ?? null,
                danceability: profile.danceability ?? null,
                vocalScore: profile.vocalScore ?? null,
                isInstrumental: profile.isInstrumental ?? null,
                vocalModel: profile.vocalModel ?? null,
                vocalAnalyzedAt: profile.vocalAnalyzedAt ?? null,
                updatedAt: profile.updatedAt ?? null,
            }
            : null,
        nearestNeighbors,
        relatedArtists,
    })
})

const lyricsFetcher = createLyricsFetcher(db)

// GET /api/audio/:id/lyrics - Fetch cached or live lyrics (local sidecar -> embedded tag -> LRCLIB)
app.get('/api/audio/:id/lyrics', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const forceRefresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true'

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!file) {
        return c.json({ error: 'Audio file not found' }, 404)
    }

    const result = await lyricsFetcher.getLyricsForTrack(file, { forceRefresh })
    return c.json(result)
})

// GET /api/audio/:id/metadata - Parsed ID3/MP4 tags for the music player view
app.get('/api/audio/:id/metadata', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    // Folder structure convention: artist/album/track.ext — used as a fallback when tags are missing.
    const pathParts = file.relativePath.split('/')
    const [fallbackArtist, fallbackAlbum] = pathParts.length >= 3 ? pathParts.slice(-3, -1) : [undefined, undefined]

    try {
        const parsed = await getAudioMetadata(file.id, file.path)
        const { common, format } = parsed
        return c.json({
            title: common.title || file.filename.replace(/\.[^.]+$/, ''),
            artist: common.artist || common.albumartist || fallbackArtist || 'Unknown Artist',
            album: common.album || fallbackAlbum || 'Unknown Album',
            trackNumber: common.track?.no ?? null,
            year: common.year ?? null,
            durationSec: format.duration ?? null,
            hasArt: (common.picture?.length ?? 0) > 0,
        })
    } catch (error) {
        console.error(`Failed to parse audio metadata for ${file.path}:`, error)
        return c.json({
            title: file.filename.replace(/\.[^.]+$/, ''),
            artist: fallbackArtist || 'Unknown Artist',
            album: fallbackAlbum || 'Unknown Album',
            trackNumber: null,
            year: null,
            durationSec: null,
            hasArt: false,
        })
    }
})

// GET /api/audio/:id/art - Content-addressed cached cover art (extracts & caches on demand)
app.get('/api/audio/:id/art', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const rawSize = c.req.query('size')
    const parsedSize = rawSize ? Number.parseInt(rawSize, 10) : null
    const size = parsedSize !== null && Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null
    const ifNoneMatch = c.req.header('if-none-match') ?? null

    const [file] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!file) {
        return c.json({ error: 'File not found' }, 404)
    }

    const res = await artworkManager.serveOrExtractTrackArt(file, { size, ifNoneMatch })
    if (res) return res

    return c.json({ error: 'No album art available' }, 404)
})

async function ensureAudioMetadataIndexed<T extends typeof mediaFiles.$inferSelect>(file: T): Promise<T> {
    if (file.audioTitle !== null) return file
    const extracted = await extractAudioMetadataForIndex(file.path, file.relativePath, file.filename)
    await db.update(mediaFiles).set(extracted).where(eq(mediaFiles.id, file.id))
    return { ...file, ...extracted }
}

// GET /api/audio/:id/album - Tracks belonging to the same album (by indexed album tag with folder fallback), in playback order
app.get('/api/audio/:id/album', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [rawFile] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!rawFile) {
        return c.json({ error: 'File not found' }, 404)
    }

    const file = await ensureAudioMetadataIndexed(rawFile)
    const albumDir = dirname(file.relativePath)
    const targetAlbum = file.audioAlbum?.trim() || ''

    const matchedById = new Map<string, typeof mediaFiles.$inferSelect>()

    // 1. Match by indexed album name (supports multi-artist albums split across artist folders).
    if (targetAlbum) {
        const albumRows = await db
            .select()
            .from(mediaFiles)
            .where(and(
                eq(mediaFiles.userId, userId),
                eq(mediaFiles.mediaCategory, 'audio'),
                eq(sql`lower(${mediaFiles.audioAlbum})`, targetAlbum.toLowerCase()),
            ))

        // When the album has a specific non-generic albumArtist (e.g. "Queen" vs "Elton John"
        // both having "Greatest Hits"), scope to that albumArtist or the same folder.
        const specificAlbumArtist = !isGenericAlbumArtist(file.audioAlbumArtist)
            ? file.audioAlbumArtist!.trim().toLowerCase()
            : null

        for (const row of albumRows) {
            if (specificAlbumArtist) {
                const rowAlbumArtist = row.audioAlbumArtist?.trim().toLowerCase() || ''
                const sameFolder = row.directoryId === file.directoryId && dirname(row.relativePath) === albumDir
                if (!sameFolder && rowAlbumArtist && rowAlbumArtist !== specificAlbumArtist) continue
            }
            matchedById.set(row.id, row)
        }
    }

    // 2. Always union immediate folder siblings so not-yet-rescanned tracks in the same album folder appear too.
    if (albumDir && albumDir !== '.') {
        const folderCandidates = await db
            .select()
            .from(mediaFiles)
            .where(and(
                eq(mediaFiles.userId, userId),
                eq(mediaFiles.directoryId, file.directoryId),
                eq(mediaFiles.mediaCategory, 'audio'),
                like(mediaFiles.relativePath, `${albumDir}/%`),
            ))

        for (const row of folderCandidates) {
            if (dirname(row.relativePath) === albumDir && !matchedById.has(row.id)) {
                matchedById.set(row.id, row)
            }
        }
    }

    if (!matchedById.has(file.id)) {
        matchedById.set(file.id, file)
    }

    const tracks = sortAlbumTracks([...matchedById.values()])
    const tagsByFile = await attachTags(tracks.map((track) => track.id))
    return c.json(tracks.map((track) => ({ ...track, tags: tagsByFile.get(track.id) ?? [] })))
})

// GET /api/audio/:id/artist - All tracks by the track's artist (or ?artist= override) across albums & compilations
app.get('/api/audio/:id/artist', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [rawFile] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, id), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)

    if (!rawFile) {
        return c.json({ error: 'File not found' }, 404)
    }

    const file = await ensureAudioMetadataIndexed(rawFile)
    const { fallbackArtist } = parsePathAudioFallback(file.relativePath, file.filename)
    const requestedArtist = c.req.query('artist')?.trim()
    const targetArtist = requestedArtist || file.audioArtist?.trim() || file.audioAlbumArtist?.trim() || fallbackArtist || ''

    if (!targetArtist) {
        const tagsByFile = await attachTags([file.id])
        return c.json([{ ...file, tags: tagsByFile.get(file.id) ?? [] }])
    }

    const lowerArtist = targetArtist.toLowerCase()
    const matchedById = new Map<string, typeof mediaFiles.$inferSelect>()

    // 1. Match indexed audio rows by artist or albumArtist tag.
    const indexedRows = await db
        .select()
        .from(mediaFiles)
        .where(and(
            eq(mediaFiles.userId, userId),
            eq(mediaFiles.mediaCategory, 'audio'),
            or(
                eq(sql`lower(${mediaFiles.audioArtist})`, lowerArtist),
                eq(sql`lower(${mediaFiles.audioAlbumArtist})`, lowerArtist),
            ),
        ))

    for (const row of indexedRows) {
        matchedById.set(row.id, row)
    }

    // 2. Fallback for not-yet-rescanned audio files (audioArtist IS NULL) using artist/album/title folder structure.
    const unindexedRows = await db
        .select()
        .from(mediaFiles)
        .where(and(
            eq(mediaFiles.userId, userId),
            eq(mediaFiles.mediaCategory, 'audio'),
            isNull(mediaFiles.audioArtist),
            like(mediaFiles.relativePath, `%${targetArtist}%`),
        ))

    for (const row of unindexedRows) {
        const { fallbackArtist: rowArtist } = parsePathAudioFallback(row.relativePath, row.filename)
        if (rowArtist && rowArtist.toLowerCase() === lowerArtist && !matchedById.has(row.id)) {
            matchedById.set(row.id, row)
        }
    }

    if (!requestedArtist && !matchedById.has(file.id)) {
        matchedById.set(file.id, file)
    }

    const tracks = sortArtistTracks([...matchedById.values()])
    const tagsByFile = await attachTags(tracks.map((track) => track.id))
    return c.json(tracks.map((track) => ({ ...track, tags: tagsByFile.get(track.id) ?? [] })))
})

// POST /api/audio/:id/scrobble - Record a completed audio play from the web player
app.post('/api/audio/:id/scrobble', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const body = await c.req.json<{ source?: unknown }>().catch(() => ({} as { source?: unknown }))
    const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'web'
    const result = recordAudioPlay(db, { userId, fileId: id, source })
    if (!result) return c.json({ error: 'Audio file not found' }, 404)
    return c.json(result)
})

// GET /api/audio/history - Recent listening history ordered newest-first
app.get('/api/audio/history', async (c) => {
    const userId = c.get('userId')
    const limitParam = Number(c.req.query('limit') || 50)
    const limit = Math.min(Math.max(Number.isFinite(limitParam) ? Math.trunc(limitParam) : 50, 1), 200)

    const rows = await db
        .select({
            id: playHistory.id,
            playedAt: playHistory.playedAt,
            source: playHistory.source,
            file: mediaFiles,
        })
        .from(playHistory)
        .innerJoin(mediaFiles, eq(mediaFiles.id, playHistory.fileId))
        .where(eq(playHistory.userId, userId))
        .orderBy(desc(playHistory.playedAt))
        .limit(limit)

    return c.json(rows.map((row) => ({
        id: row.id,
        playedAt: row.playedAt,
        source: row.source,
        file: row.file,
    })))
})

// --- Playlists API ---

async function getPlaylistTracksWithMeta(playlistId: string, userId: string) {
    const rows = await db
        .select({
            position: playlistTracks.position,
            file: mediaFiles,
        })
        .from(playlistTracks)
        .innerJoin(mediaFiles, eq(mediaFiles.id, playlistTracks.fileId))
        .where(and(eq(playlistTracks.playlistId, playlistId), eq(mediaFiles.userId, userId)))
        .orderBy(asc(playlistTracks.position))

    const files = rows.map((row) => row.file)
    const tagsByFile = await attachTags(files.map((f) => f.id))
    return files.map((file) => ({
        ...file,
        tags: tagsByFile.get(file.id) ?? [],
    }))
}

async function getPlaylistSummary(playlistId: string, userId: string) {
    const [pl] = await db
        .select()
        .from(playlists)
        .where(and(eq(playlists.id, playlistId), eq(playlists.userId, userId)))
        .limit(1)
    if (!pl) return null

    const [agg] = await db
        .select({
            trackCount: sql<number>`count(*)`,
            totalDurationSec: sql<number>`COALESCE(sum(${mediaFiles.audioDurationSec}), 0)`,
        })
        .from(playlistTracks)
        .innerJoin(mediaFiles, eq(mediaFiles.id, playlistTracks.fileId))
        .where(and(eq(playlistTracks.playlistId, playlistId), eq(mediaFiles.userId, userId)))

    return {
        id: pl.id,
        name: pl.name,
        description: pl.description ?? null,
        isPublic: Boolean(pl.isPublic),
        trackCount: Number(agg?.trackCount ?? 0),
        totalDurationSec: Number(agg?.totalDurationSec ?? 0),
        createdAt: pl.createdAt ?? null,
        updatedAt: pl.updatedAt ?? null,
    }
}

// GET /api/playlists - List user's playlists with track counts and total durations
app.get('/api/playlists', async (c) => {
    const userId = c.get('userId')
    const [allPlaylists, trackStats] = await Promise.all([
        db
            .select()
            .from(playlists)
            .where(eq(playlists.userId, userId))
            .orderBy(desc(playlists.updatedAt), asc(playlists.name)),
        db
            .select({
                playlistId: playlistTracks.playlistId,
                trackCount: sql<number>`count(*)`,
                totalDurationSec: sql<number>`COALESCE(sum(${mediaFiles.audioDurationSec}), 0)`,
            })
            .from(playlistTracks)
            .innerJoin(mediaFiles, eq(mediaFiles.id, playlistTracks.fileId))
            .where(eq(mediaFiles.userId, userId))
            .groupBy(playlistTracks.playlistId),
    ])

    const statsById = new Map(trackStats.map((row) => [row.playlistId, row]))
    return c.json(allPlaylists.map((pl) => {
        const stat = statsById.get(pl.id)
        return {
            id: pl.id,
            name: pl.name,
            description: pl.description ?? null,
            isPublic: Boolean(pl.isPublic),
            trackCount: Number(stat?.trackCount ?? 0),
            totalDurationSec: Number(stat?.totalDurationSec ?? 0),
            createdAt: pl.createdAt ?? null,
            updatedAt: pl.updatedAt ?? null,
        }
    }))
})

// POST /api/playlists - Create a playlist, optionally seeded with initial audio fileIds
app.post('/api/playlists', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ name?: unknown; description?: unknown; isPublic?: unknown; fileIds?: unknown }>()
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return c.json({ error: 'Playlist name is required' }, 400)
    const description = typeof body.description === 'string' ? (body.description.trim() || null) : null
    const isPublic = typeof body.isPublic === 'boolean' ? body.isPublic : false
    const rawFileIds = Array.isArray(body.fileIds)
        ? [...new Set(body.fileIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
        : []

    const now = new Date().toISOString()
    const id = `pl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

    let validIds: string[] = []
    if (rawFileIds.length > 0) {
        const owned = await db
            .select({ id: mediaFiles.id })
            .from(mediaFiles)
            .where(and(
                eq(mediaFiles.userId, userId),
                eq(mediaFiles.mediaCategory, 'audio'),
                inArray(mediaFiles.id, rawFileIds),
            ))
        const ownedSet = new Set(owned.map((row) => row.id))
        validIds = rawFileIds.filter((fileId) => ownedSet.has(fileId))
    }

    db.transaction((tx) => {
        tx.insert(playlists).values({
            id,
            userId,
            name,
            description,
            isPublic,
            createdAt: now,
            updatedAt: now,
        }).run()

        validIds.forEach((fileId, index) => {
            tx.insert(playlistTracks).values({
                id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                playlistId: id,
                fileId,
                position: index,
                addedAt: now,
            }).run()
        })
    })

    const summary = await getPlaylistSummary(id, userId)
    return c.json(summary, 201)
})

// POST /api/playlists/instant - Create a playlist seeded by a song + similar tracks (same logic as getSimilarSongs2)
app.post('/api/playlists/instant', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ fileId?: unknown; count?: unknown }>()
    const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : ''
    if (!fileId) return c.json({ error: 'fileId is required' }, 400)

    const [seedFile] = await db
        .select()
        .from(mediaFiles)
        .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.userId, userId), eq(mediaFiles.mediaCategory, 'audio')))
        .limit(1)
    if (!seedFile) return c.json({ error: 'Audio file not found' }, 404)

    const rawCount = typeof body.count === 'number' ? Math.trunc(body.count) : 25
    const count = Math.min(Math.max(Number.isFinite(rawCount) ? rawCount : 25, 1), 100)
    const [seedProfile] = await db
        .select({ isInstrumental: audioProfiles.isInstrumental })
        .from(audioProfiles)
        .where(eq(audioProfiles.fileId, seedFile.id))
        .limit(1)
    const similar = await openSubsonicApi.findSimilarTracks(userId, seedFile.id, count) ?? []

    const trackIds: string[] = [seedFile.id]
    const seen = new Set<string>([seedFile.id])
    for (const track of similar) {
        if (!seen.has(track.row.id)) {
            seen.add(track.row.id)
            trackIds.push(track.row.id)
        }
    }

    const nowDate = new Date()
    const yyyy = nowDate.getFullYear()
    const mm = String(nowDate.getMonth() + 1).padStart(2, '0')
    const dd = String(nowDate.getDate()).padStart(2, '0')
    const songTitle = seedFile.audioTitle?.trim() || seedFile.filename.replace(/\.[^.]+$/, '')
    const name = `${songTitle} ${yyyy}-${mm}-${dd}`
    const description = seedProfile?.isInstrumental === true
        ? `Instant instrumental playlist based on ${songTitle}`
        : `Instant playlist based on ${songTitle}`
    const now = nowDate.toISOString()
    const id = `pl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

    db.transaction((tx) => {
        tx.insert(playlists).values({
            id,
            userId,
            name,
            description,
            isPublic: false,
            createdAt: now,
            updatedAt: now,
        }).run()

        trackIds.forEach((trackFileId, index) => {
            tx.insert(playlistTracks).values({
                id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                playlistId: id,
                fileId: trackFileId,
                position: index,
                addedAt: now,
            }).run()
        })
    })

    const summary = await getPlaylistSummary(id, userId)
    return c.json(summary, 201)
})

// GET /api/playlists/:id - Playlist detail with ordered tracks
app.get('/api/playlists/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const summary = await getPlaylistSummary(id, userId)
    if (!summary) return c.json({ error: 'Playlist not found' }, 404)

    const tracks = await getPlaylistTracksWithMeta(id, userId)
    return c.json({ ...summary, tracks })
})

// PATCH /api/playlists/:id - Rename or update description
app.patch('/api/playlists/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [existing] = await db
        .select()
        .from(playlists)
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Playlist not found' }, 404)

    const body = await c.req.json<{ name?: unknown; description?: unknown; isPublic?: unknown }>()
    const nextName = body.name !== undefined
        ? (typeof body.name === 'string' ? body.name.trim() : '')
        : existing.name
    if (!nextName) return c.json({ error: 'Playlist name is required' }, 400)

    const nextDescription = body.description !== undefined
        ? (typeof body.description === 'string' ? (body.description.trim() || null) : null)
        : existing.description

    const nextIsPublic = typeof body.isPublic === 'boolean' ? body.isPublic : Boolean(existing.isPublic)

    await db
        .update(playlists)
        .set({ name: nextName, description: nextDescription, isPublic: nextIsPublic, updatedAt: new Date().toISOString() })
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))

    const summary = await getPlaylistSummary(id, userId)
    return c.json(summary)
})

// DELETE /api/playlists/:id - Delete a playlist and its track entries
app.delete('/api/playlists/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [existing] = await db
        .select({ id: playlists.id })
        .from(playlists)
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Playlist not found' }, 404)

    db.transaction((tx) => {
        tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, id)).run()
        tx.delete(playlists).where(and(eq(playlists.id, id), eq(playlists.userId, userId))).run()
    })

    return c.json({ deleted: true, id })
})

// POST /api/playlists/:id/tracks - Append audio tracks (preventing duplicates)
app.post('/api/playlists/:id/tracks', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [existing] = await db
        .select({ id: playlists.id })
        .from(playlists)
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Playlist not found' }, 404)

    const body = await c.req.json<{ fileIds?: unknown }>()
    if (!Array.isArray(body.fileIds)) return c.json({ error: 'fileIds array is required' }, 400)
    const requested = [...new Set(body.fileIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))]
    if (requested.length === 0) return c.json({ error: 'At least one fileId is required' }, 400)

    const [ownedAudio, currentRows] = await Promise.all([
        db
            .select({ id: mediaFiles.id })
            .from(mediaFiles)
            .where(and(
                eq(mediaFiles.userId, userId),
                eq(mediaFiles.mediaCategory, 'audio'),
                inArray(mediaFiles.id, requested),
            )),
        db
            .select({ fileId: playlistTracks.fileId, position: playlistTracks.position })
            .from(playlistTracks)
            .where(eq(playlistTracks.playlistId, id)),
    ])

    const ownedSet = new Set(ownedAudio.map((row) => row.id))
    const existingSet = new Set(currentRows.map((row) => row.fileId))
    let nextPos = currentRows.reduce((max, row) => Math.max(max, row.position), -1) + 1

    const validRequested = requested.filter((fileId) => ownedSet.has(fileId))
    const toInsert = validRequested.filter((fileId) => !existingSet.has(fileId))
    const skippedDuplicates = validRequested.length - toInsert.length
    const now = new Date().toISOString()

    if (toInsert.length > 0) {
        db.transaction((tx) => {
            for (const fileId of toInsert) {
                tx.insert(playlistTracks).values({
                    id: `plt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                    playlistId: id,
                    fileId,
                    position: nextPos++,
                    addedAt: now,
                }).run()
            }
            tx.update(playlists)
                .set({ updatedAt: now })
                .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
                .run()
        })
    }

    return c.json({
        addedCount: toInsert.length,
        skippedDuplicates,
        trackCount: currentRows.length + toInsert.length,
    })
})

// DELETE /api/playlists/:id/tracks/:fileId - Remove a track and compact positions
app.delete('/api/playlists/:id/tracks/:fileId', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const fileId = c.req.param('fileId')
    const [existing] = await db
        .select({ id: playlists.id })
        .from(playlists)
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Playlist not found' }, 404)

    const now = new Date().toISOString()
    db.transaction((tx) => {
        tx.delete(playlistTracks)
            .where(and(eq(playlistTracks.playlistId, id), eq(playlistTracks.fileId, fileId)))
            .run()

        const remaining = tx
            .select({ id: playlistTracks.id })
            .from(playlistTracks)
            .where(eq(playlistTracks.playlistId, id))
            .orderBy(asc(playlistTracks.position))
            .all()

        remaining.forEach((row, index) => {
            tx.update(playlistTracks)
                .set({ position: index })
                .where(eq(playlistTracks.id, row.id))
                .run()
        })

        tx.update(playlists)
            .set({ updatedAt: now })
            .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
            .run()
    })

    return c.json({ removed: true, fileId })
})

// PUT /api/playlists/:id/tracks/reorder - Persist a new track order
app.put('/api/playlists/:id/tracks/reorder', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const [existing] = await db
        .select({ id: playlists.id })
        .from(playlists)
        .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
        .limit(1)
    if (!existing) return c.json({ error: 'Playlist not found' }, 404)

    const body = await c.req.json<{ fileIds?: unknown }>()
    if (!Array.isArray(body.fileIds)) return c.json({ error: 'fileIds array is required' }, 400)
    const orderedIds = body.fileIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
    if (new Set(orderedIds).size !== orderedIds.length) {
        return c.json({ error: 'Duplicate fileIds are not allowed' }, 400)
    }

    const currentRows = await db
        .select({ id: playlistTracks.id, fileId: playlistTracks.fileId })
        .from(playlistTracks)
        .where(eq(playlistTracks.playlistId, id))

    const currentByFileId = new Map(currentRows.map((row) => [row.fileId, row.id]))
    if (orderedIds.length !== currentRows.length || orderedIds.some((fileId) => !currentByFileId.has(fileId))) {
        return c.json({ error: 'fileIds must match the exact set of tracks in this playlist' }, 400)
    }

    const now = new Date().toISOString()
    db.transaction((tx) => {
        orderedIds.forEach((fileId, index) => {
            tx.update(playlistTracks)
                .set({ position: index })
                .where(eq(playlistTracks.id, currentByFileId.get(fileId)!))
                .run()
        })
        tx.update(playlists)
            .set({ updatedAt: now })
            .where(and(eq(playlists.id, id), eq(playlists.userId, userId)))
            .run()
    })

    const tracks = await getPlaylistTracksWithMeta(id, userId)
    return c.json({ tracks })
})

// GET /api/stats - Fetch count breakdown across categories
app.get('/api/stats', async (c) => {
    const userId = c.get('userId')
    const requestedTagIds = (c.req.query('tags') ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    const tagMode = c.req.query('tagMode') === 'any' ? 'any' : 'all'
    let conditions = [eq(mediaFiles.userId, userId)]

    if (requestedTagIds.length > 0) {
        const ownedTags = await db
            .select({ id: tags.id })
            .from(tags)
            .where(and(eq(tags.userId, userId), inArray(tags.id, requestedTagIds)))
        const ownedTagIds = ownedTags.map((tag) => tag.id)
        if (ownedTagIds.length !== requestedTagIds.length) {
            return c.json({ error: 'One or more tags were not found' }, 404)
        }

        if (tagMode === 'any') {
            conditions.push(sql`EXISTS (
                SELECT 1 FROM ${fileTags}
                WHERE ${fileTags.fileId} = ${mediaFiles.id}
                  AND ${fileTags.tagId} IN ${ownedTagIds}
            )`)
        } else {
            for (const tagId of ownedTagIds) {
                conditions.push(sql`EXISTS (
                    SELECT 1 FROM ${fileTags}
                    WHERE ${fileTags.fileId} = ${mediaFiles.id}
                      AND ${fileTags.tagId} = ${tagId}
                )`)
            }
        }
    }

    const stats = await db
        .select({
            category: mediaFiles.mediaCategory,
            count: sql<number>`count(*)`,
        })
        .from(mediaFiles)
        .where(and(...conditions))
        .groupBy(mediaFiles.mediaCategory)

    // Returns: { image: 14200, video: 1200, audio: 4800, pdf: 312, ..., uncategorized: 42 }
    const counts = stats.reduce((acc, row) => {
        acc[row.category] = Number(row.count)
        return acc
    }, {} as Record<string, number>)

    const [uncatRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(mediaFiles)
        .where(and(...conditions, isNull(mediaFiles.categoryId)))
    counts.uncategorized = Number(uncatRow?.count ?? 0)

    return c.json(counts)
})

// GET /api/reading-state/:fileId - Fetch saved EPUB reader state (CFI position + font size)
app.get('/api/reading-state/:fileId', async (c) => {
    const userId = c.get('userId')
    const fileId = c.req.param('fileId')

    const [row] = await db
        .select()
        .from(readingState)
        .where(and(eq(readingState.userId, userId), eq(readingState.fileId, fileId)))
        .limit(1)

    return c.json(row ?? { cfi: null, farthestCfi: null, fontSize: null, totalChars: null })
})

// PUT /api/reading-state/:fileId - Upsert saved EPUB reader state
app.put('/api/reading-state/:fileId', async (c) => {
    const userId = c.get('userId')
    const fileId = c.req.param('fileId')
    const body = await c.req.json<{ cfi?: string | null; farthestCfi?: string | null; fontSize?: number; totalChars?: number; percentRead?: number }>()

    const now = new Date().toISOString()
    const updates: { cfi?: string | null; farthestCfi?: string | null; fontSize?: number; totalChars?: number; percentRead?: number; updatedAt: string } = { updatedAt: now }
    if (body.cfi !== undefined) updates.cfi = body.cfi
    if (body.farthestCfi !== undefined) updates.farthestCfi = body.farthestCfi
    if (body.fontSize !== undefined) updates.fontSize = body.fontSize
    if (body.totalChars !== undefined) updates.totalChars = body.totalChars
    if (body.percentRead !== undefined) updates.percentRead = body.percentRead

    await db
        .insert(readingState)
        .values({
            id: crypto.randomUUID(),
            userId,
            fileId,
            cfi: body.cfi ?? null,
            farthestCfi: body.farthestCfi ?? null,
            fontSize: body.fontSize ?? 15,
            totalChars: body.totalChars ?? null,
            percentRead: body.percentRead ?? null,
            updatedAt: now,
        })
        .onConflictDoUpdate({
            target: [readingState.userId, readingState.fileId],
            set: updates,
        })

    return c.json({ ok: true })
})

// GET /api/reading-state?ids=a,b,c - Batch progress lookup for library list views
app.get('/api/reading-state', async (c) => {
    const userId = c.get('userId')
    const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean).slice(0, 1000)
    if (ids.length === 0) return c.json([])

    const rows = await db
        .select({ fileId: readingState.fileId, percentRead: readingState.percentRead })
        .from(readingState)
        .where(and(eq(readingState.userId, userId), inArray(readingState.fileId, ids)))

    return c.json(rows)
})

// App Settings API Endpoints

// GET /api/settings/ignore - Fetch ignore list
app.get('/api/settings/ignore', async (c) => c.json(await getIgnorePatterns()))

app.post('/api/settings/ignore', (c) => c.json({ error: 'Create and accept an ignore-rule preview instead.' }, 409))

app.post('/api/settings/ignore/preview', async (c) => {
    const body = await c.req.json<{ patterns?: unknown }>()
    try {
        const run = await scanScheduler.run(() => createIgnorePreview(c.get('userId'), body.patterns))
        if (!run.started) return c.json({ error: 'A scan is already running.' }, 409)
        return c.json(run.result)
    } catch (error) {
        if (error instanceof IgnoreReviewError) return c.json({ error: error.message }, error.status === 400 ? 400 : 409)
        console.error('Ignore preview failed:', error)
        return c.json({ error: `Preview scan failed: ${error instanceof Error ? error.message : String(error)}` }, 500)
    }
})

app.get('/api/settings/ignore/preview/:id', (c) => {
    const kind = c.req.query('kind')
    const offset = Number(c.req.query('offset') ?? '0')
    if ((kind !== 'added' && kind !== 'changed' && kind !== 'removed') || !Number.isSafeInteger(offset) || offset < 0) {
        return c.json({ error: 'Invalid preview page.' }, 400)
    }
    try {
        return c.json(getIgnorePreviewPage(c.get('userId'), c.req.param('id'), kind, offset, 50))
    } catch (error) {
        if (error instanceof IgnoreReviewError) return c.json({ error: error.message }, 404)
        throw error
    }
})

app.delete('/api/settings/ignore/preview/:id', (c) => {
    try {
        discardIgnorePreview(c.get('userId'), c.req.param('id'))
        return c.json({ success: true })
    } catch (error) {
        if (error instanceof IgnoreReviewError) return c.json({ error: error.message }, 404)
        throw error
    }
})

app.post('/api/settings/ignore/preview/:id/accept', async (c) => {
    try {
        const run = await scanScheduler.run(() => acceptIgnorePreview(c.get('userId'), c.req.param('id')))
        if (!run.started) return c.json({ error: 'A scan is already running.' }, 409)
        return c.json(run.result)
    } catch (error) {
        if (error instanceof IgnoreReviewError) return c.json({ error: error.message }, error.status === 404 ? 404 : 409)
        console.error('Ignore review acceptance failed:', error)
        return c.json({ error: `Unable to apply preview: ${error instanceof Error ? error.message : String(error)}` }, 500)
    }
})

const statusApi = createStatusApi(db)
app.route('/api/status/v1', statusApi.app)
app.all('/api/status/*', c => c.json({ error: 'Unknown status endpoint' }, 404))

// Genealogy module API
app.route('/api/genealogy', createGenealogyApp(db))

// Voice-to-Text Audio Stories API
app.route('/api/voice', createVoiceApp(db))

// CD Cover Photo Checker & Album CD Photo Gallery API
app.route('/api/music/cd-check', createCdCheckApp(db))

// Universal Share-Sheet Inbox, Bookmarks & Quick Share API
app.route('/api/inbox', createInboxApp(db))
app.route('/api/bookmarks', createBookmarksApp(db))
app.route('/api/share', createShareApp(db))
app.route('/api/homepage', createHomepageApp(db))

// OpenSubsonic API Settings (used by Settings -> Account & Security)
app.get('/api/settings/opensubsonic', async (c) => {
    const config = await getOpenSubsonicConfig(db, {
        envUser: process.env.OPENSUBSONIC_USER,
        envPassword: process.env.OPENSUBSONIC_PASSWORD,
    })
    return c.json({
        enabled: config.enabled,
        username: config.username,
        password: config.envManaged ? '' : config.password,
        hasPassword: Boolean(config.password),
        envManaged: Boolean(config.envManaged),
    })
})

app.put('/api/settings/opensubsonic', async (c) => {
    if (process.env.OPENSUBSONIC_USER && process.env.OPENSUBSONIC_PASSWORD) {
        return c.json({ error: 'OpenSubsonic credentials are managed via environment variables.' }, 409)
    }
    const body = await c.req.json<{ enabled?: unknown; username?: unknown; password?: unknown }>()
    const existing = await getOpenSubsonicConfig(db)
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled
    const username = typeof body.username === 'string' && body.username.trim()
        ? body.username.trim()
        : existing.username
    const password = typeof body.password === 'string'
        ? body.password
        : existing.password

    if (enabled && !password) {
        return c.json({ error: 'A password is required when enabling the OpenSubsonic API.' }, 400)
    }

    const saved = await saveOpenSubsonicConfig(db, { enabled, username, password })
    return c.json({
        enabled: saved.enabled,
        username: saved.username,
        password: saved.password,
        hasPassword: Boolean(saved.password),
        envManaged: false,
    })
})

// Multi-user OpenSubsonic accounts CRUD
app.get('/api/settings/opensubsonic/accounts', async (c) => {
    const accounts = await listSubsonicAccounts(db, {
        defaultUserId: 'usr_default',
        envUser: process.env.OPENSUBSONIC_USER,
        envPassword: process.env.OPENSUBSONIC_PASSWORD,
    })
    return c.json(accounts.map((a) => ({
        ...a,
        password: a.envManaged ? '' : a.password,
    })))
})

app.post('/api/settings/opensubsonic/accounts', async (c) => {
    const body = await c.req.json<{
        username?: unknown
        password?: unknown
        enabled?: unknown
        isAdmin?: unknown
        linkToDefaultUser?: unknown
    }>()

    const result = await createSubsonicAccount(db, {
        username: typeof body.username === 'string' ? body.username : '',
        password: typeof body.password === 'string' ? body.password : '',
        enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
        isAdmin: typeof body.isAdmin === 'boolean' ? body.isAdmin : false,
        linkToDefaultUser: typeof body.linkToDefaultUser === 'boolean' ? body.linkToDefaultUser : false,
        defaultUserId: 'usr_default',
    })

    if (result.error || !result.account) {
        return c.json({ error: result.error || 'Failed to create account' }, result.status ?? 400)
    }
    return c.json(result.account, 201)
})

app.patch('/api/settings/opensubsonic/accounts/:id', async (c) => {
    const id = c.req.param('id')
    if (id === 'sub_env') {
        return c.json({ error: 'Environment-managed account cannot be edited here.' }, 409)
    }
    const body = await c.req.json<{
        username?: unknown
        password?: unknown
        enabled?: unknown
        isAdmin?: unknown
    }>()

    const result = await updateSubsonicAccount(db, id, {
        username: typeof body.username === 'string' ? body.username : undefined,
        password: typeof body.password === 'string' ? body.password : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        isAdmin: typeof body.isAdmin === 'boolean' ? body.isAdmin : undefined,
        defaultUserId: 'usr_default',
    })

    if (result.error || !result.account) {
        return c.json({ error: result.error || 'Failed to update account' }, result.status ?? 400)
    }
    return c.json(result.account)
})

app.delete('/api/settings/opensubsonic/accounts/:id', async (c) => {
    const id = c.req.param('id')
    if (id === 'sub_env') {
        return c.json({ error: 'Environment-managed account cannot be deleted here.' }, 409)
    }
    const result = await deleteSubsonicAccount(db, id, 'usr_default')
    if (!result.ok) {
        return c.json({ error: result.error || 'Account not found' }, result.status ?? 404)
    }
    return c.json({ deleted: true, id })
})

const artworkManager = createArtworkManager(db, {
    userId: 'usr_default',
})

const artworkFetcher = createArtworkFetcher(db, artworkManager, {
    userId: 'usr_default',
})

const artworkGenerator = createArtworkGenerator(db, artworkManager, {
    userId: 'usr_default',
    ollamaBaseUrl: OLLAMA_BASE_URL,
    coverGenUrl: DEFAULT_COVER_GEN_URL,
})

const openSubsonicApi = createOpenSubsonicApi(db, {
    userId: 'usr_default',
    envUser: process.env.OPENSUBSONIC_USER,
    envPassword: process.env.OPENSUBSONIC_PASSWORD,
    triggerScan: () => scanScheduler.run(() => scanAllUserDirectories('usr_default')),
    artworkManager,
    lyricsFetcher,
})
app.route('/rest', openSubsonicApi.app)

// Music AI Enrichment, Acoustic Analysis (Phase 3), MusicBrainz Graph (Phase 4), & Artwork Cache (Phase 5a)
const musicEnricher = createMusicEnricher(db, {
    userId: 'usr_default',
    ollamaBaseUrl: OLLAMA_BASE_URL,
})

const acousticAnalyzer = createAcousticAnalyzer(db, {
    userId: 'usr_default',
})

const replayGainAnalyzer = createReplayGainAnalyzer(db, {
    userId: 'usr_default',
})

const musicBrainzSyncer = createMusicBrainzSyncer(db, {
    userId: 'usr_default',
})

const vocalAnalyzer = createVocalAnalyzer(db, {
    userId: 'usr_default',
})

const albumCompleter = createAlbumCompleter(db, {
    userId: 'usr_default',
})

// Phase 6: Complete my Album (MusicBrainz edition matching + DRM-free store search links)
app.get('/api/music/complete-albums', async (c) => {
    const userId = c.get('userId')
    const status = c.req.query('status') || 'all'
    const sort = c.req.query('sort') || 'fewest_missing'
    const search = c.req.query('q') || ''
    const result = await albumCompleter.listAlbums({ userId, status, sort, search })
    return c.json(result)
})

app.get('/api/music/complete-albums/status', (c) => {
    return c.json({ job: albumCompleter.getStatus() })
})

app.post('/api/music/complete-albums/scan', async (c) => {
    const userId = c.get('userId')
    const body = await c.req.json<{ force?: unknown; limit?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const parsedLimit = typeof body.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0
        ? Math.min(Math.trunc(body.limit), 2000)
        : undefined
    const result = albumCompleter.start({
        userId,
        force: Boolean(body.force),
        limit: parsedLimit,
    })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/music/complete-albums/scan/cancel', (c) => {
    const status = albumCompleter.cancel()
    return c.json({ job: status })
})

app.get('/api/music/complete-albums/:albumId', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const detail = await albumCompleter.getAlbumDetail(albumId, userId)
    if (!detail) return c.json({ error: 'Album not found' }, 404)
    return c.json(detail)
})

app.post('/api/music/complete-albums/:albumId/check', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const detail = await albumCompleter.checkSingleAlbum(albumId, userId)
    if (!detail) return c.json({ error: 'Album not found' }, 404)
    return c.json(detail)
})

app.get('/api/music/complete-albums/:albumId/editions', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const query = c.req.query('q') || undefined
    try {
        const editions = await albumCompleter.searchEditionsForAlbum(albumId, query, userId)
        if (!editions) return c.json({ error: 'Album not found' }, 404)
        return c.json({ editions })
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return c.json({ error: message }, 502)
    }
})

app.put('/api/music/complete-albums/:albumId/edition', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const body = await c.req.json<{ mbReleaseId?: unknown }>().catch(() => ({} as Record<string, unknown>))
    if (typeof body.mbReleaseId !== 'string' || !body.mbReleaseId.trim()) {
        return c.json({ error: 'mbReleaseId is required' }, 400)
    }
    try {
        const detail = await albumCompleter.selectEdition(albumId, body.mbReleaseId.trim(), userId)
        if (!detail) return c.json({ error: 'Album not found' }, 404)
        return c.json(detail)
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return c.json({ error: message }, 400)
    }
})

app.patch('/api/music/complete-albums/:albumId/tracks', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const body = await c.req.json<{ trackKey?: unknown; owned?: unknown }>().catch(() => ({} as Record<string, unknown>))
    if (typeof body.trackKey !== 'string' || !body.trackKey.trim()) {
        return c.json({ error: 'trackKey is required' }, 400)
    }
    const detail = await albumCompleter.toggleManualOwned(albumId, body.trackKey.trim(), Boolean(body.owned), userId)
    if (!detail) return c.json({ error: 'Album not found or not checked yet' }, 404)
    return c.json(detail)
})

app.patch('/api/music/complete-albums/:albumId/dismiss', async (c) => {
    const userId = c.get('userId')
    const albumId = c.req.param('albumId')
    const body = await c.req.json<{ dismissed?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const detail = await albumCompleter.setDismissed(albumId, Boolean(body.dismissed), userId)
    if (!detail) return c.json({ error: 'Album not found' }, 404)
    return c.json(detail)
})

app.get('/api/settings/music', async (c) => {
    const [stats, tracksWithAcoustics, mbStats, artworkStats, artworkLookupStats, aiArtCount, vocalStats, lyricsStats] = await Promise.all([
        musicEnricher.getLibraryStats(),
        acousticAnalyzer.getAnalyzedCount(),
        musicBrainzSyncer.getGraphStats(),
        artworkManager.getStats(),
        artworkFetcher.getLookupStats(),
        artworkGenerator.getAiArtCount(),
        vocalAnalyzer.getStats(),
        lyricsFetcher.getStats('usr_default'),
    ])
    return c.json({
        stats: {
            ...stats,
            tracksWithAcoustics,
            ...mbStats,
            ...vocalStats,
            ...lyricsStats,
        },
        artworkStats,
        artworkLookupStats,
        aiArtCount,
        job: musicEnricher.getStatus(),
        acousticJob: acousticAnalyzer.getStatus(),
        replayGainJob: replayGainAnalyzer.getStatus(),
        mbJob: musicBrainzSyncer.getStatus(),
        artworkJob: artworkManager.getStatus(),
        artworkFetchJob: artworkFetcher.getStatus(),
        aiArtJob: artworkGenerator.getStatus(),
        vocalJob: vocalAnalyzer.getStatus(),
        defaults: {
            llmModel: DEFAULT_MUSIC_LLM_MODEL,
            embeddingModel: DEFAULT_MUSIC_EMBED_MODEL,
            ollamaBaseUrl: OLLAMA_BASE_URL,
            coverGenUrl: DEFAULT_COVER_GEN_URL,
            vocalAnalyzerUrl: DEFAULT_VOCAL_ANALYZER_URL,
        },
    })
})

app.post('/api/settings/music/enrich', async (c) => {
    const body = await c.req.json<{
        mode?: unknown
        force?: unknown
        llmModel?: unknown
        embeddingModel?: unknown
    }>().catch(() => ({} as Record<string, unknown>))

    const mode = body.mode === 'tags_only' ? 'tags_only' : 'full'
    const force = Boolean(body.force)
    const llmModel = typeof body.llmModel === 'string' && body.llmModel.trim()
        ? body.llmModel.trim()
        : DEFAULT_MUSIC_LLM_MODEL
    const embeddingModel = typeof body.embeddingModel === 'string' && body.embeddingModel.trim()
        ? body.embeddingModel.trim()
        : DEFAULT_MUSIC_EMBED_MODEL

    const result = musicEnricher.start({ mode, force, llmModel, embeddingModel })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/enrich/cancel', (c) => {
    const status = musicEnricher.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/acoustics', async (c) => {
    const body = await c.req.json<{ force?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const result = acousticAnalyzer.start({ force: Boolean(body.force) })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/acoustics/cancel', (c) => {
    const status = acousticAnalyzer.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/replaygain', async (c) => {
    const body = await c.req.json<{ force?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const result = replayGainAnalyzer.start({ force: Boolean(body.force) })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/replaygain/cancel', (c) => {
    const status = replayGainAnalyzer.cancel()
    return c.json({ status })
})

app.get('/api/settings/music/vocals/health', async (c) => {
    const health = await vocalAnalyzer.checkHealth()
    return c.json(health)
})

app.post('/api/settings/music/vocals', async (c) => {
    const body = await c.req.json<{ force?: unknown; threshold?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const threshold = typeof body.threshold === 'number' ? body.threshold : undefined
    const result = vocalAnalyzer.start({ force: Boolean(body.force), threshold })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/vocals/cancel', (c) => {
    const status = vocalAnalyzer.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/musicbrainz', async (c) => {
    const body = await c.req.json<{ force?: unknown }>().catch(() => ({} as Record<string, unknown>))
    const result = musicBrainzSyncer.start({ force: Boolean(body.force) })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/musicbrainz/cancel', (c) => {
    const status = musicBrainzSyncer.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/artwork/extract', async (c) => {
    const body = await c.req.json<{
        force?: unknown
        prewarmThumbnails?: unknown
    }>().catch(() => ({} as Record<string, unknown>))
    const result = artworkManager.start({
        force: Boolean(body.force),
        prewarmThumbnails: body.prewarmThumbnails === undefined ? true : Boolean(body.prewarmThumbnails),
    })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/artwork/cancel', (c) => {
    const status = artworkManager.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/artwork/fetch', async (c) => {
    const body = await c.req.json<{
        force?: unknown
        includeArtists?: unknown
        prewarmThumbnails?: unknown
    }>().catch(() => ({} as Record<string, unknown>))
    const result = artworkFetcher.start({
        force: Boolean(body.force),
        includeArtists: body.includeArtists === undefined ? true : Boolean(body.includeArtists),
        prewarmThumbnails: body.prewarmThumbnails === undefined ? true : Boolean(body.prewarmThumbnails),
    })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/artwork/fetch/cancel', (c) => {
    const status = artworkFetcher.cancel()
    return c.json({ status })
})

app.post('/api/settings/music/artwork/fetch-album', async (c) => {
    const body = await c.req.json<{ sampleFileId?: unknown }>().catch(() => ({} as Record<string, unknown>))
    if (typeof body.sampleFileId !== 'string' || !body.sampleFileId.trim()) {
        return c.json({ error: 'sampleFileId is required' }, 400)
    }
    const result = await artworkFetcher.fetchSingleAlbumBySampleFile(body.sampleFileId.trim())
    return c.json(result)
})

app.get('/api/settings/music/artwork/unfindable', async (c) => {
    const limitParam = Number(c.req.query('limit') || 100)
    const limit = Math.min(Math.max(Number.isFinite(limitParam) ? Math.trunc(limitParam) : 100, 1), 500)
    const albums = await artworkFetcher.getUnfindableAlbums(limit)
    return c.json({ albums })
})

// Phase 5.5: AI Cover Art Generation & Searchable Gallery
app.get('/api/settings/music/artwork/ai/health', async (c) => {
    const health = await artworkGenerator.checkHealth()
    return c.json(health)
})

app.post('/api/settings/music/artwork/ai/generate', async (c) => {
    const body = await c.req.json<{
        llmModel?: unknown
        force?: unknown
        limit?: unknown
        overlayText?: unknown
        watermark?: unknown
    }>().catch(() => ({} as Record<string, unknown>))

    const llmModel = typeof body.llmModel === 'string' && body.llmModel.trim()
        ? body.llmModel.trim()
        : DEFAULT_MUSIC_LLM_MODEL
    const parsedLimit = typeof body.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0
        ? Math.min(Math.trunc(body.limit), 500)
        : undefined

    const result = artworkGenerator.start({
        llmModel,
        force: Boolean(body.force),
        limit: parsedLimit,
        overlayText: body.overlayText === undefined ? true : Boolean(body.overlayText),
        watermark: body.watermark === undefined ? true : Boolean(body.watermark),
        prewarmThumbnails: true,
    })
    return c.json(result, result.started ? 202 : 409)
})

app.post('/api/settings/music/artwork/ai/cancel', (c) => {
    const status = artworkGenerator.cancel()
    return c.json({ status })
})

app.get('/api/settings/music/artwork/ai', async (c) => {
    const query = c.req.query('q') || ''
    const limitParam = Number(c.req.query('limit') || 60)
    const offsetParam = Number(c.req.query('offset') || 0)
    const limit = Math.min(Math.max(Number.isFinite(limitParam) ? Math.trunc(limitParam) : 60, 1), 200)
    const offset = Math.max(Number.isFinite(offsetParam) ? Math.trunc(offsetParam) : 0, 0)
    const result = await artworkGenerator.listAiArt({ query, limit, offset })
    return c.json(result)
})

app.post('/api/settings/music/artwork/ai/regenerate', async (c) => {
    const body = await c.req.json<{
        albumId?: unknown
        customPrompt?: unknown
        llmModel?: unknown
        overlayText?: unknown
        watermark?: unknown
    }>().catch(() => ({} as Record<string, unknown>))

    if (typeof body.albumId !== 'string' || !body.albumId.trim()) {
        return c.json({ error: 'albumId is required' }, 400)
    }

    try {
        const result = await artworkGenerator.regenerateAlbum({
            albumId: body.albumId.trim(),
            customPrompt: typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
            llmModel: typeof body.llmModel === 'string' ? body.llmModel : undefined,
            overlayText: body.overlayText === undefined ? true : Boolean(body.overlayText),
            watermark: body.watermark === undefined ? true : Boolean(body.watermark),
        })
        return c.json(result)
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return c.json({ error: message }, 500)
    }
})

app.delete('/api/settings/music/artwork/ai/:albumId', async (c) => {
    const albumId = c.req.param('albumId')
    const result = await artworkGenerator.removeAiArt(albumId)
    return c.json(result)
})

app.post('/api/settings/music/artwork/ai/:albumId/upload', async (c) => {
    const albumId = c.req.param('albumId')
    const formData = await c.req.formData().catch(() => null)
    const file = formData?.get('file')
    if (!(file instanceof File) || file.size === 0) {
        return c.json({ error: 'An image file is required in form field "file"' }, 400)
    }
    if (file.size > 15 * 1024 * 1024) {
        return c.json({ error: 'Image must be 15 MB or smaller' }, 400)
    }
    try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const result = await artworkGenerator.replaceWithUpload({
            albumId,
            bytes,
            mimeType: file.type || null,
        })
        return c.json(result)
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return c.json({ error: message }, 400)
    }
})

app.get('/api/settings/music/missing-art', async (c) => {
    const limitParam = Number(c.req.query('limit') || 100)
    const limit = Math.min(Math.max(Number.isFinite(limitParam) ? Math.trunc(limitParam) : 100, 1), 500)
    const albums = await musicEnricher.getMissingArtAlbums(limit)
    return c.json({ albums })
})
const statusSweepTimer = setInterval(() => {
    try {
        statusApi.sweep()
    } catch (error) {
        console.error('Status retention sweep failed:', error)
    }
}, 60000)
statusSweepTimer.unref()

function runScheduledScan() {
    void scanScheduler.tick().catch((error) => console.error('Scan scheduler failed:', error))
}
runScheduledScan()
const scanTimer = setInterval(runScheduledScan, 10000)
scanTimer.unref()

// Serve Static Frontend Assets (JS, CSS, images from Vite build)
app.use('/*', serveStatic({ root: './dist' }))

// SPA fallback: Vue Router resolves routes after serving the application shell.
app.get('*', serveStatic({ path: './dist/index.html' }))

export default {
    port: Number(process.env.PORT) || 3005,
    hostname: process.env.HOST || '0.0.0.0',
    idleTimeout: 120,
    maxRequestBodySize: DEFAULT_SHARE_MAX_FILE_BYTES + 10 * 1024 * 1024,
    fetch: app.fetch,
}