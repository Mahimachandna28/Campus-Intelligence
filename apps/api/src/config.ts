import { z } from 'zod'

// All settings come from the environment, checked once at start-up.
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  // Owner connection: runs migrations and seed. Bypasses row-level security.
  DATABASE_URL: z.string().default('postgres://campus:campus@localhost:5432/campus'),
  // Application connection: limited role, row-level security always applies.
  APP_DATABASE_URL: z.string().default('postgres://campus_app:campus_app@localhost:5432/campus'),
  SESSION_HOURS: z.coerce.number().default(10),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
})

export const config = Env.parse(process.env)
export type Config = typeof config
