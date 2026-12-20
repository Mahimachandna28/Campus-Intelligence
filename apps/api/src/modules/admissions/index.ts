import type { FastifyInstance } from 'fastify'
import { applicationRoutes } from './applications.js'
import { documentRoutes } from './documents.js'
import { enquiryRoutes } from './enquiries.js'
import { offerRoutes } from './offers.js'
import { reviewRoutes } from './review.js'
import { publicRoutes } from './public.js'

/** Admissions Desk, CI-M1 (PRD §6.1, §12.3). */
export async function admissionsRoutes(app: FastifyInstance) {
  await app.register(enquiryRoutes)
  await app.register(applicationRoutes)
  await app.register(documentRoutes)
  await app.register(reviewRoutes)
  await app.register(offerRoutes)
  await app.register(publicRoutes)
}
