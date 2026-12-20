import type { FastifyInstance } from 'fastify'
import { userListRoutes } from './users.js'
import { inviteRoutes } from './invite.js'
import { updateUserRoutes } from './update.js'

export async function adminRoutes(app: FastifyInstance) {
  await app.register(userListRoutes)
  await app.register(inviteRoutes)
  await app.register(updateUserRoutes)
}
