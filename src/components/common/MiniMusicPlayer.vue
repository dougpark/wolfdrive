<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Maximize2, Music, Pause, Play, SkipBack, SkipForward } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useMusicPlayer } from '@/composables/useMusicPlayer'

const route = useRoute()
const router = useRouter()
const { playlist, currentIndex, isPlaying, position, duration, loadError, currentTrack, previous, toggle, next, seek } = useMusicPlayer()
const track = computed(currentTrack)
const artFailed = ref(false)
const isMusicView = computed(() => route.name === 'music-play' || route.name === 'music-playlist' || route.name === 'music-now-playing')
const seekValue = computed({
    get: () => String(position.value),
    set: (value: string) => seek(Number(value)),
})

watch(() => track.value?.id, () => { artFailed.value = false })

function formatTime(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
    return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`
}
</script>

<template>
    <aside v-if="track && !isMusicView"
        class="fixed bottom-4 left-4 right-4 z-40 max-w-sm rounded-3xl border border-gemini-border bg-gemini-card p-4 text-gemini-text shadow-md sm:left-auto sm:w-full"
        aria-label="Music mini-player">
        <div class="flex items-center gap-3">
            <div class="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gemini-surface">
                <img v-if="!artFailed" :src="`/api/audio/${encodeURIComponent(track.id)}/art`"
                    alt="" class="h-full w-full object-cover" @error="artFailed = true" />
                <Music v-else class="h-6 w-6 text-gemini-subtext" />
            </div>
            <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-semibold">{{ track.audioTitle || track.filename }}</p>
                <p class="truncate text-xs text-gemini-subtext">{{ track.audioArtist || 'Unknown artist' }}</p>
            </div>
            <BaseButton aria-label="Open full music player" title="Open full music player"
                @click="router.push('/music/now-playing')">
                <Maximize2 class="h-4 w-4" />
            </BaseButton>
        </div>
        <div class="mt-3 flex items-center gap-2 text-xs text-gemini-subtext">
            <span>{{ formatTime(position) }}</span>
            <BaseInput v-model="seekValue" type="range" min="0" :max="duration || 0" step="1"
                aria-label="Seek track" class="min-w-0 flex-1 accent-gemini-blue" />
            <span>{{ formatTime(duration) }}</span>
        </div>
        <div class="mt-2 flex items-center justify-center gap-2">
            <BaseButton :disabled="currentIndex <= 0" aria-label="Previous track" title="Previous track" @click="previous">
                <SkipBack class="h-4 w-4" />
            </BaseButton>
            <BaseButton variant="primary" :aria-label="isPlaying ? 'Pause' : 'Play'"
                :title="isPlaying ? 'Pause' : 'Play'" @click="toggle">
                <Pause v-if="isPlaying" class="h-4 w-4" />
                <Play v-else class="h-4 w-4" />
            </BaseButton>
            <BaseButton :disabled="currentIndex >= playlist.length - 1" aria-label="Next track" title="Next track" @click="next">
                <SkipForward class="h-4 w-4" />
            </BaseButton>
        </div>
        <p v-if="loadError" role="status" class="mt-2 text-sm text-gemini-subtext">{{ loadError }}</p>
    </aside>
</template>
