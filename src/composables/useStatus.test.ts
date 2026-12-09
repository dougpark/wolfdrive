import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { useStatus } from './useStatus'

let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>

beforeEach(() => {
    fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ items: [], total: 0 })))
})
afterEach(() => {
    fetchMock.mockRestore()
})

test('fetches status jobs directly without requiring a token or authorization header', async () => {
    const status = useStatus()
    await status.refresh(new URLSearchParams())
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/status/v1/jobs?')
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBeNull()
    expect(status.page.value?.items).toEqual([])
})

test('leaving the page invalidates an in-flight refresh', async () => {
    let complete: ((response: Response) => void) | undefined
    fetchMock.mockReturnValue(new Promise<Response>(resolve => { complete = resolve }))
    const status = useStatus()
    const refresh = status.refresh(new URLSearchParams())
    status.dispose()
    if (!complete) throw new Error('Request not started')
    complete(new Response(JSON.stringify({ items: [], total: 0 })))
    await refresh
    expect(status.page.value).toBeNull()
})
