<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, Copy, FileCode2, FileText, Search, Subtitles } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { cuesToPlainText, parseSubtitles } from '@/services/srt'

type ViewMode = 'cues' | 'plain' | 'raw'

const props = defineProps<{
    content: string
    isLoading: boolean
}>()

const viewMode = ref<ViewMode>('cues')
const searchQuery = ref('')
const copied = ref(false)

const cues = computed(() => parseSubtitles(props.content))

const filteredCues = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    if (!q) return cues.value
    return cues.value.filter(
        (cue) => cue.text.toLowerCase().includes(q) || cue.startTime.includes(q),
    )
})

const plainTranscript = computed(() => cuesToPlainText(filteredCues.value))

async function copyTranscript() {
    const textToCopy =
        viewMode.value === 'raw'
            ? props.content
            : viewMode.value === 'plain'
                ? plainTranscript.value
                : filteredCues.value.map((c) => `[${c.startTime}] ${c.text.replace(/\n+/g, ' ')}`).join('\n')

    try {
        await navigator.clipboard.writeText(textToCopy)
        copied.value = true
        setTimeout(() => { copied.value = false }, 1800)
    } catch {
        // Ignore clipboard denial
    }
}
</script>

<template>
    <div class="flex h-full flex-col overflow-hidden rounded-xl border border-gemini-border bg-gemini-card shadow-sm">
        <!-- Toolbar -->
        <div class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-gemini-border px-4 py-3">
            <div class="flex items-center gap-1 rounded-xl bg-gemini-surface p-1 text-xs font-medium">
                <BaseButton
                    class="border-0 px-3 py-1.5 text-xs shadow-none"
                    :class="viewMode === 'cues'
                        ? 'bg-gemini-card text-gemini-blue shadow-xs'
                        : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                    @click="viewMode = 'cues'"
                >
                    <Subtitles class="h-3.5 w-3.5" />
                    Timestamped
                </BaseButton>
                <BaseButton
                    class="border-0 px-3 py-1.5 text-xs shadow-none"
                    :class="viewMode === 'plain'
                        ? 'bg-gemini-card text-gemini-blue shadow-xs'
                        : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                    @click="viewMode = 'plain'"
                >
                    <FileText class="h-3.5 w-3.5" />
                    Plain Text
                </BaseButton>
                <BaseButton
                    class="border-0 px-3 py-1.5 text-xs shadow-none"
                    :class="viewMode === 'raw'
                        ? 'bg-gemini-card text-gemini-blue shadow-xs'
                        : 'bg-transparent text-gemini-subtext hover:bg-transparent hover:text-gemini-text'"
                    @click="viewMode = 'raw'"
                >
                    <FileCode2 class="h-3.5 w-3.5" />
                    Raw
                </BaseButton>
            </div>

            <div class="flex min-w-0 flex-1 items-center justify-end gap-2">
                <div v-if="viewMode !== 'raw' && cues.length > 0" class="relative w-full max-w-xs">
                    <Search class="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gemini-subtext" />
                    <BaseInput
                        v-model="searchQuery"
                        type="search"
                        placeholder="Search transcript..."
                        aria-label="Search transcript"
                        class="w-full py-1.5 pl-8 pr-3 text-xs"
                    />
                </div>
                <span v-if="cues.length > 0 && viewMode !== 'raw'" class="hidden shrink-0 font-mono text-xs text-gemini-subtext sm:inline">
                    {{ filteredCues.length === cues.length ? `${cues.length} lines` : `${filteredCues.length} / ${cues.length}` }}
                </span>
                <BaseButton class="shrink-0 px-3 py-1.5 text-xs" @click="copyTranscript">
                    <Check v-if="copied" class="h-3.5 w-3.5 text-gemini-blue" />
                    <Copy v-else class="h-3.5 w-3.5" />
                    {{ copied ? 'Copied' : 'Copy' }}
                </BaseButton>
            </div>
        </div>

        <!-- Body -->
        <div class="min-h-0 flex-1 overflow-auto overscroll-contain p-6">
            <div v-if="isLoading" class="py-12 text-center text-sm text-gemini-subtext">
                Loading transcript...
            </div>

            <pre v-else-if="viewMode === 'raw' || cues.length === 0"
                class="mx-auto max-w-4xl whitespace-pre-wrap font-mono text-sm leading-relaxed text-gemini-text">{{ content }}</pre>

            <div v-else-if="filteredCues.length === 0" class="py-12 text-center text-sm text-gemini-subtext">
                No transcript lines match "{{ searchQuery }}".
            </div>

            <div v-else-if="viewMode === 'plain'"
                class="mx-auto max-w-3xl whitespace-pre-line text-sm leading-relaxed text-gemini-text">
                {{ plainTranscript }}
            </div>

            <div v-else class="mx-auto max-w-4xl divide-y divide-gemini-border">
                <div
                    v-for="cue in filteredCues"
                    :key="cue.index"
                    class="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-baseline sm:gap-5"
                >
                    <span class="w-20 shrink-0 font-mono text-xs font-medium text-gemini-blue">
                        {{ cue.startTime }}
                    </span>
                    <p class="min-w-0 flex-1 whitespace-pre-line text-sm leading-relaxed text-gemini-text">
                        {{ cue.text }}
                    </p>
                </div>
            </div>
        </div>
    </div>
</template>
