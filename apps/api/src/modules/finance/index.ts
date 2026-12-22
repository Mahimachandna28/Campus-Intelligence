import type { FastifyInstance } from 'fastify'
import { paymentRoutes } from './payments.js'
import { financeReportRoutes } from './reports.js'
import { financeRequestRoutes } from './requests.js'

/** Campus Finance, CI-M4 (PRD §6.4, §12.4). */
export async function financeRoutes(app: FastifyInstance) {
  await app.register(paymentRoutes)
  await app.register(financeRequestRoutes)
  await app.register(financeReportRoutes)
}
