import type {
    DerivedRelatives,
    DerivedSibling,
    EstimatedSpan,
    GenealogyParentChild,
    GenealogyPerson,
    GenealogyUnion,
} from '../types/genealogy'

export interface GenealogyGraphIndex {
    people: GenealogyPerson[]
    unions: GenealogyUnion[]
    parentChild: GenealogyParentChild[]
    personById: Map<string, GenealogyPerson>
    parentsByChild: Map<string, GenealogyParentChild[]>
    childrenByParent: Map<string, GenealogyParentChild[]>
    unionsByPerson: Map<string, GenealogyUnion[]>
    partnersByPerson: Map<string, Set<string>>
}

const GENERATION_GAP_YEARS = 26
const DEFAULT_LIFESPAN_YEARS = 82

export function buildGraphIndex(
    people: GenealogyPerson[],
    unions: GenealogyUnion[],
    parentChild: GenealogyParentChild[],
): GenealogyGraphIndex {
    const personById = new Map<string, GenealogyPerson>()
    const parentsByChild = new Map<string, GenealogyParentChild[]>()
    const childrenByParent = new Map<string, GenealogyParentChild[]>()
    const unionsByPerson = new Map<string, GenealogyUnion[]>()
    const partnersByPerson = new Map<string, Set<string>>()

    for (const person of people) {
        personById.set(person.id, person)
    }

    for (const edge of parentChild) {
        const parents = parentsByChild.get(edge.childId) ?? []
        parents.push(edge)
        parentsByChild.set(edge.childId, parents)

        const children = childrenByParent.get(edge.parentId) ?? []
        children.push(edge)
        childrenByParent.set(edge.parentId, children)
    }

    for (const union of unions) {
        const listA = unionsByPerson.get(union.partnerAId) ?? []
        listA.push(union)
        unionsByPerson.set(union.partnerAId, listA)

        const listB = unionsByPerson.get(union.partnerBId) ?? []
        listB.push(union)
        unionsByPerson.set(union.partnerBId, listB)

        const setA = partnersByPerson.get(union.partnerAId) ?? new Set<string>()
        setA.add(union.partnerBId)
        partnersByPerson.set(union.partnerAId, setA)

        const setB = partnersByPerson.get(union.partnerBId) ?? new Set<string>()
        setB.add(union.partnerAId)
        partnersByPerson.set(union.partnerBId, setB)
    }

    return {
        people,
        unions,
        parentChild,
        personById,
        parentsByChild,
        childrenByParent,
        unionsByPerson,
        partnersByPerson,
    }
}

/**
 * Returns true if adding `parentId -> childId` would create a cycle
 * (i.e. parentId === childId or childId is already an ancestor of parentId).
 */
export function wouldCreateCycle(
    parentChild: Array<{ parentId: string; childId: string }>,
    parentId: string,
    childId: string,
): boolean {
    if (parentId === childId) return true

    const parentsMap = new Map<string, string[]>()
    for (const edge of parentChild) {
        const list = parentsMap.get(edge.childId) ?? []
        list.push(edge.parentId)
        parentsMap.set(edge.childId, list)
    }

    const visited = new Set<string>()
    const queue: string[] = [parentId]

    while (queue.length > 0) {
        const current = queue.shift()!
        if (visited.has(current)) continue
        visited.add(current)

        const parents = parentsMap.get(current) ?? []
        for (const p of parents) {
            if (p === childId) return true
            if (!visited.has(p)) queue.push(p)
        }
    }

    return false
}

export function getAncestorDistances(
    index: GenealogyGraphIndex,
    personId: string,
): Map<string, number> {
    const distances = new Map<string, number>()
    const queue: Array<{ id: string; depth: number }> = [{ id: personId, depth: 0 }]

    while (queue.length > 0) {
        const { id, depth } = queue.shift()!
        if (distances.has(id)) continue
        distances.set(id, depth)

        const parentEdges = index.parentsByChild.get(id) ?? []
        for (const edge of parentEdges) {
            if (!distances.has(edge.parentId)) {
                queue.push({ id: edge.parentId, depth: depth + 1 })
            }
        }
    }

    return distances
}

export function getAncestors(index: GenealogyGraphIndex, personId: string): Set<string> {
    const distances = getAncestorDistances(index, personId)
    distances.delete(personId)
    return new Set(distances.keys())
}

export function getDescendantDistances(
    index: GenealogyGraphIndex,
    personId: string,
): Map<string, number> {
    const distances = new Map<string, number>()
    const queue: Array<{ id: string; depth: number }> = [{ id: personId, depth: 0 }]

    while (queue.length > 0) {
        const { id, depth } = queue.shift()!
        if (distances.has(id)) continue
        distances.set(id, depth)

        const childEdges = index.childrenByParent.get(id) ?? []
        for (const edge of childEdges) {
            if (!distances.has(edge.childId)) {
                queue.push({ id: edge.childId, depth: depth + 1 })
            }
        }
    }

    return distances
}

export function getDescendants(index: GenealogyGraphIndex, personId: string): Set<string> {
    const distances = getDescendantDistances(index, personId)
    distances.delete(personId)
    return new Set(distances.keys())
}

function compareByBirthYearThenName(a: GenealogyPerson, b: GenealogyPerson): number {
    const ay = a.birthYear ?? Number.POSITIVE_INFINITY
    const by = b.birthYear ?? Number.POSITIVE_INFINITY
    if (ay !== by) return ay - by
    return a.displayName.localeCompare(b.displayName)
}

export function getDerivedRelatives(
    index: GenealogyGraphIndex,
    personId: string,
): DerivedRelatives {
    const parentEdges = index.parentsByChild.get(personId) ?? []
    const childEdges = index.childrenByParent.get(personId) ?? []
    const unionList = index.unionsByPerson.get(personId) ?? []

    const parents = parentEdges
        .map((edge) => {
            const person = index.personById.get(edge.parentId)
            return person ? { edge, person } : null
        })
        .filter((item): item is { edge: GenealogyParentChild; person: GenealogyPerson } => item !== null)

    const children = childEdges
        .map((edge) => {
            const person = index.personById.get(edge.childId)
            return person ? { edge, person } : null
        })
        .filter((item): item is { edge: GenealogyParentChild; person: GenealogyPerson } => item !== null)
        .sort((a, b) => compareByBirthYearThenName(a.person, b.person))

    const unions = unionList.map((union) => {
        const partnerId = union.partnerAId === personId ? union.partnerBId : union.partnerAId
        return { union, partner: index.personById.get(partnerId) ?? null }
    })

    // Derive full & half siblings from shared parents
    const parentIds = new Set(parentEdges.map((edge) => edge.parentId))
    const sharedParentCount = new Map<string, number>()

    for (const pId of parentIds) {
        const siblingsEdges = index.childrenByParent.get(pId) ?? []
        for (const edge of siblingsEdges) {
            if (edge.childId === personId) continue
            sharedParentCount.set(edge.childId, (sharedParentCount.get(edge.childId) ?? 0) + 1)
        }
    }

    const siblings: DerivedSibling[] = []
    for (const [sibId, sharedCount] of sharedParentCount.entries()) {
        const sibPerson = index.personById.get(sibId)
        if (!sibPerson) continue
        const kind: 'full' | 'half' =
            parentIds.size >= 2 && sharedCount >= 2 ? 'full' : 'half'
        siblings.push({ person: sibPerson, kind })
    }
    siblings.sort((a, b) => compareByBirthYearThenName(a.person, b.person))

    return { parents, children, unions, siblings }
}

export function estimatePersonSpan(
    index: GenealogyGraphIndex,
    personId: string,
    currentYear = new Date().getUTCFullYear(),
): EstimatedSpan {
    const person = index.personById.get(personId)
    if (!person) {
        return { startYear: null, endYear: null, isStartEstimated: false, isEndEstimated: false }
    }

    let startYear = person.birthYear
    let isStartEstimated = false

    if (startYear === null) {
        // 1. Try earliest child's birth year minus a generation
        const childYears = (index.childrenByParent.get(personId) ?? [])
            .map((e) => index.personById.get(e.childId)?.birthYear ?? null)
            .filter((y): y is number => y !== null)
        if (childYears.length > 0) {
            startYear = Math.min(...childYears) - GENERATION_GAP_YEARS
            isStartEstimated = true
        }
    }

    if (startYear === null) {
        // 2. Try partners' birth years
        const partnerYears = Array.from(index.partnersByPerson.get(personId) ?? [])
            .map((id) => index.personById.get(id)?.birthYear ?? null)
            .filter((y): y is number => y !== null)
        if (partnerYears.length > 0) {
            startYear = Math.round(partnerYears.reduce((sum, y) => sum + y, 0) / partnerYears.length)
            isStartEstimated = true
        }
    }

    if (startYear === null) {
        // 3. Try parents' birth years plus a generation
        const parentYears = (index.parentsByChild.get(personId) ?? [])
            .map((e) => index.personById.get(e.parentId)?.birthYear ?? null)
            .filter((y): y is number => y !== null)
        if (parentYears.length > 0) {
            startYear = Math.max(...parentYears) + GENERATION_GAP_YEARS
            isStartEstimated = true
        }
    }

    let endYear = person.deathYear
    let isEndEstimated = false

    if (endYear === null) {
        if (person.livingStatus === 'living') {
            endYear = currentYear
            isEndEstimated = false
        } else if (person.livingStatus === 'deceased' && startYear !== null) {
            endYear = Math.min(currentYear, startYear + DEFAULT_LIFESPAN_YEARS)
            isEndEstimated = true
        } else if (startYear !== null) {
            endYear = Math.min(currentYear, startYear + DEFAULT_LIFESPAN_YEARS)
            isEndEstimated = true
        }
    }

    return { startYear, endYear, isStartEstimated, isEndEstimated }
}

export function isAliveInYear(
    person: GenealogyPerson,
    span: EstimatedSpan,
    year: number,
): boolean {
    if (span.startYear === null) return false
    if (year < span.startYear) return false
    if (person.deathYear !== null) {
        return year <= person.deathYear
    }
    if (person.livingStatus === 'living') {
        return true
    }
    if (span.endYear !== null) {
        return year <= span.endYear
    }
    return false
}

/**
 * Assigns relative generation numbers via BFS (root = 0, parents = -1, children = +1,
 * partners aligned to the same generation when unvisited).
 */
export function computeGenerations(
    index: GenealogyGraphIndex,
    rootPersonId?: string,
): Map<string, number> {
    const generations = new Map<string, number>()
    const seeds: string[] = []

    if (rootPersonId && index.personById.has(rootPersonId)) {
        seeds.push(rootPersonId)
    }

    for (const person of index.people) {
        if (!seeds.includes(person.id)) {
            seeds.push(person.id)
        }
    }

    for (const seed of seeds) {
        if (generations.has(seed)) continue
        generations.set(seed, 0)
        const queue: string[] = [seed]

        while (queue.length > 0) {
            const current = queue.shift()!
            const gen = generations.get(current)!

            for (const edge of index.parentsByChild.get(current) ?? []) {
                if (!generations.has(edge.parentId)) {
                    generations.set(edge.parentId, gen - 1)
                    queue.push(edge.parentId)
                }
            }
            for (const edge of index.childrenByParent.get(current) ?? []) {
                if (!generations.has(edge.childId)) {
                    generations.set(edge.childId, gen + 1)
                    queue.push(edge.childId)
                }
            }
            for (const partnerId of index.partnersByPerson.get(current) ?? []) {
                if (!generations.has(partnerId)) {
                    generations.set(partnerId, gen)
                    queue.push(partnerId)
                }
            }
        }
    }

    return generations
}

function ordinal(n: number): string {
    const mod100 = n % 100
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`
    switch (n % 10) {
        case 1:
            return `${n}st`
        case 2:
            return `${n}nd`
        case 3:
            return `${n}rd`
        default:
            return `${n}th`
    }
}

function greatPrefix(count: number): string {
    if (count <= 0) return ''
    if (count === 1) return 'Great-'
    return `${count}x Great-`
}

/**
 * Returns a human-readable relationship label for `targetId` relative to `fromId`
 * (e.g. "Parent", "Grandparent", "Sibling", "Half-Sibling", "1st Cousin", "Spouse / Partner").
 */
export function describeRelationship(
    index: GenealogyGraphIndex,
    fromId: string,
    targetId: string,
): string | null {
    if (!index.personById.has(fromId) || !index.personById.has(targetId)) return null
    if (fromId === targetId) return 'Self'

    if (index.partnersByPerson.get(fromId)?.has(targetId)) {
        return 'Spouse / Partner'
    }

    const fromAncestors = getAncestorDistances(index, fromId)
    const targetAncestors = getAncestorDistances(index, targetId)

    let bestUp = Number.POSITIVE_INFINITY
    let bestDown = Number.POSITIVE_INFINITY
    let commonAncestorsAtBest = 0

    for (const [ancestorId, up] of fromAncestors.entries()) {
        const down = targetAncestors.get(ancestorId)
        if (down === undefined) continue
        const total = up + down
        const bestTotal = bestUp + bestDown
        if (total < bestTotal) {
            bestUp = up
            bestDown = down
            commonAncestorsAtBest = 1
        } else if (total === bestTotal && up === bestUp && down === bestDown) {
            commonAncestorsAtBest += 1
        }
    }

    if (!Number.isFinite(bestUp)) {
        return null
    }

    // Direct ancestor (target is ancestor of from)
    if (bestDown === 0) {
        if (bestUp === 1) return 'Parent'
        if (bestUp === 2) return 'Grandparent'
        return `${greatPrefix(bestUp - 2)}Grandparent`
    }

    // Direct descendant (target is descendant of from)
    if (bestUp === 0) {
        if (bestDown === 1) return 'Child'
        if (bestDown === 2) return 'Grandchild'
        return `${greatPrefix(bestDown - 2)}Grandchild`
    }

    // Sibling / Half-sibling
    if (bestUp === 1 && bestDown === 1) {
        const fromParentCount = (index.parentsByChild.get(fromId) ?? []).length
        if (fromParentCount >= 2 && commonAncestorsAtBest < 2) {
            return 'Half-Sibling'
        }
        return 'Sibling'
    }

    // Aunt / Uncle
    if (bestDown === 1 && bestUp >= 2) {
        if (bestUp === 2) return 'Aunt / Uncle'
        return `${greatPrefix(bestUp - 2)}Aunt / Uncle`
    }

    // Niece / Nephew
    if (bestUp === 1 && bestDown >= 2) {
        if (bestDown === 2) return 'Niece / Nephew'
        return `${greatPrefix(bestDown - 2)}Niece / Nephew`
    }

    // Cousins
    const degree = Math.min(bestUp, bestDown) - 1
    const removed = Math.abs(bestUp - bestDown)
    if (removed === 0) {
        return `${ordinal(degree)} Cousin`
    }
    const removedLabel = removed === 1 ? 'Once' : removed === 2 ? 'Twice' : `${removed}x`
    return `${ordinal(degree)} Cousin ${removedLabel} Removed`
}
