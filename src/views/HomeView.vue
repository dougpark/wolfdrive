<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import {
    formatDisplayTarget,
    resolveHomepageHref,
    resolveHomepageIcon,
    useHomepageLinks,
} from '@/composables/useHomepageLinks'
import type { HomepageLink } from '@/types/homepage'
import { ArrowUpRight, Home, LayoutGrid, List, Search } from 'lucide-vue-next'

const DENSITY_STORAGE_KEY = 'wolfdrive_homepage_density'

const { links, loading, error, fetchLinks } = useHomepageLinks()
const query = ref('')
const searchContainerRef = ref<HTMLDivElement | null>(null)

const storedDensity = typeof window !== 'undefined'
    ? window.localStorage.getItem(DENSITY_STORAGE_KEY)
    : null
const density = ref<'compact' | 'cards'>(storedDensity === 'cards' ? 'cards' : 'compact')

function setDensity(mode: 'compact' | 'cards') {
    density.value = mode
    if (typeof window !== 'undefined') {
        window.localStorage.setItem(DENSITY_STORAGE_KEY, mode)
    }
}

const hostLabel = computed(() => {
    if (typeof window === 'undefined') return 'Homelab'
    return window.location.hostname || 'Homelab'
})

const isSearching = computed(() => query.value.trim().length > 0)

const filteredLinks = computed(() => {
    const q = query.value.trim().toLowerCase()
    if (!q) return links.value
    return links.value.filter((item) =>
        item.title.toLowerCase().includes(q)
        || (item.description || '').toLowerCase().includes(q)
        || item.category.toLowerCase().includes(q)
        || item.url.toLowerCase().includes(q),
    )
})

const pinnedLinks = computed(() =>
    isSearching.value ? [] : links.value.filter((item) => item.isPinned),
)

const groupedLinks = computed(() => {
    const source = isSearching.value
        ? filteredLinks.value
        : links.value.filter((item) => !item.isPinned)

    const groups: Array<{ category: string; items: HomepageLink[] }> = []
    const byCategory = new Map<string, HomepageLink[]>()
    for (const item of source) {
        const key = item.category || 'Homelab'
        let bucket = byCategory.get(key)
        if (!bucket) {
            bucket = []
            byCategory.set(key, bucket)
            groups.push({ category: key, items: bucket })
        }
        bucket.push(item)
    }
    return groups
})

function focusSearch() {
    const input = searchContainerRef.value?.querySelector('input')
    if (input) {
        input.focus()
        input.select()
    }
}

function handleGlobalKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null
    const isInputFocused = target && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.isContentEditable
    )

    if (event.key === '/' && !isInputFocused && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        focusSearch()
        return
    }

    if (event.key === 'Escape' && isSearching.value) {
        query.value = ''
        const input = searchContainerRef.value?.querySelector('input')
        input?.blur()
    }
}

function handleSearchKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && isSearching.value && filteredLinks.value.length > 0) {
        const top = filteredLinks.value[0]!
        const href = resolveHomepageHref(top.url)
        if (top.openInNewTab) {
            window.open(href, '_blank', 'noopener,noreferrer')
        } else {
            window.location.href = href
        }
    }
}

onMounted(() => {
    document.title = 'Home — Start Page'
    void fetchLinks(false)
    window.addEventListener('keydown', handleGlobalKeydown)
})

onUnmounted(() => {
    window.removeEventListener('keydown', handleGlobalKeydown)
    document.title = 'WolfDrive'
})
</script>

<template>
    <div class="min-h-screen bg-gemini-surface text-gemini-text">
        <div class="mx-auto flex max-w-7xl flex-col gap-6 p-4 sm:p-8">
            <!-- Header -->
            <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card px-6 py-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                <div class="flex items-center gap-3">
                    <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                        <Home class="h-5 w-5" />
                    </div>
                    <div>
                        <h1 class="text-lg font-semibold tracking-tight text-gemini-text">
                            Home Network
                        </h1>
                        <p class="text-xs text-gemini-subtext">
                            {{ hostLabel }} · Press <span class="font-mono text-gemini-text">/</span> to quick-launch
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <div ref="searchContainerRef" class="relative w-full sm:w-72" @keydown="handleSearchKeydown">
                        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext" />
                        <BaseInput
                            v-model="query"
                            placeholder="Filter links... (/ then Enter)"
                            class="!py-2 !pl-9 !text-sm"
                        />
                    </div>

                    <div class="flex items-center gap-1 rounded-xl border border-gemini-border bg-gemini-surface p-1">
                        <BaseButton
                            :variant="density === 'compact' ? 'primary' : 'secondary'"
                            aria-label="Compact density"
                            title="Compact multi-column view"
                            class="!border-0 !px-2.5 !py-1.5 !text-xs"
                            @click="setDensity('compact')"
                        >
                            <List class="h-3.5 w-3.5" />
                            Compact
                        </BaseButton>
                        <BaseButton
                            :variant="density === 'cards' ? 'primary' : 'secondary'"
                            aria-label="Cards density"
                            title="Spacious card view"
                            class="!border-0 !px-2.5 !py-1.5 !text-xs"
                            @click="setDensity('cards')"
                        >
                            <LayoutGrid class="h-3.5 w-3.5" />
                            Cards
                        </BaseButton>
                    </div>
                </div>
            </header>

            <!-- Error Banner -->
            <div
                v-if="error"
                class="rounded-2xl border border-gemini-border bg-gemini-card px-5 py-3.5 text-sm text-gemini-text shadow-sm"
            >
                {{ error }}
            </div>

            <!-- Loading State -->
            <div
                v-if="loading"
                class="rounded-3xl border border-gemini-border bg-gemini-card p-12 text-center text-sm text-gemini-subtext shadow-sm"
            >
                Loading links...
            </div>

            <!-- Empty State -->
            <div
                v-else-if="pinnedLinks.length === 0 && groupedLinks.length === 0"
                class="rounded-3xl border border-gemini-border bg-gemini-card p-12 text-center shadow-sm"
            >
                <p class="text-sm font-medium text-gemini-text">
                    {{ isSearching ? 'No matching links' : 'No links configured yet' }}
                </p>
                <p class="mt-1 text-xs text-gemini-subtext">
                    {{ isSearching ? 'Press Esc to clear the filter.' : 'Add links in WolfDrive under Settings → Homepage Links.' }}
                </p>
            </div>

            <main v-else class="flex flex-col gap-6">
                <!-- Pinned Hero Row -->
                <section v-if="pinnedLinks.length > 0" class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <a
                        v-for="item in pinnedLinks"
                        :key="item.id"
                        :href="resolveHomepageHref(item.url)"
                        :target="item.openInNewTab ? '_blank' : undefined"
                        :rel="item.openInNewTab ? 'noopener noreferrer' : undefined"
                        class="group flex flex-col justify-between gap-2.5 rounded-2xl border border-gemini-border bg-gemini-card p-4 shadow-sm transition-all hover:border-gemini-blue hover:shadow-md"
                    >
                        <div class="flex items-center justify-between gap-2">
                            <div class="flex min-w-0 items-center gap-3">
                                <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gemini-blue/10 text-gemini-blue">
                                    <component :is="resolveHomepageIcon(item.icon)" class="h-4 w-4" />
                                </div>
                                <div class="min-w-0">
                                    <h2 class="truncate text-sm font-semibold tracking-tight text-gemini-text group-hover:text-gemini-blue">
                                        {{ item.title }}
                                    </h2>
                                    <p class="truncate font-mono text-xs text-gemini-subtext">
                                        {{ formatDisplayTarget(item.url) }}
                                    </p>
                                </div>
                            </div>
                            <ArrowUpRight class="h-4 w-4 shrink-0 text-gemini-subtext transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-gemini-blue" />
                        </div>
                        <p v-if="item.description" class="line-clamp-2 text-xs leading-relaxed text-gemini-subtext">
                            {{ item.description }}
                        </p>
                    </a>
                </section>

                <!-- Compact Multi-Column Category Panels -->
                <section
                    v-if="density === 'compact' && groupedLinks.length > 0"
                    class="grid grid-cols-1 items-start gap-5 md:grid-cols-2 lg:grid-cols-3"
                >
                    <div
                        v-for="group in groupedLinks"
                        :key="group.category"
                        class="flex flex-col gap-2 rounded-3xl border border-gemini-border bg-gemini-card p-5 shadow-sm"
                    >
                        <div class="flex items-center justify-between px-1 pb-1">
                            <h2 class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                {{ group.category }}
                            </h2>
                            <span class="text-xs text-gemini-subtext">{{ group.items.length }}</span>
                        </div>

                        <div class="flex flex-col divide-y divide-gemini-border/60">
                            <a
                                v-for="item in group.items"
                                :key="item.id"
                                :href="resolveHomepageHref(item.url)"
                                :target="item.openInNewTab ? '_blank' : undefined"
                                :rel="item.openInNewTab ? 'noopener noreferrer' : undefined"
                                :title="item.description || formatDisplayTarget(item.url)"
                                class="group flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-gemini-surface"
                            >
                                <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gemini-surface text-gemini-blue group-hover:bg-gemini-blue/10">
                                    <component :is="resolveHomepageIcon(item.icon)" class="h-3.5 w-3.5" />
                                </div>
                                <div class="min-w-0 flex-1">
                                    <p class="truncate text-sm font-medium text-gemini-text group-hover:text-gemini-blue">
                                        {{ item.title }}
                                    </p>
                                    <p v-if="item.description" class="truncate text-xs text-gemini-subtext">
                                        {{ item.description }}
                                    </p>
                                </div>
                                <span class="hidden shrink-0 font-mono text-xs text-gemini-subtext sm:inline">
                                    {{ formatDisplayTarget(item.url).slice(0, 18) }}
                                </span>
                            </a>
                        </div>
                    </div>
                </section>

                <!-- Spacious Cards Mode -->
                <div v-else-if="groupedLinks.length > 0" class="flex flex-col gap-6">
                    <section
                        v-for="group in groupedLinks"
                        :key="group.category"
                        class="flex flex-col gap-3"
                    >
                        <h2 class="px-1 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                            {{ group.category }}
                        </h2>

                        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                            <a
                                v-for="item in group.items"
                                :key="item.id"
                                :href="resolveHomepageHref(item.url)"
                                :target="item.openInNewTab ? '_blank' : undefined"
                                :rel="item.openInNewTab ? 'noopener noreferrer' : undefined"
                                class="group flex flex-col justify-between gap-3 rounded-xl border border-gemini-border bg-gemini-card p-5 shadow-sm transition-all hover:border-gemini-blue hover:shadow-md"
                            >
                                <div class="flex items-start justify-between gap-3">
                                    <div class="flex min-w-0 items-center gap-3">
                                        <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue transition-colors group-hover:bg-gemini-blue/10">
                                            <component :is="resolveHomepageIcon(item.icon)" class="h-5 w-5" />
                                        </div>
                                        <div class="min-w-0">
                                            <h3 class="truncate text-base font-medium tracking-tight text-gemini-text group-hover:text-gemini-blue">
                                                {{ item.title }}
                                            </h3>
                                            <p class="truncate text-xs text-gemini-subtext">
                                                {{ formatDisplayTarget(item.url) }}
                                            </p>
                                        </div>
                                    </div>

                                    <ArrowUpRight
                                        class="h-4 w-4 shrink-0 text-gemini-subtext transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-gemini-blue"
                                    />
                                </div>

                                <p
                                    v-if="item.description"
                                    class="text-sm leading-relaxed text-gemini-subtext"
                                >
                                    {{ item.description }}
                                </p>
                            </a>
                        </div>
                    </section>
                </div>
            </main>
        </div>
    </div>
</template>
