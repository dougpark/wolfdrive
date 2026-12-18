export type HomepageLinkIcon =
    | 'share'
    | 'folder'
    | 'bot'
    | 'book'
    | 'globe'
    | 'gauge'
    | 'activity'
    | 'sync'
    | 'server'
    | 'dashboard'
    | 'music'
    | 'terminal'
    | 'bookmark'
    | 'cloud'
    | 'shield'
    | 'home'
    | 'wrench'
    | 'link'

export interface HomepageLink {
    id: string
    title: string
    url: string
    description: string | null
    category: string
    icon: HomepageLinkIcon
    openInNewTab: boolean
    isPinned: boolean
    isVisible: boolean
    sortOrder: number
    createdAt: string
    updatedAt: string
}

export interface HomepageLinkInput {
    title: string
    url: string
    description?: string | null
    category?: string | null
    icon?: HomepageLinkIcon
    openInNewTab?: boolean
    isPinned?: boolean
    isVisible?: boolean
    sortOrder?: number
}
