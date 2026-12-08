import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { serveStatic } from 'hono/bun'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { createBearerAuthMiddleware } from './auth'
import { ConfigValidationError } from './configStore'
import {
  ServiceConflictError,
  ServiceManager,
  ServiceNotFoundError,
  ServiceTimeoutError,
} from './manager'
import { getDiskUsages, getGpuStatus, getOllamaLoadedModels } from './systemInfo'

export interface CreateAppOptions {
  authToken?: string
  enableTelemetry?: boolean
  uiDistDir?: string
}

function parseBoolQuery(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback
  const lower = value.trim().toLowerCase()
  if (lower === '1' || lower === 'true' || lower === 'yes') return true
  if (lower === '0' || lower === 'false' || lower === 'no') return false
  return fallback
}

function parseIntQuery(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  const n = Number.parseInt(value, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(n, max))
}

export function createApp(manager: ServiceManager, options: CreateAppOptions = {}): Hono {
  const app = new Hono()
  const startedAt = Date.now()
  const authMiddleware = createBearerAuthMiddleware(options.authToken)
  const enableTelemetry = options.enableTelemetry ?? true

  app.use('/api/*', cors())

  // Public health check for Docker/systemd/WolfDrive probes
  app.get('/health', async (c) => {
    const includeTelemetry = enableTelemetry && parseBoolQuery(c.req.query('telemetry'), false)
    const services = manager.listServices()
    const summary: Record<
      string,
      {
        status: string
        ready: boolean
        pid: number | null
        port: number | null
        busy: boolean
      }
    > = {}
    for (const s of services) {
      summary[s.id] = {
        status: s.status,
        ready: s.ready,
        pid: s.pid,
        port: s.port,
        busy: s.activeLease !== null,
      }
    }

    const [gpu, ollamaModels] = includeTelemetry
      ? await Promise.all([getGpuStatus(), getOllamaLoadedModels()])
      : [null, null]
    const disks = includeTelemetry ? getDiskUsages() : null

    return c.json({
      ok: true,
      service: 'wolf-services',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      services: summary,
      ...(includeTelemetry ? { gpu, ollamaModels, disks } : {}),
    })
  })

  // Apply bearer auth to all /api/v1/* routes when WOLF_SERVICES_TOKEN is configured
  app.use('/api/v1/*', authMiddleware)

  app.get('/api/v1/services', async (c) => {
    const refresh = parseBoolQuery(c.req.query('refresh'), false)
    let services = manager.listServices()
    if (refresh) {
      services = await Promise.all(services.map((s) => manager.refreshHealth(s.id)))
    }
    return c.json({ services })
  })

  app.get('/api/v1/services/:id', async (c) => {
    const id = c.req.param('id')
    const refresh = parseBoolQuery(c.req.query('refresh'), false)
    const service = refresh ? await manager.refreshHealth(id) : manager.getService(id)
    return c.json({ service })
  })

  app.post('/api/v1/services/:id/start', async (c) => {
    const id = c.req.param('id')
    const wait = parseBoolQuery(c.req.query('wait'), true)
    const waitForResource = parseBoolQuery(c.req.query('waitForResource'), false)
    const timeoutMs = c.req.query('timeoutMs')
      ? parseIntQuery(c.req.query('timeoutMs'), 45000, 1000, 300000)
      : undefined
    const service = await manager.startService(id, {
      wait,
      timeoutMs,
      waitForResource,
    })
    const statusCode = service.status === 'error' ? 500 : 200
    return c.json({ service }, statusCode)
  })

  app.post('/api/v1/services/:id/stop', async (c) => {
    const id = c.req.param('id')
    const service = await manager.stopService(id)
    return c.json({ service })
  })

  app.post('/api/v1/services/:id/restart', async (c) => {
    const id = c.req.param('id')
    const wait = parseBoolQuery(c.req.query('wait'), true)
    const waitForResource = parseBoolQuery(c.req.query('waitForResource'), false)
    const service = await manager.restartService(id, { wait, waitForResource })
    const statusCode = service.status === 'error' ? 500 : 200
    return c.json({ service }, statusCode)
  })

  app.post('/api/v1/services/:id/lease', async (c) => {
    const id = c.req.param('id')
    let body: Record<string, unknown> = {}
    try {
      const text = await c.req.text()
      if (text.trim()) body = JSON.parse(text) as Record<string, unknown>
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400)
    }

    const wait = parseBoolQuery(
      c.req.query('wait') ?? (typeof body.wait === 'boolean' ? String(body.wait) : undefined),
      false,
    )
    const owner = typeof body.owner === 'string' ? body.owner : 'wolfdrive'
    const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined
    const waitTimeoutMs = typeof body.waitTimeoutMs === 'number' ? body.waitTimeoutMs : undefined
    const startIfStopped = typeof body.startIfStopped === 'boolean' ? body.startIfStopped : true

    const result = await manager.acquireLease(id, {
      owner,
      ttlMs,
      wait,
      waitTimeoutMs,
      startIfStopped,
    })
    return c.json(result)
  })

  app.delete('/api/v1/services/:id/lease/:leaseId', (c) => {
    const id = c.req.param('id')
    const leaseId = c.req.param('leaseId')
    const released = manager.releaseLease(id, leaseId)
    return c.json({ released })
  })

  app.get('/api/v1/services/:id/logs', (c) => {
    const id = c.req.param('id')
    const tail = parseIntQuery(c.req.query('tail'), 200, 1, 2000)
    const stream = parseBoolQuery(c.req.query('stream'), false)

    if (!stream) {
      const logs = manager.getLogs(id, tail)
      return c.json({ id, logs })
    }

    // Validate service exists before starting SSE stream
    const initial = manager.getLogs(id, tail)
    return streamSSE(c, async (sse) => {
      for (const entry of initial) {
        await sse.writeSSE({
          event: 'log',
          id: String(entry.seq),
          data: JSON.stringify(entry),
        })
      }

      await new Promise<void>((resolve) => {
        const unsubscribe = manager.subscribeLogs(id, (entry) => {
          void sse.writeSSE({
            event: 'log',
            id: String(entry.seq),
            data: JSON.stringify(entry),
          })
        })
        sse.onAbort(() => {
          unsubscribe()
          resolve()
        })
      })
    })
  })

  app.get('/api/v1/services/:id/config', (c) => {
    const id = c.req.param('id')
    const config = manager.getConfig(id)
    return c.json({ config })
  })

  app.put('/api/v1/services/:id/config', async (c) => {
    const id = c.req.param('id')
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400)
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Request body must be a JSON object of config keys' }, 400)
    }

    const payload =
      'values' in body &&
      body.values &&
      typeof body.values === 'object' &&
      !Array.isArray(body.values)
        ? (body.values as Record<string, unknown>)
        : (body as Record<string, unknown>)

    const config = manager.updateConfig(id, payload)
    return c.json({ config })
  })

  app.post('/api/v1/reload', (c) => {
    const result = manager.reloadRegistry()
    return c.json({ ok: true, ...result })
  })

  if (options.uiDistDir && existsSync(resolve(options.uiDistDir, 'index.html'))) {
    const distRoot = resolve(options.uiDistDir)
    app.use('/assets/*', serveStatic({ root: distRoot }))
    app.use('/favicon.ico', serveStatic({ root: distRoot }))
    app.get('*', async (c, next) => {
      const p = c.req.path
      if (p.startsWith('/api/') || p === '/health') {
        await next()
        return
      }
      const html = await Bun.file(resolve(distRoot, 'index.html')).text()
      return c.html(html)
    })
  }

  app.onError((err, c) => {
    if (err instanceof ServiceNotFoundError) {
      return c.json({ error: err.message }, 404)
    }
    if (err instanceof ConfigValidationError) {
      return c.json({ error: err.message, details: err.details }, 400)
    }
    if (err instanceof ServiceConflictError) {
      return c.json(
        {
          error: err.message,
          busyBy: err.busyBy,
          owner: err.owner,
          acquiredAt: err.acquiredAt,
          expiresAt: err.expiresAt,
          queueLength: err.queueLength,
        },
        409,
      )
    }
    if (err instanceof ServiceTimeoutError) {
      return c.json({ error: err.message }, 504)
    }
    return c.json({ error: err.message || 'Internal server error' }, 500)
  })

  return app
}
