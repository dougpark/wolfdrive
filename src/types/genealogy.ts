export type DatePrecision = 'day' | 'month' | 'year' | 'circa' | 'unknown'

export type LivingStatus = 'living' | 'deceased' | 'unknown'

export type ParentChildType = 'biological' | 'adoptive' | 'step' | 'foster' | 'unknown'

export type UnionType = 'marriage' | 'partnership' | 'coparent' | 'other'

export type UnionStatus = 'active' | 'divorced' | 'widowed' | 'separated' | 'unknown'

export type GenealogyEventType =
    | 'birth'
    | 'death'
    | 'marriage'
    | 'divorce'
    | 'burial'
    | 'residence'
    | 'occupation'
    | 'military'
    | 'education'
    | 'migration'
    | 'other'

export type GenealogyAttachmentKind = 'image' | 'document' | 'audio' | 'video' | 'other'

export interface ParsedPartialDate {
    date: string | null
    precision: DatePrecision
    year: number | null
}

export interface GenealogyPerson {
    id: string
    externalKey: string | null
    displayName: string
    givenName: string | null
    middleName: string | null
    surname: string | null
    maidenName: string | null
    nickname: string | null
    birthDate: string | null
    birthDatePrecision: DatePrecision
    birthYear: number | null
    deathDate: string | null
    deathDatePrecision: DatePrecision
    deathYear: number | null
    livingStatus: LivingStatus
    primaryLocation: string | null
    notes: string | null
    createdAt: string
    updatedAt: string
}

export interface GenealogyUnion {
    id: string
    externalKey: string | null
    partnerAId: string
    partnerBId: string
    unionType: UnionType
    status: UnionStatus
    startDate: string | null
    startDatePrecision: DatePrecision
    startYear: number | null
    endDate: string | null
    endDatePrecision: DatePrecision
    endYear: number | null
    location: string | null
    notes: string | null
    createdAt: string
    updatedAt: string
}

export interface GenealogyParentChild {
    id: string
    parentId: string
    childId: string
    unionId: string | null
    relationshipType: ParentChildType
    notes: string | null
    createdAt: string
}

export interface GenealogyEvent {
    id: string
    personId: string | null
    unionId: string | null
    eventType: GenealogyEventType
    title: string
    eventDate: string | null
    eventDatePrecision: DatePrecision
    eventYear: number | null
    location: string | null
    notes: string | null
    createdAt: string
    updatedAt: string
}

export interface GenealogyAttachment {
    id: string
    storyId: string | null
    personId: string | null
    originalFilename: string
    storedFilename: string
    mimeType: string
    sizeBytes: number
    kind: GenealogyAttachmentKind
    caption: string | null
    url: string
    snippet: string
    createdAt: string
}

export interface GenealogyStorySummary {
    id: string
    slug: string
    title: string
    excerpt: string
    eventDate: string | null
    eventDatePrecision: DatePrecision
    eventYear: number | null
    isDraft: boolean
    personIds: string[]
    attachmentCount: number
    createdAt: string
    updatedAt: string
}

export interface GenealogyStoryDetail extends Omit<GenealogyStorySummary, 'excerpt' | 'attachmentCount'> {
    bodyMd: string
    attachments: GenealogyAttachment[]
}

export interface GenealogyGraphPayload {
    people: GenealogyPerson[]
    unions: GenealogyUnion[]
    parentChild: GenealogyParentChild[]
    events: GenealogyEvent[]
    stories: GenealogyStorySummary[]
}

export interface EstimatedSpan {
    startYear: number | null
    endYear: number | null
    isStartEstimated: boolean
    isEndEstimated: boolean
}

export interface DerivedSibling {
    person: GenealogyPerson
    kind: 'full' | 'half'
}

export interface DerivedRelatives {
    parents: Array<{ edge: GenealogyParentChild; person: GenealogyPerson }>
    children: Array<{ edge: GenealogyParentChild; person: GenealogyPerson }>
    unions: Array<{ union: GenealogyUnion; partner: GenealogyPerson | null }>
    siblings: DerivedSibling[]
}

