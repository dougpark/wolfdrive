import { describe, expect, test } from 'bun:test'
import { findActiveLrcIndex, parseLrc, stripLrcTimestamps } from './lrc'

describe('LRC parsing and active line lookup', () => {
    test('parses standard timestamps, multi-timestamp lines, and offset', () => {
        const raw = [
            '[ti:Test Song]',
            '[ar:Test Artist]',
            '[offset:500]',
            '[00:05.00]First line',
            '[00:10.50][00:30.25]Repeated chorus',
            '[00:20.000]Second verse',
        ].join('\n')

        const lines = parseLrc(raw)
        expect(lines).toEqual([
            { timeSec: 5.5, text: 'First line' },
            { timeSec: 11, text: 'Repeated chorus' },
            { timeSec: 20.5, text: 'Second verse' },
            { timeSec: 30.75, text: 'Repeated chorus' },
        ])
    })

    test('strips LRC metadata headers and timestamps into plain text', () => {
        const raw = [
            '[ar:Artist]',
            '[00:01.00]Hello world',
            '[00:04.50]Second line',
        ].join('\n')

        expect(stripLrcTimestamps(raw)).toBe('Hello world\nSecond line')
    })

    test('findActiveLrcIndex tracks playback position accurately', () => {
        const lines = parseLrc('[00:05.00]Line 1\n[00:12.00]Line 2\n[00:25.00]Line 3')
        expect(findActiveLrcIndex(lines, 0)).toBe(-1)
        expect(findActiveLrcIndex(lines, 4.9)).toBe(0) // within 0.15s lookahead
        expect(findActiveLrcIndex(lines, 11.5)).toBe(0)
        expect(findActiveLrcIndex(lines, 12.0)).toBe(1)
        expect(findActiveLrcIndex(lines, 40.0)).toBe(2)
    })
})
