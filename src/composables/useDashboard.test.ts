import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { useDashboard } from './useDashboard'

let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
beforeEach(() => {
    fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ evaluatedAt: 123, jobs: [] }))
})
afterEach(() => fetchMock.mockRestore())

test('fetches dashboard summaries without requiring a URL token or authorization header', async () => {
    const dashboard = useDashboard()
    await dashboard.refresh()
    const call = fetchMock.mock.calls[0]!
    expect(call[0]).toBe('/api/status/v1/dashboard')
    expect(new Headers(call[1]?.headers).get('Authorization')).toBeNull()
    expect(call[1]?.cache).toBe('no-store')
    expect(dashboard.data.value).toEqual({ evaluatedAt: 123, jobs: [] })
})

test('failed refreshes keep the last snapshot visibly stale and recover on a later refresh', async () => {
    const dashboard = useDashboard()
    await dashboard.refresh()
    fetchMock.mockRejectedValueOnce(new Error('Network unavailable'))
    await dashboard.refresh()
    expect(dashboard.data.value?.evaluatedAt).toBe(123)
    expect(dashboard.error.value).toBe('Network unavailable')
    fetchMock.mockResolvedValueOnce(Response.json({ evaluatedAt: 456, jobs: [] }))
    await dashboard.refresh()
    expect(dashboard.error.value).toBe('')
    expect(dashboard.data.value?.evaluatedAt).toBe(456)
})

test('server errors are shown instead of a healthy empty dashboard', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'Status storage is unavailable; retry later' }, { status: 503 }))
    const dashboard = useDashboard()
    await dashboard.refresh()
    expect(dashboard.error.value).toBe('Status storage is unavailable; retry later')
    expect(dashboard.data.value).toBeNull()
})

test('disposing the view cancels in-flight requests and prevents stale responses from returning', async () => {
    let complete: ((response: Response) => void) | undefined
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve }))
    const dashboard = useDashboard()
    const pending = dashboard.refresh()
    dashboard.dispose()
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    if (!complete) throw new Error('Request was not started')
    complete(Response.json({ evaluatedAt: 123, jobs: [] }))
    await pending
    expect(dashboard.data.value).toBeNull()
})
