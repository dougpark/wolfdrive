import { readdir } from 'node:fs/promises'
import { join, extname, relative, basename } from 'node:path'
import { db } from '../db'
import { mediaDirectories, mediaFiles } from '../db/schema'
import { eq, inArray } from 'drizzle-orm'
import { appSettings } from '../db/schema'
import { getOrderedCategoryRules, resolveAutoCategory } from './categoryResolver'
import { extractAudioMetadataForIndex, type IndexedAudioMetadata } from './audioMetadata'

const EMPTY_AUDIO_METADATA: IndexedAudioMetadata = {
    audioTitle: null,
    audioArtist: null,
    audioAlbumArtist: null,
    audioAlbum: null,
    audioTrackNumber: null,
    audioDiscNumber: null,
    audioYear: null,
    audioDurationSec: null,
}

export const DEFAULT_IGNORES = ['.git/', 'node_modules/', '.DS_Store', '*.tmp']

// Helper to load current ignore patterns from DB
export async function getIgnorePatterns(): Promise<string[]> {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, 'ignore_patterns'))
    if (!row) return [...DEFAULT_IGNORES]
    const patterns: unknown = JSON.parse(row.value)
    if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== 'string')) throw new Error('Invalid stored ignore rules')
    return patterns
}

export function shouldIgnore(relativePath: string, filename: string, patterns: string[], rootPath?: string): boolean {
    const rootRelativePath = rootPath ? `${basename(rootPath)}/${relativePath}` : relativePath
    for (const pattern of patterns) {
        const trimmed = pattern.trim()
        if (!trimmed || trimmed.startsWith('#')) continue

        // Folder ignore rule (e.g., node_modules/ or cache/)
        if (trimmed.endsWith('/')) {
            const dirName = trimmed.slice(0, -1)
            if (rootRelativePath.includes(`/${dirName}/`) || rootRelativePath.startsWith(`${dirName}/`) || filename === dirName) {
                return true
            }
        }

        // Glob wildcard pattern matching (e.g., *.tmp, *.log, .DS_Store)
        const glob = new Bun.Glob(trimmed)
        if (glob.match(filename) || glob.match(relativePath)
            || (!trimmed.includes('/') && rootRelativePath.split('/').some((part) => glob.match(part)))) {
            return true
        }
    }
    return false
}


export function getMediaCategory(mimeType: string, ext: string): string {
    if (mimeType.startsWith('image/')) return 'image'
    if (mimeType.startsWith('video/')) return 'video'
    if (mimeType.startsWith('audio/')) return 'audio'
    if (mimeType.includes('pdf') || ext === 'pdf') return 'pdf' // Isolated PDF category
    if (mimeType.includes('epub') || ext === 'epub') return 'epub' // Isolated EPUB category
    if (['mobi', 'txt', 'md', 'doc', 'docx'].includes(ext)) return 'document'
    return 'other'
}

export async function scanDirectory(directoryId: string): Promise<{ indexed: number; skipped: number; pruned: number }> {
    const ignorePatterns = await getIgnorePatterns()

    const [dir] = await db.select().from(mediaDirectories).where(eq(mediaDirectories.id, directoryId))
    if (!dir || !dir.enabled) return { indexed: 0, skipped: 0, pruned: 0 }

    const rules = await getOrderedCategoryRules(dir.userId)

    let indexedCount = 0
    let skippedCount = 0
    // Paths seen on disk this scan; anything indexed under this directory but absent here is stale.
    const visitedPaths = new Set<string>()

    try {
        // Fast native recursive directory traversal
        const entries = await readdir(dir.path, { recursive: true, withFileTypes: true })

        for (const entry of entries) {
            if (!entry.isFile()) continue

            // Ignore hidden dotfiles and system files (.DS_Store, .git, etc.)
            if (entry.name.startsWith('.')) continue

            const parent = entry.parentPath ?? (entry as { path?: string }).path ?? dir.path
            const absolutePath = join(parent, entry.name)
            visitedPaths.add(absolutePath)

            const relPath = relative(dir.path, absolutePath)

            // Skip sidecar Markdown attachments folders inside Inbox Imports so images aren't double-indexed
            if (dir.label === 'Inbox Imports' && relPath.replace(/\\/g, '/').split('/').includes('attachments')) {
                skippedCount++
                continue
            }

            // Check ignore list
            if (shouldIgnore(relPath, entry.name, ignorePatterns, dir.path)) {
                skippedCount++
                continue
            }

            const file = Bun.file(absolutePath)

            const exists = await file.exists()
            if (!exists) continue

            const size = file.size
            const mtime = file.lastModified
            const mimeType = file.type || 'application/octet-stream'
            const ext = extname(entry.name).toLowerCase().replace('.', '')
            const category = getMediaCategory(mimeType, ext)
            const autoCategory = resolveAutoCategory({
                defaultCategoryId: dir.defaultCategoryId,
                rules,
                extension: ext,
                mimeType,
                filePath: absolutePath,
            })

            // Check if file already indexed with exact mtime & size
            const [existing] = await db
                .select()
                .from(mediaFiles)
                .where(eq(mediaFiles.path, absolutePath))

            if (existing && existing.mtimeMs === mtime && existing.sizeBytes === size) {
                const backfill: Record<string, unknown> = {}
                // Re-evaluate automatic category on rescan for all non-manual files;
                // never overwrite manually categorized files.
                if (
                    existing.categorySource !== 'manual' &&
                    (existing.categoryId !== autoCategory.categoryId || existing.categorySource !== autoCategory.categorySource)
                ) {
                    backfill.categoryId = autoCategory.categoryId
                    backfill.categorySource = autoCategory.categorySource
                }
                // Backfill audio tag metadata for audio files indexed before audio metadata columns existed.
                if (category === 'audio' && existing.audioTitle === null) {
                    Object.assign(backfill, await extractAudioMetadataForIndex(absolutePath, relPath, entry.name))
                }
                if (Object.keys(backfill).length > 0) {
                    await db
                        .update(mediaFiles)
                        .set(backfill)
                        .where(eq(mediaFiles.id, existing.id))
                }
                skippedCount++
                continue
            }

            const keepExistingCategory = existing?.categorySource === 'manual'
            const nextCategoryId = keepExistingCategory ? existing.categoryId : autoCategory.categoryId
            const nextCategorySource = keepExistingCategory ? existing.categorySource : autoCategory.categorySource
            const audioMeta = category === 'audio'
                ? await extractAudioMetadataForIndex(absolutePath, relPath, entry.name)
                : EMPTY_AUDIO_METADATA

            const record = {
                id: `file_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                directoryId: dir.id,
                userId: dir.userId,
                path: absolutePath,
                relativePath: relPath,
                filename: entry.name,
                extension: ext,
                mimeType,
                mediaCategory: category,
                categoryId: nextCategoryId,
                categorySource: nextCategorySource,
                ...audioMeta,
                sizeBytes: size,
                mtimeMs: mtime,
                indexedAt: new Date().toISOString(),
            }

            await db
                .insert(mediaFiles)
                .values(record)
                .onConflictDoUpdate({
                    target: mediaFiles.path,
                    set: {
                        sizeBytes: size,
                        mtimeMs: mtime,
                        mimeType,
                        mediaCategory: category,
                        categoryId: nextCategoryId,
                        categorySource: nextCategorySource,
                        ...audioMeta,
                        indexedAt: new Date().toISOString(),
                        aiSummary: null,
                        aiTags: null,
                        aiModel: null,
                        aiIndexedMtimeMs: null,
                    },
                })

            indexedCount++
        }

        // Update last scanned timestamp on directory
        await db
            .update(mediaDirectories)
            .set({ lastScannedAt: new Date().toISOString() })
            .where(eq(mediaDirectories.id, dir.id))

    } catch (err) {
        console.error(`[Scanner Error] Failed scanning path: ${dir.path}`, err)
        throw err
    }

    // Prune rows whose file no longer exists at its indexed path (moved/renamed/deleted on disk).
    const existingRows = await db
        .select({ id: mediaFiles.id, path: mediaFiles.path })
        .from(mediaFiles)
        .where(eq(mediaFiles.directoryId, dir.id))
    const staleIds = existingRows.filter((row) => !visitedPaths.has(row.path)).map((row) => row.id)
    if (staleIds.length) {
        await db.delete(mediaFiles).where(inArray(mediaFiles.id, staleIds))
    }

    return { indexed: indexedCount, skipped: skippedCount, pruned: staleIds.length }
}

export async function scanAllUserDirectories(userId: string) {
    const dirs = await db.select().from(mediaDirectories).where(eq(mediaDirectories.userId, userId))
    let totalIndexed = 0
    let totalSkipped = 0
    let totalPruned = 0

    for (const dir of dirs) {
        const result = await scanDirectory(dir.id)
        totalIndexed += result.indexed
        totalSkipped += result.skipped
        totalPruned += result.pruned
    }

    return { totalIndexed, totalSkipped, totalPruned }
}