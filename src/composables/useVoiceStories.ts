import { ref } from 'vue'
import type {
    VoiceOllamaModel,
    VoicePendingVideo,
    VoiceRecordingDetail,
    VoiceRecordingSummary,
    VoiceServiceHealth,
    VoiceSpeakerMap,
    VoiceStoryStyle,
} from '@/types/voice'

export function useVoiceStories() {
    const recordings = ref<VoiceRecordingSummary[]>([])
    const pendingVideos = ref<VoicePendingVideo[]>([])
    const activeRecording = ref<VoiceRecordingDetail | null>(null)
    const audioDir = ref('')
    const serviceHealth = ref<VoiceServiceHealth | null>(null)
    const ollamaModels = ref<VoiceOllamaModel[]>([])
    const defaultStoryModel = ref('gemma4:12b')
    const ollamaReachable = ref(false)
    const loadingList = ref(false)
    const loadingDetail = ref(false)
    const savingMarkdown = ref(false)
    const savingStory = ref(false)
    const savingSpeakers = ref(false)
    const extractingVideo = ref<string | null>(null)
    const deletingVideo = ref<string | null>(null)
    const errorMessage = ref<string | null>(null)

    async function fetchOllamaModels(): Promise<void> {
        try {
            const res = await fetch('/api/voice/models')
            if (!res.ok) return
            const data = (await res.json()) as {
                defaultModel: string
                models: VoiceOllamaModel[]
                reachable: boolean
            }
            ollamaModels.value = data.models
            defaultStoryModel.value = data.defaultModel
            ollamaReachable.value = data.reachable
        } catch {
            // Keep previous state on transient failure
        }
    }

    async function fetchHealth(): Promise<void> {
        try {
            const res = await fetch('/api/voice/health')
            if (!res.ok) return
            const data = (await res.json()) as {
                audioDir: string
                service: VoiceServiceHealth
            }
            audioDir.value = data.audioDir
            serviceHealth.value = data.service
        } catch {
            // Keep previous state on transient failure
        }
    }

    async function fetchRecordings(): Promise<void> {
        loadingList.value = true
        errorMessage.value = null
        try {
            const res = await fetch('/api/voice/recordings')
            if (!res.ok) throw new Error(`Failed to load recordings (${res.status})`)
            const data = (await res.json()) as {
                audioDir: string
                recordings: VoiceRecordingSummary[]
                pendingVideos?: VoicePendingVideo[]
            }
            audioDir.value = data.audioDir
            recordings.value = data.recordings
            pendingVideos.value = data.pendingVideos ?? []
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load recordings'
        } finally {
            loadingList.value = false
        }
    }

    async function fetchRecordingDetail(id: string): Promise<VoiceRecordingDetail | null> {
        loadingDetail.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}`)
            if (!res.ok) throw new Error(`Failed to load recording (${res.status})`)
            const data = (await res.json()) as { recording: VoiceRecordingDetail }
            activeRecording.value = data.recording
            syncSummaryFromDetail(data.recording)
            return data.recording
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to load recording'
            return null
        } finally {
            loadingDetail.value = false
        }
    }

    function syncSummaryFromDetail(detail: VoiceRecordingDetail): void {
        const idx = recordings.value.findIndex((r) => r.id === detail.id)
        if (idx >= 0) {
            recordings.value[idx] = {
                id: detail.id,
                slug: detail.slug,
                filename: detail.filename,
                sizeBytes: detail.sizeBytes,
                durationSec: detail.durationSec,
                status: detail.status,
                engine: detail.engine,
                diarizeModel: detail.diarizeModel,
                speakerCount: detail.speakerCount,
                hasMarkdown: detail.hasMarkdown,
                hasStory: detail.hasStory,
                primarySubjectName: detail.primarySubjectName,
                genealogyStoryId: detail.genealogyStoryId,
                errorMessage: detail.errorMessage,
                transcribedAt: detail.transcribedAt,
                createdAt: detail.createdAt,
                updatedAt: detail.updatedAt,
            }
        }
    }

    async function startTranscription(
        id: string,
        opts?: { diarize?: boolean; minSpeakers?: number; maxSpeakers?: number },
    ): Promise<VoiceRecordingDetail | null> {
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}/transcribe`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(opts ?? { diarize: true }),
            })
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok && res.status !== 202) {
                throw new Error(data.error || `Transcription request failed (${res.status})`)
            }
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
                return data.recording
            }
            return null
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Transcription failed'
            return null
        }
    }

    async function saveSpeakerMap(id: string, speakerMap: VoiceSpeakerMap): Promise<boolean> {
        savingSpeakers.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}/speakers`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ speakerMap }),
            })
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok) throw new Error(data.error || 'Failed to save speaker names')
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
            }
            return true
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to save speaker names'
            return false
        } finally {
            savingSpeakers.value = false
        }
    }

    async function saveMarkdown(id: string, content: string): Promise<boolean> {
        savingMarkdown.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}/markdown`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content }),
            })
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok) throw new Error(data.error || 'Failed to save transcript')
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
            }
            return true
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to save transcript'
            return false
        } finally {
            savingMarkdown.value = false
        }
    }

    async function saveStory(id: string, content: string): Promise<boolean> {
        savingStory.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}/story`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content }),
            })
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok) throw new Error(data.error || 'Failed to save story')
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
            }
            return true
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to save story'
            return false
        } finally {
            savingStory.value = false
        }
    }

    async function extractVideoAudio(
        filename: string,
        deleteOriginal = false,
    ): Promise<{ recording: VoiceRecordingDetail | null; extractedFilename: string; deletedOriginal: boolean } | null> {
        extractingVideo.value = filename
        errorMessage.value = null
        try {
            const res = await fetch('/api/voice/videos/extract', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename, deleteOriginal }),
            })
            const data = (await res.json()) as {
                recording?: VoiceRecordingDetail | null
                recordings?: VoiceRecordingSummary[]
                pendingVideos?: VoicePendingVideo[]
                extractedFilename?: string
                deletedOriginal?: boolean
                error?: string
            }
            if (!res.ok) {
                throw new Error(data.error || `Audio extraction failed (${res.status})`)
            }
            if (data.recordings) recordings.value = data.recordings
            if (data.pendingVideos) pendingVideos.value = data.pendingVideos
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
            }
            return {
                recording: data.recording ?? null,
                extractedFilename: data.extractedFilename ?? '',
                deletedOriginal: Boolean(data.deletedOriginal),
            }
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Audio extraction failed'
            return null
        } finally {
            extractingVideo.value = null
        }
    }

    async function deleteVideoFile(filename: string): Promise<boolean> {
        deletingVideo.value = filename
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/videos/${encodeURIComponent(filename)}`, {
                method: 'DELETE',
            })
            const data = (await res.json()) as {
                pendingVideos?: VoicePendingVideo[]
                error?: string
            }
            if (!res.ok) {
                throw new Error(data.error || `Failed to delete video (${res.status})`)
            }
            if (data.pendingVideos) pendingVideos.value = data.pendingVideos
            return true
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to delete video'
            return false
        } finally {
            deletingVideo.value = null
        }
    }

    async function generateStory(
        id: string,
        opts?: { model?: string; style?: VoiceStoryStyle; instructions?: string },
    ): Promise<VoiceRecordingDetail | null> {
        errorMessage.value = null
        try {
            const res = await fetch(
                `/api/voice/recordings/${encodeURIComponent(id)}/generate-story`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(opts ?? {}),
                },
            )
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok && res.status !== 202) {
                throw new Error(data.error || `Story generation failed (${res.status})`)
            }
            if (data.recording) {
                activeRecording.value = data.recording
                syncSummaryFromDetail(data.recording)
                return data.recording
            }
            return null
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Story generation failed'
            return null
        }
    }

    async function unloadGpuModels(): Promise<void> {
        try {
            await fetch('/api/voice/unload', { method: 'POST' })
            await fetchHealth()
        } catch {
            // ignore
        }
    }

    return {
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
        extractingVideo,
        deletingVideo,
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
        extractVideoAudio,
        deleteVideoFile,
        unloadGpuModels,
    }
}
