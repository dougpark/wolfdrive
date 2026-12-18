<script setup lang="ts">
import { onMounted, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import {
    formatDisplayTarget,
    HOMEPAGE_ICON_OPTIONS,
    resolveHomepageHref,
    resolveHomepageIcon,
    useHomepageLinks,
} from '@/composables/useHomepageLinks'
import type { HomepageLink, HomepageLinkIcon } from '@/types/homepage'
import {
    ArrowDown,
    ArrowUp,
    ExternalLink,
    Eye,
    EyeOff,
    Home,
    Pencil,
    Plus,
    Trash2,
} from 'lucide-vue-next'

const {
    links,
    loading,
    error,
    fetchLinks,
    createLink,
    updateLink,
    reorderLinks,
    deleteLink,
} = useHomepageLinks()

const showEditor = ref(false)
const editingId = ref<string | null>(null)
const formTitle = ref('')
const formUrl = ref('')
const formDescription = ref('')
const formCategory = ref('Homelab')
const formIcon = ref<HomepageLinkIcon>('link')
const formOpenInNewTab = ref(true)
const formIsVisible = ref(true)
const saving = ref(false)
const formError = ref<string | null>(null)

const deletingLink = ref<HomepageLink | null>(null)

function openCreateModal() {
    editingId.value = null
    formTitle.value = ''
    formUrl.value = ''
    formDescription.value = ''
    formCategory.value = 'Homelab'
    formIcon.value = 'link'
    formOpenInNewTab.value = true
    formIsVisible.value = true
    formError.value = null
    showEditor.value = true
}

function openEditModal(item: HomepageLink) {
    editingId.value = item.id
    formTitle.value = item.title
    formUrl.value = item.url
    formDescription.value = item.description || ''
    formCategory.value = item.category || 'Homelab'
    formIcon.value = item.icon
    formOpenInNewTab.value = item.openInNewTab
    formIsVisible.value = item.isVisible
    formError.value = null
    showEditor.value = true
}

async function handleSave() {
    if (!formTitle.value.trim() || !formUrl.value.trim()) {
        formError.value = 'Title and URL are required.'
        return
    }
    saving.value = true
    formError.value = null
    try {
        const payload = {
            title: formTitle.value.trim(),
            url: formUrl.value.trim(),
            description: formDescription.value.trim() || null,
            category: formCategory.value.trim() || 'Homelab',
            icon: formIcon.value,
            openInNewTab: formOpenInNewTab.value,
            isVisible: formIsVisible.value,
        }
        const result = editingId.value
            ? await updateLink(editingId.value, payload)
            : await createLink(payload)
        if (result) {
            showEditor.value = false
        } else {
            formError.value = error.value || 'Failed to save link'
        }
    } finally {
        saving.value = false
    }
}

async function handleToggleVisible(item: HomepageLink) {
    await updateLink(item.id, { isVisible: !item.isVisible })
}

async function handleMove(index: number, direction: -1 | 1) {
    const target = index + direction
    if (target < 0 || target >= links.value.length) return
    const nextOrder = links.value.map((l) => l.id)
    const [moved] = nextOrder.splice(index, 1)
    if (!moved) return
    nextOrder.splice(target, 0, moved)
    await reorderLinks(nextOrder)
}

async function handleConfirmDelete() {
    if (!deletingLink.value) return
    const id = deletingLink.value.id
    deletingLink.value = null
    await deleteLink(id)
}

onMounted(() => {
    void fetchLinks(true)
})
</script>

<template>
    <div class="mx-auto flex max-w-5xl flex-col gap-6 p-6 sm:p-8">
        <!-- Header -->
        <header class="flex flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div class="flex items-center gap-3.5">
                <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gemini-blue/10 text-gemini-blue">
                    <Home class="h-5 w-5" />
                </div>
                <div>
                    <h1 class="text-xl font-semibold tracking-tight text-gemini-text">
                        Homepage Links
                    </h1>
                    <p class="text-xs text-gemini-subtext">
                        Manage the link cards shown on the isolated <span class="font-mono">/</span> start page.
                    </p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <a
                    href="/"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex items-center justify-center gap-2 rounded-xl border border-gemini-border bg-gemini-card px-4 py-2.5 text-sm font-medium text-gemini-text transition-colors hover:bg-gemini-surface"
                >
                    <ExternalLink class="h-4 w-4" />
                    Open Start Page
                </a>
                <BaseButton variant="primary" @click="openCreateModal">
                    <Plus class="h-4 w-4" />
                    Add Link
                </BaseButton>
            </div>
        </header>

        <!-- Error Banner -->
        <div
            v-if="error"
            class="rounded-2xl border border-gemini-border bg-gemini-card px-5 py-3.5 text-sm text-gemini-text shadow-sm"
        >
            {{ error }}
        </div>

        <!-- Links List -->
        <section class="flex flex-col gap-3 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
            <div v-if="loading" class="py-12 text-center text-sm text-gemini-subtext">
                Loading homepage links...
            </div>

            <div
                v-else-if="links.length === 0"
                class="rounded-2xl bg-gemini-surface px-6 py-12 text-center"
            >
                <p class="text-sm font-medium text-gemini-text">No links yet</p>
                <p class="mt-1 text-xs text-gemini-subtext">
                    Click "Add Link" to create your first start page card.
                </p>
            </div>

            <div v-else class="flex flex-col gap-2.5">
                <div
                    v-for="(item, index) in links"
                    :key="item.id"
                    class="flex flex-col gap-3 rounded-xl border border-gemini-border bg-gemini-card p-4 transition-colors hover:border-gemini-blue/40 sm:flex-row sm:items-center sm:justify-between"
                    :class="{ 'opacity-60': !item.isVisible }"
                >
                    <div class="flex min-w-0 items-center gap-3.5">
                        <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue">
                            <component :is="resolveHomepageIcon(item.icon)" class="h-5 w-5" />
                        </div>
                        <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="truncate text-sm font-medium text-gemini-text">
                                    {{ item.title }}
                                </span>
                                <span class="rounded-full bg-gemini-surface px-2.5 py-0.5 text-xs text-gemini-subtext">
                                    {{ item.category }}
                                </span>
                                <span
                                    v-if="!item.isVisible"
                                    class="rounded-full bg-gemini-surface px-2.5 py-0.5 text-xs font-medium text-gemini-subtext"
                                >
                                    Hidden
                                </span>
                            </div>
                            <p v-if="item.description" class="truncate text-xs text-gemini-subtext">
                                {{ item.description }}
                            </p>
                            <a
                                :href="resolveHomepageHref(item.url)"
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-block truncate font-mono text-xs text-gemini-blue hover:underline"
                            >
                                {{ formatDisplayTarget(item.url) }}
                            </a>
                        </div>
                    </div>

                    <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                        <BaseButton
                            variant="secondary"
                            aria-label="Move up"
                            title="Move up"
                            class="!px-2.5 !py-1.5"
                            :disabled="index === 0"
                            @click="handleMove(index, -1)"
                        >
                            <ArrowUp class="h-3.5 w-3.5" />
                        </BaseButton>
                        <BaseButton
                            variant="secondary"
                            aria-label="Move down"
                            title="Move down"
                            class="!px-2.5 !py-1.5"
                            :disabled="index === links.length - 1"
                            @click="handleMove(index, 1)"
                        >
                            <ArrowDown class="h-3.5 w-3.5" />
                        </BaseButton>
                        <BaseButton
                            variant="secondary"
                            :aria-label="item.isVisible ? 'Hide link' : 'Show link'"
                            :title="item.isVisible ? 'Hide from start page' : 'Show on start page'"
                            class="!px-2.5 !py-1.5"
                            @click="handleToggleVisible(item)"
                        >
                            <Eye v-if="item.isVisible" class="h-3.5 w-3.5" />
                            <EyeOff v-else class="h-3.5 w-3.5" />
                        </BaseButton>
                        <BaseButton
                            variant="secondary"
                            aria-label="Edit link"
                            title="Edit link"
                            class="!px-2.5 !py-1.5"
                            @click="openEditModal(item)"
                        >
                            <Pencil class="h-3.5 w-3.5" />
                        </BaseButton>
                        <BaseButton
                            variant="secondary"
                            aria-label="Delete link"
                            title="Delete link"
                            class="!px-2.5 !py-1.5"
                            @click="deletingLink = item"
                        >
                            <Trash2 class="h-3.5 w-3.5" />
                        </BaseButton>
                    </div>
                </div>
            </div>
        </section>

        <!-- Add / Edit Link Modal -->
        <ModalShell
            v-if="showEditor"
            :title="editingId ? 'Edit Homepage Link' : 'Add Homepage Link'"
            @close="showEditor = false"
        >
            <template #body>
                <form class="flex flex-col gap-5" @submit.prevent="handleSave">
                    <div
                        v-if="formError"
                        class="rounded-xl border border-gemini-border bg-gemini-surface px-4 py-2.5 text-xs text-gemini-text"
                    >
                        {{ formError }}
                    </div>

                    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div class="flex flex-col gap-1.5">
                            <label for="hp-title" class="text-sm font-medium text-gemini-text">Title</label>
                            <BaseInput id="hp-title" v-model="formTitle" placeholder="e.g. Open WebUI" autofocus />
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <label for="hp-category" class="text-sm font-medium text-gemini-text">Category</label>
                            <BaseInput id="hp-category" v-model="formCategory" placeholder="e.g. Essentials, Homelab" />
                        </div>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label for="hp-url" class="text-sm font-medium text-gemini-text">URL</label>
                        <BaseInput
                            id="hp-url"
                            v-model="formUrl"
                            placeholder="/share, :3000, :3030/dashboard, or https://example.com"
                        />
                        <p class="text-xs text-gemini-subtext">
                            Use <span class="font-mono">:port</span> (like <span class="font-mono">:8200</span>) to auto-match <span class="font-mono">aistation.local</span>, Tailscale, or LAN IP.
                        </p>
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <label for="hp-desc" class="text-sm font-medium text-gemini-text">Short Description</label>
                        <BaseInput
                            id="hp-desc"
                            v-model="formDescription"
                            placeholder="Brief description shown on the card"
                        />
                    </div>

                    <div class="flex flex-col gap-2">
                        <span class="text-sm font-medium text-gemini-text">Icon</span>
                        <div class="grid grid-cols-4 gap-2 sm:grid-cols-7">
                            <BaseButton
                                v-for="opt in HOMEPAGE_ICON_OPTIONS"
                                :key="opt.value"
                                :variant="formIcon === opt.value ? 'primary' : 'secondary'"
                                class="!flex-col !gap-1 !px-2 !py-2 !text-xs"
                                @click="formIcon = opt.value"
                            >
                                <component :is="opt.component" class="h-4 w-4" />
                                <span class="truncate">{{ opt.label }}</span>
                            </BaseButton>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-6 text-sm text-gemini-text">
                        <label class="flex cursor-pointer items-center gap-2">
                            <input v-model="formOpenInNewTab" type="checkbox" class="h-4 w-4 rounded" />
                            <span>Open in new tab</span>
                        </label>
                        <label class="flex cursor-pointer items-center gap-2">
                            <input v-model="formIsVisible" type="checkbox" class="h-4 w-4 rounded" />
                            <span>Visible on start page</span>
                        </label>
                    </div>

                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="showEditor = false">
                            Cancel
                        </BaseButton>
                        <BaseButton type="submit" variant="primary" :disabled="saving">
                            {{ saving ? 'Saving...' : (editingId ? 'Save Changes' : 'Add Link') }}
                        </BaseButton>
                    </div>
                </form>
            </template>
        </ModalShell>

        <!-- Delete Confirmation Modal -->
        <ModalShell
            v-if="deletingLink"
            title="Delete Homepage Link?"
            @close="deletingLink = null"
        >
            <template #body>
                <div class="flex flex-col gap-5">
                    <p class="text-sm leading-relaxed text-gemini-subtext">
                        Remove <span class="font-medium text-gemini-text">{{ deletingLink.title }}</span>
                        from the start page?
                    </p>
                    <div class="flex justify-end gap-3">
                        <BaseButton variant="secondary" @click="deletingLink = null">
                            Cancel
                        </BaseButton>
                        <BaseButton variant="primary" @click="handleConfirmDelete">
                            Delete Link
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </div>
</template>
