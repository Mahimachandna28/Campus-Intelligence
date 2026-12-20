import type { Db } from '../db/pool.js'

export type OutboxEvent = {
  id: number
  organization_id: string
  type: string
  aggregate_type: string
  aggregate_id: string | null
  payload: Record<string, unknown>
}

export type Job = { id: string; organization_id: string; kind: string; payload: Record<string, unknown>; attempts: number }

/** Runs inside a tenant transaction as the organization's system user. */
export type EventHandler = (db: Db, e: OutboxEvent) => Promise<void>
export type JobHandler = (db: Db, job: Job) => Promise<Record<string, unknown> | void>

const subscribers = new Map<string, EventHandler[]>()
const jobHandlers = new Map<string, JobHandler>()

/** A module reacts to another module's event, e.g. timetable on student_enrolled. */
export function on(type: string, handler: EventHandler) {
  subscribers.set(type, [...(subscribers.get(type) ?? []), handler])
}

export function handleJob(kind: string, handler: JobHandler) {
  if (jobHandlers.has(kind)) throw new Error(`Job kind ${kind} already has a handler`)
  jobHandlers.set(kind, handler)
}

export const handlersFor = (type: string) => subscribers.get(type) ?? []
export const jobHandler = (kind: string) => jobHandlers.get(kind)

// Built in: lets tests and operators check that the worker is alive.
handleJob('system.echo', async (_db, job) => ({ echo: job.payload }))
