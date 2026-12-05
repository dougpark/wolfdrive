export interface LrcLine {
    timeSec: number
    text: string
}

const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i

/**
 * Parses standard LRC synced lyrics into time-sorted lines.
 * Supports multi-timestamp lines (e.g. `[00:12.00][01:02.00]Chorus`) and `[offset:ms]`.
 */
export function parseLrc(raw: string | null | undefined): LrcLine[] {
    if (!raw || !raw.trim()) return []

    let offsetSec = 0
    const lines: LrcLine[] = []

    for (const rawLine of raw.split(/\r?\n/)) {
        const trimmed = rawLine.trim()
        if (!trimmed) continue

        const offsetMatch = trimmed.match(OFFSET_RE)
        if (offsetMatch) {
            const ms = Number(offsetMatch[1])
            if (Number.isFinite(ms)) offsetSec = ms / 1000
            continue
        }

        const timestamps: number[] = []
        TIMESTAMP_RE.lastIndex = 0
        let match: RegExpExecArray | null
        let lastIndex = 0
        while ((match = TIMESTAMP_RE.exec(trimmed)) !== null) {
            const mins = Number(match[1])
            const secs = Number(match[2])
            const fracRaw = match[3] ?? ''
            const frac = fracRaw
                ? Number(fracRaw) / Math.pow(10, fracRaw.length)
                : 0
            timestamps.push(mins * 60 + secs + frac)
            lastIndex = TIMESTAMP_RE.lastIndex
        }

        if (!timestamps.length) continue

        const text = trimmed.slice(lastIndex).trim()
        for (const t of timestamps) {
            lines.push({
                timeSec: Math.max(0, t + offsetSec),
                text,
            })
        }
    }

    lines.sort((a, b) => a.timeSec - b.timeSec)
    return lines
}

/**
 * Strips LRC timestamps and metadata headers to produce readable plain lyrics.
 */
export function stripLrcTimestamps(raw: string): string {
    const out: string[] = []
    for (const rawLine of raw.split(/\r?\n/)) {
        const trimmed = rawLine.trim()
        if (!trimmed) {
            out.push('')
            continue
        }
        // Skip metadata header tags like [ar:...], [ti:...], [al:...], [offset:...]
        if (/^\[[a-z]+:[^\]]*\]$/i.test(trimmed)) continue
        const cleaned = trimmed.replace(TIMESTAMP_RE, '').trim()
        out.push(cleaned)
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Returns the index of the active lyric line for `positionSec`, or -1 if before the first line.
 * Uses a small 0.15s lookahead so the highlight feels crisp with HTML5 audio playback.
 */
export function findActiveLrcIndex(lines: readonly LrcLine[], positionSec: number): number {
    if (!lines.length || !Number.isFinite(positionSec)) return -1
    const target = positionSec + 0.15
    let low = 0
    let high = lines.length - 1
    let result = -1

    while (low <= high) {
        const mid = (low + high) >> 1
        if (lines[mid]!.timeSec <= target) {
            result = mid
            low = mid + 1
        } else {
            high = mid - 1
        }
    }
    return result
}
