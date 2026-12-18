<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronLeft, Download, ExternalLink, Info, ListPlus, MessageSquareText, MoreVertical, Pencil, PlayCircle, Sparkles, Star, Tag as TagIcon, Tags, X } from 'lucide-vue-next'
import { useAiChatPanel } from '@/composables/useAiChatPanel'
import { getRating, setRating } from '@/composables/useFileRating'
import { usePlaylists } from '@/composables/usePlaylists'
import { getCategoryIcon } from '@/config/libraryCategories'
import StarRating from '@/components/common/StarRating.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import type { MediaFile } from '@/types/media'

const props = withDefaults(defineProps<{
    file: MediaFile
    align?: 'left' | 'right'
}>(), {
    align: 'right',
})

const emit = defineEmits<{
    (e: 'edit-categories'): void
    (e: 'edit-tags'): void
    (e: 'add-to-playlist'): void
    (e: 'show-song-info'): void
}>()

// Menu/submenu width constants (must match the Tailwind w-48/w-40 classes below) —
// used to compute fixed viewport positions since the panels are teleported to <body>
// to escape the row list's `overflow-hidden` ancestor.
const MENU_WIDTH = 192
const SUBMENU_WIDTH = 160

const isOpen = ref(false)
const isRatingOpen = ref(false)
const isMobile = ref(false)
let mobileMql: MediaQueryList | null = null
const rootEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const ratingTriggerEl = ref<HTMLElement | null>(null)
const submenuEl = ref<HTMLElement | null>(null)
const menuPos = ref({ top: 0, left: 0 })
const submenuPos = ref({ top: 0, left: 0 })
let closeRatingTimer: ReturnType<typeof setTimeout> | null = null

function updateIsMobile(event?: MediaQueryListEvent) {
    isMobile.value = event ? event.matches : (mobileMql?.matches ?? false)
}

function handleWindowScroll() {
    // Only close the detached desktop popover on scroll; the mobile bottom sheet
    // is fixed to the viewport and may scroll internally.
    if (!isMobile.value) closeMenu()
}

const router = useRouter()
const streamUrl = computed(() => `/api/stream/${encodeURIComponent(props.file.id)}`)
const previewUrl = computed(() => `/preview/${encodeURIComponent(props.file.id)}`)
const currentRating = computed(() => getRating(props.file))
const { open: openAiPanel } = useAiChatPanel()
const { createInstantPlaylist } = usePlaylists()
const isCreatingInstant = ref(false)

const showRenameModal = ref(false)
const renameDraft = ref('')
const isRenaming = ref(false)
const renameError = ref('')

function openRenameModal() {
    closeMenu()
    renameDraft.value = props.file.filename.replace(/\.(md|markdown|txt)$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')
    renameError.value = ''
    showRenameModal.value = true
}

async function submitRename() {
    const nextName = renameDraft.value.trim()
    if (!nextName || isRenaming.value) return
    isRenaming.value = true
    renameError.value = ''
    try {
        const res = await fetch(`/api/files/${encodeURIComponent(props.file.id)}/rename`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: nextName, updateFrontmatter: true }),
        })
        const data = await res.json().catch(() => ({})) as { filename?: string; relativePath?: string; error?: string }
        if (!res.ok) throw new Error(data.error || `Rename failed (${res.status})`)
        if (data.filename && data.relativePath) {
            props.file.filename = data.filename
            props.file.relativePath = data.relativePath
        }
        showRenameModal.value = false
    } catch (err) {
        renameError.value = err instanceof Error ? err.message : 'Rename failed'
    } finally {
        isRenaming.value = false
    }
}

function positionMenu() {
    const trigger = triggerEl.value
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const menuHeight = menuEl.value?.offsetHeight ?? 260
    let top = rect.bottom + 4
    if (top + menuHeight > window.innerHeight) top = Math.max(4, rect.top - menuHeight - 4)
    let left = props.align === 'right' ? rect.right - MENU_WIDTH : rect.left
    left = Math.min(Math.max(4, left), window.innerWidth - MENU_WIDTH - 4)
    menuPos.value = { top, left }
}

function positionSubmenu() {
    const trigger = ratingTriggerEl.value
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const submenuHeight = submenuEl.value?.offsetHeight ?? 280
    let left = rect.left - SUBMENU_WIDTH - 4
    if (left < 4) left = rect.right + 4
    const top = Math.min(rect.top, window.innerHeight - submenuHeight - 4)
    submenuPos.value = { top: Math.max(4, top), left }
}

function closeMenu() {
    isOpen.value = false
    isRatingOpen.value = false
}

async function toggleMenu() {
    isOpen.value = !isOpen.value
    if (isOpen.value) {
        if (!isMobile.value) {
            await nextTick()
            positionMenu()
        }
    } else {
        isRatingOpen.value = false
    }
}

function toggleRatingSubmenu() {
    if (isRatingOpen.value) {
        isRatingOpen.value = false
    } else {
        openRatingSubmenu()
    }
}

function openRatingSubmenu() {
    if (closeRatingTimer) {
        clearTimeout(closeRatingTimer)
        closeRatingTimer = null
    }
    isRatingOpen.value = true
    nextTick(positionSubmenu)
}

function scheduleCloseSubmenu() {
    closeRatingTimer = setTimeout(() => { isRatingOpen.value = false }, 150)
}

function handleDocumentClick(event: MouseEvent) {
    const target = event.target as Node
    if (rootEl.value?.contains(target) || menuEl.value?.contains(target) || submenuEl.value?.contains(target)) return
    closeMenu()
}

function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeMenu()
}

function downloadFile() {
    const link = document.createElement('a')
    link.href = `${streamUrl.value}?download=1`
    link.download = props.file.filename
    document.body.append(link)
    link.click()
    link.remove()
    closeMenu()
}

function openInNewTab() {
    window.open(previewUrl.value, '_blank', 'noopener,noreferrer')
    closeMenu()
}

function playAlbum() {
    router.push(`/music/play/${props.file.id}`)
    closeMenu()
}

async function rate(value: number) {
    const updated = await setRating(props.file.id, value)
    if (updated) props.file.tags = updated
    closeMenu()
}

function askLocalAi() {
    openAiPanel(props.file)
    closeMenu()
}

function editCategories() {
    emit('edit-categories')
    closeMenu()
}

function editTags() {
    emit('edit-tags')
    closeMenu()
}

function addToPlaylist() {
    emit('add-to-playlist')
    closeMenu()
}

function showSongInfo() {
    emit('show-song-info')
    closeMenu()
}

async function createInstant() {
    if (isCreatingInstant.value) return
    isCreatingInstant.value = true
    try {
        const res = await createInstantPlaylist(props.file.id)
        closeMenu()
        if (res.playlist) {
            router.push(`/playlists/${res.playlist.id}`)
        }
    } finally {
        isCreatingInstant.value = false
    }
}

onMounted(() => {
    mobileMql = window.matchMedia('(max-width: 767px)')
    updateIsMobile()
    mobileMql.addEventListener('change', updateIsMobile)
    document.addEventListener('click', handleDocumentClick)
    document.addEventListener('keydown', handleKeydown)
    // 'scroll' doesn't bubble, so a capturing window listener is needed to catch
    // scrolling inside AppLayout's <main> and close the now-detached fixed menu.
    window.addEventListener('scroll', handleWindowScroll, true)
})

onBeforeUnmount(() => {
    mobileMql?.removeEventListener('change', updateIsMobile)
    document.removeEventListener('click', handleDocumentClick)
    document.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('scroll', handleWindowScroll, true)
    if (closeRatingTimer) clearTimeout(closeRatingTimer)
})
</script>

<template>
    <div ref="rootEl" class="relative inline-flex" @click.stop @dblclick.stop>
        <button ref="triggerEl" type="button"
            class="cursor-pointer rounded-lg p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
            :aria-expanded="isOpen" :aria-label="`Actions for ${props.file.filename}`" title="File actions"
            @click="toggleMenu">
            <slot name="trigger" :is-open="isOpen">
                <MoreVertical class="h-4 w-4" />
            </slot>
        </button>

        <Teleport to="body">
            <!-- Mobile Bottom Sheet -->
            <div v-if="isOpen && isMobile"
                class="fixed inset-0 z-[55] bg-gemini-text/40 transition-opacity"
                @click="closeMenu">
                <div ref="menuEl"
                    class="fixed inset-x-0 bottom-0 z-[60] max-h-[85vh] overflow-y-auto rounded-t-3xl border-t border-gemini-border bg-gemini-card pb-6 pt-3 text-gemini-text shadow-lg"
                    role="dialog" aria-modal="true" :aria-label="`Actions for ${props.file.filename}`"
                    @click.stop>
                    <div class="mx-auto mb-3 h-1 w-10 rounded-full bg-gemini-border" />

                    <div class="flex items-center gap-3 border-b border-gemini-border px-5 pb-3.5">
                        <component :is="getCategoryIcon(props.file.mediaCategory)"
                            class="h-5 w-5 shrink-0 text-gemini-blue" />
                        <div class="min-w-0 flex-1">
                            <p class="truncate text-sm font-semibold text-gemini-text">{{ props.file.filename }}</p>
                            <p class="truncate font-mono text-xs text-gemini-subtext">{{ props.file.relativePath }}</p>
                        </div>
                        <button type="button"
                            class="shrink-0 cursor-pointer rounded-xl p-2 text-gemini-subtext transition-colors hover:bg-gemini-surface hover:text-gemini-text"
                            aria-label="Close actions" @click="closeMenu">
                            <X class="h-4 w-4" />
                        </button>
                    </div>

                    <div class="flex items-center justify-between border-b border-gemini-border px-5 py-3">
                        <span class="flex items-center gap-3 text-sm text-gemini-text">
                            <Star class="h-4 w-4 text-gemini-subtext" />
                            <span>Rating</span>
                        </span>
                        <StarRating :rating="currentRating" interactive size="md" @rate="rate" />
                    </div>

                    <div class="py-1.5 text-sm" role="menu">
                        <button type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="downloadFile">
                            <Download class="h-4 w-4 text-gemini-subtext" />
                            <span>Download</span>
                        </button>
                        <button v-if="props.file.mediaCategory === 'audio'" type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="playAlbum">
                            <PlayCircle class="h-4 w-4 text-gemini-subtext" />
                            <span>Play</span>
                        </button>
                        <button v-if="props.file.mediaCategory === 'audio'" type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="addToPlaylist">
                            <ListPlus class="h-4 w-4 text-gemini-subtext" />
                            <span>Add to playlist</span>
                        </button>
                        <button v-if="props.file.mediaCategory === 'audio'" type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface disabled:opacity-50"
                            :disabled="isCreatingInstant"
                            role="menuitem" @click="createInstant">
                            <Sparkles class="h-4 w-4 text-gemini-subtext" />
                            <span>Instant Playlist</span>
                        </button>
                        <button v-if="props.file.mediaCategory === 'audio'" type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="showSongInfo">
                            <Info class="h-4 w-4 text-gemini-subtext" />
                            <span>Song Info</span>
                        </button>
                        <button type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="openInNewTab">
                            <ExternalLink class="h-4 w-4 text-gemini-subtext" />
                            <span>Open in new tab</span>
                        </button>
                        <button v-if="props.file.isWritable" type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="openRenameModal">
                            <Pencil class="h-4 w-4 text-gemini-subtext" />
                            <span>Rename…</span>
                        </button>
                        <button type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="editCategories">
                            <Tags class="h-4 w-4 text-gemini-subtext" />
                            <span>Edit categories</span>
                        </button>
                        <button type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="editTags">
                            <TagIcon class="h-4 w-4 text-gemini-subtext" />
                            <span>Manage tags</span>
                        </button>
                        <button type="button"
                            class="flex w-full cursor-pointer items-center gap-3.5 px-5 py-3 text-left transition-colors hover:bg-gemini-surface"
                            role="menuitem" @click="askLocalAi">
                            <MessageSquareText class="h-4 w-4 text-gemini-subtext" />
                            <span>Ask local AI</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- Desktop Popover Menu -->
            <div v-else-if="isOpen" ref="menuEl" :style="{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }"
                class="fixed z-[60] w-48 overflow-visible rounded-xl border border-gemini-border bg-gemini-card py-1 text-sm text-gemini-text shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
                role="menu">
                <button type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="downloadFile">
                    <Download class="h-4 w-4 text-gemini-subtext" />
                    <span>Download</span>
                </button>
                <button v-if="props.file.mediaCategory === 'audio'" type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="playAlbum">
                    <PlayCircle class="h-4 w-4 text-gemini-subtext" />
                    <span>Play</span>
                </button>
                <button v-if="props.file.mediaCategory === 'audio'" type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="addToPlaylist">
                    <ListPlus class="h-4 w-4 text-gemini-subtext" />
                    <span>Add to playlist</span>
                </button>
                <button v-if="props.file.mediaCategory === 'audio'" type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface disabled:opacity-50"
                    :disabled="isCreatingInstant"
                    role="menuitem" @click="createInstant">
                    <Sparkles class="h-4 w-4 text-gemini-subtext" />
                    <span>Instant Playlist</span>
                </button>
                <button v-if="props.file.mediaCategory === 'audio'" type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="showSongInfo">
                    <Info class="h-4 w-4 text-gemini-subtext" />
                    <span>Song Info</span>
                </button>
                <button type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="openInNewTab">
                    <ExternalLink class="h-4 w-4 text-gemini-subtext" />
                    <span>Open in new tab</span>
                </button>
                <button ref="ratingTriggerEl" type="button"
                    class="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="toggleRatingSubmenu" @mouseenter="openRatingSubmenu" @mouseleave="scheduleCloseSubmenu">
                    <span class="flex items-center gap-3">
                        <Star class="h-4 w-4 text-gemini-subtext" />
                        <span>Rating</span>
                    </span>
                    <ChevronLeft class="h-3.5 w-3.5 text-gemini-subtext" />
                </button>
                <button v-if="props.file.isWritable" type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="openRenameModal">
                    <Pencil class="h-4 w-4 text-gemini-subtext" />
                    <span>Rename…</span>
                </button>
                <button type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="editCategories">
                    <Tags class="h-4 w-4 text-gemini-subtext" />
                    <span>Edit categories</span>
                </button>
                <button type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="editTags">
                    <TagIcon class="h-4 w-4 text-gemini-subtext" />
                    <span>Manage tags</span>
                </button>
                <button type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem" @click="askLocalAi">
                    <MessageSquareText class="h-4 w-4 text-gemini-subtext" />
                    <span>Ask local AI</span>
                </button>
            </div>
        </Teleport>

        <Teleport to="body">
            <div v-if="isRatingOpen && !isMobile" ref="submenuEl"
                :style="{ top: `${submenuPos.top}px`, left: `${submenuPos.left}px` }"
                class="fixed z-[70] w-40 overflow-hidden rounded-xl border border-gemini-border bg-gemini-card py-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
                @mouseenter="openRatingSubmenu" @mouseleave="scheduleCloseSubmenu">
                <button v-for="n in 6" :key="n" type="button"
                    class="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    :class="currentRating === n - 1 ? 'bg-gemini-blue/10' : ''" role="menuitem" @click="rate(n - 1)">
                    <StarRating :rating="n - 1" size="sm" />
                </button>
            </div>
        </Teleport>

        <ModalShell v-if="showRenameModal" title="Rename Document" @close="showRenameModal = false">
            <template #body>
                <form class="flex flex-col gap-4" @submit.prevent="submitRename">
                    <div>
                        <p class="mb-2 text-xs text-gemini-subtext">
                            Current file: <code class="font-mono text-gemini-text">{{ props.file.filename }}</code>
                        </p>
                        <BaseInput v-model="renameDraft" placeholder="Enter a new document title…" />
                        <p class="mt-1.5 text-xs text-gemini-subtext">
                            Date prefix and <code class="font-mono">.md</code> extension are preserved automatically, and the document's frontmatter title &amp; heading are updated.
                        </p>
                    </div>
                    <p v-if="renameError" class="text-xs text-rose-600 dark:text-rose-400">{{ renameError }}</p>
                    <div class="flex justify-end gap-2">
                        <BaseButton variant="secondary" :disabled="isRenaming" @click="showRenameModal = false">
                            Cancel
                        </BaseButton>
                        <BaseButton type="submit" variant="primary" :disabled="isRenaming || !renameDraft.trim()">
                            {{ isRenaming ? 'Renaming…' : 'Rename' }}
                        </BaseButton>
                    </div>
                </form>
            </template>
        </ModalShell>
    </div>
</template>