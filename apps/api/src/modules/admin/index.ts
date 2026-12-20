import type { FastifyInstance } from 'fastify'
import { userListRoutes } from './users.js'

export async function adminRoutes(app: FastifyInstance) {
  await app.register(userListRoutes)
}
