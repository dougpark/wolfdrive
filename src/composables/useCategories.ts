import { ref } from 'vue'
import type { Category, CategoryRule, CategoryRuleMatchType } from '@/types/media'

/** Module-level singleton cache shared by Sidebar, Manage Categories, Settings, and FileBrowser. */
const allCategories = ref<Category[]>([])
const isLoaded = ref(false)
const isLoading = ref(false)
const loadError = ref('')

export function useCategories() {
    async function fetchCategories(force = false) {
        if (isLoading.value && !force) return
        if (isLoaded.value && !force) return
        isLoading.value = true
        loadError.value = ''
        try {
            const res = await fetch('/api/categories')
            if (!res.ok) throw new Error(`Category request failed: ${res.status}`)
            allCategories.value = await res.json()
            isLoaded.value = true
        } catch (err) {
            console.error('Failed to load categories:', err)
            loadError.value = 'Unable to load categories.'
        } finally {
            isLoading.value = false
        }
    }

    async function createCategory(input: { name: string; icon?: string; color?: string | null }): Promise<{ category?: Category; error?: string }> {
        try {
            const res = await fetch('/api/categories', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { error: data?.error ?? 'Failed to create category' }
            await fetchCategories(true)
            return { category: data as Category }
        } catch (err) {
            return { error: err instanceof Error ? err.message : 'Failed to create category' }
        }
    }

    async function updateCategory(
        id: string,
        patch: { name?: string; icon?: string; color?: string | null; sortOrder?: number; defaultFilter?: string | null; parentId?: string | null },
    ): Promise<{ category?: Category; error?: string }> {
        try {
            const res = await fetch(`/api/categories/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { error: data?.error ?? 'Failed to update category' }
            await fetchCategories(true)
            return { category: data as Category }
        } catch (err) {
            return { error: err instanceof Error ? err.message : 'Failed to update category' }
        }
    }

    async function reorderCategories(
        items: Array<{ id: string; parentId: string | null; sortOrder: number }>,
    ): Promise<{ ok: boolean; error?: string }> {
        try {
            const res = await fetch('/api/categories/reorder', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items }),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to reorder categories' }
            await fetchCategories(true)
            return { ok: true }
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Failed to reorder categories' }
        }
    }

    async function deleteCategory(id: string): Promise<{ ok: boolean; error?: string }> {
        try {
            const res = await fetch(`/api/categories/${encodeURIComponent(id)}`, { method: 'DELETE' })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to delete category' }
            await fetchCategories(true)
            return { ok: true }
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete category' }
        }
    }

    async function mergeCategory(sourceId: string, targetCategoryId: string): Promise<{ ok: boolean; error?: string }> {
        try {
            const res = await fetch(`/api/categories/${encodeURIComponent(sourceId)}/merge`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targetCategoryId }),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to merge categories' }
            await fetchCategories(true)
            return { ok: true }
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Failed to merge categories' }
        }
    }

    async function createRule(input: {
        categoryId: string
        matchType: CategoryRuleMatchType
        pattern: string
        priority?: number
    }): Promise<{ rule?: CategoryRule; error?: string }> {
        try {
            const res = await fetch('/api/category-rules', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { error: data?.error ?? 'Failed to create rule' }
            await fetchCategories(true)
            return { rule: data as CategoryRule }
        } catch (err) {
            return { error: err instanceof Error ? err.message : 'Failed to create rule' }
        }
    }

    async function deleteRule(ruleId: string): Promise<{ ok: boolean; error?: string }> {
        try {
            const res = await fetch(`/api/category-rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to delete rule' }
            await fetchCategories(true)
            return { ok: true }
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete rule' }
        }
    }

    async function applyRules(scope: 'uncategorized' | 'non_manual', directoryId?: string): Promise<{
        ok: boolean
        updatedCount?: number
        evaluatedCount?: number
        error?: string
    }> {
        try {
            const res = await fetch('/api/category-rules/apply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scope, ...(directoryId ? { directoryId } : {}) }),
            })
            const data = await res.json().catch(() => null)
            if (!res.ok) return { ok: false, error: data?.error ?? 'Failed to apply rules' }
            await fetchCategories(true)
            return { ok: true, updatedCount: data.updatedCount, evaluatedCount: data.evaluatedCount }
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Failed to apply rules' }
        }
    }

    return {
        allCategories,
        isLoaded,
        isLoading,
        loadError,
        fetchCategories,
        createCategory,
        updateCategory,
        reorderCategories,
        deleteCategory,
        mergeCategory,
        createRule,
        deleteRule,
        applyRules,
    }
}
