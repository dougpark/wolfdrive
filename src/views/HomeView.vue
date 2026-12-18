<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import {
    formatDisplayTarget,
    resolveHomepageHref,
    resolveHomepageIcon,
    useHomepageLinks,
} from '@/composables/useHomepageLinks'
import type { HomepageLink } from '@/types/homepage'
import { ArrowUpRight, Home, Search } from 'lucide-vue-next'

const { links, loading, error, fetchLinks } = useHomepageLinks()
const query = ref('')

const hostLabel = computed(() => {
    if (typeof window === 'undefined') return 'Homelab'
    return window.location.hostname || 'Homelab'
})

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

const groupedLinks = computed(() => {
    const groups: Array<{ category: string; items: HomepageLink[] }> = []
    const byCategory = new Map<string, HomepageLink[]>()
    for (const item of filteredLinks.value) {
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

onMounted(() => {
    document.title = 'Home — Start Page'
    void fetchLinks(false)
})

onUnmounted(() => {
    document.title = 'WolfDrive'
})
</script>

<template>
    <div class="min-h-screen bg-gemini-surface text-gemini-text">
        <div class="mx-auto flex max-w-6xl flex-col gap-8 p-6 sm:p-8">
            <!-- Header -->
            <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                <div class="flex items-center gap-3.5">
                    <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                        <Home class="h-5 w-5" />
                    </div>
                    <div>
                        <h1 class="text-xl font-semibold tracking-tight text-gemini-text">
                            Home Network
                        </h1>
                        <p class="text-xs text-gemini-subtext">
                            {{ hostLabel }} · Homelab Start Page
                        </p>
                    </div>
                </div>

                <div class="relative w-full sm:w-72">
                    <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gemini-subtext" />
                    <BaseInput
                        v-model="query"
                        placeholder="Filter links..."
                        class="!pl-9"
                    />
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
                v-else-if="groupedLinks.length === 0"
                class="rounded-3xl border border-gemini-border bg-gemini-card p-12 text-center shadow-sm"
            >
                <p class="text-sm font-medium text-gemini-text">
                    {{ query ? 'No matching links' : 'No links configured yet' }}
                </p>
                <p class="mt-1 text-xs text-gemini-subtext">
                    {{ query ? 'Try a different search term.' : 'Add links in WolfDrive under Settings → Homepage Links.' }}
                </p>
            </div>

            <!-- Grouped Link Cards -->
            <main v-else class="flex flex-col gap-8">
                <section
                    v-for="group in groupedLinks"
                    :key="group.category"
                    class="flex flex-col gap-4"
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
                                <div class="flex items-center gap-3">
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
            </main>
        </div>
    </div>
</template>
