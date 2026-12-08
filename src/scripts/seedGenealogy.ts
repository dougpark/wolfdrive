import { db } from '../db'
import { seedGenealogyFromCsv } from '../services/genealogySeed'

const args = Bun.argv.slice(2)
const additive = args.includes('--additive')
const positionalArgs = args.filter((arg) => !arg.startsWith('--'))
const inputPath = positionalArgs[0] ?? 'data-prod/genealogy/Family_Tree_data.csv'
const file = Bun.file(inputPath)

if (!(await file.exists())) {
    throw new Error(`Genealogy seed CSV not found at ${inputPath}`)
}

const csvText = await file.text()
const summary = seedGenealogyFromCsv(db, csvText, { additive })

console.log(
    `${additive ? 'Merged (additive)' : 'Seeded'} genealogy from ${inputPath}: ` +
        `${summary.insertedPeopleCount} new people, ` +
        `${summary.skippedExistingPeopleCount} existing skipped, ` +
        `${summary.unionsCount} unions processed, ` +
        `${summary.parentChildCount} parent-child links processed, ` +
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
