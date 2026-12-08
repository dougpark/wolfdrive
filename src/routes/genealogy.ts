import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { Hono } from 'hono'
import { asc, desc, eq, or } from 'drizzle-orm'
import type { db as defaultDb } from '../db'
import {
    genealogyAttachments,
    genealogyEvents,
    genealogyParentChild,
    genealogyPeople,
    genealogyStories,
    genealogyStoryPeople,
    genealogyUnions,
} from '../db/schema'
import type {
    GenealogyAttachment,
    GenealogyAttachmentKind,
    GenealogyEventType,
    GenealogyStoryDetail,
    GenealogyStorySummary,
    LivingStatus,
    ParentChildType,
    UnionStatus,
    UnionType,
} from '../types/genealogy'
import { inferLivingStatus, parsePartialDate } from '../services/genealogyDates'
import { buildGraphIndex, getDerivedRelatives, wouldCreateCycle } from '../services/genealogyGraph'
import { buildGenealogyExportHtml, getGenealogyExportSummary } from '../services/genealogyExport'

type DbClient = typeof defaultDb

export const DEFAULT_GENEALOGY_ATTACHMENTS_DIR =
    process.env.GENEALOGY_ATTACHMENTS_DIR || './data/genealogy/attachments'

const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024 // 50 MB

const VALID_LIVING_STATUSES = new Set<LivingStatus>(['living', 'deceased', 'unknown'])
const VALID_UNION_TYPES = new Set<UnionType>(['marriage', 'partnership', 'coparent', 'other'])
const VALID_UNION_STATUSES = new Set<UnionStatus>([
    'active',
    'divorced',
    'widowed',
    'separated',
    'unknown',
])
const VALID_PARENT_CHILD_TYPES = new Set<ParentChildType>([
    'biological',
    'adoptive',
    'step',
    'foster',
    'unknown',
])
const VALID_EVENT_TYPES = new Set<GenealogyEventType>([
    'birth',
    'death',
    'marriage',
    'divorce',
    'burial',
    'residence',
    'occupation',
    'military',
    'education',
    'migration',
    'other',
])

function cleanOptionalText(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
}

function slugify(value: string): string {
    const base = value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
    if (base.length <= 80) return base || 'story'
    const clamped = base.slice(0, 80)
    const lastHyphen = clamped.lastIndexOf('-')
    return (lastHyphen > 0 ? clamped.slice(0, lastHyphen) : clamped) || 'story'
}

function makeExcerpt(bodyMd: string, maxLength = 180): string {
    const plain = bodyMd
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_`~-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    if (plain.length <= maxLength) return plain
    return `${plain.slice(0, maxLength - 1).trimEnd()}…`
}

function detectAttachmentKind(mimeType: string): GenealogyAttachmentKind {
    if (mimeType.startsWith('image/')) return 'image'
    if (mimeType.startsWith('audio/')) return 'audio'
    if (mimeType.startsWith('video/')) return 'video'
    if (
        mimeType === 'application/pdf' ||
        mimeType.startsWith('text/') ||
        mimeType.includes('document') ||
        mimeType.includes('word') ||
        mimeType.includes('spreadsheet')
    ) {
        return 'document'
    }
    return 'other'
}

function buildAttachmentDto(
    row: typeof genealogyAttachments.$inferSelect,
): GenealogyAttachment {
    const url = `/api/genealogy/attachments/${row.id}`
    const safeLabel = (row.caption || row.originalFilename).replace(/[\[\]]/g, '')
    const snippet = row.kind === 'image' ? `![${safeLabel}](${url})` : `[${safeLabel}](${url})`
    return {
        ...row,
        url,
        snippet,
    }
}

function safeUnlink(attachmentsDir: string, storedFilename: string): void {
    const root = resolve(attachmentsDir)
    const target = resolve(attachmentsDir, storedFilename)
    if (!target.startsWith(`${root}/`) && target !== root) return
    try {
        if (existsSync(target)) unlinkSync(target)
    } catch {
        // Ignore filesystem cleanup errors if file was already removed
    }
}

function ensureUniqueStorySlug(dbClient: DbClient, desiredSlug: string, excludeId?: string): string {
    const base = slugify(desiredSlug)
    let candidate = base
    let suffix = 2

    while (true) {
        const existing = dbClient
            .select({ id: genealogyStories.id })
            .from(genealogyStories)
            .where(eq(genealogyStories.slug, candidate))
            .get()
        if (!existing || existing.id === excludeId) {
            return candidate
        }
        candidate = `${base}-${suffix}`
        suffix += 1
    }
}

export function createGenealogyApp(
    dbClient: DbClient,
    attachmentsDir = DEFAULT_GENEALOGY_ATTACHMENTS_DIR,
) {
    mkdirSync(attachmentsDir, { recursive: true })
    const app = new Hono()

    function buildStorySummaries(): GenealogyStorySummary[] {
        const stories = dbClient
            .select()
            .from(genealogyStories)
            .orderBy(desc(genealogyStories.updatedAt))
            .all()

        const links = dbClient
            .select()
            .from(genealogyStoryPeople)
            .orderBy(asc(genealogyStoryPeople.sortOrder))
            .all()

        const attachments = dbClient
            .select({ id: genealogyAttachments.id, storyId: genealogyAttachments.storyId })
            .from(genealogyAttachments)
            .all()

        const personIdsByStory = new Map<string, string[]>()
        for (const link of links) {
            const list = personIdsByStory.get(link.storyId) ?? []
            list.push(link.personId)
            personIdsByStory.set(link.storyId, list)
        }

        const attachmentCountByStory = new Map<string, number>()
        for (const att of attachments) {
            if (!att.storyId) continue
            attachmentCountByStory.set(att.storyId, (attachmentCountByStory.get(att.storyId) ?? 0) + 1)
        }

        return stories.map((story) => ({
            id: story.id,
            slug: story.slug,
            title: story.title,
            excerpt: makeExcerpt(story.bodyMd),
            eventDate: story.eventDate,
            eventDatePrecision: story.eventDatePrecision,
            eventYear: story.eventYear,
            isDraft: story.isDraft,
            personIds: personIdsByStory.get(story.id) ?? [],
            attachmentCount: attachmentCountByStory.get(story.id) ?? 0,
            createdAt: story.createdAt,
            updatedAt: story.updatedAt,
        }))
    }

    // -------------------------------------------------------------------------
    // Full normalized graph payload
    // -------------------------------------------------------------------------
    app.get('/graph', (c) => {
        const people = dbClient
            .select()
            .from(genealogyPeople)
            .orderBy(asc(genealogyPeople.birthYear), asc(genealogyPeople.displayName))
            .all()
        const unions = dbClient.select().from(genealogyUnions).all()
        const parentChild = dbClient.select().from(genealogyParentChild).all()
        const events = dbClient
            .select()
            .from(genealogyEvents)
            .orderBy(asc(genealogyEvents.eventYear), asc(genealogyEvents.eventDate))
            .all()
        const stories = buildStorySummaries()

        return c.json({ people, unions, parentChild, events, stories })
    })

    // -------------------------------------------------------------------------
    // People CRUD
    // -------------------------------------------------------------------------
    app.get('/people', (c) => {
        const q = c.req.query('q')?.trim().toLowerCase() ?? ''
        const rows = dbClient
            .select()
            .from(genealogyPeople)
            .orderBy(asc(genealogyPeople.surname), asc(genealogyPeople.displayName))
            .all()

        if (!q) return c.json({ people: rows })

        const filtered = rows.filter((p) =>
            [p.displayName, p.givenName, p.middleName, p.surname, p.maidenName, p.nickname, p.primaryLocation, p.notes]
                .filter(Boolean)
                .some((field) => field!.toLowerCase().includes(q)),
        )
        return c.json({ people: filtered })
    })

    app.get('/people/:id', (c) => {
        const id = c.req.param('id')
        const person = dbClient
            .select()
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, id))
            .get()
        if (!person) return c.json({ error: 'Person not found' }, 404)

        const allPeople = dbClient.select().from(genealogyPeople).all()
        const allUnions = dbClient.select().from(genealogyUnions).all()
        const allParentChild = dbClient.select().from(genealogyParentChild).all()
        const index = buildGraphIndex(allPeople, allUnions, allParentChild)
        const relatives = getDerivedRelatives(index, id)

        const unionIds = new Set(relatives.unions.map((u) => u.union.id))
        const events = dbClient
            .select()
            .from(genealogyEvents)
            .orderBy(asc(genealogyEvents.eventYear), asc(genealogyEvents.eventDate))
            .all()
            .filter((e) => e.personId === id || (e.unionId !== null && unionIds.has(e.unionId)))

        const stories = buildStorySummaries().filter((s) => s.personIds.includes(id))
        const attachments = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.personId, id))
            .orderBy(desc(genealogyAttachments.createdAt))
            .all()
            .map(buildAttachmentDto)

        return c.json({ person, relatives, events, stories, attachments })
    })

    app.post('/people', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const displayName = cleanOptionalText(body.displayName)
        if (!displayName) {
            return c.json({ error: 'displayName is required' }, 400)
        }

        const birth = parsePartialDate(typeof body.birthDate === 'string' ? body.birthDate : null)
        const death = parsePartialDate(typeof body.deathDate === 'string' ? body.deathDate : null)
        const rawLiving = typeof body.livingStatus === 'string' ? (body.livingStatus as LivingStatus) : null
        const livingStatus: LivingStatus =
            rawLiving && VALID_LIVING_STATUSES.has(rawLiving)
                ? rawLiving
                : inferLivingStatus(birth.year, death.year)

        const now = new Date().toISOString()
        const id = randomUUID()

        dbClient
            .insert(genealogyPeople)
            .values({
                id,
                externalKey: cleanOptionalText(body.externalKey),
                displayName,
                givenName: cleanOptionalText(body.givenName),
                middleName: cleanOptionalText(body.middleName),
                surname: cleanOptionalText(body.surname),
                maidenName: cleanOptionalText(body.maidenName),
                nickname: cleanOptionalText(body.nickname),
                birthDate: birth.date,
                birthDatePrecision: birth.precision,
                birthYear: birth.year,
                deathDate: death.date,
                deathDatePrecision: death.precision,
                deathYear: death.year,
                livingStatus,
                primaryLocation: cleanOptionalText(body.primaryLocation),
                notes: cleanOptionalText(body.notes),
                createdAt: now,
                updatedAt: now,
            })
            .run()

        const created = dbClient
            .select()
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, id))
            .get()
        return c.json({ person: created }, 201)
    })

    app.patch('/people/:id', async (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select()
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, id))
            .get()
        if (!existing) return c.json({ error: 'Person not found' }, 404)

        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const updates: Partial<typeof genealogyPeople.$inferInsert> = {
            updatedAt: new Date().toISOString(),
        }

        if ('displayName' in body) {
            const name = cleanOptionalText(body.displayName)
            if (!name) return c.json({ error: 'displayName cannot be empty' }, 400)
            updates.displayName = name
        }
        if ('givenName' in body) updates.givenName = cleanOptionalText(body.givenName)
        if ('middleName' in body) updates.middleName = cleanOptionalText(body.middleName)
        if ('surname' in body) updates.surname = cleanOptionalText(body.surname)
        if ('maidenName' in body) updates.maidenName = cleanOptionalText(body.maidenName)
        if ('nickname' in body) updates.nickname = cleanOptionalText(body.nickname)
        if ('primaryLocation' in body) updates.primaryLocation = cleanOptionalText(body.primaryLocation)
        if ('notes' in body) updates.notes = cleanOptionalText(body.notes)

        if ('birthDate' in body) {
            const parsed = parsePartialDate(typeof body.birthDate === 'string' ? body.birthDate : null)
            updates.birthDate = parsed.date
            updates.birthDatePrecision = parsed.precision
            updates.birthYear = parsed.year
        }
        if ('deathDate' in body) {
            const parsed = parsePartialDate(typeof body.deathDate === 'string' ? body.deathDate : null)
            updates.deathDate = parsed.date
            updates.deathDatePrecision = parsed.precision
            updates.deathYear = parsed.year
            if (parsed.year !== null && !('livingStatus' in body)) {
                updates.livingStatus = 'deceased'
            }
        }
        if ('livingStatus' in body) {
            const status = body.livingStatus as LivingStatus
            if (!VALID_LIVING_STATUSES.has(status)) {
                return c.json({ error: 'Invalid livingStatus' }, 400)
            }
            updates.livingStatus = status
        }

        dbClient.update(genealogyPeople).set(updates).where(eq(genealogyPeople.id, id)).run()
        const updated = dbClient
            .select()
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, id))
            .get()
        return c.json({ person: updated })
    })

    app.delete('/people/:id', (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select({ id: genealogyPeople.id })
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, id))
            .get()
        if (!existing) return c.json({ error: 'Person not found' }, 404)

        const personAttachments = dbClient
            .select({ storedFilename: genealogyAttachments.storedFilename })
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.personId, id))
            .all()

        dbClient.delete(genealogyPeople).where(eq(genealogyPeople.id, id)).run()

        for (const att of personAttachments) {
            safeUnlink(attachmentsDir, att.storedFilename)
        }
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Unions CRUD
    // -------------------------------------------------------------------------
    app.post('/unions', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const partnerAId = cleanOptionalText(body.partnerAId)
        const partnerBId = cleanOptionalText(body.partnerBId)
        if (!partnerAId || !partnerBId) {
            return c.json({ error: 'partnerAId and partnerBId are required' }, 400)
        }
        if (partnerAId === partnerBId) {
            return c.json({ error: 'Partners must be distinct people' }, 400)
        }

        const partnerA = dbClient
            .select({ id: genealogyPeople.id })
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, partnerAId))
            .get()
        const partnerB = dbClient
            .select({ id: genealogyPeople.id })
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, partnerBId))
            .get()
        if (!partnerA || !partnerB) {
            return c.json({ error: 'One or both partners do not exist' }, 404)
        }

        const rawType = (body.unionType as UnionType | undefined) ?? 'marriage'
        const rawStatus = (body.status as UnionStatus | undefined) ?? 'unknown'
        if (!VALID_UNION_TYPES.has(rawType)) {
            return c.json({ error: 'Invalid unionType' }, 400)
        }
        if (!VALID_UNION_STATUSES.has(rawStatus)) {
            return c.json({ error: 'Invalid status' }, 400)
        }

        const start = parsePartialDate(typeof body.startDate === 'string' ? body.startDate : null)
        const end = parsePartialDate(typeof body.endDate === 'string' ? body.endDate : null)
        const now = new Date().toISOString()
        const id = randomUUID()

        dbClient
            .insert(genealogyUnions)
            .values({
                id,
                partnerAId,
                partnerBId,
                unionType: rawType,
                status: rawStatus,
                startDate: start.date,
                startDatePrecision: start.precision,
                startYear: start.year,
                endDate: end.date,
                endDatePrecision: end.precision,
                endYear: end.year,
                location: cleanOptionalText(body.location),
                notes: cleanOptionalText(body.notes),
                createdAt: now,
                updatedAt: now,
            })
            .run()

        const created = dbClient
            .select()
            .from(genealogyUnions)
            .where(eq(genealogyUnions.id, id))
            .get()
        return c.json({ union: created }, 201)
    })

    app.patch('/unions/:id', async (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select()
            .from(genealogyUnions)
            .where(eq(genealogyUnions.id, id))
            .get()
        if (!existing) return c.json({ error: 'Union not found' }, 404)

        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const updates: Partial<typeof genealogyUnions.$inferInsert> = {
            updatedAt: new Date().toISOString(),
        }

        if ('unionType' in body) {
            const val = body.unionType as UnionType
            if (!VALID_UNION_TYPES.has(val)) return c.json({ error: 'Invalid unionType' }, 400)
            updates.unionType = val
        }
        if ('status' in body) {
            const val = body.status as UnionStatus
            if (!VALID_UNION_STATUSES.has(val)) return c.json({ error: 'Invalid status' }, 400)
            updates.status = val
        }
        if ('startDate' in body) {
            const parsed = parsePartialDate(typeof body.startDate === 'string' ? body.startDate : null)
            updates.startDate = parsed.date
            updates.startDatePrecision = parsed.precision
            updates.startYear = parsed.year
        }
        if ('endDate' in body) {
            const parsed = parsePartialDate(typeof body.endDate === 'string' ? body.endDate : null)
            updates.endDate = parsed.date
            updates.endDatePrecision = parsed.precision
            updates.endYear = parsed.year
        }
        if ('location' in body) updates.location = cleanOptionalText(body.location)
        if ('notes' in body) updates.notes = cleanOptionalText(body.notes)

        dbClient.update(genealogyUnions).set(updates).where(eq(genealogyUnions.id, id)).run()
        const updated = dbClient
            .select()
            .from(genealogyUnions)
            .where(eq(genealogyUnions.id, id))
            .get()
        return c.json({ union: updated })
    })

    app.delete('/unions/:id', (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select({ id: genealogyUnions.id })
            .from(genealogyUnions)
            .where(eq(genealogyUnions.id, id))
            .get()
        if (!existing) return c.json({ error: 'Union not found' }, 404)

        dbClient.delete(genealogyUnions).where(eq(genealogyUnions.id, id)).run()
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Parent-Child CRUD (with cycle prevention)
    // -------------------------------------------------------------------------
    app.post('/parent-child', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const parentId = cleanOptionalText(body.parentId)
        const childId = cleanOptionalText(body.childId)
        if (!parentId || !childId) {
            return c.json({ error: 'parentId and childId are required' }, 400)
        }

        const relationshipType = (body.relationshipType as ParentChildType | undefined) ?? 'biological'
        if (!VALID_PARENT_CHILD_TYPES.has(relationshipType)) {
            return c.json({ error: 'Invalid relationshipType' }, 400)
        }

        const parent = dbClient
            .select({ id: genealogyPeople.id })
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, parentId))
            .get()
        const child = dbClient
            .select({ id: genealogyPeople.id })
            .from(genealogyPeople)
            .where(eq(genealogyPeople.id, childId))
            .get()
        if (!parent || !child) {
            return c.json({ error: 'Parent or child not found' }, 404)
        }

        const existingEdges = dbClient
            .select({
                parentId: genealogyParentChild.parentId,
                childId: genealogyParentChild.childId,
            })
            .from(genealogyParentChild)
            .all()

        if (existingEdges.some((e) => e.parentId === parentId && e.childId === childId)) {
            return c.json({ error: 'Parent-child link already exists' }, 409)
        }

        if (wouldCreateCycle(existingEdges, parentId, childId)) {
            return c.json(
                { error: 'Cannot add parent-child link: this would create an ancestry cycle' },
                400,
            )
        }

        const unionId = cleanOptionalText(body.unionId)
        if (unionId) {
            const union = dbClient
                .select({ id: genealogyUnions.id })
                .from(genealogyUnions)
                .where(eq(genealogyUnions.id, unionId))
                .get()
            if (!union) return c.json({ error: 'Referenced union not found' }, 404)
        }

        const id = randomUUID()
        dbClient
            .insert(genealogyParentChild)
            .values({
                id,
                parentId,
                childId,
                unionId,
                relationshipType,
                notes: cleanOptionalText(body.notes),
                createdAt: new Date().toISOString(),
            })
            .run()

        const created = dbClient
            .select()
            .from(genealogyParentChild)
            .where(eq(genealogyParentChild.id, id))
            .get()
        return c.json({ parentChild: created }, 201)
    })

    app.patch('/parent-child/:id', async (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select()
            .from(genealogyParentChild)
            .where(eq(genealogyParentChild.id, id))
            .get()
        if (!existing) return c.json({ error: 'Parent-child link not found' }, 404)

        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const updates: Partial<typeof genealogyParentChild.$inferInsert> = {}

        if ('relationshipType' in body) {
            const val = body.relationshipType as ParentChildType
            if (!VALID_PARENT_CHILD_TYPES.has(val)) {
                return c.json({ error: 'Invalid relationshipType' }, 400)
            }
            updates.relationshipType = val
        }
        if ('unionId' in body) updates.unionId = cleanOptionalText(body.unionId)
        if ('notes' in body) updates.notes = cleanOptionalText(body.notes)

        dbClient.update(genealogyParentChild).set(updates).where(eq(genealogyParentChild.id, id)).run()
        const updated = dbClient
            .select()
            .from(genealogyParentChild)
            .where(eq(genealogyParentChild.id, id))
            .get()
        return c.json({ parentChild: updated })
    })

    app.delete('/parent-child/:id', (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select({ id: genealogyParentChild.id })
            .from(genealogyParentChild)
            .where(eq(genealogyParentChild.id, id))
            .get()
        if (!existing) return c.json({ error: 'Parent-child link not found' }, 404)

        dbClient.delete(genealogyParentChild).where(eq(genealogyParentChild.id, id)).run()
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Events CRUD
    // -------------------------------------------------------------------------
    app.post('/events', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const personId = cleanOptionalText(body.personId)
        const unionId = cleanOptionalText(body.unionId)
        const title = cleanOptionalText(body.title)

        if (!title) return c.json({ error: 'title is required' }, 400)
        if (!personId && !unionId) {
            return c.json({ error: 'personId or unionId is required' }, 400)
        }

        const eventType = (body.eventType as GenealogyEventType | undefined) ?? 'other'
        if (!VALID_EVENT_TYPES.has(eventType)) {
            return c.json({ error: 'Invalid eventType' }, 400)
        }

        const parsedDate = parsePartialDate(typeof body.eventDate === 'string' ? body.eventDate : null)
        const now = new Date().toISOString()
        const id = randomUUID()

        dbClient
            .insert(genealogyEvents)
            .values({
                id,
                personId,
                unionId,
                eventType,
                title,
                eventDate: parsedDate.date,
                eventDatePrecision: parsedDate.precision,
                eventYear: parsedDate.year,
                location: cleanOptionalText(body.location),
                notes: cleanOptionalText(body.notes),
                createdAt: now,
                updatedAt: now,
            })
            .run()

        const created = dbClient
            .select()
            .from(genealogyEvents)
            .where(eq(genealogyEvents.id, id))
            .get()
        return c.json({ event: created }, 201)
    })

    app.patch('/events/:id', async (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select()
            .from(genealogyEvents)
            .where(eq(genealogyEvents.id, id))
            .get()
        if (!existing) return c.json({ error: 'Event not found' }, 404)

        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const updates: Partial<typeof genealogyEvents.$inferInsert> = {
            updatedAt: new Date().toISOString(),
        }

        if ('title' in body) {
            const title = cleanOptionalText(body.title)
            if (!title) return c.json({ error: 'title cannot be empty' }, 400)
            updates.title = title
        }
        if ('eventType' in body) {
            const eventType = body.eventType as GenealogyEventType
            if (!VALID_EVENT_TYPES.has(eventType)) return c.json({ error: 'Invalid eventType' }, 400)
            updates.eventType = eventType
        }
        if ('eventDate' in body) {
            const parsed = parsePartialDate(typeof body.eventDate === 'string' ? body.eventDate : null)
            updates.eventDate = parsed.date
            updates.eventDatePrecision = parsed.precision
            updates.eventYear = parsed.year
        }
        if ('location' in body) updates.location = cleanOptionalText(body.location)
        if ('notes' in body) updates.notes = cleanOptionalText(body.notes)

        dbClient.update(genealogyEvents).set(updates).where(eq(genealogyEvents.id, id)).run()
        const updated = dbClient
            .select()
            .from(genealogyEvents)
            .where(eq(genealogyEvents.id, id))
            .get()
        return c.json({ event: updated })
    })

    app.delete('/events/:id', (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select({ id: genealogyEvents.id })
            .from(genealogyEvents)
            .where(eq(genealogyEvents.id, id))
            .get()
        if (!existing) return c.json({ error: 'Event not found' }, 404)

        dbClient.delete(genealogyEvents).where(eq(genealogyEvents.id, id)).run()
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Stories CRUD + person linking
    // -------------------------------------------------------------------------
    app.get('/stories', (c) => {
        const personId = c.req.query('personId')?.trim()
        let stories = buildStorySummaries()
        if (personId) {
            stories = stories.filter((s) => s.personIds.includes(personId))
        }
        return c.json({ stories })
    })

    app.get('/stories/:id', (c) => {
        const idOrSlug = c.req.param('id')
        const story = dbClient
            .select()
            .from(genealogyStories)
            .where(or(eq(genealogyStories.id, idOrSlug), eq(genealogyStories.slug, idOrSlug)))
            .get()
        if (!story) return c.json({ error: 'Story not found' }, 404)

        const personIds = dbClient
            .select({ personId: genealogyStoryPeople.personId })
            .from(genealogyStoryPeople)
            .where(eq(genealogyStoryPeople.storyId, story.id))
            .orderBy(asc(genealogyStoryPeople.sortOrder))
            .all()
            .map((row) => row.personId)

        const attachments = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.storyId, story.id))
            .orderBy(desc(genealogyAttachments.createdAt))
            .all()
            .map(buildAttachmentDto)

        const detail: GenealogyStoryDetail = {
            ...story,
            personIds,
            attachments,
        }
        return c.json({ story: detail })
    })

    app.post('/stories', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const title = cleanOptionalText(body.title) ?? 'Untitled Story'
        const rawSlug = cleanOptionalText(body.slug) ?? title
        const slug = ensureUniqueStorySlug(dbClient, rawSlug)
        const bodyMd = typeof body.bodyMd === 'string' ? body.bodyMd : ''
        const parsedDate = parsePartialDate(typeof body.eventDate === 'string' ? body.eventDate : null)
        const isDraft = typeof body.isDraft === 'boolean' ? body.isDraft : true
        const personIds = Array.isArray(body.personIds)
            ? Array.from(new Set(body.personIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)))
            : []

        const now = new Date().toISOString()
        const id = randomUUID()

        dbClient.transaction((tx) => {
            tx.insert(genealogyStories)
                .values({
                    id,
                    slug,
                    title,
                    bodyMd,
                    eventDate: parsedDate.date,
                    eventDatePrecision: parsedDate.precision,
                    eventYear: parsedDate.year,
                    isDraft,
                    createdAt: now,
                    updatedAt: now,
                })
                .run()

            personIds.forEach((personId, index) => {
                tx.insert(genealogyStoryPeople)
                    .values({ storyId: id, personId, sortOrder: index, createdAt: now })
                    .onConflictDoNothing()
                    .run()
            })
        })

        const created = dbClient
            .select()
            .from(genealogyStories)
            .where(eq(genealogyStories.id, id))
            .get()!

        return c.json(
            {
                story: {
                    ...created,
                    personIds,
                    attachments: [],
                },
            },
            201,
        )
    })

    app.patch('/stories/:id', async (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select()
            .from(genealogyStories)
            .where(eq(genealogyStories.id, id))
            .get()
        if (!existing) return c.json({ error: 'Story not found' }, 404)

        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
        const now = new Date().toISOString()
        const updates: Partial<typeof genealogyStories.$inferInsert> = { updatedAt: now }

        if ('title' in body) {
            const title = cleanOptionalText(body.title)
            if (!title) return c.json({ error: 'title cannot be empty' }, 400)
            updates.title = title
        }
        if ('slug' in body) {
            const rawSlug = cleanOptionalText(body.slug)
            if (rawSlug) {
                updates.slug = ensureUniqueStorySlug(dbClient, rawSlug, id)
            }
        }
        if ('bodyMd' in body && typeof body.bodyMd === 'string') {
            updates.bodyMd = body.bodyMd
        }
        if ('eventDate' in body) {
            const parsed = parsePartialDate(typeof body.eventDate === 'string' ? body.eventDate : null)
            updates.eventDate = parsed.date
            updates.eventDatePrecision = parsed.precision
            updates.eventYear = parsed.year
        }
        if ('isDraft' in body && typeof body.isDraft === 'boolean') {
            updates.isDraft = body.isDraft
        }

        const hasPersonIds = Array.isArray(body.personIds)
        const personIds = hasPersonIds
            ? Array.from(
                  new Set(
                      (body.personIds as unknown[]).filter(
                          (pid): pid is string => typeof pid === 'string' && pid.trim().length > 0,
                      ),
                  ),
              )
            : null

        dbClient.transaction((tx) => {
            tx.update(genealogyStories).set(updates).where(eq(genealogyStories.id, id)).run()

            if (personIds !== null) {
                tx.delete(genealogyStoryPeople).where(eq(genealogyStoryPeople.storyId, id)).run()
                personIds.forEach((personId, index) => {
                    tx.insert(genealogyStoryPeople)
                        .values({ storyId: id, personId, sortOrder: index, createdAt: now })
                        .onConflictDoNothing()
                        .run()
                })
            }
        })

        const updated = dbClient
            .select()
            .from(genealogyStories)
            .where(eq(genealogyStories.id, id))
            .get()!
        const linkedPersonIds = dbClient
            .select({ personId: genealogyStoryPeople.personId })
            .from(genealogyStoryPeople)
            .where(eq(genealogyStoryPeople.storyId, id))
            .orderBy(asc(genealogyStoryPeople.sortOrder))
            .all()
            .map((r) => r.personId)
        const attachments = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.storyId, id))
            .orderBy(desc(genealogyAttachments.createdAt))
            .all()
            .map(buildAttachmentDto)

        return c.json({
            story: {
                ...updated,
                personIds: linkedPersonIds,
                attachments,
            },
        })
    })

    app.delete('/stories/:id', (c) => {
        const id = c.req.param('id')
        const existing = dbClient
            .select({ id: genealogyStories.id })
            .from(genealogyStories)
            .where(eq(genealogyStories.id, id))
            .get()
        if (!existing) return c.json({ error: 'Story not found' }, 404)

        const storyAttachments = dbClient
            .select({ storedFilename: genealogyAttachments.storedFilename })
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.storyId, id))
            .all()

        dbClient.delete(genealogyStories).where(eq(genealogyStories.id, id)).run()

        for (const att of storyAttachments) {
            safeUnlink(attachmentsDir, att.storedFilename)
        }
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Local Attachments (upload / list / serve / delete)
    // -------------------------------------------------------------------------
    app.get('/attachments', (c) => {
        const storyId = c.req.query('storyId')?.trim()
        const personId = c.req.query('personId')?.trim()

        let rows = dbClient
            .select()
            .from(genealogyAttachments)
            .orderBy(desc(genealogyAttachments.createdAt))
            .all()

        if (storyId) rows = rows.filter((r) => r.storyId === storyId)
        if (personId) rows = rows.filter((r) => r.personId === personId)

        return c.json({ attachments: rows.map(buildAttachmentDto) })
    })

    app.post('/attachments', async (c) => {
        const formData = await c.req.formData().catch(() => null)
        if (!formData) return c.json({ error: 'Expected multipart/form-data payload' }, 400)

        const fileEntry = formData.get('file')
        if (!(fileEntry instanceof File)) {
            return c.json({ error: 'Missing file field' }, 400)
        }
        if (fileEntry.size === 0) {
            return c.json({ error: 'Uploaded file is empty' }, 400)
        }
        if (fileEntry.size > MAX_ATTACHMENT_BYTES) {
            return c.json({ error: 'File exceeds 50 MB limit' }, 413)
        }

        const storyId = cleanOptionalText(formData.get('storyId'))
        const personId = cleanOptionalText(formData.get('personId'))
        const caption = cleanOptionalText(formData.get('caption'))

        if (storyId) {
            const story = dbClient
                .select({ id: genealogyStories.id })
                .from(genealogyStories)
                .where(eq(genealogyStories.id, storyId))
                .get()
            if (!story) return c.json({ error: 'Referenced story not found' }, 404)
        }
        if (personId) {
            const person = dbClient
                .select({ id: genealogyPeople.id })
                .from(genealogyPeople)
                .where(eq(genealogyPeople.id, personId))
                .get()
            if (!person) return c.json({ error: 'Referenced person not found' }, 404)
        }

        const id = randomUUID()
        const originalFilename = fileEntry.name || 'attachment'
        const rawExt = extname(originalFilename).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12)
        const storedFilename = `${id}${rawExt}`
        const mimeType = fileEntry.type || 'application/octet-stream'
        const kind = detectAttachmentKind(mimeType)
        const targetPath = join(attachmentsDir, storedFilename)

        mkdirSync(attachmentsDir, { recursive: true })
        await Bun.write(targetPath, await fileEntry.arrayBuffer())

        const now = new Date().toISOString()
        dbClient
            .insert(genealogyAttachments)
            .values({
                id,
                storyId,
                personId,
                originalFilename,
                storedFilename,
                mimeType,
                sizeBytes: fileEntry.size,
                kind,
                caption,
                createdAt: now,
            })
            .run()

        const created = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.id, id))
            .get()!
        const dto = buildAttachmentDto(created)
        return c.json({ attachment: dto, snippet: dto.snippet }, 201)
    })

    app.get('/attachments/:id', (c) => {
        const id = c.req.param('id')
        const row = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.id, id))
            .get()
        if (!row) return c.json({ error: 'Attachment not found' }, 404)

        const filePath = join(attachmentsDir, row.storedFilename)
        if (!existsSync(filePath)) {
            return c.json({ error: 'Attachment file missing on disk' }, 404)
        }

        const safeName = row.originalFilename.replace(/["\r\n]/g, '_')
        const file = Bun.file(filePath)
        return new Response(file, {
            headers: {
                'Content-Type': row.mimeType,
                'Content-Disposition': `inline; filename="${safeName}"`,
                'Cache-Control': 'private, max-age=3600',
            },
        })
    })

    app.delete('/attachments/:id', (c) => {
        const id = c.req.param('id')
        const row = dbClient
            .select()
            .from(genealogyAttachments)
            .where(eq(genealogyAttachments.id, id))
            .get()
        if (!row) return c.json({ error: 'Attachment not found' }, 404)

        dbClient.delete(genealogyAttachments).where(eq(genealogyAttachments.id, id)).run()
        safeUnlink(attachmentsDir, row.storedFilename)
        return c.json({ deleted: true, id })
    })

    // -------------------------------------------------------------------------
    // Self-Contained HTML Digital Vault Export
    // -------------------------------------------------------------------------
    app.get('/export/summary', (c) => {
        const includeDrafts = c.req.query('includeDrafts') === 'true'
        const summary = getGenealogyExportSummary(dbClient, { includeDrafts })
        return c.json({ summary })
    })

    app.get('/export/html', (c) => {
        const title = cleanOptionalText(c.req.query('title')) ?? 'WolfDrive Family Archive'
        const focusPersonId = cleanOptionalText(c.req.query('focusPersonId'))
        const includeAttachments = c.req.query('includeAttachments') !== 'false'
        const includeDrafts = c.req.query('includeDrafts') === 'true'

        const html = buildGenealogyExportHtml(dbClient, attachmentsDir, {
            title,
            focusPersonId,
            includeAttachments,
            includeDrafts,
        })

        const dateStamp = new Date().toISOString().slice(0, 10)
        const fileSlug = slugify(title)
        const filename = `${fileSlug}-${dateStamp}.html`

        return new Response(html, {
            headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Disposition': `attachment; filename="${filename}"`,
                'Cache-Control': 'no-store',
            },
        })
    })

    return app
}
