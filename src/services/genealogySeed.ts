import { randomUUID } from 'node:crypto'
import { parse } from 'csv-parse/sync'
import { eq } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import {
    genealogyParentChild,
    genealogyPeople,
    genealogyStories,
    genealogyStoryPeople,
    genealogyUnions,
} from '../db/schema'
import type { ParsedPartialDate, UnionStatus, UnionType } from '../types/genealogy'
import { inferLivingStatus, parsePartialDate } from './genealogyDates'

type DbClient = typeof defaultDb

export interface ParsedPersonName {
    displayName: string
    givenName: string | null
    middleName: string | null
    surname: string | null
    maidenName: string | null
    nickname: string | null
}

export interface SeedGenealogyOptions {
    referenceYear?: number
    additive?: boolean
}

export interface SeedGenealogySummary {
    peopleCount: number
    insertedPeopleCount: number
    skippedExistingPeopleCount: number
    unionsCount: number
    parentChildCount: number
    storiesCount: number
    resolvedAliases: Array<{ from: string; to: string }>
    unresolvedRefs: Array<{ personKey: string; field: string; target: string }>
}

interface RawCsvPersonRow {
    personKey: string
    fullName: string
    birthDateRaw: string
    deathDateRaw: string
    parent1Raw: string
    parent2Raw: string
    spouseIdsRaw: string[]
    marriageDateRaw: string
    location: string | null
    notes: string | null
    story: string | null
}

interface NormalizedUnionDraft {
    externalKey: string
    partnerAKey: string
    partnerBKey: string
    unionType: UnionType
    status: UnionStatus
    startDate: ParsedPartialDate
    endDate: ParsedPartialDate
    location: string | null
    notes: string | null
}

export function parsePersonName(rawFullName: string): ParsedPersonName {
    const displayName = rawFullName.trim().replace(/\s+/g, ' ')
    if (!displayName) {
        return {
            displayName: 'Unknown',
            givenName: null,
            middleName: null,
            surname: null,
            maidenName: null,
            nickname: null,
        }
    }

    let working = displayName
    let maidenName: string | null = null
    let nickname: string | null = null

    // Trailing parenthetical e.g. "Mary Elizabeth Park (Guenzel)" or "Mary (Guenzel)"
    const trailingParen = working.match(/\s*\(([^)]+)\)\s*$/)
    if (trailingParen && trailingParen[1]) {
        maidenName = trailingParen[1].trim() || null
        working = working.slice(0, trailingParen.index).trim()
    }

    // Inline parenthetical e.g. "Kamahri Ray (Kam) Sneed"
    const inlineParen = working.match(/\s*\(([^)]+)\)\s*/)
    if (inlineParen && inlineParen[1]) {
        nickname = inlineParen[1].trim() || null
        working = working.replace(inlineParen[0], ' ').replace(/\s+/g, ' ').trim()
    }

    const tokens = working.split(' ').filter(Boolean)

    if (tokens.length === 0) {
        return {
            displayName,
            givenName: null,
            middleName: null,
            surname: maidenName,
            maidenName: null,
            nickname,
        }
    }

    if (tokens.length === 1) {
        // e.g. "Mary (Guenzel)" -> givenName: Mary, surname: Guenzel
        if (maidenName) {
            return {
                displayName,
                givenName: tokens[0] ?? null,
                middleName: null,
                surname: maidenName,
                maidenName: null,
                nickname,
            }
        }
        return {
            displayName,
            givenName: tokens[0] ?? null,
            middleName: null,
            surname: null,
            maidenName: null,
            nickname,
        }
    }

    const givenName = tokens[0] ?? null
    const surname = tokens[tokens.length - 1] ?? null
    const middleTokens = tokens.slice(1, -1)
    const middleName = middleTokens.length > 0 ? middleTokens.join(' ') : null

    return {
        displayName,
        givenName,
        middleName,
        surname,
        maidenName,
        nickname,
    }
}

function extractDivorceInfo(notes: string | null): { isDivorced: boolean; endDate: ParsedPartialDate } {
    if (!notes) {
        return { isDivorced: false, endDate: { date: null, precision: 'unknown', year: null } }
    }
    const isDivorced = /\bdivorced\b/i.test(notes)
    if (!isDivorced) {
        return { isDivorced: false, endDate: { date: null, precision: 'unknown', year: null } }
    }

    // Look for a date token after "divorced", e.g. "Divorced Mark 9/18/1994" or "Divorced 1994-09-18"
    const dateMatch = notes.match(/\b(\d{4}-\d{1,2}-\d{1,2}|\d{4}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}\/\d{4}|\d{4})\b/)
    const endDate = dateMatch ? parsePartialDate(dateMatch[1]) : parsePartialDate(null)
    return { isDivorced: true, endDate }
}

function extractMarriageDateFromNotes(notes: string | null): ParsedPartialDate {
    if (!notes || !/\bmarried\b/i.test(notes)) {
        return { date: null, precision: 'unknown', year: null }
    }
    const dateMatch = notes.match(/\b(\d{4}-\d{1,2}-\d{1,2}|\d{4}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}\/\d{4}|\d{4})\b/)
    return dateMatch ? parsePartialDate(dateMatch[1]) : parsePartialDate(null)
}

function splitIdList(raw: string): string[] {
    if (!raw.trim()) return []
    return raw
        .split(/[,;|]/)
        .map((part) => part.trim())
        .filter(Boolean)
}

function canonicalUnionKey(keyA: string, keyB: string): [string, string, string] {
    const [first, second] = keyA < keyB ? [keyA, keyB] : [keyB, keyA]
    return [first, second, `union:${first}::${second}`]
}

function slugify(value: string): string {
    return (
        value
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 80) || 'story'
    )
}

export function parseGenealogyCsv(csvText: string): RawCsvPersonRow[] {
    const records = parse(csvText, {
        bom: true,
        columns: true,
        skip_empty_lines: true,
        trim: true,
        relax_column_count: true,
    }) as Array<Record<string, string>>

    const rows: RawCsvPersonRow[] = []

    for (const record of records) {
        const personKey = (record['Person ID'] ?? '').trim()
        const fullName = (record['Full Name'] ?? '').trim()

        // Skip visual separator rows (e.g. ",,,,,,,,,,,")
        if (!personKey && !fullName) continue
        if (!personKey) continue

        rows.push({
            personKey,
            fullName: fullName || personKey,
            birthDateRaw: (record['Birth Date'] ?? '').trim(),
            deathDateRaw: (record['Death Date'] ?? '').trim(),
            parent1Raw: (record['Parent 1 ID'] ?? '').trim(),
            parent2Raw: (record['Parent 2 ID'] ?? '').trim(),
            spouseIdsRaw: splitIdList(record['Spouse ID(s)'] ?? ''),
            marriageDateRaw: (record['Marriage Date'] ?? '').trim(),
            location: (record['Location'] ?? '').trim() || null,
            notes: (record['Notes'] ?? '').trim() || null,
            story: (record['Story'] ?? '').trim() || null,
        })
    }

    return rows
}

function buildAliasResolver(knownKeys: Set<string>) {
    // Map lowercase key -> canonical key, and base-without-trailing-year -> matching keys
    const lowerMap = new Map<string, string>()
    const baseMap = new Map<string, string[]>()

    for (const key of knownKeys) {
        lowerMap.set(key.toLowerCase(), key)
        const base = key.replace(/\d{4}$/, '').toLowerCase()
        const list = baseMap.get(base) ?? []
        list.push(key)
        baseMap.set(base, list)
    }

    const resolvedAliases = new Map<string, string>()

    function resolve(rawKey: string): string | null {
        const trimmed = rawKey.trim()
        if (!trimmed) return null
        if (knownKeys.has(trimmed)) return trimmed

        const ciMatch = lowerMap.get(trimmed.toLowerCase())
        if (ciMatch) {
            resolvedAliases.set(trimmed, ciMatch)
            return ciMatch
        }

        // e.g. "GaleGibson1958" -> "GaleGibson" when stripping trailing year uniquely matches a known person
        const stripped = trimmed.replace(/\d{4}$/, '').toLowerCase()
        const candidates = baseMap.get(stripped)
        if (candidates && candidates.length === 1 && candidates[0]) {
            resolvedAliases.set(trimmed, candidates[0])
            return candidates[0]
        }

        return null
    }

    return {
        resolve,
        getAliases: () =>
            Array.from(resolvedAliases.entries()).map(([from, to]) => ({ from, to })),
    }
}

export function seedGenealogyFromCsv(
    dbClient: DbClient,
    csvText: string,
    referenceYearOrOptions: number | SeedGenealogyOptions = {},
): SeedGenealogySummary {
    const options: SeedGenealogyOptions =
        typeof referenceYearOrOptions === 'number'
            ? { referenceYear: referenceYearOrOptions }
            : referenceYearOrOptions
    const referenceYear = options.referenceYear ?? new Date().getUTCFullYear()
    const additive = options.additive ?? false

    const rawRows = parseGenealogyCsv(csvText)
    const knownKeys = new Set(rawRows.map((row) => row.personKey))

    // In additive mode, also resolve parent/spouse references against people already in the DB.
    const existingDbPeopleByKey = new Map<
        string,
        { id: string; livingStatus: ReturnType<typeof inferLivingStatus> }
    >()
    if (additive) {
        const existingRows = dbClient
            .select({
                id: genealogyPeople.id,
                externalKey: genealogyPeople.externalKey,
                livingStatus: genealogyPeople.livingStatus,
            })
            .from(genealogyPeople)
            .all()
        for (const existing of existingRows) {
            if (!existing.externalKey) continue
            knownKeys.add(existing.externalKey)
            existingDbPeopleByKey.set(existing.externalKey, {
                id: existing.id,
                livingStatus: existing.livingStatus,
            })
        }
    }

    const aliasResolver = buildAliasResolver(knownKeys)
    const unresolvedRefs: SeedGenealogySummary['unresolvedRefs'] = []

    const personByKey = new Map<
        string,
        {
            row: RawCsvPersonRow
            birth: ParsedPartialDate
            death: ParsedPartialDate
            livingStatus: ReturnType<typeof inferLivingStatus>
        }
    >()

    for (const row of rawRows) {
        const birth = parsePartialDate(row.birthDateRaw)
        const death = parsePartialDate(row.deathDateRaw)
        const livingStatus = inferLivingStatus(birth.year, death.year, referenceYear)
        personByKey.set(row.personKey, { row, birth, death, livingStatus })
    }

    // Build normalized unions from explicit spouse references
    const unionDrafts = new Map<string, NormalizedUnionDraft>()

    for (const row of rawRows) {
        for (const rawSpouseKey of row.spouseIdsRaw) {
            const spouseKey = aliasResolver.resolve(rawSpouseKey)
            if (!spouseKey) {
                unresolvedRefs.push({
                    personKey: row.personKey,
                    field: 'Spouse ID(s)',
                    target: rawSpouseKey,
                })
                continue
            }
            if (spouseKey === row.personKey) continue

            const [partnerAKey, partnerBKey, externalKey] = canonicalUnionKey(row.personKey, spouseKey)
            const existing = unionDrafts.get(externalKey)

            const parsedMarriage =
                parsePartialDate(row.marriageDateRaw).date !== null
                    ? parsePartialDate(row.marriageDateRaw)
                    : extractMarriageDateFromNotes(row.notes)
            const divorce = extractDivorceInfo(row.notes)

            if (!existing) {
                unionDrafts.set(externalKey, {
                    externalKey,
                    partnerAKey,
                    partnerBKey,
                    unionType: 'marriage',
                    status: divorce.isDivorced ? 'divorced' : 'unknown',
                    startDate: parsedMarriage,
                    endDate: divorce.endDate,
                    location: row.location,
                    notes: divorce.isDivorced ? row.notes : null,
                })
            } else {
                if (!existing.startDate.date && parsedMarriage.date) {
                    existing.startDate = parsedMarriage
                }
                if (divorce.isDivorced) {
                    existing.status = 'divorced'
                    if (!existing.endDate.date && divorce.endDate.date) {
                        existing.endDate = divorce.endDate
                    }
                    if (!existing.notes && row.notes) {
                        existing.notes = row.notes
                    }
                }
                if (!existing.location && row.location) {
                    existing.location = row.location
                }
            }
        }
    }

    // Collect parent-child edges and infer coparent unions when two parents share a child
    const parentChildEdges: Array<{ parentKey: string; childKey: string; unionExternalKey: string | null }> = []

    for (const row of rawRows) {
        const resolvedParents: string[] = []
        for (const [field, rawParentKey] of [
            ['Parent 1 ID', row.parent1Raw],
            ['Parent 2 ID', row.parent2Raw],
        ] as const) {
            if (!rawParentKey) continue
            const parentKey = aliasResolver.resolve(rawParentKey)
            if (!parentKey) {
                unresolvedRefs.push({ personKey: row.personKey, field, target: rawParentKey })
                continue
            }
            if (parentKey === row.personKey) continue
            if (!resolvedParents.includes(parentKey)) {
                resolvedParents.push(parentKey)
            }
        }

        let unionExternalKey: string | null = null
        if (resolvedParents.length === 2 && resolvedParents[0] && resolvedParents[1]) {
            const [partnerAKey, partnerBKey, externalKey] = canonicalUnionKey(
                resolvedParents[0],
                resolvedParents[1],
            )
            unionExternalKey = externalKey
            if (!unionDrafts.has(externalKey)) {
                unionDrafts.set(externalKey, {
                    externalKey,
                    partnerAKey,
                    partnerBKey,
                    unionType: 'coparent',
                    status: 'unknown',
                    startDate: { date: null, precision: 'unknown', year: null },
                    endDate: { date: null, precision: 'unknown', year: null },
                    location: row.location,
                    notes: null,
                })
            }
        }

        for (const parentKey of resolvedParents) {
            parentChildEdges.push({
                parentKey,
                childKey: row.personKey,
                unionExternalKey,
            })
        }
    }

    // Refine union status for non-divorced marriages based on partners' living status
    for (const union of unionDrafts.values()) {
        if (union.status !== 'unknown' || union.unionType !== 'marriage') continue
        const aStatus =
            personByKey.get(union.partnerAKey)?.livingStatus ??
            existingDbPeopleByKey.get(union.partnerAKey)?.livingStatus
        const bStatus =
            personByKey.get(union.partnerBKey)?.livingStatus ??
            existingDbPeopleByKey.get(union.partnerBKey)?.livingStatus
        if (!aStatus || !bStatus) continue
        if (aStatus === 'deceased' || bStatus === 'deceased') {
            union.status = 'widowed'
        } else if (aStatus === 'living' && bStatus === 'living') {
            union.status = 'active'
        }
    }

    const now = new Date().toISOString()
    let storiesCount = 0
    let insertedPeopleCount = 0
    let skippedExistingPeopleCount = 0

    dbClient.transaction((tx) => {
        // 1. Insert or upsert people by externalKey, preserving existing IDs
        const personIdByKey = new Map<string, string>()
        for (const [key, existing] of existingDbPeopleByKey.entries()) {
            personIdByKey.set(key, existing.id)
        }

        for (const [key, entry] of personByKey.entries()) {
            const { row, birth, death, livingStatus } = entry
            const parsedName = parsePersonName(row.fullName)
            const existing = tx
                .select({ id: genealogyPeople.id })
                .from(genealogyPeople)
                .where(eq(genealogyPeople.externalKey, key))
                .get()

            if (existing && additive) {
                personIdByKey.set(key, existing.id)
                skippedExistingPeopleCount += 1
                continue
            }

            const id = existing?.id ?? randomUUID()
            personIdByKey.set(key, id)
            if (!existing) insertedPeopleCount += 1

            tx.insert(genealogyPeople)
                .values({
                    id,
                    externalKey: key,
                    displayName: parsedName.displayName,
                    givenName: parsedName.givenName,
                    middleName: parsedName.middleName,
                    surname: parsedName.surname,
                    maidenName: parsedName.maidenName,
                    nickname: parsedName.nickname,
                    birthDate: birth.date,
                    birthDatePrecision: birth.precision,
                    birthYear: birth.year,
                    deathDate: death.date,
                    deathDatePrecision: death.precision,
                    deathYear: death.year,
                    livingStatus,
                    primaryLocation: row.location,
                    notes: row.notes,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoUpdate({
                    target: genealogyPeople.externalKey,
                    set: {
                        displayName: parsedName.displayName,
                        givenName: parsedName.givenName,
                        middleName: parsedName.middleName,
                        surname: parsedName.surname,
                        maidenName: parsedName.maidenName,
                        nickname: parsedName.nickname,
                        birthDate: birth.date,
                        birthDatePrecision: birth.precision,
                        birthYear: birth.year,
                        deathDate: death.date,
                        deathDatePrecision: death.precision,
                        deathYear: death.year,
                        livingStatus,
                        primaryLocation: row.location,
                        notes: row.notes,
                        updatedAt: now,
                    },
                })
                .run()
        }

        // 2. Insert or upsert unions by externalKey, preserving existing IDs
        const unionIdByKey = new Map<string, string>()

        for (const union of unionDrafts.values()) {
            const partnerAId = personIdByKey.get(union.partnerAKey)
            const partnerBId = personIdByKey.get(union.partnerBKey)
            if (!partnerAId || !partnerBId) continue

            const existing = tx
                .select({ id: genealogyUnions.id })
                .from(genealogyUnions)
                .where(eq(genealogyUnions.externalKey, union.externalKey))
                .get()

            if (existing && additive) {
                unionIdByKey.set(union.externalKey, existing.id)
                continue
            }

            const id = existing?.id ?? randomUUID()
            unionIdByKey.set(union.externalKey, id)

            tx.insert(genealogyUnions)
                .values({
                    id,
                    externalKey: union.externalKey,
                    partnerAId,
                    partnerBId,
                    unionType: union.unionType,
                    status: union.status,
                    startDate: union.startDate.date,
                    startDatePrecision: union.startDate.precision,
                    startYear: union.startDate.year,
                    endDate: union.endDate.date,
                    endDatePrecision: union.endDate.precision,
                    endYear: union.endDate.year,
                    location: union.location,
                    notes: union.notes,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoUpdate({
                    target: genealogyUnions.externalKey,
                    set: {
                        partnerAId,
                        partnerBId,
                        unionType: union.unionType,
                        status: union.status,
                        startDate: union.startDate.date,
                        startDatePrecision: union.startDate.precision,
                        startYear: union.startDate.year,
                        endDate: union.endDate.date,
                        endDatePrecision: union.endDate.precision,
                        endYear: union.endDate.year,
                        location: union.location,
                        notes: union.notes,
                        updatedAt: now,
                    },
                })
                .run()
        }

        // 3. Insert or upsert parent-child edges by (parentId, childId)
        for (const edge of parentChildEdges) {
            const parentId = personIdByKey.get(edge.parentKey)
            const childId = personIdByKey.get(edge.childKey)
            if (!parentId || !childId) continue
            const unionId = edge.unionExternalKey
                ? (unionIdByKey.get(edge.unionExternalKey) ?? null)
                : null

            const query = tx.insert(genealogyParentChild).values({
                id: randomUUID(),
                parentId,
                childId,
                unionId,
                relationshipType: 'biological',
                notes: null,
                createdAt: now,
            })

            if (additive) {
                query.onConflictDoNothing().run()
            } else {
                query
                    .onConflictDoUpdate({
                        target: [genealogyParentChild.parentId, genealogyParentChild.childId],
                        set: {
                            unionId,
                        },
                    })
                    .run()
            }
        }

        // 4. Upsert any inline CSV stories into genealogy_stories + link to the person
        for (const [key, entry] of personByKey.entries()) {
            const storyText = entry.row.story
            if (!storyText) continue
            const personId = personIdByKey.get(key)
            if (!personId) continue

            const slug = slugify(`seed-${key}`)
            const title = `Story: ${entry.row.fullName}`
            const existing = tx
                .select({ id: genealogyStories.id })
                .from(genealogyStories)
                .where(eq(genealogyStories.slug, slug))
                .get()

            const storyId = existing?.id ?? randomUUID()
            storiesCount += 1

            tx.insert(genealogyStories)
                .values({
                    id: storyId,
                    slug,
                    title,
                    bodyMd: storyText,
                    isDraft: false,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoUpdate({
                    target: genealogyStories.slug,
                    set: {
                        title,
                        bodyMd: storyText,
                        updatedAt: now,
                    },
                })
                .run()

            tx.insert(genealogyStoryPeople)
                .values({
                    storyId,
                    personId,
                    sortOrder: 0,
                    createdAt: now,
                })
                .onConflictDoNothing()
                .run()
        }
    })

    return {
        peopleCount: personByKey.size,
        insertedPeopleCount,
        skippedExistingPeopleCount,
        unionsCount: unionDrafts.size,
        parentChildCount: parentChildEdges.length,
        storiesCount,
        resolvedAliases: aliasResolver.getAliases(),
        unresolvedRefs,
    }
}
