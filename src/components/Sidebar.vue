<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useTheme } from '@/composables/useTheme'
import { useAiChatPanel } from '@/composables/useAiChatPanel'
import { useCategories } from '@/composables/useCategories'
import { buildCategoryTree, type CategoryTreeNode } from '@/composables/categoryTree'
import { resolveCategoryIcon } from '@/config/libraryCategories'
import type { Category } from '@/types/media'
import {
    ArrowLeftRight,
    Bookmark,
    Camera,
    ChevronRight,
    Disc3,
    Folder,
    FolderCog,
    Home,
    Inbox,
    Info,
    ListMusic,
    Settings,
    SlidersHorizontal,
    Sparkles,
    Tag,
    User,
    Shield,
    Briefcase,
    GitFork,
    Landmark,
    Activity,
    Mic,
    Server,
    ExternalLink,
} from 'lucide-vue-next'

const route = useRoute()
const { isDark } = useTheme()
const { isOpen: isAiPanelOpen, toggle: toggleAiPanel } = useAiChatPanel()
const { allCategories, fetchCategories } = useCategories()

const logoSrc = computed(() =>
    isDark.value
        ? '/assets/wolfdrive_logo_dark.png'
        : '/assets/wolfdrive_logo_lite.png'
)

const isSettingsOpen = ref(false)
const dropdownRef = ref<HTMLDivElement | null>(null)

const isProjectsRoute = computed(() => route.path.startsWith('/projects'))
const isResearchRoute = computed(() => route.path.startsWith('/research'))
const isProjectsGroupActive = computed(() => isProjectsRoute.value || isResearchRoute.value)

const isGenealogyRoute = computed(() => route.path.startsWith('/genealogy'))
const isVoiceRoute = computed(() => route.path.startsWith('/voice'))
const isGenealogyGroupActive = computed(() => isGenealogyRoute.value || isVoiceRoute.value)

const musicCategory = computed(() =>
    allCategories.value.find((c) => c.slug.toLowerCase() === 'music' || c.name.toLowerCase() === 'music') ??
    allCategories.value.find((c) => c.icon === 'music') ??
    null
)
const categoryTree = computed(() => buildCategoryTree(allCategories.value))

const isPlaylistsRoute = computed(() => route.path.startsWith('/playlists'))
const isCompleteAlbumsRoute = computed(() => route.path.startsWith('/music/complete-albums'))
const isCdCheckRoute = computed(() => route.path.startsWith('/music/cd-check'))
const isMusicExtraRoute = computed(() => isPlaylistsRoute.value || route.path.startsWith('/music'))

const isProjectsExpanded = ref(isProjectsGroupActive.value)
const isGenealogyExpanded = ref(isGenealogyGroupActive.value)
const expandedCategoryIds = ref<Set<string>>(new Set())

function isCategoryRoute(slug: string): boolean {
    return route.path === `/categories/${slug}`
}

function isMusicNode(node: CategoryTreeNode<Category>): boolean {
    return Boolean(musicCategory.value) && node.category.id === musicCategory.value!.id
}

function hasSubmenu(node: CategoryTreeNode<Category>): boolean {
    return node.children.length > 0 || isMusicNode(node)
}

function isCategoryChildActive(node: CategoryTreeNode<Category>): boolean {
    if (node.children.some((child) => isCategoryRoute(child.slug))) return true
    if (isMusicNode(node) && isMusicExtraRoute.value) return true
    return false
}

function isCategoryGroupActive(node: CategoryTreeNode<Category>): boolean {
    return isCategoryRoute(node.category.slug) || isCategoryChildActive(node)
}

function isCategoryExpanded(categoryId: string): boolean {
    return expandedCategoryIds.value.has(categoryId)
}

function expandCategory(categoryId: string) {
    if (expandedCategoryIds.value.has(categoryId)) return
    const next = new Set(expandedCategoryIds.value)
    next.add(categoryId)
    expandedCategoryIds.value = next
}

function toggleCategory(categoryId: string) {
    const next = new Set(expandedCategoryIds.value)
    if (next.has(categoryId)) {
        next.delete(categoryId)
    } else {
        next.add(categoryId)
    }
    expandedCategoryIds.value = next
}

function syncExpandedCategories() {
    const next = new Set<string>()
    for (const node of categoryTree.value) {
        if (hasSubmenu(node) && isCategoryGroupActive(node)) {
            next.add(node.category.id)
        }
    }
    expandedCategoryIds.value = next
}

watch(() => route.path, () => {
    isProjectsExpanded.value = isProjectsGroupActive.value
    isGenealogyExpanded.value = isGenealogyGroupActive.value
    syncExpandedCategories()
})

watch(categoryTree, () => {
    const next = new Set(expandedCategoryIds.value)
    for (const node of categoryTree.value) {
        if (hasSubmenu(node) && isCategoryGroupActive(node)) {
            next.add(node.category.id)
        }
    }
    expandedCategoryIds.value = next
}, { immediate: true })

function formatFileCount(count: number): string {
    return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)
}

const wolfServicesUrl = computed(() => {
    const configured = (import.meta.env.VITE_WOLF_SERVICES_URL as string | undefined)?.trim()
    if (configured) return configured
    if (typeof window === 'undefined') return 'http://localhost:4780'
    const host = window.location.hostname || 'localhost'
    const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
    return `http://${formattedHost}:4780`
})

const toggleSettings = () => {
    isSettingsOpen.value = !isSettingsOpen.value
}

// Close dropdown when clicking outside
const handleClickOutside = (event: MouseEvent) => {
    if (dropdownRef.value && !dropdownRef.value.contains(event.target as Node)) {
        isSettingsOpen.value = false
    }
}

onMounted(() => {
    document.addEventListener('click', handleClickOutside)
    void fetchCategories()
})

onUnmounted(() => {
    document.removeEventListener('click', handleClickOutside)
})
</script>

<template>
    <aside class="flex flex-col gap-3 overflow-y-auto bg-gemini-card p-2 md:gap-6 md:p-4">
        <!-- Logo / Brand -->
        <div class="flex flex-col items-center gap-2 px-1 py-2 md:flex-row md:justify-between md:gap-3 md:px-3">
            <div class="flex items-center gap-3">
                <img :src="logoSrc" alt="WolfDrive" class="h-8 w-8 object-contain" />
                <span class="hidden text-lg font-semibold tracking-tight md:block">WolfDrive</span>
            </div>

            <!-- Settings Dropdown Container -->
            <div class="flex flex-col items-center gap-1 md:flex-row">
                <button type="button" @click="toggleAiPanel()"
                    class="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-blue focus:outline-none focus:ring-2 focus:ring-gemini-blue"
                    :class="{ 'bg-gemini-surface text-gemini-blue': isAiPanelOpen }" aria-label="Open local AI chat"
                    title="Open local AI chat">
                    <Sparkles class="h-5 w-5" />
                </button>

                <div class="relative" ref="dropdownRef">
                    <button @click.stop="toggleSettings"
                        class="flex h-9 w-9 items-center justify-center rounded-full text-gemini-subtext hover:bg-gemini-surface transition-colors focus:outline-none focus:ring-2 focus:ring-gemini-blue cursor-pointer"
                        :class="{ 'bg-gemini-surface text-gemini-blue': isSettingsOpen }" aria-label="Settings menu"
                        :aria-expanded="isSettingsOpen">
                        <Settings class="h-5 w-5 transition-transform duration-200"
                            :class="{ 'rotate-45': isSettingsOpen }" />
                    </button>

                    <!-- Dropdown Menu -->
                    <Transition enter-active-class="transition duration-150 ease-out"
                        enter-from-class="transform scale-95 opacity-0 -translate-y-1"
                        enter-to-class="transform scale-100 opacity-100 translate-y-0"
                        leave-active-class="transition duration-100 ease-in"
                        leave-from-class="transform scale-100 opacity-100 translate-y-0"
                        leave-to-class="transform scale-95 opacity-0 -translate-y-1">
                        <div v-if="isSettingsOpen"
                            class="absolute right-0 mt-2 w-56 rounded-xl border border-gemini-border bg-gemini-surface p-2 shadow-md z-50 transition-colors duration-200">
                            <div class="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                Preferences
                            </div>

                            <RouterLink to="/about" @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <Info class="h-4 w-4 text-gemini-subtext" />
                                About WolfDrive
                            </RouterLink>
                            <RouterLink to="/settings" @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <SlidersHorizontal class="h-4 w-4 text-gemini-subtext" />
                                Settings
                            </RouterLink>

                            <RouterLink to="/settings/homepage" @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <Home class="h-4 w-4 text-gemini-subtext" />
                                Homepage Links
                            </RouterLink>

                            <RouterLink to="/settings/account" @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <User class="h-4 w-4 text-gemini-subtext" />
                                Account
                            </RouterLink>

                            <hr class="my-1 border-gemini-border" />

                            <RouterLink to="/settings/admin" @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <Shield class="h-4 w-4 text-gemini-subtext" />
                                Server Admin
                            </RouterLink>

                            <a href="/share" target="_blank" rel="noopener noreferrer"
                                @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <ArrowLeftRight class="h-4 w-4 text-gemini-subtext" />
                                <span>Quick Share</span>
                                <ExternalLink class="ml-auto h-3.5 w-3.5 text-gemini-subtext" />
                            </a>

                            <a :href="wolfServicesUrl" target="_blank" rel="noopener noreferrer"
                                @click="isSettingsOpen = false"
                                class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gemini-text hover:bg-gemini-surface transition-colors">
                                <Server class="h-4 w-4 text-gemini-subtext" />
                                <span>WolfServices</span>
                                <ExternalLink class="ml-auto h-3.5 w-3.5 text-gemini-subtext" />
                            </a>
                        </div>
                    </Transition>
                </div>
            </div>
        </div>

        <!-- Category Nav Links -->
        <nav class="flex flex-col gap-1">
            <RouterLink to="/status" aria-label="Homelab Status" title="Homelab Status"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="route.path.startsWith('/status') ? 'bg-gemini-blue/10 text-gemini-blue font-semibold' : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'">
                <Activity class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Homelab Status</span>
            </RouterLink>

            <RouterLink to="/inbox" aria-label="Inbox" title="Inbox"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="route.path.startsWith('/inbox') ? 'bg-gemini-blue/10 text-gemini-blue font-semibold' : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'">
                <Inbox class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Inbox</span>
            </RouterLink>

            <RouterLink to="/bookmarks" aria-label="Bookmarks" title="Bookmarks"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="route.path.startsWith('/bookmarks') ? 'bg-gemini-blue/10 text-gemini-blue font-semibold' : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'">
                <Bookmark class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Bookmarks</span>
            </RouterLink>

            <div class="flex flex-col gap-1">
                <div class="flex items-center rounded-xl transition-colors" :class="[
                    isProjectsRoute
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : isResearchRoute
                            ? 'bg-gemini-surface text-gemini-text font-medium'
                            : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                    <RouterLink to="/projects" aria-label="Projects" title="Projects"
                        @click="isProjectsExpanded = true"
                        class="flex flex-1 items-center justify-center gap-3 px-2 py-2.5 text-sm font-medium md:justify-start md:px-3.5"
                        :class="{ 'font-semibold': isProjectsRoute }">
                        <Briefcase class="h-4 w-4 shrink-0" />
                        <span class="hidden md:inline">Projects</span>
                    </RouterLink>
                    <button type="button" @click="isProjectsExpanded = !isProjectsExpanded"
                        :aria-expanded="isProjectsExpanded" aria-label="Toggle Projects submenu"
                        class="mr-1 hidden h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-gemini-blue/10 md:flex">
                        <ChevronRight class="h-4 w-4 transition-transform duration-150"
                            :class="{ 'rotate-90': isProjectsExpanded }" />
                    </button>
                </div>

                <div v-if="isProjectsExpanded"
                    class="flex flex-col gap-1 md:ml-4 md:border-l md:border-gemini-border md:pl-2">
                    <RouterLink to="/research" aria-label="Research" title="Research"
                        class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                        :class="[
                            isResearchRoute
                                ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                        ]">
                        <Landmark class="h-4 w-4 shrink-0" />
                        <span class="hidden md:inline">Research</span>
                    </RouterLink>
                </div>
            </div>

            <div class="flex flex-col gap-1">
                <div class="flex items-center rounded-xl transition-colors" :class="[
                    isGenealogyRoute
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : isVoiceRoute
                            ? 'bg-gemini-surface text-gemini-text font-medium'
                            : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                    <RouterLink to="/genealogy" aria-label="Genealogy" title="Genealogy"
                        @click="isGenealogyExpanded = true"
                        class="flex flex-1 items-center justify-center gap-3 px-2 py-2.5 text-sm font-medium md:justify-start md:px-3.5"
                        :class="{ 'font-semibold': isGenealogyRoute }">
                        <GitFork class="h-4 w-4 shrink-0" />
                        <span class="hidden md:inline">Genealogy</span>
                    </RouterLink>
                    <button type="button" @click="isGenealogyExpanded = !isGenealogyExpanded"
                        :aria-expanded="isGenealogyExpanded" aria-label="Toggle Genealogy submenu"
                        class="mr-1 hidden h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-gemini-blue/10 md:flex">
                        <ChevronRight class="h-4 w-4 transition-transform duration-150"
                            :class="{ 'rotate-90': isGenealogyExpanded }" />
                    </button>
                </div>

                <div v-if="isGenealogyExpanded"
                    class="flex flex-col gap-1 md:ml-4 md:border-l md:border-gemini-border md:pl-2">
                    <RouterLink to="/voice" aria-label="Voice Stories" title="Voice Stories"
                        class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                        :class="[
                            isVoiceRoute
                                ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                        ]">
                        <Mic class="h-4 w-4 shrink-0" />
                        <span class="hidden md:inline">Voice Stories</span>
                    </RouterLink>
                </div>
            </div>

            <RouterLink to="/files" aria-label="Files" title="Files"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    route.path.startsWith('/files')
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <Folder class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Files</span>
            </RouterLink>

            <RouterLink v-if="!musicCategory || musicCategory.parentId !== null" to="/playlists" aria-label="Playlists" title="Playlists"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    isPlaylistsRoute
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <ListMusic class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Playlists</span>
            </RouterLink>

            <RouterLink v-if="!musicCategory || musicCategory.parentId !== null" to="/music/complete-albums" aria-label="Complete Albums" title="Complete Albums"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    isCompleteAlbumsRoute
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <Disc3 class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Complete Albums</span>
            </RouterLink>

            <RouterLink v-if="!musicCategory || musicCategory.parentId !== null" to="/music/cd-check" aria-label="CD Scanner" title="CD Scanner"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    isCdCheckRoute
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <Camera class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">CD Scanner</span>
            </RouterLink>

            <template v-for="node in categoryTree" :key="node.category.id">
                <div v-if="hasSubmenu(node)" class="flex flex-col gap-1">
                    <div class="flex items-center rounded-xl transition-colors" :class="[
                        isCategoryRoute(node.category.slug)
                            ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                            : isCategoryChildActive(node)
                                ? 'bg-gemini-surface text-gemini-text font-medium'
                                : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                    ]">
                        <RouterLink :to="`/categories/${node.category.slug}`" :aria-label="node.category.name"
                            :title="node.category.name" @click="expandCategory(node.category.id)"
                            class="flex min-w-0 flex-1 items-center justify-center gap-3 px-2 py-2.5 text-sm font-medium md:justify-start md:pl-3.5 md:pr-1"
                            :class="{ 'font-semibold': isCategoryRoute(node.category.slug) }">
                            <component :is="resolveCategoryIcon(node.category.icon)" class="h-4 w-4 shrink-0" />
                            <span class="hidden flex-1 truncate md:inline">{{ node.category.name }}</span>
                            <span v-if="node.category.fileCount > 0"
                                class="hidden font-mono text-[11px] text-gemini-subtext md:inline">
                                {{ formatFileCount(node.category.fileCount) }}
                            </span>
                        </RouterLink>
                        <button type="button" @click="toggleCategory(node.category.id)"
                            :aria-expanded="isCategoryExpanded(node.category.id)"
                            :aria-label="`Toggle ${node.category.name} submenu`"
                            class="mr-1 hidden h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-gemini-blue/10 md:flex">
                            <ChevronRight class="h-4 w-4 transition-transform duration-150"
                                :class="{ 'rotate-90': isCategoryExpanded(node.category.id) }" />
                        </button>
                    </div>

                    <div v-if="isCategoryExpanded(node.category.id)"
                        class="flex flex-col gap-1 md:ml-4 md:border-l md:border-gemini-border md:pl-2">
                        <RouterLink v-if="isMusicNode(node)" to="/playlists" aria-label="Playlists" title="Playlists"
                            class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                            :class="[
                                isPlaylistsRoute
                                    ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                    : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                            ]">
                            <ListMusic class="h-4 w-4 shrink-0" />
                            <span class="hidden md:inline">Playlists</span>
                        </RouterLink>

                        <RouterLink v-if="isMusicNode(node)" to="/music/complete-albums" aria-label="Complete Albums" title="Complete Albums"
                            class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                            :class="[
                                isCompleteAlbumsRoute
                                    ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                    : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                            ]">
                            <Disc3 class="h-4 w-4 shrink-0" />
                            <span class="hidden md:inline">Complete Albums</span>
                        </RouterLink>

                        <RouterLink v-if="isMusicNode(node)" to="/music/cd-check" aria-label="CD Scanner" title="CD Scanner"
                            class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                            :class="[
                                isCdCheckRoute
                                    ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                    : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                            ]">
                            <Camera class="h-4 w-4 shrink-0" />
                            <span class="hidden md:inline">CD Scanner</span>
                        </RouterLink>

                        <RouterLink v-for="child in node.children" :key="child.id" :to="`/categories/${child.slug}`"
                            :aria-label="child.name" :title="child.name"
                            class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                            :class="[
                                isCategoryRoute(child.slug)
                                    ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                                    : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                            ]">
                            <component :is="resolveCategoryIcon(child.icon)" class="h-4 w-4 shrink-0" />
                            <span class="hidden flex-1 truncate md:inline">{{ child.name }}</span>
                            <span v-if="child.fileCount > 0"
                                class="hidden font-mono text-[11px] text-gemini-subtext md:inline">
                                {{ formatFileCount(child.fileCount) }}
                            </span>
                        </RouterLink>
                    </div>
                </div>

                <RouterLink v-else :to="`/categories/${node.category.slug}`"
                    :aria-label="node.category.name" :title="node.category.name"
                    class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                    :class="[
                        isCategoryRoute(node.category.slug)
                            ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                            : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                    ]">
                    <component :is="resolveCategoryIcon(node.category.icon)" class="h-4 w-4 shrink-0" />
                    <span class="hidden flex-1 truncate md:inline">{{ node.category.name }}</span>
                    <span v-if="node.category.fileCount > 0"
                        class="hidden font-mono text-[11px] text-gemini-subtext md:inline">
                        {{ formatFileCount(node.category.fileCount) }}
                    </span>
                </RouterLink>
            </template>

            <hr class="my-1 border-gemini-border" />

            <RouterLink to="/categories" aria-label="Manage Categories" title="Manage Categories"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    route.path === '/categories'
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <FolderCog class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Manage Categories</span>
            </RouterLink>

            <RouterLink to="/tags" aria-label="Manage Tags" title="Manage Tags"
                class="flex items-center justify-center gap-3 rounded-xl px-2 py-2.5 text-sm font-medium transition-colors md:justify-start md:px-3.5"
                :class="[
                    route.path.startsWith('/tags')
                        ? 'bg-gemini-blue/10 text-gemini-blue font-semibold'
                        : 'text-gemini-subtext hover:bg-gemini-surface hover:text-gemini-text'
                ]">
                <Tag class="h-4 w-4 shrink-0" />
                <span class="hidden md:inline">Manage Tags</span>
            </RouterLink>
        </nav>
    </aside>
</template>