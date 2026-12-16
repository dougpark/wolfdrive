<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Camera, ChevronLeft, ChevronRight, Disc3, Images } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import ModalShell from '@/components/ModalShell.vue'
import type { AlbumCdPhotosResponse, CdPhotoViewType, CdScanPhoto } from '@/types/cdCheck'

const props = withDefaults(defineProps<{
    albumId?: string | null
    trackFileId?: string | null
    artist?: string | null
    album?: string | null
    compact?: boolean
}>(), {
    albumId: null,
    trackFileId: null,
    artist: null,
    album: null,
    compact: false,
})

const router = useRouter()
const data = ref<AlbumCdPhotosResponse | null>(null)
const isLoading = ref(false)
const lightboxIndex = ref<number | null>(null)
let reqId = 0

const photos = computed<CdScanPhoto[]>(() => data.value?.photos || [])
const resolvedAlbumId = computed(() => props.albumId || data.value?.albumId || null)

const activeLightboxPhoto = computed(() =>
    lightboxIndex.value === null ? null : photos.value[lightboxIndex.value] ?? null,
)

function formatViewLabel(view: CdPhotoViewType): string {
    switch (view) {
        case 'front': return 'Front'
        case 'back': return 'Back'
        case 'spine': return 'Spine'
        case 'disc': return 'Disc'
        case 'booklet': return 'Booklet'
        default: return 'Photo'
    }
}

async function loadPhotos() {
    const id = ++reqId
    if (!props.albumId && !props.trackFileId) {
        data.value = null
        return
    }
    isLoading.value = true
    try {
        const url = props.albumId
            ? `/api/music/cd-check/albums/${encodeURIComponent(props.albumId)}/photos`
            : `/api/music/cd-check/by-track/${encodeURIComponent(props.trackFileId!)}/photos`
        const res = await fetch(url)
        if (!res.ok) {
            if (id === reqId) data.value = null
            return
        }
        const json = await res.json() as AlbumCdPhotosResponse
        if (id === reqId) data.value = json
    } catch {
        if (id === reqId) data.value = null
    } finally {
        if (id === reqId) isLoading.value = false
    }
}

function openScannerForAlbum() {
    const query: Record<string, string> = {}
    if (resolvedAlbumId.value) query.albumId = resolvedAlbumId.value
    const artistVal = props.artist || data.value?.artist
    const albumVal = props.album || data.value?.album
    if (artistVal) query.artist = artistVal
    if (albumVal) query.album = albumVal
    router.push({ path: '/music/cd-check', query })
}

function prevLightbox() {
    if (lightboxIndex.value === null || photos.value.length <= 1) return
    lightboxIndex.value = (lightboxIndex.value - 1 + photos.value.length) % photos.value.length
}

function nextLightbox() {
    if (lightboxIndex.value === null || photos.value.length <= 1) return
    lightboxIndex.value = (lightboxIndex.value + 1) % photos.value.length
}

watch(
    () => [props.albumId, props.trackFileId],
    () => {
        lightboxIndex.value = null
        void loadPhotos()
    },
    { immediate: true },
)
</script>

<template>
    <section
        class="rounded-3xl border border-gemini-border bg-gemini-card shadow-sm"
        :class="compact ? 'p-4 md:p-5' : 'p-5 md:p-6'"
    >
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-2.5">
                <div class="flex h-9 w-9 items-center justify-center rounded-xl bg-gemini-surface text-gemini-blue">
                    <Images class="h-4 w-4" />
                </div>
                <div>
                    <h2 class="text-sm font-semibold tracking-tight text-gemini-text md:text-base">
                        Physical CD Photos
                    </h2>
                    <p class="text-xs text-gemini-subtext">
                        <template v-if="isLoading">Checking linked CD photos…</template>
                        <template v-else-if="photos.length > 0">
                            {{ photos.length }} {{ photos.length === 1 ? 'photo' : 'photos' }} linked to this album
                        </template>
                        <template v-else>
                            No CD photos linked yet — snap your physical copy to verify tracks &amp; attach photos.
                        </template>
                    </p>
                </div>
            </div>

            <BaseButton variant="secondary" @click="openScannerForAlbum">
                <Camera class="h-4 w-4" />
                <span>{{ photos.length > 0 ? 'Add CD Photos' : 'Scan Physical CD' }}</span>
            </BaseButton>
        </div>

        <div v-if="photos.length > 0" class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            <button
                v-for="(photo, index) in photos"
                :key="photo.id"
                type="button"
                class="group relative overflow-hidden rounded-xl border border-gemini-border bg-gemini-surface text-left transition-all hover:border-gemini-blue hover:shadow-md cursor-pointer"
                @click="lightboxIndex = index"
            >
                <div class="aspect-square w-full overflow-hidden bg-gemini-surface">
                    <img
                        :src="photo.imageUrl"
                        :alt="`${formatViewLabel(photo.viewType)} CD photo`"
                        loading="lazy"
                        class="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                    />
                </div>
                <span
                    class="absolute bottom-2 left-2 rounded-full bg-gemini-text/80 px-2.5 py-0.5 text-[11px] font-medium text-white"
                >
                    {{ formatViewLabel(photo.viewType) }}
                </span>
            </button>
        </div>

        <ModalShell
            v-if="activeLightboxPhoto"
            :title="`${formatViewLabel(activeLightboxPhoto.viewType)} — ${album || data?.album || 'CD Photo'}`"
            @close="lightboxIndex = null"
        >
            <template #header>
                <div class="flex items-center gap-2.5">
                    <Disc3 class="h-5 w-5 text-gemini-blue" />
                    <div>
                        <h2 class="text-base font-semibold tracking-tight text-gemini-text">
                            {{ formatViewLabel(activeLightboxPhoto.viewType) }} Cover
                        </h2>
                        <p v-if="album || data?.album" class="text-xs text-gemini-subtext">
                            {{ artist || data?.artist }} — {{ album || data?.album }}
                        </p>
                    </div>
                </div>
            </template>

            <template #body>
                <div class="flex flex-col items-center gap-4">
                    <div class="flex max-h-[70vh] w-full items-center justify-center overflow-hidden rounded-2xl bg-gemini-surface">
                        <img
                            :src="activeLightboxPhoto.imageUrl"
                            :alt="formatViewLabel(activeLightboxPhoto.viewType)"
                            class="max-h-[70vh] w-auto object-contain"
                        />
                    </div>

                    <div v-if="photos.length > 1" class="flex w-full items-center justify-between gap-3">
                        <BaseButton variant="secondary" @click="prevLightbox">
                            <ChevronLeft class="h-4 w-4" />
                            Previous
                        </BaseButton>
                        <span class="text-xs font-medium text-gemini-subtext">
                            {{ (lightboxIndex ?? 0) + 1 }} / {{ photos.length }}
                        </span>
                        <BaseButton variant="secondary" @click="nextLightbox">
                            Next
                            <ChevronRight class="h-4 w-4" />
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </section>
</template>
