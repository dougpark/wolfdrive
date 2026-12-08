import type { MiddlewareHandler } from 'hono'

export function createBearerAuthMiddleware(token?: string): MiddlewareHandler {
  const expected = token?.trim() || ''

  return async (c, next) => {
    if (!expected) {
      await next()
      return
    }

    const authHeader = c.req.header('authorization') || ''
    const match = authHeader.match(/^Bearer\s+(.+)$/i)
    const provided = match?.[1]?.trim() || ''

    if (!provided || provided !== expected) {
      return c.json({ error: 'Unauthorized: valid Bearer token required' }, 401)
    }

    await next()
  }
}
