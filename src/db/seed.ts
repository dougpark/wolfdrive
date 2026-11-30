import { db } from './index'
import { categories, categoryRules, users } from './schema'
import { eq } from 'drizzle-orm'

export const STARTER_CATEGORIES = [
    { id: 'cat_photos', name: 'Photos', slug: 'photos', icon: 'image', sortOrder: 0 },
    { id: 'cat_videos', name: 'Videos', slug: 'videos', icon: 'film', sortOrder: 1 },
    { id: 'cat_books', name: 'Books', slug: 'books', icon: 'book', sortOrder: 2 },
    { id: 'cat_documents', name: 'Documents', slug: 'documents', icon: 'file-text', sortOrder: 3 },
    { id: 'cat_music', name: 'Music', slug: 'music', icon: 'music', sortOrder: 4 },
    { id: 'cat_movies', name: 'Movies', slug: 'movies', icon: 'clapperboard', sortOrder: 5 },
    { id: 'cat_tv_shows', name: 'TV Shows', slug: 'tv-shows', icon: 'tv', sortOrder: 6 },
    { id: 'cat_games', name: 'Games', slug: 'games', icon: 'gamepad-2', sortOrder: 7 },
    { id: 'cat_software', name: 'Software', slug: 'software', icon: 'cpu', sortOrder: 8 },
] as const

export const STARTER_CATEGORY_RULES = [
    { categoryId: 'cat_books', matchType: 'extension' as const, pattern: 'epub', priority: 5 },
    { categoryId: 'cat_books', matchType: 'extension' as const, pattern: 'mobi', priority: 6 },
    { categoryId: 'cat_documents', matchType: 'extension' as const, pattern: 'pdf', priority: 10 },
    { categoryId: 'cat_documents', matchType: 'extension' as const, pattern: 'md', priority: 11 },
    { categoryId: 'cat_documents', matchType: 'extension' as const, pattern: 'txt', priority: 12 },
    { categoryId: 'cat_documents', matchType: 'extension' as const, pattern: 'doc', priority: 13 },
    { categoryId: 'cat_documents', matchType: 'extension' as const, pattern: 'docx', priority: 14 },
    { categoryId: 'cat_photos', matchType: 'mime_prefix' as const, pattern: 'image/', priority: 20 },
    { categoryId: 'cat_videos', matchType: 'mime_prefix' as const, pattern: 'video/', priority: 30 },
    { categoryId: 'cat_music', matchType: 'mime_prefix' as const, pattern: 'audio/', priority: 40 },
] as const

export async function seedStarterCategories(userId: string) {
    const existing = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.userId, userId))
        .limit(1)

    if (existing.length > 0) {
        console.log('ℹ️ Categories already exist for user, skipping starter seed.')
        return
    }

    for (const cat of STARTER_CATEGORIES) {
        await db.insert(categories).values({ ...cat, userId }).onConflictDoNothing()
    }

    for (const rule of STARTER_CATEGORY_RULES) {
        await db.insert(categoryRules).values({
            id: `rule_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
            userId,
            ...rule,
        }).onConflictDoNothing()
    }

    console.log(`✅ Seeded ${STARTER_CATEGORIES.length} starter categories and ${STARTER_CATEGORY_RULES.length} file-type rules.`)
}

export async function seedDefaultUser() {
    console.log('👤 Checking for default user profile...')

    let userId = 'usr_default'
    const existingDefaultUser = await db
        .select()
        .from(users)
        .where(eq(users.isDefault, true))
        .get()

    if (!existingDefaultUser) {
        await db.insert(users).values({
            id: userId,
            name: 'Primary User',
            isDefault: true,
        })
        console.log('✅ Default user created (id: usr_default).')
    } else {
        userId = existingDefaultUser.id
        console.log('ℹ️ Default user already exists.')
    }

    await seedStarterCategories(userId)
}

// Execute immediately when called from CLI
if (import.meta.main) {
    seedDefaultUser().catch((err) => {
        console.error('❌ Seeding failed:', err)
        process.exit(1)
    })
}