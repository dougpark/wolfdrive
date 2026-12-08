import { computed, ref } from 'vue'
import type {
    GenealogyAttachment,
    GenealogyEvent,
    GenealogyEventType,
    GenealogyGraphPayload,
    GenealogyParentChild,
    GenealogyPerson,
    GenealogyStoryDetail,
    GenealogyStorySummary,
    GenealogyUnion,
    LivingStatus,
    ParentChildType,
    UnionStatus,
    UnionType,
} from '@/types/genealogy'
import { buildGraphIndex } from '@/services/genealogyGraph'

export interface PersonPayload {
    displayName: string
    givenName?: string | null
    middleName?: string | null
    surname?: string | null
    maidenName?: string | null
    nickname?: string | null
    birthDate?: string | null
    deathDate?: string | null
    livingStatus?: LivingStatus
    primaryLocation?: string | null
    notes?: string | null
}

export interface UnionPayload {
    partnerAId: string
    partnerBId: string
    unionType?: UnionType
    status?: UnionStatus
    startDate?: string | null
    endDate?: string | null
    location?: string | null
    notes?: string | null
}

export interface ParentChildPayload {
    parentId: string
    childId: string
    unionId?: string | null
    relationshipType?: ParentChildType
    notes?: string | null
}

export interface EventPayload {
    personId?: string | null
    unionId?: string | null
    eventType?: GenealogyEventType
    title: string
    eventDate?: string | null
    location?: string | null
    notes?: string | null
}

export interface StoryPayload {
    title: string
    slug?: string
    bodyMd?: string
    eventDate?: string | null
    isDraft?: boolean
    personIds?: string[]
}

const people = ref<GenealogyPerson[]>([])
const unions = ref<GenealogyUnion[]>([])
const parentChild = ref<GenealogyParentChild[]>([])
const events = ref<GenealogyEvent[]>([])
const stories = ref<GenealogyStorySummary[]>([])

const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)
const selectedPersonId = ref<string | null>(null)
const focusPersonId = ref<string | null>(null)

const graphIndex = computed(() =>
    buildGraphIndex(people.value, unions.value, parentChild.value),
)

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, init)
    const data = (await res.json().catch(() => ({}))) as { error?: string } & T
    if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`)
    }
    return data
}

async function loadGraph(): Promise<void> {
    loading.value = true
    error.value = null
    try {
        const data = await apiJson<GenealogyGraphPayload>('/api/genealogy/graph')
        people.value = data.people
        unions.value = data.unions
        parentChild.value = data.parentChild
        events.value = data.events
        stories.value = data.stories
        loaded.value = true

        // Initialize default focus person if unset or deleted
        if (!focusPersonId.value || !data.people.some((p) => p.id === focusPersonId.value)) {
            const preferred = data.people.find((p) => p.externalKey === 'DouglasPark1964')
            focusPersonId.value = preferred?.id ?? data.people[0]?.id ?? null
        }

        if (selectedPersonId.value && !data.people.some((p) => p.id === selectedPersonId.value)) {
            selectedPersonId.value = null
        }
    } catch (err) {
        error.value = err instanceof Error ? err.message : 'Failed to load family tree'
    } finally {
        loading.value = false
    }
}

async function createPerson(payload: PersonPayload): Promise<GenealogyPerson> {
    const data = await apiJson<{ person: GenealogyPerson }>('/api/genealogy/people', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.person
}

async function updatePerson(id: string, payload: Partial<PersonPayload>): Promise<GenealogyPerson> {
    const data = await apiJson<{ person: GenealogyPerson }>(`/api/genealogy/people/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.person
}

async function deletePerson(id: string): Promise<void> {
    await apiJson(`/api/genealogy/people/${id}`, { method: 'DELETE' })
    if (selectedPersonId.value === id) selectedPersonId.value = null
    await loadGraph()
}

async function createUnion(payload: UnionPayload): Promise<GenealogyUnion> {
    const data = await apiJson<{ union: GenealogyUnion }>('/api/genealogy/unions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.union
}

async function updateUnion(id: string, payload: Partial<UnionPayload>): Promise<GenealogyUnion> {
    const data = await apiJson<{ union: GenealogyUnion }>(`/api/genealogy/unions/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.union
}

async function deleteUnion(id: string): Promise<void> {
    await apiJson(`/api/genealogy/unions/${id}`, { method: 'DELETE' })
    await loadGraph()
}

async function createParentChild(payload: ParentChildPayload): Promise<GenealogyParentChild> {
    const data = await apiJson<{ parentChild: GenealogyParentChild }>('/api/genealogy/parent-child', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.parentChild
}

async function deleteParentChild(id: string): Promise<void> {
    await apiJson(`/api/genealogy/parent-child/${id}`, { method: 'DELETE' })
    await loadGraph()
}

async function createEvent(payload: EventPayload): Promise<GenealogyEvent> {
    const data = await apiJson<{ event: GenealogyEvent }>('/api/genealogy/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.event
}

async function deleteEvent(id: string): Promise<void> {
    await apiJson(`/api/genealogy/events/${id}`, { method: 'DELETE' })
    await loadGraph()
}

async function fetchStory(id: string): Promise<GenealogyStoryDetail> {
    const data = await apiJson<{ story: GenealogyStoryDetail }>(`/api/genealogy/stories/${id}`)
    return data.story
}

async function createStory(payload: StoryPayload): Promise<GenealogyStoryDetail> {
    const data = await apiJson<{ story: GenealogyStoryDetail }>('/api/genealogy/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.story
}

async function updateStory(id: string, payload: Partial<StoryPayload>): Promise<GenealogyStoryDetail> {
    const data = await apiJson<{ story: GenealogyStoryDetail }>(`/api/genealogy/stories/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    await loadGraph()
    return data.story
}

async function deleteStory(id: string): Promise<void> {
    await apiJson(`/api/genealogy/stories/${id}`, { method: 'DELETE' })
    await loadGraph()
}

async function uploadAttachment(options: {
    file: File
    storyId?: string
    personId?: string
    caption?: string
}): Promise<{ attachment: GenealogyAttachment; snippet: string }> {
    const form = new FormData()
    form.append('file', options.file)
    if (options.storyId) form.append('storyId', options.storyId)
    if (options.personId) form.append('personId', options.personId)
    if (options.caption) form.append('caption', options.caption)

    const data = await apiJson<{ attachment: GenealogyAttachment; snippet: string }>(
        '/api/genealogy/attachments',
        { method: 'POST', body: form },
    )
    await loadGraph()
    return data
}

async function deleteAttachment(id: string): Promise<void> {
    await apiJson(`/api/genealogy/attachments/${id}`, { method: 'DELETE' })
    await loadGraph()
}

export function useGenealogy() {
    return {
        people,
        unions,
        parentChild,
        events,
        stories,
        loading,
        loaded,
        error,
        selectedPersonId,
        focusPersonId,
        graphIndex,
        loadGraph,
        createPerson,
        updatePerson,
        deletePerson,
        createUnion,
        updateUnion,
        deleteUnion,
        createParentChild,
        deleteParentChild,
        createEvent,
        deleteEvent,
        fetchStory,
        createStory,
        updateStory,
        deleteStory,
        uploadAttachment,
        deleteAttachment,
    }
}
