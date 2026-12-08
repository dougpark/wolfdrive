import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'
import { seedGenealogyFromCsv } from './genealogySeed'
import {
    buildGraphIndex,
    computeGenerations,
    describeRelationship,
    estimatePersonSpan,
    getAncestors,
    getDerivedRelatives,
    getDescendants,
    isAliveInYear,
    wouldCreateCycle,
} from './genealogyGraph'

function loadSeededGraph() {
    const sqlite = new Database(':memory:')
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: './drizzle' })
    const csvText = require('node:fs').readFileSync('data-prod/genealogy/Family_Tree_data.csv', 'utf8')
    seedGenealogyFromCsv(db, csvText, 2026)

    const people = db.select().from(schema.genealogyPeople).all()
    const unions = db.select().from(schema.genealogyUnions).all()
    const parentChild = db.select().from(schema.genealogyParentChild).all()
    const index = buildGraphIndex(people, unions, parentChild)
    const idByKey = new Map(people.map((p) => [p.externalKey!, p.id]))
    return { index, idByKey }
}

describe('genealogyGraph', () => {
    test('detects self-loops and multi-generation ancestry cycles', () => {
        const edges = [
            { parentId: 'gp', childId: 'p' },
            { parentId: 'p', childId: 'c' },
        ]
        expect(wouldCreateCycle(edges, 'p', 'p')).toBe(true)
        expect(wouldCreateCycle(edges, 'c', 'gp')).toBe(true)
        expect(wouldCreateCycle(edges, 'c', 'p')).toBe(true)
        expect(wouldCreateCycle(edges, 'gp', 'c')).toBe(false)
        expect(wouldCreateCycle(edges, 'other', 'c')).toBe(false)
    })

    test('computes ancestors, descendants, full siblings, and half-siblings on seeded tree', () => {
        const { index, idByKey } = loadSeededGraph()
        const dougId = idByKey.get('DouglasPark1964')!
        const eltonId = idByKey.get('EltonPark1930')!
        const edgarId = idByKey.get('EdgarPark1890')!
        const thomasId = idByKey.get('ThomasPark1998')!
        const listaId = idByKey.get('ListaSneed2003')!
        const jadeId = idByKey.get('JadeCanales2006')!
        const kamahriId = idByKey.get('KamahriSneed2005')!

        const dougAncestors = getAncestors(index, dougId)
        expect(dougAncestors.has(eltonId)).toBe(true)
        expect(dougAncestors.has(edgarId)).toBe(true)
        expect(dougAncestors.has(dougId)).toBe(false)

        const dougDescendants = getDescendants(index, dougId)
        expect(dougDescendants.has(thomasId)).toBe(true)
        expect(dougDescendants.size).toBe(2)

        // Lista shares both parents with Kamahri (full sibling) and 1 parent with Jade (half sibling)
        const listaRelatives = getDerivedRelatives(index, listaId)
        expect(listaRelatives.siblings.find((s) => s.person.id === kamahriId)?.kind).toBe('full')
        expect(listaRelatives.siblings.find((s) => s.person.id === jadeId)?.kind).toBe('half')
    })

    test('estimates spans for undated people and checks alive-in-year accurately', () => {
        const { index, idByKey } = loadSeededGraph()
        const galeId = idByKey.get('GaleGibson')!
        const galeSpan = estimatePersonSpan(index, galeId, 2026)

        // Gale has no birthDate in CSV, but child Jeremy was born 1982 -> estimated 1956
        expect(galeSpan.isStartEstimated).toBe(true)
        expect(galeSpan.startYear).toBe(1956)

        const edgarId = idByKey.get('EdgarPark1890')!
        const edgar = index.personById.get(edgarId)!
        const edgarSpan = estimatePersonSpan(index, edgarId, 2026)
        expect(isAliveInYear(edgar, edgarSpan, 1950)).toBe(true)
        expect(isAliveInYear(edgar, edgarSpan, 1995)).toBe(false)
    })

    test('computes relative generations and human-readable relationship labels', () => {
        const { index, idByKey } = loadSeededGraph()
        const dougId = idByKey.get('DouglasPark1964')!
        const bethId = idByKey.get('BethGuenzel1965')!
        const eltonId = idByKey.get('EltonPark1930')!
        const edgarId = idByKey.get('EdgarPark1890')!
        const allenId = idByKey.get('AllenPark1958')!
        const thomasId = idByKey.get('ThomasPark1998')!
        const jeremyId = idByKey.get('JeremyPark1982')!
        const listaId = idByKey.get('ListaSneed2003')!
        const jadeId = idByKey.get('JadeCanales2006')!

        const generations = computeGenerations(index, dougId)
        expect(generations.get(dougId)).toBe(0)
        expect(generations.get(bethId)).toBe(0)
        expect(generations.get(eltonId)).toBe(-1)
        expect(generations.get(edgarId)).toBe(-2)
        expect(generations.get(thomasId)).toBe(1)

        expect(describeRelationship(index, dougId, dougId)).toBe('Self')
        expect(describeRelationship(index, dougId, bethId)).toBe('Spouse / Partner')
        expect(describeRelationship(index, dougId, eltonId)).toBe('Parent')
        expect(describeRelationship(index, dougId, edgarId)).toBe('Grandparent')
        expect(describeRelationship(index, dougId, allenId)).toBe('Sibling')
        expect(describeRelationship(index, dougId, thomasId)).toBe('Child')
        expect(describeRelationship(index, dougId, jeremyId)).toBe('Niece / Nephew')
        expect(describeRelationship(index, thomasId, jeremyId)).toBe('1st Cousin')
        expect(describeRelationship(index, listaId, jadeId)).toBe('Half-Sibling')
    })
})
