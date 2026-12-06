import { and, eq, isNull, not, or, sql, type SQL } from 'drizzle-orm'
import { audioProfiles, categories, entityArtwork, fileTags, mediaFiles, tags } from '../db/schema'

export type SearchField = 'tag' | 'ext' | 'cat' | 'path' | 'name' | 'artist' | 'album' | 'art' | 'vocals' | 'instrumental'

export type SearchNode =
    | { type: 'term'; value: string }
    | { type: 'field'; field: SearchField; value: string }
    | { type: 'not'; child: SearchNode }
    | { type: 'and'; children: SearchNode[] }
    | { type: 'or'; children: SearchNode[] }

type Token =
    | { kind: 'LPAREN' }
    | { kind: 'RPAREN' }
    | { kind: 'AND' }
    | { kind: 'OR' }
    | { kind: 'NOT' }
    | { kind: 'TERM'; value: string }
    | { kind: 'FIELD'; field: SearchField; value: string }

const FIELD_ALIASES: Record<string, SearchField> = {
    tag: 'tag',
    ext: 'ext',
    type: 'ext',
    cat: 'cat',
    category: 'cat',
    path: 'path',
    in: 'path',
    name: 'name',
    artist: 'artist',
    album: 'album',
    art: 'art',
    cover: 'art',
    vocals: 'vocals',
    vocal: 'vocals',
    instrumental: 'instrumental',
}

function readQuoted(input: string, start: number): { value: string; next: number } {
    let value = ''
    let i = start + 1 // skip opening quote
    while (i < input.length) {
        const ch = input[i]!
        if (ch === '\\' && i + 1 < input.length && (input[i + 1] === '"' || input[i + 1] === '\\')) {
            value += input[i + 1]
            i += 2
            continue
        }
        if (ch === '"') {
            return { value, next: i + 1 }
        }
        value += ch
        i++
    }
    return { value, next: i }
}

function readWord(input: string, start: number): { value: string; next: number } {
    let i = start
    while (i < input.length && !/[\s()"]/.test(input[i]!)) {
        i++
    }
    return { value: input.slice(start, i), next: i }
}

export function tokenizeSearchQuery(input: string): Token[] {
    const tokens: Token[] = []
    let i = 0

    while (i < input.length) {
        const ch = input[i]!

        if (/\s/.test(ch)) {
            i++
            continue
        }
        if (ch === '(') {
            tokens.push({ kind: 'LPAREN' })
            i++
            continue
        }
        if (ch === ')') {
            tokens.push({ kind: 'RPAREN' })
            i++
            continue
        }

        // Prefix '-' negates the immediately following term, quoted phrase, group, or field qualifier.
        // A bare '-' followed by whitespace or ')' is treated as a literal term.
        if (ch === '-' && i + 1 < input.length && !/[\s)]/.test(input[i + 1]!)) {
            tokens.push({ kind: 'NOT' })
            i++
            continue
        }

        if (ch === '"') {
            const { value, next } = readQuoted(input, i)
            i = next
            if (value.length > 0) {
                tokens.push({ kind: 'TERM', value })
            }
            continue
        }

        const { value: raw, next } = readWord(input, i)
        i = next

        if (raw === 'AND') {
            tokens.push({ kind: 'AND' })
            continue
        }
        if (raw === 'OR') {
            tokens.push({ kind: 'OR' })
            continue
        }
        if (raw === 'NOT') {
            tokens.push({ kind: 'NOT' })
            continue
        }

        const colonIdx = raw.indexOf(':')
        if (colonIdx > 0) {
            const fieldKey = raw.slice(0, colonIdx).toLowerCase()
            const field = FIELD_ALIASES[fieldKey]
            if (field) {
                let fieldValue = raw.slice(colonIdx + 1)
                if (fieldValue === '' && i < input.length && input[i] === '"') {
                    const quoted = readQuoted(input, i)
                    fieldValue = quoted.value
                    i = quoted.next
                }
                if (fieldValue.length > 0) {
                    tokens.push({ kind: 'FIELD', field, value: fieldValue })
                }
                continue
            }
        }

        if (raw.length > 0) {
            tokens.push({ kind: 'TERM', value: raw })
        }
    }

    return tokens
}

/**
 * Parse a Google/GitHub-style boolean search query into an AST.
 * Precedence: parentheses > NOT / - > AND (explicit or implicit) > OR.
 * Designed to be forgiving on incomplete input while the user is typing.
 */
export function parseSearchQuery(input: string): SearchNode | null {
    const tokens = tokenizeSearchQuery(input)
    let pos = 0

    const peek = () => tokens[pos]
    const consume = () => tokens[pos++]

    function canStartPrimary(tok: Token | undefined): boolean {
        return tok !== undefined && (
            tok.kind === 'TERM' ||
            tok.kind === 'FIELD' ||
            tok.kind === 'NOT' ||
            tok.kind === 'LPAREN'
        )
    }

    function parseOr(): SearchNode | null {
        const left = parseAnd()
        if (!left) return null
        const items: SearchNode[] = [left]

        while (peek()?.kind === 'OR') {
            consume()
            const right = parseAnd()
            if (right) items.push(right)
        }

        return items.length === 1 ? items[0]! : { type: 'or', children: items }
    }

    function parseAnd(): SearchNode | null {
        const first = parseNot()
        if (!first) return null
        const items: SearchNode[] = [first]

        while (pos < tokens.length) {
            if (peek()?.kind === 'AND') {
                consume()
                const next = parseNot()
                if (next) items.push(next)
                continue
            }
            if (canStartPrimary(peek())) {
                const next = parseNot()
                if (next) items.push(next)
                continue
            }
            break
        }

        return items.length === 1 ? items[0]! : { type: 'and', children: items }
    }

    function parseNot(): SearchNode | null {
        if (peek()?.kind === 'NOT') {
            consume()
            const child = parseNot()
            return child ? { type: 'not', child } : null
        }
        return parsePrimary()
    }

    function parsePrimary(): SearchNode | null {
        const tok = peek()
        if (!tok) return null

        if (tok.kind === 'LPAREN') {
            consume()
            const inner = parseOr()
            if (peek()?.kind === 'RPAREN') consume()
            return inner
        }
        if (tok.kind === 'TERM') {
            consume()
            return { type: 'term', value: tok.value }
        }
        if (tok.kind === 'FIELD') {
            consume()
            return { type: 'field', field: tok.field, value: tok.value }
        }
        return null
    }

    // Parse all top-level expressions, skipping stray closing parens or leading operators.
    const roots: SearchNode[] = []
    while (pos < tokens.length) {
        const startPos = pos
        const node = parseOr()
        if (node) {
            roots.push(node)
        } else if (pos === startPos) {
            // Skip stray RPAREN / OR / AND / trailing NOT
            pos++
        }
    }

    if (roots.length === 0) return null
    return roots.length === 1 ? roots[0]! : { type: 'and', children: roots }
}

function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&')
}

function likePattern(value: string): string {
    return `%${escapeLike(value)}%`
}

function compileNode(userId: string, node: SearchNode): SQL {
    switch (node.type) {
        case 'term': {
            const pattern = likePattern(node.value)
            // Use COALESCE on nullable ai_summary so NOT(...) never evaluates to NULL in SQLite.
            return or(
                sql`${mediaFiles.filename} LIKE ${pattern} ESCAPE '\\'`,
                sql`${mediaFiles.relativePath} LIKE ${pattern} ESCAPE '\\'`,
                sql`${mediaFiles.path} LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(${mediaFiles.aiSummary}, '') LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(${mediaFiles.audioTitle}, '') LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(${mediaFiles.audioArtist}, '') LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(${mediaFiles.audioAlbum}, '') LIKE ${pattern} ESCAPE '\\'`,
                sql`EXISTS (SELECT 1 FROM json_each(${mediaFiles.aiTags}) WHERE json_each.value LIKE ${pattern} ESCAPE '\\')`,
                sql`EXISTS (
                    SELECT 1 FROM ${fileTags}
                    INNER JOIN ${tags} ON ${tags.id} = ${fileTags.tagId}
                    WHERE ${fileTags.fileId} = ${mediaFiles.id}
                      AND ${tags.userId} = ${userId}
                      AND (${tags.name} LIKE ${pattern} ESCAPE '\\' OR ${tags.slug} LIKE ${pattern} ESCAPE '\\')
                )`,
            )!
        }

        case 'field': {
            const val = node.value.trim()
            switch (node.field) {
                case 'tag': {
                    const lower = val.toLowerCase()
                    return sql`EXISTS (
                        SELECT 1 FROM ${fileTags}
                        INNER JOIN ${tags} ON ${tags.id} = ${fileTags.tagId}
                        WHERE ${fileTags.fileId} = ${mediaFiles.id}
                          AND ${tags.userId} = ${userId}
                          AND (lower(${tags.name}) = ${lower} OR lower(${tags.slug}) = ${lower})
                    )`
                }
                case 'ext': {
                    const ext = val.replace(/^\.+/, '').toLowerCase()
                    return eq(sql`lower(${mediaFiles.extension})`, ext)
                }
                case 'cat': {
                    const lower = val.toLowerCase()
                    if (lower === 'uncategorized' || lower === 'none') {
                        return isNull(mediaFiles.categoryId)
                    }
                    return sql`EXISTS (
                        SELECT 1 FROM ${categories}
                        WHERE ${categories.id} = ${mediaFiles.categoryId}
                          AND ${categories.userId} = ${userId}
                          AND (lower(${categories.name}) = ${lower} OR lower(${categories.slug}) = ${lower})
                    )`
                }
                case 'path': {
                    const pattern = likePattern(val)
                    return or(
                        sql`${mediaFiles.relativePath} LIKE ${pattern} ESCAPE '\\'`,
                        sql`${mediaFiles.path} LIKE ${pattern} ESCAPE '\\'`,
                    )!
                }
                case 'name': {
                    const pattern = likePattern(val)
                    return sql`${mediaFiles.filename} LIKE ${pattern} ESCAPE '\\'`
                }
                case 'artist': {
                    const pattern = likePattern(val)
                    return or(
                        sql`COALESCE(${mediaFiles.audioArtist}, '') LIKE ${pattern} ESCAPE '\\'`,
                        sql`COALESCE(${mediaFiles.audioAlbumArtist}, '') LIKE ${pattern} ESCAPE '\\'`,
                    )!
                }
                case 'album': {
                    const pattern = likePattern(val)
                    return sql`COALESCE(${mediaFiles.audioAlbum}, '') LIKE ${pattern} ESCAPE '\\'`
                }
                case 'art': {
                    const lower = val.toLowerCase()
                    if (lower === 'missing' || lower === 'none') {
                        return sql`NOT EXISTS (
                            SELECT 1 FROM ${entityArtwork}
                            WHERE ${entityArtwork.entityType} = 'track'
                              AND ${entityArtwork.entityId} = ${mediaFiles.id}
                              AND ${entityArtwork.role} = 'cover'
                        )`
                    }
                    if (lower === 'any' || lower === 'has' || lower === 'present') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${entityArtwork}
                            WHERE ${entityArtwork.entityType} = 'track'
                              AND ${entityArtwork.entityId} = ${mediaFiles.id}
                              AND ${entityArtwork.role} = 'cover'
                        )`
                    }
                    if (lower === 'online' || lower === 'fetched') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${entityArtwork}
                            WHERE ${entityArtwork.entityType} = 'track'
                              AND ${entityArtwork.entityId} = ${mediaFiles.id}
                              AND ${entityArtwork.role} = 'cover'
                              AND lower(${entityArtwork.source}) IN ('coverartarchive', 'itunes', 'deezer', 'fanart')
                        )`
                    }
                    if (lower === 'local') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${entityArtwork}
                            WHERE ${entityArtwork.entityType} = 'track'
                              AND ${entityArtwork.entityId} = ${mediaFiles.id}
                              AND ${entityArtwork.role} = 'cover'
                              AND lower(${entityArtwork.source}) IN ('embedded', 'folder')
                        )`
                    }
                    return sql`EXISTS (
                        SELECT 1 FROM ${entityArtwork}
                        WHERE ${entityArtwork.entityType} = 'track'
                          AND ${entityArtwork.entityId} = ${mediaFiles.id}
                          AND ${entityArtwork.role} = 'cover'
                          AND lower(${entityArtwork.source}) = ${lower}
                    )`
                }
                case 'vocals': {
                    const lower = val.toLowerCase()
                    if (lower === 'no' || lower === 'false' || lower === 'none' || lower === 'instrumental' || lower === '0') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} = 1
                        )`
                    }
                    if (lower === 'yes' || lower === 'true' || lower === 'vocal' || lower === 'vocals' || lower === '1') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} = 0
                        )`
                    }
                    if (lower === 'unknown' || lower === 'unanalyzed' || lower === 'missing') {
                        return sql`(${mediaFiles.mediaCategory} = 'audio' AND NOT EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} IS NOT NULL
                        ))`
                    }
                    if (lower === 'any' || lower === 'analyzed') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} IS NOT NULL
                        )`
                    }
                    return sql`0 = 1`
                }
                case 'instrumental': {
                    const lower = val.toLowerCase()
                    if (lower === 'yes' || lower === 'true' || lower === '1') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} = 1
                        )`
                    }
                    if (lower === 'no' || lower === 'false' || lower === '0') {
                        return sql`EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} = 0
                        )`
                    }
                    if (lower === 'unknown' || lower === 'unanalyzed' || lower === 'missing') {
                        return sql`(${mediaFiles.mediaCategory} = 'audio' AND NOT EXISTS (
                            SELECT 1 FROM ${audioProfiles}
                            WHERE ${audioProfiles.fileId} = ${mediaFiles.id}
                              AND ${audioProfiles.isInstrumental} IS NOT NULL
                        ))`
                    }
                    return sql`0 = 1`
                }
            }
        }

        case 'not':
            return not(compileNode(userId, node.child))

        case 'and':
            return and(...node.children.map((child) => compileNode(userId, child)))!

        case 'or':
            return or(...node.children.map((child) => compileNode(userId, child)))!
    }
}

export function buildSearchCondition(userId: string, query: string | null | undefined): SQL | null {
    const trimmed = query?.trim()
    if (!trimmed) return null
    const ast = parseSearchQuery(trimmed)
    if (!ast) return null
    return compileNode(userId, ast)
}

export function buildCombinedSearchCondition(
    userId: string,
    defaultFilter: string | null | undefined,
    search: string | null | undefined,
): SQL | undefined {
    const defaultCondition = buildSearchCondition(userId, defaultFilter)
    const searchCondition = buildSearchCondition(userId, search)
    return and(defaultCondition ?? undefined, searchCondition ?? undefined)
}
