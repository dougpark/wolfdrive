export interface WolfServiceLease {
    leaseId: string
    serviceId: string
    owner: string
    acquiredAt: string
    expiresAt: string
}

export interface WolfServiceSnapshot {
    id: string
    name: string
    status: 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
    ready: boolean
    pid: number | null
    port: number | null
    resourceGroup: string | null
    activeLease: WolfServiceLease | null
    queueLength: number
}

export interface WolfServicesClientOptions {
    baseUrl?: string
    token?: string
    fetchImpl?: typeof fetch
}

export interface LeaseRequestOptions {
    owner: string
    ttlMs?: number
    wait?: boolean
    waitTimeoutMs?: number
}

export interface WolfServicesClient {
    readonly baseUrl: string
    isEnabled(): boolean
    acquireLease(
        serviceId: string,
        options: LeaseRequestOptions,
    ): Promise<{ lease: WolfServiceLease; service: WolfServiceSnapshot }>
    releaseLease(serviceId: string, leaseId: string): Promise<boolean>
    withServiceLease<T>(
        serviceId: string,
        options: LeaseRequestOptions,
        fn: () => Promise<T>,
    ): Promise<T>
}

export class WolfServicesHttpError extends Error {
    readonly status: number
    readonly busyBy?: string

    constructor(message: string, status: number, busyBy?: string) {
        super(message)
        this.name = 'WolfServicesHttpError'
        this.status = status
        this.busyBy = busyBy
    }
}

export function createWolfServicesClient(
    options: WolfServicesClientOptions = {},
): WolfServicesClient {
    const rawUrl = options.baseUrl ?? process.env.WOLF_SERVICES_URL ?? ''
    const baseUrl = rawUrl.trim().replace(/\/+$/, '')
    const token = (options.token ?? process.env.WOLF_SERVICES_TOKEN ?? '').trim()
    const fetchFn = options.fetchImpl ?? fetch

    function buildHeaders(hasJsonBody: boolean): Record<string, string> {
        const headers: Record<string, string> = {}
        if (token) {
            headers.Authorization = `Bearer ${token}`
        }
        if (hasJsonBody) {
            headers['Content-Type'] = 'application/json'
        }
        return headers
    }

    async function acquireLease(
        serviceId: string,
        leaseOpts: LeaseRequestOptions,
    ): Promise<{ lease: WolfServiceLease; service: WolfServiceSnapshot }> {
        const waitFlag = leaseOpts.wait ?? true
        const url = `${baseUrl}/api/v1/services/${encodeURIComponent(serviceId)}/lease?wait=${waitFlag ? 'true' : 'false'}`
        const res = await fetchFn(url, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
                owner: leaseOpts.owner,
                ttlMs: leaseOpts.ttlMs,
                wait: waitFlag,
                waitTimeoutMs: leaseOpts.waitTimeoutMs,
                startIfStopped: true,
            }),
        })

        const text = await res.text().catch(() => '')
        let parsed: Record<string, unknown> = {}
        if (text.trim()) {
            try {
                parsed = JSON.parse(text) as Record<string, unknown>
            } catch {
                parsed = { error: text }
            }
        }

        if (!res.ok) {
            const msg =
                typeof parsed.error === 'string'
                    ? parsed.error
                    : `WolfServices lease failed (${res.status})`
            const busyBy = typeof parsed.busyBy === 'string' ? parsed.busyBy : undefined
            throw new WolfServicesHttpError(msg, res.status, busyBy)
        }

        return parsed as unknown as { lease: WolfServiceLease; service: WolfServiceSnapshot }
    }

    async function releaseLease(serviceId: string, leaseId: string): Promise<boolean> {
        try {
            const url = `${baseUrl}/api/v1/services/${encodeURIComponent(serviceId)}/lease/${encodeURIComponent(leaseId)}`
            const res = await fetchFn(url, {
                method: 'DELETE',
                headers: buildHeaders(false),
            })
            if (!res.ok) return false
            const data = (await res.json().catch(() => ({}))) as { released?: boolean }
            return Boolean(data.released)
        } catch {
            return false
        }
    }

    return {
        baseUrl,
        isEnabled: () => baseUrl.length > 0,
        acquireLease,
        releaseLease,

        async withServiceLease<T>(
            serviceId: string,
            leaseOpts: LeaseRequestOptions,
            fn: () => Promise<T>,
        ): Promise<T> {
            if (!baseUrl) {
                return fn()
            }

            let leaseId: string | null = null
            try {
                const acquired = await acquireLease(serviceId, leaseOpts)
                leaseId = acquired.lease.leaseId
            } catch (err) {
                // Propagate real WolfServices HTTP errors (e.g. 409 busy, 500 startup failure, 504 timeout).
                // Only fall through if WolfServices itself is unreachable so manually started services keep working.
                if (err instanceof WolfServicesHttpError) {
                    throw err
                }
            }

            try {
                return await fn()
            } finally {
                if (leaseId) {
                    await releaseLease(serviceId, leaseId)
                }
            }
        },
    }
}
