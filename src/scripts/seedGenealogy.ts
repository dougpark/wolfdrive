import { db } from '../db'
import { seedGenealogyFromCsv } from '../services/genealogySeed'

const inputPath = Bun.argv[2] ?? 'data-prod/genealogy/Family_Tree_data.csv'
const file = Bun.file(inputPath)

if (!(await file.exists())) {
    throw new Error(`Genealogy seed CSV not found at ${inputPath}`)
}

const csvText = await file.text()
const summary = seedGenealogyFromCsv(db, csvText)

console.log(
    `Seeded genealogy from ${inputPath}: ` +
        `${summary.peopleCount} people, ` +
        `${summary.unionsCount} unions, ` +
        `${summary.parentChildCount} parent-child links, ` +
        `${summary.storiesCount} stories.`,
)

if (summary.resolvedAliases.length > 0) {
    console.log(
        'Resolved ID aliases:',
        summary.resolvedAliases.map((a) => `${a.from} -> ${a.to}`).join(', '),
    )
}

if (summary.unresolvedRefs.length > 0) {
    console.warn(
        `Warning: ${summary.unresolvedRefs.length} unresolved reference(s):`,
        summary.unresolvedRefs,
    )
}
