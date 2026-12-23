import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ApiError } from './errors.js'
import { getFile, linkState } from './storage.js'

/** GET /api/v1/files/{key}: only with a valid, unexpired signature from signedUrl. */
export async function fileRoutes(app: FastifyInstance) {
  app.get('/api/v1/files/:a/:b', { config: { access: 'public' } }, async (req, reply) => {
    const { a, b } = z.object({ a: z.string().regex(/^[a-f0-9]{2}$/), b: z.string().regex(/^[a-f0-9]{40}$/) }).parse(req.params)
    const q = z.object({ m: z.enum(['application/pdf', 'image/jpeg', 'image/png']), exp: z.coerce.number().int(), sig: z.string().max(100) }).parse(req.query)
    const key = `${a}/${b}`
    // A changed link looks exactly like a missing file (T-12).
    const state = linkState(key, q.m, q.exp, q.sig)
    if (state === 'bad') throw new ApiError(404, 'NOT_FOUND', 'Not found.')
    if (state === 'expired') throw new ApiError(403, 'LINK_EXPIRED', 'This link has expired. Open the document again.')
    const buf = await getFile(key).catch(() => {
      throw new ApiError(404, 'NOT_FOUND', 'Not found.')
    })
    return reply
      .header('content-type', q.m)
      .header('content-disposition', 'inline')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=300')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .send(buf)
  })
}
