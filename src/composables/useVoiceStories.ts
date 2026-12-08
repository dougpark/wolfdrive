import { ref } from 'vue'
import type {
    VoiceRecordingDetail,
    VoiceRecordingSummary,
    VoiceServiceHealth,
    VoiceSpeakerMap,
} from '@/types/voice'

export function useVoiceStories() {
    const recordings = ref<VoiceRecordingSummary[]>([])
    const activeRecording = ref<VoiceRecordingDetail | null>(null)
    const audioDir = ref('')
    const serviceHealth = ref<VoiceServiceHealth | null>(null)
    const loadingList = ref(false)
    const loadingDetail = ref(false)
    const savingMarkdown = ref(false)
    const savingStory = ref(false)
    const savingSpeakers = ref(false)
    const errorMessage = ref<string | null>(null)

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
            }
            audioDir.value = data.audioDir
            recordings.value = data.recordings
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
        activeRecording,
        audioDir,
        serviceHealth,
        loadingList,
        loadingDetail,
        savingMarkdown,
        savingStory,
        savingSpeakers,
        errorMessage,
        fetchHealth,
        fetchRecordings,
        fetchRecordingDetail,
        startTranscription,
        saveSpeakerMap,
        saveMarkdown,
        saveStory,
        unloadGpuModels,
    }
}
