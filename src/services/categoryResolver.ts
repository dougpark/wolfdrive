import { and, asc, eq, isNull, ne, or } from 'drizzle-orm'
import { db } from '../db'
import {
    categoryRules,
    mediaDirectories,
    mediaFiles,
    type CategoryRuleMatchType,
    type CategorySource,
} from '../db/schema'

export interface RuleSpec {
    categoryId: string
    matchType: CategoryRuleMatchType
    pattern: string
    priority: number
}

export function normalizeCategorySlug(name: string): string {
    return name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
}

export function normalizeRulePattern(matchType: CategoryRuleMatchType, raw: string): string {
    const trimmed = raw.trim().toLowerCase()
    if (!trimmed) return ''
    if (matchType === 'extension') {
        return trimmed.replace(/^\.+/, '')
    }
    if (matchType === 'path_contains') {
        return trimmed
            .replace(/\\/g, '/')
            .split('/')
            .map((segment) => segment.trim())
            .filter(Boolean)
            .join('/')
    }
    const withoutWildcard = trimmed.replace(/\*+$/, '')
    if (!withoutWildcard) return ''
    return withoutWildcard.includes('/') ? withoutWildcard : `${withoutWildcard}/`
}

/**
 * Checks whether a file's folder path (excluding its filename) contains the
 * normalized pattern as an exact, case-insensitive sequence of path segments.
 */
export function folderPathMatchesSegments(filePath: string | null | undefined, normalizedPattern: string): boolean {
    if (!filePath || !normalizedPattern) return false
    const normalizedPath = filePath.replace(/\\/g, '/')
    const lastSlash = normalizedPath.lastIndexOf('/')
    if (lastSlash <= 0) return false

    const folderSegments = normalizedPath
        .slice(0, lastSlash)
        .split('/')
        .filter(Boolean)
        .map((segment) => segment.toLowerCase())
    const patternSegments = normalizedPattern.split('/').filter(Boolean)
    if (patternSegments.length === 0 || patternSegments.length > folderSegments.length) return false

    for (let i = 0; i <= folderSegments.length - patternSegments.length; i++) {
        let matched = true
        for (let j = 0; j < patternSegments.length; j++) {
            if (folderSegments[i + j] !== patternSegments[j]) {
                matched = false
                break
            }
        }
        if (matched) return true
    }

    return false
}

/**
 * Resolves a file's automatic category using WolfDrive's non-manual precedence:
 * 1. First matching folder-path segment rule ordered by priority ASC ('rule')
 * 2. Directory default category ('folder')
 * 3. First matching user-defined file-type rule ordered by priority ASC ('rule')
 * 4. Uncategorized (null)
 */
export function resolveAutoCategory(input: {
    defaultCategoryId: string | null | undefined
    rules: readonly RuleSpec[]
    extension: string
    mimeType: string | null | undefined
    filePath?: string | null | undefined
}): { categoryId: string | null; categorySource: Exclude<CategorySource, 'manual'> | null } {
    if (input.filePath) {
        for (const rule of input.rules) {
            if (rule.matchType === 'path_contains' && folderPathMatchesSegments(input.filePath, rule.pattern)) {
                return { categoryId: rule.categoryId, categorySource: 'rule' }
            }
        }
    }

    if (input.defaultCategoryId) {
        return { categoryId: input.defaultCategoryId, categorySource: 'folder' }
    }

    const ext = input.extension.trim().toLowerCase().replace(/^\.+/, '')
    const mime = (input.mimeType ?? '').trim().toLowerCase()

    for (const rule of input.rules) {
        if (rule.matchType === 'extension') {
            if (ext && ext === rule.pattern) {
                return { categoryId: rule.categoryId, categorySource: 'rule' }
            }
        } else if (rule.matchType === 'mime_prefix') {
            if (mime && mime.startsWith(rule.pattern)) {
                return { categoryId: rule.categoryId, categorySource: 'rule' }
            }
        }
    }

    return { categoryId: null, categorySource: null }
}

export async function getOrderedCategoryRules(userId: string): Promise<RuleSpec[]> {
    return db
        .select({
            categoryId: categoryRules.categoryId,
            matchType: categoryRules.matchType,
            pattern: categoryRules.pattern,
            priority: categoryRules.priority,
        })
        .from(categoryRules)
        .where(eq(categoryRules.userId, userId))
        .orderBy(asc(categoryRules.priority), asc(categoryRules.id))
}

/**
 * Applies directory defaults and file-type rules to existing files without
 * ever overwriting manually categorized files.
 */
export async function applyAutoCategoriesForUser(
    userId: string,
    options: { scope: 'uncategorized' | 'non_manual'; directoryId?: string },
): Promise<{ updatedCount: number; evaluatedCount: number }> {
    const [dirs, rules] = await Promise.all([
        db
            .select({ id: mediaDirectories.id, defaultCategoryId: mediaDirectories.defaultCategoryId })
            .from(mediaDirectories)
            .where(eq(mediaDirectories.userId, userId)),
        getOrderedCategoryRules(userId),
    ])

    const defaultByDir = new Map(dirs.map((d) => [d.id, d.defaultCategoryId ?? null]))
    const conditions = [eq(mediaFiles.userId, userId)]
    if (options.directoryId) {
        conditions.push(eq(mediaFiles.directoryId, options.directoryId))
    }
    if (options.scope === 'uncategorized') {
        conditions.push(isNull(mediaFiles.categoryId))
    } else {
        conditions.push(or(isNull(mediaFiles.categorySource), ne(mediaFiles.categorySource, 'manual'))!)
    }

    const rows = await db
        .select({
            id: mediaFiles.id,
            directoryId: mediaFiles.directoryId,
            path: mediaFiles.path,
            extension: mediaFiles.extension,
            mimeType: mediaFiles.mimeType,
            categoryId: mediaFiles.categoryId,
            categorySource: mediaFiles.categorySource,
        })
        .from(mediaFiles)
        .where(and(...conditions))

    let updatedCount = 0
    db.transaction((tx) => {
        for (const row of rows) {
            const resolved = resolveAutoCategory({
                defaultCategoryId: defaultByDir.get(row.directoryId) ?? null,
                rules,
                extension: row.extension,
                mimeType: row.mimeType,
                filePath: row.path,
            })
            if (resolved.categoryId === row.categoryId && resolved.categorySource === row.categorySource) {
                continue
            }
            tx.update(mediaFiles)
                .set({
                    categoryId: resolved.categoryId,
                    categorySource: resolved.categorySource,
                })
                .where(eq(mediaFiles.id, row.id))
                .run()
            updatedCount++
        }
    })

    return { updatedCount, evaluatedCount: rows.length }
}
