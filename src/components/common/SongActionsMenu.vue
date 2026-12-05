<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Disc3, Download, Info, ListPlus, MoreVertical, Sparkles, User } from 'lucide-vue-next'
import type { MediaFile } from '@/types/media'

const props = withDefaults(defineProps<{
    track: MediaFile
    align?: 'left' | 'right'
    size?: 'sm' | 'md'
    creatingInstant?: boolean
}>(), {
    align: 'right',
    size: 'sm',
    creatingInstant: false,
})

const emit = defineEmits<{
    'instant-playlist': [track: MediaFile]
    'add-to-playlist': [track: MediaFile]
    'play-album': [track: MediaFile]
    'play-artist': [track: MediaFile]
    'show-song-info': [track: MediaFile]
}>()

const MENU_WIDTH = 208

const isOpen = ref(false)
const rootEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const menuPos = ref({ top: 0, left: 0 })

const trackLabel = computed(() => props.track.audioTitle || props.track.filename.replace(/\.[^.]+$/, ''))
const streamUrl = computed(() => `/api/stream/${encodeURIComponent(props.track.id)}`)
const hasArtist = computed(() => Boolean(props.track.audioArtist && props.track.audioArtist !== 'Unknown Artist'))
const hasAlbum = computed(() => Boolean(props.track.audioAlbum && props.track.audioAlbum !== 'Unknown Album'))

function positionMenu() {
    const trigger = triggerEl.value
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const menuHeight = menuEl.value?.offsetHeight ?? 240
    let top = rect.bottom + 4
    if (top + menuHeight > window.innerHeight) {
        top = Math.max(4, rect.top - menuHeight - 4)
    }
    let left = props.align === 'right' ? rect.right - MENU_WIDTH : rect.left
    left = Math.min(Math.max(4, left), window.innerWidth - MENU_WIDTH - 4)
    menuPos.value = { top, left }
}

function closeMenu() {
    isOpen.value = false
}

async function toggleMenu() {
    isOpen.value = !isOpen.value
    if (isOpen.value) {
        await nextTick()
        positionMenu()
    }
}

function handleDocumentClick(event: MouseEvent) {
    const target = event.target as Node
    if (rootEl.value?.contains(target) || menuEl.value?.contains(target)) return
    closeMenu()
}

function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeMenu()
}

function triggerInstantPlaylist() {
    if (props.creatingInstant) return
    emit('instant-playlist', props.track)
    closeMenu()
}

function triggerAddToPlaylist() {
    emit('add-to-playlist', props.track)
    closeMenu()
}

function triggerPlayAlbum() {
    emit('play-album', props.track)
    closeMenu()
}

function triggerPlayArtist() {
    emit('play-artist', props.track)
    closeMenu()
}

function triggerSongInfo() {
    emit('show-song-info', props.track)
    closeMenu()
}

function downloadTrack() {
    const link = document.createElement('a')
    link.href = streamUrl.value
    link.download = props.track.filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    closeMenu()
}

onMounted(() => {
    document.addEventListener('click', handleDocumentClick)
    document.addEventListener('keydown', handleKeydown)
    window.addEventListener('scroll', closeMenu, true)
})

onBeforeUnmount(() => {
    document.removeEventListener('click', handleDocumentClick)
    document.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('scroll', closeMenu, true)
})
</script>

<template>
    <div ref="rootEl" class="relative inline-flex" @click.stop @dblclick.stop>
        <button
            ref="triggerEl"
            type="button"
            class="shrink-0 cursor-pointer rounded-xl p-2 transition-colors hover:bg-gemini-surface hover:text-gemini-blue"
            :class="isOpen ? 'bg-gemini-blue/10 text-gemini-blue' : 'text-gemini-subtext'"
            :aria-expanded="isOpen"
            :aria-label="`Actions for ${trackLabel}`"
            title="Song actions"
            @click="toggleMenu"
        >
            <MoreVertical :class="size === 'md' ? 'h-5 w-5' : 'h-4 w-4'" />
        </button>

        <Teleport to="body">
            <div
                v-if="isOpen"
                ref="menuEl"
                :style="{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }"
                class="fixed z-50 w-52 overflow-hidden rounded-xl border border-gemini-border bg-gemini-card py-1 text-sm text-gemini-text shadow-md"
                role="menu"
            >
                <button
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="creatingInstant"
                    role="menuitem"
                    @click="triggerInstantPlaylist"
                >
                    <Sparkles class="h-4 w-4 text-gemini-blue" />
                    <span class="font-medium">{{ creatingInstant ? 'Creating playlist...' : 'Instant Playlist' }}</span>
                </button>
                <button
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem"
                    @click="triggerAddToPlaylist"
                >
                    <ListPlus class="h-4 w-4 text-gemini-subtext" />
                    <span>Add to playlist</span>
                </button>
                <button
                    v-if="hasAlbum"
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem"
                    @click="triggerPlayAlbum"
                >
                    <Disc3 class="h-4 w-4 text-gemini-subtext" />
                    <span>Play album</span>
                </button>
                <button
                    v-if="hasArtist"
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem"
                    @click="triggerPlayArtist"
                >
                    <User class="h-4 w-4 text-gemini-subtext" />
                    <span>Play artist</span>
                </button>
                <button
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem"
                    @click="triggerSongInfo"
                >
                    <Info class="h-4 w-4 text-gemini-subtext" />
                    <span>Song Info</span>
                </button>
                <button
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gemini-surface"
                    role="menuitem"
                    @click="downloadTrack"
                >
                    <Download class="h-4 w-4 text-gemini-subtext" />
                    <span>Download</span>
                </button>
            </div>
        </Teleport>
    </div>
</template>
