export interface SubtitleCue {
    index: number
    startTime: string
    endTime: string
    startSec: number
    endSec: number
    text: string
}

const TIME_ARROW_RE = /(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}/

function parseTimestampToSec(raw: string): number {
    const normalized = raw.trim().replace(',', '.')
    const parts = normalized.split(':')
    if (parts.length === 3) {
        return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
    }
    if (parts.length === 2) {
        return Number(parts[0]) * 60 + Number(parts[1])
    }
    return 0
}

/**
 * Formats seconds as `HH:MM:SS` (or `MM:SS` when under 1 hour) for clean display.
 */
export function formatCueTimestamp(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
    const total = Math.floor(seconds)
    const hrs = Math.floor(total / 3600)
    const mins = Math.floor((total % 3600) / 60)
    const secs = total % 60
    if (hrs > 0) {
        return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
}

/**
 * Parses SubRip (.srt) and WebVTT (.vtt) subtitle files into structured cues.
 */
export function parseSubtitles(raw: string | null | undefined): SubtitleCue[] {
    if (!raw || !raw.trim()) return []

    // Strip UTF-8 BOM and normalize line endings
    const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    const blocks = normalized.split(/\n{2,}/)
    const cues: SubtitleCue[] = []

    for (const block of blocks) {
        const lines = block
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)

        if (!lines.length) continue
        if (lines[0]!.toUpperCase().startsWith('WEBVTT') || lines[0]!.toUpperCase().startsWith('NOTE')) {
            continue
        }

        const timeLineIdx = lines.findIndex((line) => TIME_ARROW_RE.test(line))
        if (timeLineIdx === -1) continue

        const timeLine = lines[timeLineIdx]!
        const [startRaw, endAndSettings] = timeLine.split('-->')
        if (!startRaw || !endAndSettings) continue

        const endRaw = endAndSettings.trim().split(/\s+/)[0] ?? ''
        const startSec = parseTimestampToSec(startRaw)
        const endSec = parseTimestampToSec(endRaw)

        // Strip basic HTML/SRT formatting tags (<i>, <b>, <font ...>, {\an8})
        const text = lines
            .slice(timeLineIdx + 1)
            .join('\n')
            .replace(/<[^>]+>/g, '')
            .replace(/\{\\[^}]+\}/g, '')
            .trim()

        if (!text) continue

        cues.push({
            index: cues.length + 1,
            startTime: formatCueTimestamp(startSec),
            endTime: formatCueTimestamp(endSec),
            startSec,
            endSec,
            text,
        })
    }

    return cues
}

/**
 * Joins parsed subtitle cues into readable plain text without timestamps.
 */
export function cuesToPlainText(cues: readonly SubtitleCue[]): string {
    return cues.map((c) => c.text.replace(/\n+/g, ' ')).join('\n\n')
}
