import Fastify, { type FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { ZodError } from 'zod'
import { fromDbError } from './lib/db-errors.js'
import { ApiError } from './lib/errors.js'
import { authPlugin } from './auth/plugin.js'
import { authRoutes } from './auth/routes.js'
import { csrfPlugin } from './lib/csrf.js'
import { rateLimitPlugin } from './lib/rate-limit.js'
import { jobRoutes } from './lib/jobs.js'
import { fileRoutes } from './lib/files.js'
import multipart from '@fastify/multipart'
import { MAX_FILE_BYTES } from './lib/storage.js'
import { adminRoutes } from './modules/admin/index.js'
import { masterDataRoutes } from './modules/masters/index.js'
import { feeStructureRoutes } from './modules/fees/structures.js'
import { ruleRoutes } from './modules/rules/index.js'
import { admissionsRoutes } from './modules/admissions/index.js'
import { financeRoutes } from './modules/finance/index.js'
import { workloadRoutes } from './modules/workload/routes.js'
import { timetableRoutes } from './modules/timetable/routes.js'
import { parentRoutes } from './modules/parents/routes.js'
import { overviewRoutes } from './modules/overview/routes.js'
import { acceptRoutes } from './modules/admin/accept.js'
import { aiRoutes } from './modules/ai/routes.js'
import { campusRoutes } from './modules/campus/routes.js'
import { knowledgeRoutes } from './modules/knowledge/routes.js'
import { placementRoutes } from './modules/placement/routes.js'
import { gatewayRoutes } from './modules/gateway/routes.js'

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? true,
    // Links every log line and audit event to one request (PRD §11.1 request_id).
    genReqId: () => `req_${randomBytes(6).toString('hex')}`,
    requestIdHeader: false,
  })

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id)
  })

  app.setErrorHandler((caught, req, reply) => {
    const err = fromDbError(caught) ?? caught
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, fields: err.fields, request_id: req.id, ...err.extra } })
    }
    if (err instanceof ZodError) {
      const fields = err.issues.map((i) => ({ name: i.path.join('.') || '(body)', problem: i.message }))
      return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: 'The request could not be understood.', fields, request_id: req.id } })
    }
    const e = err as { statusCode?: number; message: string }
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: 'BAD_REQUEST', message: e.message, fields: [], request_id: req.id } })
    }
    req.log.error(err)
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.', fields: [], request_id: req.id } })
  })

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found.', fields: [], request_id: req.id } })
  })

  await app.register(csrfPlugin)
  await app.register(authPlugin)
  await app.register(rateLimitPlugin)
  await app.register(authRoutes)
  await app.register(jobRoutes)
  await app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 10 } })
  await app.register(fileRoutes)
  await app.register(adminRoutes)
  await app.register(masterDataRoutes)
  await app.register(feeStructureRoutes)
  await app.register(ruleRoutes)
  await app.register(admissionsRoutes)
  await app.register(financeRoutes)
  await app.register(workloadRoutes)
  await app.register(timetableRoutes)
  await app.register(parentRoutes)
  await app.register(overviewRoutes)
  await app.register(acceptRoutes)
  await app.register(aiRoutes)
  await app.register(campusRoutes)
  await app.register(knowledgeRoutes)
  await app.register(placementRoutes)
  await app.register(gatewayRoutes)

  app.get('/api/v1/health', { config: { access: 'public' } }, async () => ({ status: 'ok', time: new Date().toISOString() }))

  return app
}
