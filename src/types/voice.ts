export type VoiceRecordingStatus =
    | 'unprocessed'
    | 'transcribing'
    | 'transcribed'
    | 'generating_story'
    | 'story_ready'
    | 'published'
    | 'error'

export interface VoiceSegment {
    id: number
    start: number
    end: number
    speaker: string
    text: string
}

export interface VoiceSpeakerStat {
    speaker: string
    segmentCount: number
    totalSeconds: number
    sampleStart: number
    sampleEnd: number
}

export interface VoiceSpeakerMapping {
    displayName: string
    personId?: string | null
}

export type VoiceSpeakerMap = Record<string, VoiceSpeakerMapping>

export interface VoiceRecordingSummary {
    id: string
    slug: string
    filename: string
    sizeBytes: number
    durationSec: number | null
    status: VoiceRecordingStatus
    engine: string | null
    diarizeModel: string | null
    speakerCount: number
    hasMarkdown: boolean
    hasStory: boolean
    genealogyStoryId: string | null
    errorMessage: string | null
    transcribedAt: string | null
    createdAt: string
    updatedAt: string
}

export interface VoiceRecordingDetail extends VoiceRecordingSummary {
    audioUrl: string
    markdownPath: string | null
    storyPath: string | null
    markdownContent: string
    storyContent: string
    segments: VoiceSegment[]
    speakers: VoiceSpeakerStat[]
    speakerMap: VoiceSpeakerMap
}

export interface VoicePendingVideo {
    filename: string
    sizeBytes: number
    targetAudioFilename: string
    targetAudioExists: boolean
}

export interface VoiceServiceHealth {
    reachable: boolean
    url: string
    asrModel?: string
    diarizeModel?: string
    asrLoaded?: boolean
    diarizeLoaded?: boolean
    hfTokenConfigured?: boolean
    cudaAvailable?: boolean
    gpuName?: string | null
    vramFreeMb?: number | null
    vramTotalMb?: number | null
    error?: string
}
