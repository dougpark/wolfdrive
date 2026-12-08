import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'
import { inferLivingStatus, parsePartialDate } from './genealogyDates'
import { parsePersonName, seedGenealogyFromCsv } from './genealogySeed'

function createTestDb() {
    const sqlite = new Database(':memory:')
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: './drizzle' })
    return db
}

describe('parsePartialDate', () => {
    test('parses exact ISO, month, year, US slash, and circa dates', () => {
        expect(parsePartialDate('1964-04-09')).toEqual({
            date: '1964-04-09',
            precision: 'day',
            year: 1964,
        })
        expect(parsePartialDate('1947-5')).toEqual({
            date: '1947-05',
            precision: 'month',
            year: 1947,
        })
        expect(parsePartialDate('1900')).toEqual({
            date: '1900',
            precision: 'year',
            year: 1900,
        })
        expect(parsePartialDate('9/18/1994')).toEqual({
            date: '1994-09-18',
            precision: 'day',
            year: 1994,
        })
        expect(parsePartialDate('05/1947')).toEqual({
            date: '1947-05',
            precision: 'month',
            year: 1947,
        })
        expect(parsePartialDate('abt 1885')).toEqual({
            date: 'abt 1885',
            precision: 'circa',
            year: 1885,
        })
    })

    test('rejects invalid or empty dates cleanly', () => {
        expect(parsePartialDate('')).toEqual({ date: null, precision: 'unknown', year: null })
        expect(parsePartialDate('2020-02-31')).toEqual({
            date: null,
            precision: 'unknown',
            year: null,
        })
    })
})

describe('inferLivingStatus', () => {
    test('distinguishes deceased, living, and unknown', () => {
        expect(inferLivingStatus(1900, 1991, 2026)).toBe('deceased')
        expect(inferLivingStatus(1890, null, 2026)).toBe('deceased')
        expect(inferLivingStatus(1964, null, 2026)).toBe('living')
        expect(inferLivingStatus(null, null, 2026)).toBe('unknown')
    })
})

describe('parsePersonName', () => {
    test('extracts maiden names, nicknames, and partial names', () => {
        expect(parsePersonName('Mary Elizabeth Park (Guenzel)')).toEqual({
            displayName: 'Mary Elizabeth Park (Guenzel)',
            givenName: 'Mary',
            middleName: 'Elizabeth',
            surname: 'Park',
            maidenName: 'Guenzel',
            nickname: null,
        })
        expect(parsePersonName('Kamahri Ray (Kam) Sneed')).toEqual({
            displayName: 'Kamahri Ray (Kam) Sneed',
            givenName: 'Kamahri',
            middleName: 'Ray',
            surname: 'Sneed',
            maidenName: null,
            nickname: 'Kam',
        })
        expect(parsePersonName('Mary (Guenzel)')).toEqual({
            displayName: 'Mary (Guenzel)',
            givenName: 'Mary',
            middleName: null,
            surname: 'Guenzel',
            maidenName: null,
            nickname: null,
        })
        expect(parsePersonName('Jess')).toEqual({
            displayName: 'Jess',
            givenName: 'Jess',
            middleName: null,
            surname: null,
            maidenName: null,
            nickname: null,
        })
    })
})

describe('seedGenealogyFromCsv', () => {
    test('sanitizes quirks, infers coparent unions, extracts divorces, and is idempotent', () => {
        const db = createTestDb()
        const sampleCsv = [
            'Person ID,Full Name,Birth Date,Death Date,Parent 1 ID,Parent 2 ID,Spouse ID(s),Marriage Date,Location,Notes,Story,',
            'AllenPark1958,Allen Jay Park,1958-09-23,,,,GaleGibson1958,1978-04-21,"Abilene, Tx",Divorced,,',
            'GaleGibson,Evelyn Gale Gibson,,,,,AllenPark1958,1978-04-21,"Abilene, Tx",,,',
            ',,,,,,,,,,,',
            'MellissaPark1959,Melissa Ann Park,1959-12-30,,,,MarkHam,1981-04-24,"Abilene, Tx",Divorced Mark 9/18/1994,Lived in Abilene.,',
            'MarkHam,Donald Mark Ham,,,,,MellissaPark1959,1981-04-24,"Abilene, Tx",,,',
            'RichardGuenzel1955,Richard Guenzel,1955,,,,Mary ,,"Laramie, Wy",,,',
            'Mary ,Mary (Guenzel),,,,,RichardGuenzel1955,,"Laramie, Wy",,,',
            'AmandaPark1984,Amanda Gale Park,1984-01-04,,AllenPark1958,GaleGibson1958,,,"Abilene, Tx",,,',
            'SneedParent1,Sneed,,,,,,,,,,',
            'ListaSneed2003,Lista Gale Sneed,2003-10-06,,AmandaPark1984,SneedParent1,,,"Abilene, Tx",,,',
        ].join('\n')

        const first = seedGenealogyFromCsv(db, sampleCsv, 2026)
        expect(first.peopleCount).toBe(9)
        expect(first.unionsCount).toBe(4) // 3 marriages + 1 inferred coparent union
        expect(first.parentChildCount).toBe(4)
        expect(first.storiesCount).toBe(1)
        expect(first.unresolvedRefs).toEqual([])
        expect(first.resolvedAliases).toEqual([{ from: 'GaleGibson1958', to: 'GaleGibson' }])

        const firstPeople = db.select().from(schema.genealogyPeople).all()
        const firstUnions = db.select().from(schema.genealogyUnions).all()

        // Verify divorce date extraction
        const melissaUnion = firstUnions.find((u) => u.externalKey === 'union:MarkHam::MellissaPark1959')
        expect(melissaUnion?.status).toBe('divorced')
        expect(melissaUnion?.endDate).toBe('1994-09-18')
        expect(melissaUnion?.endYear).toBe(1994)

        // Verify inferred coparent union
        const coparentUnion = firstUnions.find((u) => u.externalKey === 'union:AmandaPark1984::SneedParent1')
        expect(coparentUnion?.unionType).toBe('coparent')

        // Verify trailing whitespace trimmed on Mary
        expect(firstPeople.some((p) => p.externalKey === 'Mary')).toBe(true)

        // Re-seeding is idempotent and preserves existing UUIDs
        const second = seedGenealogyFromCsv(db, sampleCsv, 2026)
        expect(second.peopleCount).toBe(9)
        const secondPeople = db.select().from(schema.genealogyPeople).all()
        const secondUnions = db.select().from(schema.genealogyUnions).all()
        expect(secondPeople.length).toBe(firstPeople.length)
        expect(secondUnions.length).toBe(firstUnions.length)
        expect(
            secondPeople.map((p) => [p.externalKey, p.id]).sort(),
        ).toEqual(firstPeople.map((p) => [p.externalKey, p.id]).sort())
        expect(
            secondUnions.map((u) => [u.externalKey, u.id]).sort(),
        ).toEqual(firstUnions.map((u) => [u.externalKey, u.id]).sort())
    })

    test('seeds production Family_Tree_data.csv cleanly with zero unresolved references', async () => {
        const db = createTestDb()
        const csvText = await Bun.file('data-prod/genealogy/Family_Tree_data.csv').text()
        const summary = seedGenealogyFromCsv(db, csvText, 2026)

        expect(summary.peopleCount).toBe(55)
        expect(summary.unresolvedRefs).toEqual([])
        expect(summary.resolvedAliases).toEqual([{ from: 'GaleGibson1958', to: 'GaleGibson' }])
        expect(summary.unionsCount).toBeGreaterThanOrEqual(20)
        expect(summary.parentChildCount).toBeGreaterThanOrEqual(50)
    })

    test('additive import merges Park_Family_supplement.csv without duplicating or overwriting existing people', async () => {
        const db = createTestDb()
        const baseCsv = await Bun.file('data-prod/genealogy/Family_Tree_data.csv').text()
        const suppCsv = await Bun.file('data-prod/genealogy/Park_Family_supplement.csv').text()

        seedGenealogyFromCsv(db, baseCsv, 2026)

        // Verify an existing bridge person keeps its original fields when additive import runs
        const edgarBefore = db
            .select()
            .from(schema.genealogyPeople)
            .all()
            .find((p) => p.externalKey === 'EdgarPark1890')!
        expect(edgarBefore.primaryLocation).toBe('Tahoka, Tx')

        const firstMerge = seedGenealogyFromCsv(db, suppCsv, { additive: true, referenceYear: 2026 })
        expect(firstMerge.insertedPeopleCount).toBe(50)
        expect(firstMerge.skippedExistingPeopleCount).toBe(4)
        expect(firstMerge.unresolvedRefs).toEqual([])

        const allPeople = db.select().from(schema.genealogyPeople).all()
        expect(allPeople.length).toBe(105)

        // Existing person fields were preserved
        const edgarAfter = allPeople.find((p) => p.externalKey === 'EdgarPark1890')!
        expect(edgarAfter.id).toBe(edgarBefore.id)
        expect(edgarAfter.primaryLocation).toBe('Tahoka, Tx')

        // Bridge person gained new parent links
        const edgarParents = db
            .select()
            .from(schema.genealogyParentChild)
            .all()
            .filter((e) => e.childId === edgarAfter.id)
        expect(edgarParents.length).toBe(2)

        // New spouse linked to existing person
        const frank = allPeople.find((p) => p.externalKey === 'FrankLedbetter?')!
        const melissa = allPeople.find((p) => p.externalKey === 'MellissaPark1959')!
        expect(frank.notes).toContain('[Unverified - imported from Park Family Explorer')
        const frankMelissaUnion = db
            .select()
            .from(schema.genealogyUnions)
            .all()
            .find(
                (u) =>
                    (u.partnerAId === frank.id && u.partnerBId === melissa.id) ||
                    (u.partnerAId === melissa.id && u.partnerBId === frank.id),
            )
        expect(frankMelissaUnion).toBeDefined()

        // Re-running additive import is idempotent
        const secondMerge = seedGenealogyFromCsv(db, suppCsv, { additive: true, referenceYear: 2026 })
        expect(secondMerge.insertedPeopleCount).toBe(0)
        expect(secondMerge.skippedExistingPeopleCount).toBe(54)
        expect(db.select().from(schema.genealogyPeople).all().length).toBe(105)
    })
})
