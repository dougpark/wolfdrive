import { ref } from 'vue'
import type {
    VoiceOllamaModel,
    VoicePendingVideo,
    VoiceRecordingDetail,
    VoiceRecordingSummary,
    VoiceServiceHealth,
    VoiceSpeakerMap,
    VoiceStoryStyle,
    VoiceWorkflowStatus,
} from '@/types/voice'

export interface VoiceUploadItem {
    localId: string
    uploadId: string | null
    filename: string
    savedFilename: string | null
    sizeBytes: number
    uploadedBytes: number
    isVideo: boolean
    phase: 'queued' | 'uploading' | 'extracting' | 'done' | 'error' | 'cancelled'
    error: string | null
}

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
    const updatingWorkflow = ref(false)
    const deletingRecording = ref(false)
    const extractingVideo = ref<string | null>(null)
    const deletingVideo = ref<string | null>(null)
    const uploads = ref<VoiceUploadItem[]>([])
    const errorMessage = ref<string | null>(null)
    const uploadControllers = new Map<string, AbortController>()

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
                workflowStatus: detail.workflowStatus,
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

    async function updateWorkflowStatus(
        id: string,
        workflowStatus: VoiceWorkflowStatus,
    ): Promise<VoiceRecordingDetail | null> {
        updatingWorkflow.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}/workflow`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ workflowStatus }),
            })
            const data = (await res.json()) as { recording?: VoiceRecordingDetail; error?: string }
            if (!res.ok) {
                throw new Error(data.error || `Failed to update status (${res.status})`)
            }
            if (data.recording) {
                if (activeRecording.value?.id === data.recording.id) {
                    activeRecording.value = data.recording
                }
                syncSummaryFromDetail(data.recording)
                return data.recording
            }
            return null
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to update status'
            return null
        } finally {
            updatingWorkflow.value = false
        }
    }

    async function deleteRecording(id: string): Promise<boolean> {
        deletingRecording.value = true
        errorMessage.value = null
        try {
            const res = await fetch(`/api/voice/recordings/${encodeURIComponent(id)}`, {
                method: 'DELETE',
            })
            const data = (await res.json()) as { deleted?: boolean; error?: string }
            if (!res.ok) {
                throw new Error(data.error || `Failed to delete recording (${res.status})`)
            }
            recordings.value = recordings.value.filter((r) => r.id !== id)
            if (activeRecording.value?.id === id) {
                activeRecording.value = null
            }
            return true
        } catch (err) {
            errorMessage.value = err instanceof Error ? err.message : 'Failed to delete recording'
            return false
        } finally {
            deletingRecording.value = false
        }
    }

    function dismissUpload(localId: string): void {
        uploads.value = uploads.value.filter((u) => u.localId !== localId)
    }

    async function cancelUpload(localId: string): Promise<void> {
        const item = uploads.value.find((u) => u.localId === localId)
        if (!item) return
        item.phase = 'cancelled'
        const controller = uploadControllers.get(localId)
        if (controller) {
            controller.abort()
            uploadControllers.delete(localId)
        }
        if (item.uploadId) {
            await fetch(`/api/voice/uploads/${encodeURIComponent(item.uploadId)}`, {
                method: 'DELETE',
            }).catch(() => {})
        }
    }

    async function uploadSingleFile(
        file: File,
        item: VoiceUploadItem,
    ): Promise<VoiceRecordingDetail | null> {
        const controller = new AbortController()
        uploadControllers.set(item.localId, controller)
        try {
            item.phase = 'uploading'
            const initRes = await fetch('/api/voice/uploads/init', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename: file.name,
                    sizeBytes: file.size,
                }),
                signal: controller.signal,
            })
            const initData = (await initRes.json()) as {
                uploadId?: string
                chunkSize?: number
                isVideo?: boolean
                error?: string
            }
            if (!initRes.ok || !initData.uploadId) {
                throw new Error(initData.error || `Upload init failed (${initRes.status})`)
            }

            item.uploadId = initData.uploadId
            item.isVideo = Boolean(initData.isVideo)
            const chunkSize = initData.chunkSize || 16 * 1024 * 1024

            let offset = 0
            while (offset < file.size) {
                if (controller.signal.aborted) return null
                const end = Math.min(offset + chunkSize, file.size)
                const slice = file.slice(offset, end)
                const chunkRes = await fetch(
                    `/api/voice/uploads/${encodeURIComponent(initData.uploadId)}/chunk`,
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/octet-stream',
                            'X-Chunk-Offset': String(offset),
                        },
                        body: slice,
                        signal: controller.signal,
                    },
                )
                const chunkData = (await chunkRes.json().catch(() => ({}))) as {
                    receivedBytes?: number
                    error?: string
                }
                if (!chunkRes.ok) {
                    throw new Error(chunkData.error || `Chunk upload failed (${chunkRes.status})`)
                }
                offset = chunkData.receivedBytes ?? end
                item.uploadedBytes = offset
            }

            if (controller.signal.aborted) return null
            if (item.isVideo) {
                item.phase = 'extracting'
            }

            const completeRes = await fetch(
                `/api/voice/uploads/${encodeURIComponent(initData.uploadId)}/complete`,
                {
                    method: 'POST',
                    signal: controller.signal,
                },
            )
            const completeData = (await completeRes.json()) as {
                filename?: string
                recording?: VoiceRecordingDetail | null
                recordings?: VoiceRecordingSummary[]
                pendingVideos?: VoicePendingVideo[]
                error?: string
            }
            if (!completeRes.ok) {
                throw new Error(completeData.error || `Failed to finalize upload (${completeRes.status})`)
            }

            if (completeData.recordings) recordings.value = completeData.recordings
            if (completeData.pendingVideos) pendingVideos.value = completeData.pendingVideos
            item.savedFilename = completeData.filename ?? file.name
            item.uploadedBytes = file.size
            item.phase = 'done'
            return completeData.recording ?? null
        } catch (err) {
            if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
                item.phase = 'cancelled'
                return null
            }
            item.phase = 'error'
            item.error = err instanceof Error ? err.message : 'Upload failed'
            return null
        } finally {
            uploadControllers.delete(item.localId)
        }
    }

    async function uploadFiles(files: File[]): Promise<VoiceRecordingDetail | null> {
        if (files.length === 0) return null
        errorMessage.value = null

        const entries: Array<{ file: File; item: VoiceUploadItem }> = files.map((file) => {
            const item: VoiceUploadItem = {
                localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                uploadId: null,
                filename: file.name,
                savedFilename: null,
                sizeBytes: file.size,
                uploadedBytes: 0,
                isVideo: /\.(mov|mp4|m4v|mkv|avi)$/i.test(file.name),
                phase: 'queued',
                error: null,
            }
            uploads.value.unshift(item)
            return { file, item: uploads.value[0]! }
        })

        let lastRecording: VoiceRecordingDetail | null = null
        for (const entry of entries) {
            if (entry.item.phase === 'cancelled') continue
            const rec = await uploadSingleFile(entry.file, entry.item)
            if (rec) {
                lastRecording = rec
            }
        }
        return lastRecording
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
    }
}
