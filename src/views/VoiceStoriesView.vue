<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    BookOpen,
    Calendar,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Cpu,
    FileAudio,
    FileText,
    Film,
    Loader2,
    MapPin,
    Mic,
    Pause,
    Play,
    RefreshCw,
    RotateCcw,
    RotateCw,
    Save,
    Sparkles,
    Trash2,
    Upload,
    UserCheck,
    Users,
    Volume2,
    X,
} from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import { useVoiceStories } from '@/composables/useVoiceStories'
import { renderGenealogyMarkdown } from '@/services/genealogyMarkdown'
import type {
    VoiceRecordingStatus,
    VoiceSpeakerMap,
    VoiceStoryStyle,
    VoiceWorkflowStatus,
} from '@/types/voice'

const {
    recordings,
    pendingVideos,
    activeRecording,
    audioDir,
    serviceHealth,
    ollamaModels,
    defaultStoryModel,
    ollamaReachable,
    loadingList,
    loadingDetail,
    savingMarkdown,
    savingStory,
    savingSpeakers,
    updatingWorkflow,
    deletingRecording,
    extractingVideo,
    deletingVideo,
    uploads,
    errorMessage,
    fetchHealth,
    fetchOllamaModels,
    fetchRecordings,
    fetchRecordingDetail,
    startTranscription,
    generateStory,
    saveSpeakerMap,
    saveMarkdown,
    saveStory,
    updateWorkflowStatus,
    deleteRecording,
    uploadFiles,
    cancelUpload,
    dismissUpload,
    extractVideoAudio,
    deleteVideoFile,
    unloadGpuModels,
} = useVoiceStories()

const audioEl = ref<HTMLAudioElement | null>(null)
const isPlaying = ref(false)
const currentTime = ref(0)
const audioDuration = ref(0)
const playbackRate = ref(1)
const sampleStopAt = ref<number | null>(null)

const transcriptMode = ref<'interactive' | 'edit'>('interactive')
const storyMode = ref<'preview' | 'edit'>('edit')
const markdownDraft = ref('')
const storyDraft = ref('')
const markdownDirty = ref(false)
const storyDirty = ref(false)
const saveNotice = ref<string | null>(null)
const speakerInputs = ref<Record<string, string>>({})
const enableDiarization = ref(true)
const confirmingVideoDelete = ref<string | null>(null)
const showDeleteRecordingModal = ref(false)
const fileInputEl = ref<HTMLInputElement | null>(null)
const dragDepth = ref(0)
const isDraggingFiles = computed(() => dragDepth.value > 0)

type RecordingFilter = 'active' | 'completed' | 'rejected' | 'all'
const listFilter = ref<RecordingFilter>('active')

const WORKFLOW_OPTIONS: Array<{ value: VoiceWorkflowStatus; label: string }> = [
    { value: 'new', label: 'New' },
    { value: 'in_work', label: 'In Work' },
    { value: 'completed', label: 'Completed' },
    { value: 'rejected', label: 'Rejected' },
]

const ACCEPT_UPLOAD_TYPES =
    '.m4a,.mp3,.wav,.flac,.ogg,.aac,.opus,.webm,.mov,.mp4,.m4v,.mkv,.avi,audio/*,video/*'

const filterCounts = computed(() => {
    let active = 0
    let completed = 0
    let rejected = 0
    for (const r of recordings.value) {
        if (r.workflowStatus === 'completed') completed++
        else if (r.workflowStatus === 'rejected') rejected++
        else active++
    }
    return {
        active,
        completed,
        rejected,
        all: recordings.value.length,
    }
})

const filteredRecordings = computed(() => {
    switch (listFilter.value) {
        case 'active':
            return recordings.value.filter(
                (r) => r.workflowStatus !== 'completed' && r.workflowStatus !== 'rejected',
            )
        case 'completed':
            return recordings.value.filter((r) => r.workflowStatus === 'completed')
        case 'rejected':
            return recordings.value.filter((r) => r.workflowStatus === 'rejected')
        case 'all':
            return recordings.value
    }
})

function workflowLabel(wf: VoiceWorkflowStatus): string {
    switch (wf) {
        case 'new':
            return 'New'
        case 'in_work':
            return 'In Work'
        case 'completed':
            return 'Completed'
        case 'rejected':
            return 'Rejected'
    }
}

function uploadProgressPercent(uploaded: number, total: number): number {
    if (total <= 0) return 0
    return Math.min(100, Math.round((uploaded / total) * 100))
}

const storyStyle = ref<VoiceStoryStyle>('memoir')
const selectedStoryModel = ref('')
const storyInstructions = ref('')
const analysisExpanded = ref(true)

const STORY_STYLE_OPTIONS: Array<{ value: VoiceStoryStyle; label: string }> = [
    { value: 'memoir', label: 'Warm Memoir' },
    { value: 'oral_history', label: 'Edited Oral History' },
    { value: 'biography', label: 'Concise Biography' },
]

let pollTimer: ReturnType<typeof setInterval> | null = null

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2]

const renderedStoryHtml = computed(() =>
    storyDraft.value.trim()
        ? renderGenealogyMarkdown(storyDraft.value)
        : '<p class="text-gemini-subtext italic">No story drafted yet. Switch to Edit to write notes or generate a story in Phase 2.</p>',
)

const activeSegmentId = computed(() => {
    const segs = activeRecording.value?.segments ?? []
    if (!segs.length) return null
    const t = currentTime.value
    const found = segs.find((s) => t >= s.start && t <= s.end)
    return found ? found.id : null
})

function formatClock(sec: number | null | undefined): string {
    if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '00:00'
    const total = Math.floor(sec)
    const hrs = Math.floor(total / 3600)
    const mins = Math.floor((total % 3600) / 60)
    const secs = total % 60
    const mm = String(mins).padStart(2, '0')
    const ss = String(secs).padStart(2, '0')
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function statusLabel(status: VoiceRecordingStatus): string {
    switch (status) {
        case 'unprocessed':
            return 'Unprocessed'
        case 'transcribing':
            return 'Transcribing…'
        case 'transcribed':
            return 'Transcribed'
        case 'generating_story':
            return 'Writing Story…'
        case 'story_ready':
            return 'Story Ready'
        case 'published':
            return 'Published'
        case 'error':
            return 'Error'
    }
}

const speakersDirty = computed(() => {
    const rec = activeRecording.value
    if (!rec) return false
    return rec.speakers.some((sp) => {
        const draft = (speakerInputs.value[sp.speaker] ?? '').trim()
        const saved = (rec.speakerMap[sp.speaker]?.displayName ?? '').trim()
        return draft !== saved
    })
})

function speakerDisplayName(speakerId: string): string {
    const mapped = activeRecording.value?.speakerMap[speakerId]?.displayName?.trim()
    return mapped || speakerId
}

function syncDraftsFromActive(): void {
    const rec = activeRecording.value
    if (!rec) {
        markdownDraft.value = ''
        storyDraft.value = ''
        speakerInputs.value = {}
        markdownDirty.value = false
        storyDirty.value = false
        return
    }
    if (!markdownDirty.value) {
        markdownDraft.value = rec.markdownContent
    }
    if (!storyDirty.value) {
        storyDraft.value = rec.storyContent
    }
    const nextInputs: Record<string, string> = {}
    for (const sp of rec.speakers) {
        nextInputs[sp.speaker] = rec.speakerMap[sp.speaker]?.displayName ?? ''
    }
    speakerInputs.value = nextInputs
}

async function selectRecording(id: string): Promise<void> {
    if (activeRecording.value?.id === id) return
    stopPlayback()
    markdownDirty.value = false
    storyDirty.value = false
    saveNotice.value = null
    const detail = await fetchRecordingDetail(id)
    if (detail) {
        syncDraftsFromActive()
        transcriptMode.value = detail.segments.length > 0 ? 'interactive' : 'edit'
    }
}

function stopPlayback(): void {
    if (audioEl.value) {
        audioEl.value.pause()
        audioEl.value.currentTime = 0
    }
    isPlaying.value = false
    currentTime.value = 0
    audioDuration.value = 0
    sampleStopAt.value = null
}

async function togglePlay(): Promise<void> {
    const el = audioEl.value
    if (!el) return
    sampleStopAt.value = null
    if (el.paused) {
        await el.play().catch(() => {})
    } else {
        el.pause()
    }
}

function seekTo(seconds: number, autoPlay = true): void {
    const el = audioEl.value
    if (!el) return
    const clamped = Math.max(0, Math.min(seconds, audioDuration.value || seconds))
    el.currentTime = clamped
    currentTime.value = clamped
    sampleStopAt.value = null
    if (autoPlay && el.paused) {
        void el.play().catch(() => {})
    }
}

function skipBy(deltaSeconds: number): void {
    seekTo(currentTime.value + deltaSeconds, isPlaying.value)
}

function playSpeakerSample(start: number, end: number): void {
    const el = audioEl.value
    if (!el) return
    el.currentTime = Math.max(0, start)
    currentTime.value = Math.max(0, start)
    sampleStopAt.value = Math.max(start + 1.5, Math.min(end, start + 8))
    void el.play().catch(() => {})
}

function cyclePlaybackRate(): void {
    const idx = SPEED_OPTIONS.indexOf(playbackRate.value)
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length] ?? 1
    playbackRate.value = next
    if (audioEl.value) {
        audioEl.value.playbackRate = next
    }
}

function onAudioTimeUpdate(): void {
    const el = audioEl.value
    if (!el) return
    currentTime.value = el.currentTime
    if (sampleStopAt.value !== null && el.currentTime >= sampleStopAt.value) {
        el.pause()
        sampleStopAt.value = null
    }
}

function onAudioLoadedMetadata(): void {
    if (audioEl.value && Number.isFinite(audioEl.value.duration)) {
        audioDuration.value = audioEl.value.duration
        audioEl.value.playbackRate = playbackRate.value
    }
}

function onSeekInput(event: Event): void {
    const target = event.target as HTMLInputElement
    const value = Number.parseFloat(target.value)
    if (Number.isFinite(value)) {
        seekTo(value, isPlaying.value)
    }
}

async function handleTranscribe(): Promise<void> {
    if (!activeRecording.value) return
    saveNotice.value = null
    markdownDirty.value = false
    await startTranscription(activeRecording.value.id, {
        diarize: enableDiarization.value,
    })
}

async function handleSaveSpeakers(): Promise<void> {
    if (!activeRecording.value) return
    const map: VoiceSpeakerMap = {}
    for (const [speakerId, displayName] of Object.entries(speakerInputs.value)) {
        const trimmed = displayName.trim()
        if (trimmed) {
            map[speakerId] = {
                displayName: trimmed,
                personId: activeRecording.value.speakerMap[speakerId]?.personId ?? null,
            }
        }
    }
    markdownDirty.value = false
    const ok = await saveSpeakerMap(activeRecording.value.id, map)
    if (ok) {
        syncDraftsFromActive()
        saveNotice.value = 'Speaker names applied to transcript.'
    }
}

async function handleSaveMarkdown(): Promise<void> {
    if (!activeRecording.value) return
    const ok = await saveMarkdown(activeRecording.value.id, markdownDraft.value)
    if (ok) {
        markdownDirty.value = false
        saveNotice.value = 'Transcript saved to markdown folder.'
    }
}

async function handleSaveStory(): Promise<void> {
    if (!activeRecording.value) return
    const ok = await saveStory(activeRecording.value.id, storyDraft.value)
    if (ok) {
        storyDirty.value = false
        saveNotice.value = 'Story saved to stories folder.'
    }
}

async function handleExtractVideo(filename: string, deleteOriginal = false): Promise<void> {
    confirmingVideoDelete.value = null
    saveNotice.value = null
    const result = await extractVideoAudio(filename, deleteOriginal)
    if (result) {
        markdownDirty.value = false
        storyDirty.value = false
        syncDraftsFromActive()
        if (result.recording) {
            transcriptMode.value = result.recording.segments.length > 0 ? 'interactive' : 'edit'
        }
        saveNotice.value = result.deletedOriginal
            ? `Extracted ${result.extractedFilename} and deleted ${filename}.`
            : `Extracted ${result.extractedFilename}. You can now delete ${filename} when ready.`
    }
}

async function handleDeleteVideo(filename: string): Promise<void> {
    saveNotice.value = null
    const ok = await deleteVideoFile(filename)
    if (ok) {
        confirmingVideoDelete.value = null
        saveNotice.value = `Deleted video file ${filename}.`
    }
}

async function selectNextActiveRecording(excludeId: string): Promise<void> {
    const activeList = recordings.value.filter(
        (r) => r.id !== excludeId && r.workflowStatus !== 'completed' && r.workflowStatus !== 'rejected',
    )
    if (activeList.length > 0) {
        await selectRecording(activeList[0]!.id)
    } else {
        stopPlayback()
        activeRecording.value = null
        syncDraftsFromActive()
    }
}

async function handleSetWorkflowStatus(nextStatus: VoiceWorkflowStatus): Promise<void> {
    if (!activeRecording.value || activeRecording.value.workflowStatus === nextStatus) return
    const currentId = activeRecording.value.id
    const currentFilename = activeRecording.value.filename
    saveNotice.value = null
    const updated = await updateWorkflowStatus(currentId, nextStatus)
    if (!updated) return

    if (nextStatus === 'completed') {
        saveNotice.value = `Marked "${currentFilename}" complete.`
        if (listFilter.value === 'active') {
            await selectNextActiveRecording(currentId)
        }
    } else if (nextStatus === 'rejected') {
        saveNotice.value = `Marked "${currentFilename}" rejected.`
        if (listFilter.value === 'active') {
            await selectNextActiveRecording(currentId)
        }
    } else {
        saveNotice.value = `Updated "${currentFilename}" to ${workflowLabel(nextStatus)}.`
    }
}

async function handleConfirmDeleteRecording(): Promise<void> {
    if (!activeRecording.value) return
    const targetId = activeRecording.value.id
    const targetFilename = activeRecording.value.filename
    stopPlayback()
    const ok = await deleteRecording(targetId)
    showDeleteRecordingModal.value = false
    if (!ok) return

    saveNotice.value = `Deleted "${targetFilename}" and its associated files from storage.`
    const nextList = filteredRecordings.value
    if (nextList.length > 0) {
        await selectRecording(nextList[0]!.id)
    } else {
        syncDraftsFromActive()
    }
}

function triggerFilePicker(): void {
    fileInputEl.value?.click()
}

async function handleSelectedFiles(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList)
    if (files.length === 0) return
    saveNotice.value = null
    const uploaded = await uploadFiles(files)
    if (uploaded) {
        if (listFilter.value !== 'active' && listFilter.value !== 'all') {
            listFilter.value = 'active'
        }
        await selectRecording(uploaded.id)
        saveNotice.value = `Uploaded "${uploaded.filename}" to audio storage.`
    }
}

function onFileInputChange(event: Event): void {
    const input = event.target as HTMLInputElement
    if (input.files && input.files.length > 0) {
        void handleSelectedFiles(input.files)
    }
    input.value = ''
}

function onDropZoneDragEnter(event: DragEvent): void {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepth.value++
}

function onDropZoneDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy'
    }
}

function onDropZoneDragLeave(event: DragEvent): void {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onDropZoneDrop(event: DragEvent): void {
    event.preventDefault()
    dragDepth.value = 0
    const dropped = event.dataTransfer?.files
    if (dropped && dropped.length > 0) {
        void handleSelectedFiles(dropped)
    }
}

async function handleGenerateStory(): Promise<void> {
    if (!activeRecording.value) return
    saveNotice.value = null
    storyDirty.value = false
    const model = selectedStoryModel.value || defaultStoryModel.value
    await generateStory(activeRecording.value.id, {
        model,
        style: storyStyle.value,
        instructions: storyInstructions.value.trim() || undefined,
    })
}

async function handleRefresh(): Promise<void> {
    await Promise.all([fetchHealth(), fetchOllamaModels(), fetchRecordings()])
    if (activeRecording.value) {
        await fetchRecordingDetail(activeRecording.value.id)
        syncDraftsFromActive()
    }
}

function handleKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null
    const tag = target?.tagName?.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return
    if (event.code === 'Space' && activeRecording.value) {
        event.preventDefault()
        void togglePlay()
    }
}

function ensurePolling(): void {
    const needsPoll =
        recordings.value.some((r) => r.status === 'transcribing' || r.status === 'generating_story') ||
        activeRecording.value?.status === 'transcribing' ||
        activeRecording.value?.status === 'generating_story'

    if (needsPoll && !pollTimer) {
        pollTimer = setInterval(async () => {
            await fetchRecordings()
            if (activeRecording.value) {
                const prevStatus = activeRecording.value.status
                await fetchRecordingDetail(activeRecording.value.id)
                if (prevStatus === 'transcribing' && activeRecording.value.status !== 'transcribing') {
                    markdownDirty.value = false
                    syncDraftsFromActive()
                    if (activeRecording.value.segments.length > 0) {
                        transcriptMode.value = 'interactive'
                    }
                    await fetchHealth()
                } else if (
                    prevStatus === 'generating_story' &&
                    activeRecording.value.status !== 'generating_story'
                ) {
                    storyDirty.value = false
                    syncDraftsFromActive()
                    if (activeRecording.value.storyContent.trim()) {
                        storyMode.value = 'preview'
                        analysisExpanded.value = true
                        saveNotice.value = 'Story generated and saved to stories folder.'
                    }
                }
            }
        }, 3000)
    } else if (!needsPoll && pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
    }
}

watch([recordings, activeRecording], () => {
    ensurePolling()
})

onMounted(async () => {
    document.addEventListener('keydown', handleKeydown)
    await Promise.all([fetchHealth(), fetchOllamaModels(), fetchRecordings()])
    if (!selectedStoryModel.value) {
        selectedStoryModel.value = defaultStoryModel.value
    }
    const initial = filteredRecordings.value[0] ?? recordings.value[0]
    if (initial && !activeRecording.value) {
        await selectRecording(initial.id)
    }
})

onBeforeUnmount(() => {
    document.removeEventListener('keydown', handleKeydown)
    if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
    }
})
</script>

<template>
    <div class="flex h-full min-h-0 flex-col gap-6 p-6 md:p-8">
        <!-- Header -->
        <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
                <div class="flex items-center gap-3">
                    <Mic class="h-6 w-6 text-gemini-blue" />
                    <h1 class="text-2xl font-semibold tracking-tight text-gemini-text">
                        Voice Stories
                    </h1>
                </div>
                <p class="mt-1 text-sm text-gemini-subtext">
                    Transcribe family interviews with speaker detection, review alongside audio, and craft genealogy stories.
                </p>
            </div>

            <div class="flex flex-wrap items-center gap-3">
                <div
                    class="flex items-center gap-2 rounded-xl border border-gemini-border bg-gemini-surface px-3 py-2 text-xs text-gemini-subtext"
                >
                    <Cpu class="h-4 w-4 shrink-0 text-gemini-blue" />
                    <span v-if="serviceHealth?.reachable" class="font-medium text-gemini-text">
                        GPU Ready · {{ serviceHealth.gpuName || 'CUDA' }}
                    </span>
                    <div v-else class="flex flex-col">
                        <span class="font-medium text-gemini-subtext">
                            Transcription service offline ({{ serviceHealth?.url || ':7866' }})
                        </span>
                        <span class="mt-0.5 text-gemini-subtext">
                            Start the voice service on the server by running <code class="font-mono font-medium text-gemini-text">just voice-start</code> in a terminal.
                        </span>
                    </div>
                </div>

                <BaseButton
                    v-if="serviceHealth?.asrLoaded || serviceHealth?.diarizeLoaded"
                    variant="secondary"
                    @click="unloadGpuModels"
                >
                    Release VRAM
                </BaseButton>

                <BaseButton variant="secondary" :disabled="loadingList" @click="handleRefresh">
                    <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loadingList }" />
                    Refresh
                </BaseButton>
            </div>
        </div>

        <!-- Alerts -->
        <div
            v-if="errorMessage"
            class="rounded-2xl border border-gemini-border bg-gemini-surface px-4 py-3 text-sm text-gemini-text"
        >
            {{ errorMessage }}
        </div>
        <div
            v-if="saveNotice"
            class="rounded-2xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5 text-sm text-gemini-blue"
        >
            {{ saveNotice }}
        </div>

        <!-- Main Workspace Grid -->
        <div class="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-12">
            <!-- Left Sidebar: Audio Recordings List -->
            <section
                class="relative flex min-h-0 flex-col rounded-3xl border bg-gemini-card p-5 shadow-sm transition-colors lg:col-span-3"
                :class="isDraggingFiles ? 'border-gemini-blue bg-gemini-blue/5' : 'border-gemini-border'"
                @dragenter="onDropZoneDragEnter"
                @dragover="onDropZoneDragOver"
                @dragleave="onDropZoneDragLeave"
                @drop="onDropZoneDrop"
            >
                <input
                    ref="fileInputEl"
                    type="file"
                    multiple
                    :accept="ACCEPT_UPLOAD_TYPES"
                    class="hidden"
                    @change="onFileInputChange"
                />

                <!-- Drag-and-Drop Overlay -->
                <div
                    v-if="isDraggingFiles"
                    class="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-gemini-blue bg-gemini-card/95 p-6 text-center"
                >
                    <Upload class="h-7 w-7 text-gemini-blue" />
                    <p class="text-sm font-semibold text-gemini-text">
                        Drop audio or video files here
                    </p>
                    <p class="text-xs text-gemini-subtext">
                        Audio saves directly to storage; videos auto-extract to .m4a and discard the video.
                    </p>
                </div>

                <div class="mb-3 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <h2 class="text-sm font-semibold tracking-tight text-gemini-text">
                            Recordings ({{ filteredRecordings.length }})
                        </h2>
                        <span v-if="audioDir" class="block truncate text-xs text-gemini-subtext" :title="audioDir">
                            Drop audio or video files
                        </span>
                    </div>
                    <BaseButton
                        variant="secondary"
                        class="!px-3 !py-1.5 text-xs"
                        title="Upload audio or video files"
                        @click="triggerFilePicker"
                    >
                        <Upload class="h-3.5 w-3.5" />
                        Upload
                    </BaseButton>
                </div>

                <!-- Compact Workflow Filter Strip -->
                <div class="mb-4 flex flex-wrap gap-1.5">
                    <BaseButton
                        :variant="listFilter === 'active' ? 'primary' : 'secondary'"
                        class="!rounded-full !px-2.5 !py-1 text-xs"
                        @click="listFilter = 'active'"
                    >
                        Active ({{ filterCounts.active }})
                    </BaseButton>
                    <BaseButton
                        :variant="listFilter === 'completed' ? 'primary' : 'secondary'"
                        class="!rounded-full !px-2.5 !py-1 text-xs"
                        @click="listFilter = 'completed'"
                    >
                        Completed ({{ filterCounts.completed }})
                    </BaseButton>
                    <BaseButton
                        :variant="listFilter === 'rejected' ? 'primary' : 'secondary'"
                        class="!rounded-full !px-2.5 !py-1 text-xs"
                        @click="listFilter = 'rejected'"
                    >
                        Rejected ({{ filterCounts.rejected }})
                    </BaseButton>
                    <BaseButton
                        :variant="listFilter === 'all' ? 'primary' : 'secondary'"
                        class="!rounded-full !px-2.5 !py-1 text-xs"
                        @click="listFilter = 'all'"
                    >
                        All ({{ filterCounts.all }})
                    </BaseButton>
                </div>

                <!-- Active / Recent Uploads Progress -->
                <div
                    v-if="uploads.length > 0"
                    class="mb-4 flex flex-col gap-2 rounded-2xl border border-gemini-border bg-gemini-surface p-3"
                >
                    <div
                        v-for="item in uploads"
                        :key="item.localId"
                        class="flex flex-col gap-1.5 rounded-xl border border-gemini-border bg-gemini-card p-2.5 text-xs"
                    >
                        <div class="flex items-center justify-between gap-2">
                            <span class="truncate font-medium text-gemini-text" :title="item.filename">
                                {{ item.savedFilename || item.filename }}
                            </span>
                            <BaseButton
                                v-if="item.phase === 'uploading' || item.phase === 'queued'"
                                variant="secondary"
                                class="!px-2 !py-0.5 text-xs"
                                @click="cancelUpload(item.localId)"
                            >
                                Cancel
                            </BaseButton>
                            <BaseButton
                                v-else-if="item.phase !== 'extracting'"
                                variant="secondary"
                                class="!p-1 text-xs"
                                aria-label="Dismiss upload notice"
                                @click="dismissUpload(item.localId)"
                            >
                                <X class="h-3 w-3" />
                            </BaseButton>
                        </div>

                        <div v-if="item.phase === 'uploading'" class="flex flex-col gap-1">
                            <div class="h-1.5 w-full overflow-hidden rounded-full bg-gemini-surface">
                                <div
                                    class="h-full rounded-full bg-gemini-blue transition-all"
                                    :style="{ width: `${uploadProgressPercent(item.uploadedBytes, item.sizeBytes)}%` }"
                                />
                            </div>
                            <div class="flex items-center justify-between text-gemini-subtext">
                                <span>{{ formatBytes(item.uploadedBytes) }} / {{ formatBytes(item.sizeBytes) }}</span>
                                <span>{{ uploadProgressPercent(item.uploadedBytes, item.sizeBytes) }}%</span>
                            </div>
                        </div>

                        <div
                            v-else-if="item.phase === 'extracting'"
                            class="flex items-center gap-1.5 text-gemini-blue"
                        >
                            <Loader2 class="h-3.5 w-3.5 animate-spin" />
                            Extracting audio to .m4a and removing video…
                        </div>

                        <p v-else-if="item.phase === 'done'" class="text-gemini-blue">
                            {{ item.isVideo ? 'Audio extracted & saved' : 'Upload complete' }}
                        </p>

                        <p v-else-if="item.phase === 'cancelled'" class="text-gemini-subtext">
                            Upload cancelled
                        </p>

                        <p v-else-if="item.phase === 'error'" class="text-gemini-text">
                            {{ item.error || 'Upload failed' }}
                        </p>
                    </div>
                </div>

                <!-- Detected Video Files (Extract Audio / Delete Video) -->
                <div
                    v-if="pendingVideos.length > 0"
                    class="mb-4 flex flex-col gap-2.5 rounded-2xl border border-gemini-blue/40 bg-gemini-blue/5 p-3.5"
                >
                    <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gemini-blue">
                        <Film class="h-4 w-4 shrink-0" />
                        Video Files ({{ pendingVideos.length }})
                    </div>

                    <div
                        v-for="vid in pendingVideos"
                        :key="vid.filename"
                        class="flex flex-col gap-2 rounded-xl border border-gemini-border bg-gemini-card p-3"
                    >
                        <div class="min-w-0">
                            <p class="truncate text-xs font-medium text-gemini-text" :title="vid.filename">
                                {{ vid.filename }}
                            </p>
                            <p class="mt-0.5 text-xs text-gemini-subtext">
                                {{ formatBytes(vid.sizeBytes) }}
                                <span v-if="vid.targetAudioExists" class="font-medium text-gemini-blue">
                                    · Audio extracted
                                </span>
                            </p>
                        </div>

                        <div v-if="confirmingVideoDelete === vid.filename" class="flex flex-wrap items-center gap-1.5">
                            <BaseButton
                                variant="primary"
                                class="!px-2.5 !py-1.5 text-xs"
                                :disabled="deletingVideo === vid.filename"
                                @click="handleDeleteVideo(vid.filename)"
                            >
                                {{ deletingVideo === vid.filename ? 'Deleting…' : 'Confirm Delete' }}
                            </BaseButton>
                            <BaseButton
                                variant="secondary"
                                class="!px-2.5 !py-1.5 text-xs"
                                @click="confirmingVideoDelete = null"
                            >
                                Cancel
                            </BaseButton>
                        </div>

                        <div v-else class="flex flex-wrap items-center gap-1.5">
                            <BaseButton
                                :variant="vid.targetAudioExists ? 'secondary' : 'primary'"
                                class="!px-2.5 !py-1.5 text-xs"
                                :disabled="extractingVideo === vid.filename"
                                @click="handleExtractVideo(vid.filename, false)"
                            >
                                <Loader2
                                    v-if="extractingVideo === vid.filename"
                                    class="h-3.5 w-3.5 animate-spin"
                                />
                                <FileAudio v-else class="h-3.5 w-3.5" />
                                {{
                                    extractingVideo === vid.filename
                                        ? 'Extracting…'
                                        : vid.targetAudioExists
                                            ? 'Re-extract'
                                            : 'Extract Audio'
                                }}
                            </BaseButton>

                            <BaseButton
                                v-if="!vid.targetAudioExists"
                                variant="secondary"
                                class="!px-2.5 !py-1.5 text-xs"
                                :disabled="extractingVideo === vid.filename"
                                title="Extract audio to .m4a and remove the original video file"
                                @click="handleExtractVideo(vid.filename, true)"
                            >
                                Extract &amp; Delete
                            </BaseButton>

                            <BaseButton
                                :variant="vid.targetAudioExists ? 'primary' : 'secondary'"
                                class="!px-2.5 !py-1.5 text-xs"
                                :disabled="deletingVideo === vid.filename || extractingVideo === vid.filename"
                                @click="confirmingVideoDelete = vid.filename"
                            >
                                <Trash2 class="h-3.5 w-3.5" />
                                Delete Video
                            </BaseButton>
                        </div>
                    </div>
                </div>

                <div v-if="loadingList && recordings.length === 0" class="flex items-center gap-2 py-8 text-sm text-gemini-subtext">
                    <Loader2 class="h-4 w-4 animate-spin" />
                    Scanning audio folder…
                </div>

                <div v-else-if="recordings.length === 0" class="py-8 text-sm text-gemini-subtext">
                    No audio files found in <code>{{ audioDir || 'data-prod/audio' }}</code>. Drag and drop audio or video files here, or click Upload.
                </div>

                <div v-else-if="filteredRecordings.length === 0" class="py-8 text-sm text-gemini-subtext">
                    No {{ listFilter }} recordings.
                    <span v-if="listFilter === 'active' && filterCounts.completed > 0">
                        Click Completed ({{ filterCounts.completed }}) above to view finished recordings.
                    </span>
                </div>

                <div v-else class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
                    <BaseButton
                        v-for="rec in filteredRecordings"
                        :key="rec.id"
                        variant="secondary"
                        class="!justify-start !px-3.5 !py-3 text-left"
                        :class="activeRecording?.id === rec.id
                            ? '!border-gemini-blue !bg-gemini-blue/10'
                            : 'hover:border-gemini-blue/60'"
                        @click="selectRecording(rec.id)"
                    >
                        <div class="flex w-full min-w-0 flex-col gap-1">
                            <div class="flex items-center justify-between gap-2">
                                <span class="flex min-w-0 items-center gap-2 font-medium text-gemini-text">
                                    <CheckCircle2
                                        v-if="rec.workflowStatus === 'completed'"
                                        class="h-4 w-4 shrink-0 text-gemini-blue"
                                    />
                                    <FileAudio
                                        v-else
                                        class="h-4 w-4 shrink-0"
                                        :class="rec.workflowStatus === 'rejected' ? 'text-gemini-subtext' : 'text-gemini-blue'"
                                    />
                                    <span
                                        class="truncate"
                                        :class="rec.workflowStatus === 'rejected' ? 'line-through text-gemini-subtext' : ''"
                                    >
                                        {{ rec.filename }}
                                    </span>
                                </span>
                                <span
                                    class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium"
                                    :class="rec.workflowStatus === 'new'
                                        ? 'bg-gemini-blue/10 text-gemini-blue'
                                        : rec.workflowStatus === 'in_work'
                                            ? 'bg-gemini-purple/10 text-gemini-purple'
                                            : 'bg-gemini-surface text-gemini-subtext'"
                                >
                                    {{ workflowLabel(rec.workflowStatus) }}
                                </span>
                            </div>
                            <div class="flex flex-wrap items-center gap-2 text-xs text-gemini-subtext">
                                <span>{{ formatBytes(rec.sizeBytes) }}</span>
                                <span v-if="rec.durationSec">· {{ formatClock(rec.durationSec) }}</span>
                                <span v-if="rec.speakerCount > 0">· {{ rec.speakerCount }} spk</span>
                                <span
                                    class="ml-auto rounded-full bg-gemini-surface px-2 py-0.5 text-xs font-medium"
                                    :class="rec.status === 'transcribing' ? 'text-gemini-blue' : 'text-gemini-subtext'"
                                >
                                    {{ statusLabel(rec.status) }}
                                </span>
                            </div>
                        </div>
                    </BaseButton>
                </div>
            </section>

            <!-- Right Workspace: Player + Transcript + Story -->
            <section class="flex min-h-0 flex-col gap-6 lg:col-span-9">
                <div
                    v-if="!activeRecording"
                    class="flex flex-1 items-center justify-center rounded-3xl border border-gemini-border bg-gemini-card p-8 text-sm text-gemini-subtext shadow-sm"
                >
                    Select a recording on the left to listen, transcribe, and review its story.
                </div>

                <template v-else>
                    <!-- Audio Player & Action Card -->
                    <div class="rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                        <audio
                            ref="audioEl"
                            :key="activeRecording.id"
                            :src="activeRecording.audioUrl"
                            preload="metadata"
                            @play="isPlaying = true"
                            @pause="isPlaying = false"
                            @ended="isPlaying = false; sampleStopAt = null"
                            @timeupdate="onAudioTimeUpdate"
                            @loadedmetadata="onAudioLoadedMetadata"
                        />

                        <div class="flex flex-wrap items-center justify-between gap-4">
                            <div class="min-w-0">
                                <h2 class="truncate text-lg font-semibold tracking-tight text-gemini-text">
                                    {{ activeRecording.filename }}
                                </h2>
                                <p class="mt-0.5 text-xs text-gemini-subtext">
                                    Status: {{ statusLabel(activeRecording.status) }}
                                    <span v-if="activeRecording.engine"> · {{ activeRecording.engine }}</span>
                                    <span v-if="activeRecording.diarizeModel"> + {{ activeRecording.diarizeModel }}</span>
                                </p>
                            </div>

                            <div class="flex flex-wrap items-center gap-3">
                                <label class="flex cursor-pointer items-center gap-2 text-xs text-gemini-subtext">
                                    <input
                                        v-model="enableDiarization"
                                        type="checkbox"
                                        class="h-4 w-4 rounded border-gemini-border accent-gemini-blue"
                                    />
                                    Detect speakers
                                </label>

                                <BaseButton
                                    variant="primary"
                                    :disabled="activeRecording.status === 'transcribing' || !serviceHealth?.reachable"
                                    @click="handleTranscribe"
                                >
                                    <Loader2
                                        v-if="activeRecording.status === 'transcribing'"
                                        class="h-4 w-4 animate-spin"
                                    />
                                    <Mic v-else class="h-4 w-4" />
                                    {{
                                        activeRecording.status === 'transcribing'
                                            ? 'Transcribing…'
                                            : activeRecording.hasMarkdown
                                                ? 'Re-transcribe'
                                                : 'Transcribe Audio'
                                    }}
                                </BaseButton>
                            </div>
                        </div>

                        <!-- Workflow Status & Delete Bar -->
                        <div class="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-gemini-border pt-4">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="mr-1 text-xs font-medium text-gemini-subtext">Workflow:</span>
                                <BaseButton
                                    v-for="opt in WORKFLOW_OPTIONS"
                                    :key="opt.value"
                                    :variant="activeRecording.workflowStatus === opt.value ? 'primary' : 'secondary'"
                                    class="!rounded-full !px-3 !py-1 text-xs"
                                    :disabled="updatingWorkflow"
                                    @click="handleSetWorkflowStatus(opt.value)"
                                >
                                    {{ opt.label }}
                                </BaseButton>
                            </div>

                            <div class="flex flex-wrap items-center gap-2">
                                <BaseButton
                                    v-if="activeRecording.workflowStatus !== 'completed'"
                                    variant="primary"
                                    class="!px-3.5 !py-1.5 text-xs"
                                    :disabled="updatingWorkflow"
                                    @click="handleSetWorkflowStatus('completed')"
                                >
                                    <CheckCircle2 class="h-3.5 w-3.5" />
                                    Mark Complete
                                </BaseButton>

                                <BaseButton
                                    variant="secondary"
                                    class="!px-3 !py-1.5 text-xs"
                                    :disabled="
                                        deletingRecording ||
                                        activeRecording.status === 'transcribing' ||
                                        activeRecording.status === 'generating_story'
                                    "
                                    title="Permanently delete this recording and its transcript/story files"
                                    @click="showDeleteRecordingModal = true"
                                >
                                    <Trash2 class="h-3.5 w-3.5" />
                                    Delete
                                </BaseButton>
                            </div>
                        </div>

                        <!-- Transport Controls -->
                        <div class="mt-5 flex flex-wrap items-center gap-3">
                            <BaseButton variant="primary" aria-label="Play or pause" @click="togglePlay">
                                <Pause v-if="isPlaying" class="h-4 w-4" />
                                <Play v-else class="h-4 w-4" />
                                {{ isPlaying ? 'Pause' : 'Play' }}
                            </BaseButton>

                            <BaseButton variant="secondary" aria-label="Rewind 10 seconds" @click="skipBy(-10)">
                                <RotateCcw class="h-4 w-4" />
                                -10s
                            </BaseButton>

                            <BaseButton variant="secondary" aria-label="Forward 10 seconds" @click="skipBy(10)">
                                <RotateCw class="h-4 w-4" />
                                +10s
                            </BaseButton>

                            <BaseButton variant="secondary" @click="cyclePlaybackRate">
                                {{ playbackRate }}x
                            </BaseButton>

                            <div class="flex min-w-48 flex-1 items-center gap-3">
                                <span class="font-mono text-xs text-gemini-subtext">
                                    {{ formatClock(currentTime) }}
                                </span>
                                <input
                                    type="range"
                                    min="0"
                                    :max="audioDuration || activeRecording.durationSec || 100"
                                    step="0.25"
                                    :value="currentTime"
                                    aria-label="Seek audio position"
                                    class="h-2 flex-1 cursor-pointer accent-gemini-blue"
                                    @input="onSeekInput"
                                />
                                <span class="font-mono text-xs text-gemini-subtext">
                                    {{ formatClock(audioDuration || activeRecording.durationSec) }}
                                </span>
                            </div>
                        </div>

                        <p
                            v-if="activeRecording.errorMessage"
                            class="mt-3 rounded-xl bg-gemini-surface px-3 py-2 text-xs text-gemini-subtext"
                        >
                            Note: {{ activeRecording.errorMessage }}
                        </p>

                        <!-- Speaker Identification Strip -->
                        <div
                            v-if="activeRecording.speakers.length > 0"
                            class="mt-5 rounded-2xl border p-4 transition-colors"
                            :class="speakersDirty
                                ? 'border-gemini-blue bg-gemini-blue/5'
                                : 'border-gemini-border bg-gemini-surface'"
                        >
                            <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                    <Users class="h-4 w-4 text-gemini-blue" />
                                    Detected Speakers ({{ activeRecording.speakers.length }})
                                    <span
                                        v-if="speakersDirty"
                                        class="rounded-full bg-gemini-blue/15 px-2.5 py-0.5 text-xs font-medium normal-case tracking-normal text-gemini-blue"
                                    >
                                        Unapplied name changes
                                    </span>
                                </div>
                                <BaseButton
                                    :variant="speakersDirty ? 'primary' : 'secondary'"
                                    :disabled="savingSpeakers || !speakersDirty"
                                    :class="speakersDirty ? 'ring-2 ring-gemini-blue/30' : ''"
                                    @click="handleSaveSpeakers"
                                >
                                    <Save class="h-4 w-4" />
                                    {{ savingSpeakers ? 'Applying…' : 'Apply Names to Transcript' }}
                                </BaseButton>
                            </div>

                            <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                                <div
                                    v-for="sp in activeRecording.speakers"
                                    :key="sp.speaker"
                                    class="flex items-center gap-2 rounded-xl border border-gemini-border bg-gemini-card p-2.5"
                                >
                                    <BaseButton
                                        variant="secondary"
                                        class="!px-2.5 !py-2 shrink-0"
                                        :title="`Play sample of ${sp.speaker} (${formatClock(sp.sampleStart)})`"
                                        @click="playSpeakerSample(sp.sampleStart, sp.sampleEnd)"
                                    >
                                        <Volume2 class="h-4 w-4 text-gemini-blue" />
                                    </BaseButton>
                                    <div class="min-w-0 flex-1">
                                        <div class="mb-1 flex items-center justify-between text-xs text-gemini-subtext">
                                            <span class="font-mono font-medium text-gemini-text">{{ sp.speaker }}</span>
                                            <span>{{ formatClock(sp.totalSeconds) }}</span>
                                        </div>
                                        <BaseInput
                                            :model-value="speakerInputs[sp.speaker] ?? ''"
                                            :placeholder="`Name for ${sp.speaker}`"
                                            @update:model-value="(val) => { speakerInputs[sp.speaker] = val; saveNotice = null }"
                                            @keydown.enter="speakersDirty && !savingSpeakers && handleSaveSpeakers()"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Side-by-Side Transcript & Story Panels -->
                    <div class="grid min-h-0 flex-1 grid-cols-1 gap-6 xl:grid-cols-2">
                        <!-- Transcript Panel -->
                        <div class="flex min-h-96 flex-col rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                            <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <FileText class="h-5 w-5 text-gemini-blue" />
                                    <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                                        Transcript Markdown
                                    </h3>
                                </div>

                                <div class="flex items-center gap-2">
                                    <BaseButton
                                        v-if="activeRecording.segments.length > 0"
                                        :variant="transcriptMode === 'interactive' ? 'primary' : 'secondary'"
                                        @click="transcriptMode = 'interactive'"
                                    >
                                        Interactive
                                    </BaseButton>
                                    <BaseButton
                                        :variant="transcriptMode === 'edit' ? 'primary' : 'secondary'"
                                        @click="transcriptMode = 'edit'"
                                    >
                                        Edit Markdown
                                    </BaseButton>
                                    <BaseButton
                                        v-if="transcriptMode === 'edit'"
                                        variant="primary"
                                        :disabled="savingMarkdown || !markdownDirty"
                                        @click="handleSaveMarkdown"
                                    >
                                        <Save class="h-4 w-4" />
                                        {{ savingMarkdown ? 'Saving…' : 'Save' }}
                                    </BaseButton>
                                </div>
                            </div>

                            <div
                                v-if="loadingDetail"
                                class="flex flex-1 items-center justify-center gap-2 text-sm text-gemini-subtext"
                            >
                                <Loader2 class="h-4 w-4 animate-spin" />
                                Loading transcript…
                            </div>

                            <div
                                v-else-if="transcriptMode === 'interactive' && activeRecording.segments.length > 0"
                                class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
                            >
                                <div
                                    v-for="seg in activeRecording.segments"
                                    :key="seg.id"
                                    class="cursor-pointer rounded-xl border p-3.5 transition-all"
                                    :class="activeSegmentId === seg.id
                                        ? 'border-gemini-blue bg-gemini-blue/10'
                                        : 'border-gemini-border bg-gemini-surface/50 hover:border-gemini-blue/60'"
                                    @click="seekTo(seg.start, true)"
                                >
                                    <div class="mb-1 flex items-center gap-2 text-xs">
                                        <span class="rounded-md bg-gemini-card px-2 py-0.5 font-mono text-gemini-blue">
                                            {{ formatClock(seg.start) }}
                                        </span>
                                        <span class="font-semibold text-gemini-text">
                                            {{ speakerDisplayName(seg.speaker) }}
                                        </span>
                                    </div>
                                    <p class="text-sm leading-relaxed text-gemini-text">
                                        {{ seg.text }}
                                    </p>
                                </div>
                            </div>

                            <textarea
                                v-else
                                v-model="markdownDraft"
                                placeholder="Click 'Transcribe Audio' above to generate a speaker-labeled Markdown transcript, or paste/edit Markdown here…"
                                class="min-h-80 flex-1 resize-none rounded-2xl border border-gemini-border bg-gemini-surface p-4 font-mono text-sm leading-relaxed text-gemini-text focus:border-gemini-blue focus:outline-none"
                                @input="markdownDirty = true; saveNotice = null"
                            />
                        </div>

                        <!-- Story Panel -->
                        <div class="flex min-h-96 flex-col gap-4 rounded-3xl border border-gemini-border bg-gemini-card p-6 shadow-sm">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <BookOpen class="h-5 w-5 text-gemini-purple" />
                                    <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                                        Story Draft
                                    </h3>
                                </div>

                                <div class="flex items-center gap-2">
                                    <BaseButton
                                        :variant="storyMode === 'preview' ? 'primary' : 'secondary'"
                                        @click="storyMode = 'preview'"
                                    >
                                        Preview
                                    </BaseButton>
                                    <BaseButton
                                        :variant="storyMode === 'edit' ? 'primary' : 'secondary'"
                                        @click="storyMode = 'edit'"
                                    >
                                        Edit
                                    </BaseButton>
                                    <BaseButton
                                        variant="primary"
                                        :disabled="savingStory || !storyDirty"
                                        @click="handleSaveStory"
                                    >
                                        <Save class="h-4 w-4" />
                                        {{ savingStory ? 'Saving…' : 'Save' }}
                                    </BaseButton>
                                </div>
                            </div>

                            <!-- AI Story Generator Controls -->
                            <div class="flex flex-col gap-3 rounded-2xl border border-gemini-border bg-gemini-surface p-4">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div class="flex flex-wrap items-center gap-1.5">
                                        <BaseButton
                                            v-for="opt in STORY_STYLE_OPTIONS"
                                            :key="opt.value"
                                            :variant="storyStyle === opt.value ? 'primary' : 'secondary'"
                                            class="!rounded-full !px-3 !py-1 text-xs"
                                            @click="storyStyle = opt.value"
                                        >
                                            {{ opt.label }}
                                        </BaseButton>
                                    </div>

                                    <BaseButton
                                        variant="primary"
                                        :disabled="
                                            !activeRecording.hasMarkdown ||
                                            activeRecording.status === 'generating_story' ||
                                            activeRecording.status === 'transcribing' ||
                                            !ollamaReachable
                                        "
                                        @click="handleGenerateStory"
                                    >
                                        <Loader2
                                            v-if="activeRecording.status === 'generating_story'"
                                            class="h-4 w-4 animate-spin"
                                        />
                                        <Sparkles v-else class="h-4 w-4" />
                                        {{
                                            activeRecording.status === 'generating_story'
                                                ? 'Writing Story…'
                                                : activeRecording.hasStory
                                                    ? 'Regenerate Story'
                                                    : 'Generate Story'
                                        }}
                                    </BaseButton>
                                </div>

                                <div class="flex flex-wrap items-center gap-2">
                                    <select
                                        v-model="selectedStoryModel"
                                        aria-label="Ollama story model"
                                        class="rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-xs text-gemini-text focus:border-gemini-blue focus:outline-none"
                                    >
                                        <option v-if="ollamaModels.length === 0" :value="defaultStoryModel">
                                            {{ defaultStoryModel }} (Ollama offline)
                                        </option>
                                        <option
                                            v-for="m in ollamaModels"
                                            :key="m.name"
                                            :value="m.name"
                                        >
                                            {{ m.name }}{{ m.parameterSize ? ` (${m.parameterSize})` : '' }}
                                        </option>
                                    </select>

                                    <BaseInput
                                        v-model="storyInstructions"
                                        placeholder="Optional focus note (e.g. Focus on the El Paso missile stories)…"
                                        class="min-w-48 flex-1 !py-2 text-xs"
                                    />
                                </div>
                            </div>

                            <!-- Extracted Story Analysis Card -->
                            <div
                                v-if="activeRecording.extractedMetadata"
                                class="rounded-2xl border border-gemini-border bg-gemini-surface/70 p-4"
                            >
                                <div class="flex items-center justify-between gap-2">
                                    <div class="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                                        <UserCheck class="h-4 w-4 text-gemini-blue" />
                                        Story Analysis
                                        <span
                                            v-if="activeRecording.extractedMetadata.primarySubject"
                                            class="inline-flex items-center gap-1 rounded-full bg-gemini-blue/10 px-2.5 py-0.5 text-xs font-medium normal-case tracking-normal text-gemini-blue"
                                        >
                                            {{
                                                activeRecording.extractedMetadata.primarySubject.matchedPersonName ||
                                                activeRecording.extractedMetadata.primarySubject.name
                                            }}
                                            <CheckCircle2
                                                v-if="activeRecording.extractedMetadata.primarySubject.matchedPersonId"
                                                class="h-3.5 w-3.5"
                                                title="Matched in Genealogy tree"
                                            />
                                        </span>
                                    </div>
                                    <BaseButton
                                        variant="secondary"
                                        class="!px-2.5 !py-1 text-xs"
                                        @click="analysisExpanded = !analysisExpanded"
                                    >
                                        <ChevronUp v-if="analysisExpanded" class="h-3.5 w-3.5" />
                                        <ChevronDown v-else class="h-3.5 w-3.5" />
                                        {{ analysisExpanded ? 'Hide' : 'Details' }}
                                    </BaseButton>
                                </div>

                                <div v-if="analysisExpanded" class="mt-3 flex flex-col gap-2.5 text-xs text-gemini-text">
                                    <p
                                        v-if="activeRecording.extractedMetadata.summary"
                                        class="leading-relaxed text-gemini-subtext"
                                    >
                                        {{ activeRecording.extractedMetadata.summary }}
                                    </p>

                                    <div class="flex flex-wrap items-center gap-3 text-gemini-subtext">
                                        <span
                                            v-if="
                                                activeRecording.extractedMetadata.timePeriod.label ||
                                                activeRecording.extractedMetadata.timePeriod.eventDate
                                            "
                                            class="inline-flex items-center gap-1"
                                        >
                                            <Calendar class="h-3.5 w-3.5 text-gemini-blue" />
                                            {{
                                                activeRecording.extractedMetadata.timePeriod.label ||
                                                activeRecording.extractedMetadata.timePeriod.eventDate
                                            }}
                                        </span>

                                        <span
                                            v-if="activeRecording.extractedMetadata.locations.length > 0"
                                            class="inline-flex items-center gap-1"
                                        >
                                            <MapPin class="h-3.5 w-3.5 text-gemini-blue" />
                                            {{ activeRecording.extractedMetadata.locations.join(' • ') }}
                                        </span>
                                    </div>

                                    <div
                                        v-if="activeRecording.extractedMetadata.mentionedPeople.length > 0"
                                        class="flex flex-wrap items-center gap-1.5"
                                    >
                                        <span class="font-medium text-gemini-subtext">People:</span>
                                        <span
                                            v-for="p in activeRecording.extractedMetadata.mentionedPeople"
                                            :key="`${p.name}-${p.role}`"
                                            class="inline-flex items-center gap-1 rounded-full border border-gemini-border bg-gemini-card px-2.5 py-0.5"
                                        >
                                            {{ p.matchedPersonName || p.name }}
                                            <CheckCircle2
                                                v-if="p.matchedPersonId"
                                                class="h-3 w-3 text-gemini-blue"
                                            />
                                        </span>
                                    </div>

                                    <div v-if="activeRecording.extractedMetadata.keyEvents.length > 0">
                                        <p class="mb-1 font-medium text-gemini-subtext">Key Events:</p>
                                        <ul class="list-disc space-y-1 pl-4 text-gemini-text">
                                            <li
                                                v-for="ev in activeRecording.extractedMetadata.keyEvents"
                                                :key="ev.title"
                                            >
                                                <span class="font-medium">{{ ev.title }}</span>
                                                <span v-if="ev.approximateDate" class="text-gemini-subtext">
                                                    ({{ ev.approximateDate }})
                                                </span>
                                                — {{ ev.summary }}
                                            </li>
                                        </ul>
                                    </div>

                                    <div
                                        v-if="activeRecording.extractedMetadata.possibleTranscriptCorrections.length > 0"
                                        class="rounded-xl border border-gemini-border bg-gemini-card p-2.5"
                                    >
                                        <p class="mb-1 font-medium text-gemini-subtext">
                                            Possible Transcript Slips to Review:
                                        </p>
                                        <ul class="space-y-1">
                                            <li
                                                v-for="corr in activeRecording.extractedMetadata.possibleTranscriptCorrections"
                                                :key="`${corr.heard}-${corr.suggested}`"
                                            >
                                                <span class="font-mono text-gemini-subtext">“{{ corr.heard }}”</span>
                                                →
                                                <span class="font-medium text-gemini-text">“{{ corr.suggested }}”</span>
                                                <span v-if="corr.context" class="text-gemini-subtext">
                                                    ({{ corr.context }})
                                                </span>
                                            </li>
                                        </ul>
                                    </div>
                                </div>
                            </div>

                            <div
                                v-if="!storyDraft.trim() && storyMode === 'preview'"
                                class="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-gemini-border bg-gemini-surface p-8 text-center"
                            >
                                <Sparkles class="h-6 w-6 text-gemini-purple" />
                                <p class="text-sm font-medium text-gemini-text">
                                    No story saved yet
                                </p>
                                <p class="max-w-sm text-xs leading-relaxed text-gemini-subtext">
                                    Click Generate Story above to analyze the transcript with Ollama, or switch to Edit to write manually.
                                </p>
                            </div>

                            <div
                                v-else-if="storyMode === 'preview'"
                                class="prose prose-sm max-w-none flex-1 overflow-y-auto rounded-2xl border border-gemini-border bg-gemini-surface p-5 leading-relaxed text-gemini-text"
                                v-html="renderedStoryHtml"
                            />

                            <textarea
                                v-else
                                v-model="storyDraft"
                                placeholder="Click 'Generate Story' above or write/edit the finished family story here. Saved to data-prod/audio/stories/<slug>.md…"
                                class="min-h-80 flex-1 resize-none rounded-2xl border border-gemini-border bg-gemini-surface p-4 text-sm leading-relaxed text-gemini-text focus:border-gemini-blue focus:outline-none"
                                @input="storyDirty = true; saveNotice = null"
                            />
                        </div>
                    </div>
                </template>
            </section>
        </div>

        <!-- Delete Recording Confirmation Modal -->
        <ModalShell
            v-if="showDeleteRecordingModal && activeRecording"
            title="Delete Recording from Storage"
            @close="showDeleteRecordingModal = false"
        >
            <template #body>
                <div class="flex flex-col gap-4 text-sm text-gemini-text">
                    <p class="leading-relaxed">
                        Permanently delete <strong class="font-semibold">{{ activeRecording.filename }}</strong>?
                        This cannot be undone and will remove the following from disk:
                    </p>
                    <ul class="list-disc space-y-1 rounded-2xl border border-gemini-border bg-gemini-surface px-6 py-3 text-xs text-gemini-subtext">
                        <li>Audio file: <code class="font-mono text-gemini-text">{{ activeRecording.filename }}</code></li>
                        <li v-if="activeRecording.hasMarkdown">
                            Transcript markdown &amp; speaker segments (<code class="font-mono text-gemini-text">{{ activeRecording.markdownPath }}</code>)
                        </li>
                        <li v-if="activeRecording.hasStory">
                            Draft story (<code class="font-mono text-gemini-text">{{ activeRecording.storyPath }}</code>)
                        </li>
                        <li>Voice recording database entry</li>
                    </ul>
                    <p v-if="activeRecording.genealogyStoryId" class="text-xs text-gemini-subtext">
                        Note: Any already-published Genealogy story linked to this recording will be kept.
                    </p>
                    <div class="mt-2 flex items-center justify-end gap-3">
                        <BaseButton
                            variant="secondary"
                            :disabled="deletingRecording"
                            @click="showDeleteRecordingModal = false"
                        >
                            Cancel
                        </BaseButton>
                        <BaseButton
                            variant="primary"
                            :disabled="deletingRecording"
                            @click="handleConfirmDeleteRecording"
                        >
                            <Loader2 v-if="deletingRecording" class="h-4 w-4 animate-spin" />
                            <Trash2 v-else class="h-4 w-4" />
                            {{ deletingRecording ? 'Deleting…' : 'Delete Permanently' }}
                        </BaseButton>
                    </div>
                </div>
            </template>
        </ModalShell>
    </div>
</template>
