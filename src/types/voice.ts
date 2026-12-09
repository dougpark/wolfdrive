export type VoiceRecordingStatus =
    | 'unprocessed'
    | 'transcribing'
    | 'transcribed'
    | 'generating_story'
    | 'story_ready'
    | 'published'
    | 'error'

export type VoiceWorkflowStatus = 'new' | 'in_work' | 'completed' | 'rejected'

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

export type VoiceStoryStyle = 'memoir' | 'oral_history' | 'biography'

export interface VoiceExtractedSubject {
    name: string
    matchedPersonId: string | null
    matchedPersonName: string | null
    confidence: 'high' | 'medium' | 'low'
    reason: string
}

export interface VoiceMentionedPerson {
    name: string
    role: string
    matchedPersonId: string | null
    matchedPersonName: string | null
}

export interface VoiceExtractedEvent {
    title: string
    approximateDate: string | null
    location: string | null
    summary: string
}

export interface VoiceTranscriptCorrection {
    heard: string
    suggested: string
    context: string
}

export interface VoiceExtractedMetadata {
    title: string
    summary: string
    primarySubject: VoiceExtractedSubject | null
    mentionedPeople: VoiceMentionedPerson[]
    timePeriod: {
        eventDate: string | null
        eventYear: number | null
        label: string | null
    }
    locations: string[]
    keyEvents: VoiceExtractedEvent[]
    notableQuotes: string[]
    possibleTranscriptCorrections: VoiceTranscriptCorrection[]
    model: string
    style: VoiceStoryStyle
    generatedAt: string
}

export interface VoiceOllamaModel {
    name: string
    sizeBytes: number
    parameterSize: string | null
    contextLength: number | null
}

export interface VoiceRecordingSummary {
    id: string
    slug: string
    filename: string
    sizeBytes: number
    durationSec: number | null
    status: VoiceRecordingStatus
    workflowStatus: VoiceWorkflowStatus
    engine: string | null
    diarizeModel: string | null
    speakerCount: number
    hasMarkdown: boolean
    hasStory: boolean
    primarySubjectName: string | null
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
    extractedMetadata: VoiceExtractedMetadata | null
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
