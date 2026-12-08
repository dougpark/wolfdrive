import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app'
import { ConfigStore } from './configStore'
import { ServiceLogBuffer } from './logs'
import { ServiceManager } from './manager'

function pickPort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response('ok') })
  const port = server.port
  server.stop(true)
  if (!port) throw new Error('Failed to allocate ephemeral port')
  return port
}

const MOCK_HTTP_WORKER = `
const port = Number(process.env.MOCK_PORT);
const name = process.env.MOCK_NAME || 'mock';
const model = process.env.MOCK_MODEL || 'default-model';
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/health') {
      return Response.json({ ok: true, name, model });
    }
    if (url.pathname === '/unload' && req.method === 'POST') {
      console.log('unloaded:' + name);
      return Response.json({ unloaded: true });
    }
    return new Response('not found', { status: 404 });
  },
});
console.log('ready:' + name + ':' + model);
process.on('SIGTERM', () => {
  console.log('sigterm:' + name);
  server.stop(true);
  process.exit(0);
});
`

describe('ServiceLogBuffer', () => {
  test('splits chunks across newlines and enforces ring buffer limit', () => {
    const buf = new ServiceLogBuffer(10)
    buf.appendChunk('stdout', 'line-1\nline-2-par')
    buf.appendChunk('stdout', 't2\nline-3\r\n')
    buf.appendChunk('stderr', 'err-line')
    buf.flush()

    const entries = buf.tail(20)
    expect(entries.map((e) => [e.stream, e.line])).toEqual([
      ['stdout', 'line-1'],
      ['stdout', 'line-2-part2'],
      ['stdout', 'line-3'],
      ['stderr', 'err-line'],
    ])

    for (let i = 0; i < 15; i++) {
      buf.appendLine('stdout', `extra-${i}`)
    }
    const capped = buf.tail(20)
    expect(capped.length).toBe(10)
    expect(capped[0]?.line).toBe('extra-5')
    expect(capped[capped.length - 1]?.line).toBe('extra-14')
  })
})

describe('WolfServices Manager & REST API', () => {
  let tempDir: string
  let registryPath: string
  let overridesPath: string
  let envPath: string
  let portA: number
  let portB: number
  let manager: ServiceManager

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wolf-services-test-'))
    registryPath = join(tempDir, 'services.json')
    overridesPath = join(tempDir, 'overrides.json')
    envPath = join(tempDir, '.env')
    portA = pickPort()
    portB = pickPort()

    writeFileSync(envPath, 'SECRET_TOKEN=super-secret-value\n', 'utf8')
    writeFileSync(
      registryPath,
      JSON.stringify(
        {
          services: [
            {
              id: 'gpu-a',
              name: 'GPU Service A',
              cwd: tempDir,
              command: process.execPath,
              args: ['-e', MOCK_HTTP_WORKER],
              port: portA,
              healthUrl: `http://127.0.0.1:${portA}/health`,
              unloadUrl: `http://127.0.0.1:${portA}/unload`,
              resourceGroup: 'gpu',
              startupTimeoutMs: 5000,
              stopTimeoutMs: 3000,
              idleStopMinutes: 0,
              envDefaults: {
                MOCK_PORT: String(portA),
                MOCK_NAME: 'gpu-a',
                MOCK_MODEL: 'model-v1',
              },
              secretEnvKeys: ['SECRET_TOKEN'],
              configSchema: {
                MOCK_MODEL: {
                  type: 'string',
                  label: 'Model',
                  envKey: 'MOCK_MODEL',
                  minLength: 3,
                  maxLength: 64,
                },
                idleStopMinutes: {
                  type: 'number',
                  label: 'Idle Stop Minutes',
                  min: 0,
                  max: 60,
                },
              },
            },
            {
              id: 'gpu-b',
              name: 'GPU Service B',
              cwd: tempDir,
              command: process.execPath,
              args: ['-e', MOCK_HTTP_WORKER],
              port: portB,
              healthUrl: `http://127.0.0.1:${portB}/health`,
              unloadUrl: `http://127.0.0.1:${portB}/unload`,
              resourceGroup: 'gpu',
              startupTimeoutMs: 5000,
              stopTimeoutMs: 3000,
              idleStopMinutes: 0,
              envDefaults: {
                MOCK_PORT: String(portB),
                MOCK_NAME: 'gpu-b',
                MOCK_MODEL: 'model-b',
              },
              configSchema: {},
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    const store = new ConfigStore({
      registryPath,
      overridesPath,
      repoEnvPath: envPath,
    })
    manager = new ServiceManager(store, { healthPollIntervalMs: 50 })
  })

  afterEach(async () => {
    await manager.shutdownAll()
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('starts, probes health, captures logs, restarts, and stops cleanly', async () => {
    const app = createApp(manager, { enableTelemetry: false })

    const startRes = await app.request('/api/v1/services/gpu-a/start', { method: 'POST' })
    expect(startRes.status).toBe(200)
    const startJson = (await startRes.json()) as { service: { status: string; ready: boolean; pid: number | null; health: { model: string } } }
    expect(startJson.service.status).toBe('running')
    expect(startJson.service.ready).toBe(true)
    expect(startJson.service.pid).toBeGreaterThan(0)
    expect(startJson.service.health.model).toBe('model-v1')

    // Health endpoint summarizes running service
    const healthRes = await app.request('/health')
    expect(healthRes.status).toBe(200)
    const healthJson = (await healthRes.json()) as { ok: boolean; services: Record<string, { status: string; ready: boolean }> }
    expect(healthJson.ok).toBe(true)
    expect(healthJson.services['gpu-a']?.status).toBe('running')
    expect(healthJson.services['gpu-a']?.ready).toBe(true)

    // Logs contain startup output
    const logsRes = await app.request('/api/v1/services/gpu-a/logs?tail=50')
    expect(logsRes.status).toBe(200)
    const logsJson = (await logsRes.json()) as { logs: Array<{ line: string }> }
    expect(logsJson.logs.some((l) => l.line.includes('ready:gpu-a:model-v1'))).toBe(true)

    // Stop gracefully (calls /unload then SIGTERM)
    const stopRes = await app.request('/api/v1/services/gpu-a/stop', { method: 'POST' })
    expect(stopRes.status).toBe(200)
    const stopJson = (await stopRes.json()) as { service: { status: string; pid: number | null } }
    expect(stopJson.service.status).toBe('stopped')
    expect(stopJson.service.pid).toBeNull()
  })

  test('validates config updates, redacts secrets, and flags restartRequired', async () => {
    const app = createApp(manager, { enableTelemetry: false })

    await app.request('/api/v1/services/gpu-a/start', { method: 'POST' })

    // GET config shows secret presence without exposing secret value
    const getRes = await app.request('/api/v1/services/gpu-a/config')
    expect(getRes.status).toBe(200)
    const getText = await getRes.text()
    expect(getText).not.toContain('super-secret-value')
    const getJson = JSON.parse(getText) as { config: { values: Record<string, unknown>; secretKeysPresent: Record<string, boolean> } }
    expect(getJson.config.values.MOCK_MODEL).toBe('model-v1')
    expect(getJson.config.secretKeysPresent.SECRET_TOKEN).toBe(true)

    // Rejects unknown key and secret key updates
    const badRes = await app.request('/api/v1/services/gpu-a/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ SECRET_TOKEN: 'hacked', unknownKey: 'x' }),
    })
    expect(badRes.status).toBe(400)

    // Valid update persists and sets restartRequired while running
    const putRes = await app.request('/api/v1/services/gpu-a/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ MOCK_MODEL: 'model-v2' }),
    })
    expect(putRes.status).toBe(200)
    const putJson = (await putRes.json()) as { config: { values: { MOCK_MODEL: string }; restartRequired: boolean } }
    expect(putJson.config.values.MOCK_MODEL).toBe('model-v2')
    expect(putJson.config.restartRequired).toBe(true)

    // Restart applies new env value and clears restartRequired
    const restartRes = await app.request('/api/v1/services/gpu-a/restart', { method: 'POST' })
    expect(restartRes.status).toBe(200)
    const restartJson = (await restartRes.json()) as { service: { restartRequired: boolean; health: { model: string } } }
    expect(restartJson.service.restartRequired).toBe(false)
    expect(restartJson.service.health.model).toBe('model-v2')
  })

  test('coordinates GPU group: stops idle sibling and queues/blocks when busy', async () => {
    const app = createApp(manager, { enableTelemetry: false })

    // 1. Start gpu-a (idle), then start gpu-b -> gpu-a is automatically stopped to free VRAM
    await app.request('/api/v1/services/gpu-a/start', { method: 'POST' })
    expect(manager.getService('gpu-a').status).toBe('running')

    const startBRes = await app.request('/api/v1/services/gpu-b/start', { method: 'POST' })
    expect(startBRes.status).toBe(200)
    expect(manager.getService('gpu-b').status).toBe('running')
    expect(manager.getService('gpu-a').status).toBe('stopped')

    // 2. Acquire active lease on gpu-b
    const leaseBRes = await app.request('/api/v1/services/gpu-b/lease', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'job-b', ttlMs: 30000 }),
    })
    expect(leaseBRes.status).toBe(200)
    const leaseB = (await leaseBRes.json()) as { lease: { leaseId: string } }

    // 3. Attempting to start gpu-a without waiting returns 409 Conflict
    const conflictRes = await app.request('/api/v1/services/gpu-a/start', { method: 'POST' })
    expect(conflictRes.status).toBe(409)
    const conflictJson = (await conflictRes.json()) as { busyBy: string; owner: string }
    expect(conflictJson.busyBy).toBe('gpu-b')
    expect(conflictJson.owner).toBe('job-b')

    // 4. Requesting a lease on gpu-a with wait=true queues until gpu-b releases its lease
    const queuedPromise = app.request('/api/v1/services/gpu-a/lease?wait=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'job-a', ttlMs: 30000, waitTimeoutMs: 5000 }),
    })

    await Bun.sleep(100)
    const releaseRes = await app.request(`/api/v1/services/gpu-b/lease/${leaseB.lease.leaseId}`, {
      method: 'DELETE',
    })
    expect(releaseRes.status).toBe(200)

    const queuedRes = await queuedPromise
    expect(queuedRes.status).toBe(200)
    const queuedJson = (await queuedRes.json()) as { lease: { leaseId: string }; service: { id: string; status: string } }
    expect(queuedJson.service.id).toBe('gpu-a')
    expect(queuedJson.service.status).toBe('running')
    expect(manager.getService('gpu-b').status).toBe('stopped')

    await app.request(`/api/v1/services/gpu-a/lease/${queuedJson.lease.leaseId}`, {
      method: 'DELETE',
    })
  })

  test('enforces Bearer token auth on /api/v1/* while leaving /health open', async () => {
    const app = createApp(manager, { authToken: 'my-secret-token', enableTelemetry: false })

    const healthRes = await app.request('/health')
    expect(healthRes.status).toBe(200)

    const unauthRes = await app.request('/api/v1/services')
    expect(unauthRes.status).toBe(401)

    const authRes = await app.request('/api/v1/services', {
      headers: { authorization: 'Bearer my-secret-token' },
    })
    expect(authRes.status).toBe(200)
  })
})
