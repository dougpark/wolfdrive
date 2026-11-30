import { describe, expect, test } from 'bun:test'
import { parseSearchQuery } from './searchQuery'

describe('parseSearchQuery', () => {
    test('parses implicit AND, explicit AND/OR, NOT/-, quotes, and precedence', () => {
        expect(parseSearchQuery('vacation 2025')).toEqual({
            type: 'and',
            children: [
                { type: 'term', value: 'vacation' },
                { type: 'term', value: '2025' },
            ],
        })

        expect(parseSearchQuery('(invoice OR receipt) 2025 -draft')).toEqual({
            type: 'and',
            children: [
                {
                    type: 'or',
                    children: [
                        { type: 'term', value: 'invoice' },
                        { type: 'term', value: 'receipt' },
                    ],
                },
                { type: 'term', value: '2025' },
                { type: 'not', child: { type: 'term', value: 'draft' } },
            ],
        })

        expect(parseSearchQuery('NOT "1-Star"')).toEqual({
            type: 'not',
            child: { type: 'term', value: '1-Star' },
        })

        // Lowercase and/or/not remain literal search terms
        expect(parseSearchQuery('rock and roll')).toEqual({
            type: 'and',
            children: [
                { type: 'term', value: 'rock' },
                { type: 'term', value: 'and' },
                { type: 'term', value: 'roll' },
            ],
        })
    })

    test('parses field qualifiers and preserves unknown colons as terms', () => {
        expect(parseSearchQuery('ext:pdf -tag:"1-Star" cat:books 12:30')).toEqual({
            type: 'and',
            children: [
                { type: 'field', field: 'ext', value: 'pdf' },
                { type: 'not', child: { type: 'field', field: 'tag', value: '1-Star' } },
                { type: 'field', field: 'cat', value: 'books' },
                { type: 'term', value: '12:30' },
            ],
        })
    })

    test('recovers gracefully from incomplete input while typing', () => {
        expect(parseSearchQuery('   ')).toBeNull()
        expect(parseSearchQuery('NOT')).toBeNull()
        expect(parseSearchQuery('invoice OR')).toEqual({ type: 'term', value: 'invoice' })
        expect(parseSearchQuery('(invoice OR receipt')).toEqual({
            type: 'or',
            children: [
                { type: 'term', value: 'invoice' },
                { type: 'term', value: 'receipt' },
            ],
        })
    })
})
