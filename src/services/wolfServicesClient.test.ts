import { describe, expect, test } from 'bun:test'
import { createWolfServicesClient, WolfServicesHttpError } from './wolfServicesClient'

describe('createWolfServicesClient', () => {
    test('passes through directly when WOLF_SERVICES_URL is not configured', async () => {
        let fetchCalled = false
        const client = createWolfServicesClient({
            baseUrl: '',
            fetchImpl: (async () => {
                fetchCalled = true
                return new Response('{}')
            }) as unknown as typeof fetch,
        })

        expect(client.isEnabled()).toBe(false)
        const result = await client.withServiceLease('cover-gen', { owner: 'test' }, async () => 'ok')
        expect(result).toBe('ok')
        expect(fetchCalled).toBe(false)
    })

    test('acquires lease with Bearer token, runs work, and always releases lease', async () => {
        const calls: Array<{ url: string; method: string; auth: string | null }> = []
        const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
            const method = init?.method || 'GET'
            const headers = new Headers(init?.headers)
            calls.push({ url, method, auth: headers.get('authorization') })

            if (method === 'POST' && url.includes('/lease')) {
                return Response.json({
                    lease: {
                        leaseId: 'lease-123',
                        serviceId: 'cover-gen',
                        owner: 'test',
                        acquiredAt: new Date().toISOString(),
                        expiresAt: new Date(Date.now() + 60000).toISOString(),
                    },
                    service: {
                        id: 'cover-gen',
                        name: 'Cover Gen',
                        status: 'running',
                        ready: true,
                        pid: 42,
                        port: 7865,
                        resourceGroup: 'gpu',
                        activeLease: null,
                        queueLength: 0,
                    },
                })
            }

            if (method === 'DELETE' && url.includes('/lease/lease-123')) {
                return Response.json({ released: true })
            }

            return new Response('not found', { status: 404 })
        }) as unknown as typeof fetch

        const client = createWolfServicesClient({
            baseUrl: 'http://host.docker.internal:4780',
            token: 'secret-abc',
            fetchImpl: mockFetch,
        })

        // Releases lease even when inner function throws
        await expect(
            client.withServiceLease('cover-gen', { owner: 'test' }, async () => {
                throw new Error('job exploded')
            }),
        ).rejects.toThrow('job exploded')

        expect(calls.length).toBe(2)
        expect(calls[0]?.method).toBe('POST')
        expect(calls[0]?.auth).toBe('Bearer secret-abc')
        expect(calls[1]?.method).toBe('DELETE')
        expect(calls[1]?.url).toContain('/lease/lease-123')
    })

    test('falls back to running work if WolfServices daemon is unreachable, but surfaces HTTP errors', async () => {
        const unreachableClient = createWolfServicesClient({
            baseUrl: 'http://127.0.0.1:4780',
            fetchImpl: (async () => {
                throw new Error('ECONNREFUSED')
            }) as unknown as typeof fetch,
        })

        const fallbackResult = await unreachableClient.withServiceLease(
            'voice-transcribe',
            { owner: 'test' },
            async () => 'ran-anyway',
        )
        expect(fallbackResult).toBe('ran-anyway')

        const busyClient = createWolfServicesClient({
            baseUrl: 'http://127.0.0.1:4780',
            fetchImpl: (async () =>
                Response.json(
                    { error: 'GPU busy', busyBy: 'cover-gen' },
                    { status: 409 },
                )) as unknown as typeof fetch,
        })

        await expect(
            busyClient.withServiceLease('voice-transcribe', { owner: 'test', wait: false }, async () => 'nope'),
        ).rejects.toBeInstanceOf(WolfServicesHttpError)
    })
})
