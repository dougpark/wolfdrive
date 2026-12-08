import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app'
import { ConfigStore } from './configStore'
import { ServiceManager } from './manager'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')

const host = process.env.WOLF_SERVICES_HOST || '0.0.0.0'
const port = Number.parseInt(process.env.WOLF_SERVICES_PORT || '4780', 10)
const authToken = process.env.WOLF_SERVICES_TOKEN || ''

const registryPath =
  process.env.WOLF_SERVICES_REGISTRY || resolve(rootDir, 'config/services.json')
const overridesPath =
  process.env.WOLF_SERVICES_OVERRIDES || resolve(rootDir, 'config/overrides.json')

const configStore = new ConfigStore({
  registryPath,
  overridesPath,
})
const manager = new ServiceManager(configStore)
const uiDistDir = resolve(rootDir, 'dist')
const app = createApp(manager, { authToken, uiDistDir })

const server = Bun.serve({
  hostname: host,
  port,
  fetch: app.fetch,
})

console.log(
  `[wolf-services] listening on http://${host}:${server.port} (${manager.listServices().length} services configured${authToken ? ', bearer auth enabled' : ', auth disabled'})`,
)

let shuttingDown = false
async function handleShutdown(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[wolf-services] received ${signal}, stopping managed services...`)
  server.stop()
  await manager.shutdownAll()
  console.log('[wolf-services] shutdown complete')
  process.exit(0)
}

process.on('SIGINT', () => {
  void handleShutdown('SIGINT')
})
process.on('SIGTERM', () => {
  void handleShutdown('SIGTERM')
})
