import { describe, expect, test } from 'bun:test'
import { cuesToPlainText, formatCueTimestamp, parseSubtitles } from './srt'

describe('subtitle (.srt / .vtt) parser', () => {
    test('parses standard SRT cues with BOM, multiline text, and HTML tags stripped', () => {
        const raw = [
            '\uFEFF1',
            '00:00:01,500 --> 00:00:04,200',
            '<i>Hello</i> and welcome',
            'to the demo.',
            '',
            '2',
            '01:02:03,000 --> 01:02:06,500',
            '{\\an8}One hour in.',
        ].join('\r\n')

        const cues = parseSubtitles(raw)
        expect(cues).toEqual([
            {
                index: 1,
                startTime: '00:01',
                endTime: '00:04',
                startSec: 1.5,
                endSec: 4.2,
                text: 'Hello and welcome\nto the demo.',
            },
            {
                index: 2,
                startTime: '1:02:03',
                endTime: '1:02:06',
                startSec: 3723,
                endSec: 3726.5,
                text: 'One hour in.',
            },
        ])

        expect(cuesToPlainText(cues)).toBe('Hello and welcome to the demo.\n\nOne hour in.')
    })

    test('parses WebVTT cues and skips header/NOTE blocks', () => {
        const raw = [
            'WEBVTT',
            '',
            'NOTE Generated automatically',
            '',
            '00:12.000 --> 00:15.500 align:start',
            'First spoken line.',
        ].join('\n')

        const cues = parseSubtitles(raw)
        expect(cues).toHaveLength(1)
        expect(cues[0]).toMatchObject({
            startTime: '00:12',
            endTime: '00:15',
            text: 'First spoken line.',
        })
        expect(formatCueTimestamp(65)).toBe('01:05')
    })
})
