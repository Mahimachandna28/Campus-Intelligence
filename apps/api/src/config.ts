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
  // Requests a minute per person (PRD §15.1). Tests raise it to run many calls quickly.
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  // Uploaded documents. A folder in development; S3-compatible storage later.
  STORAGE_DIR: z.string().default('.storage'),
  // disk: files in STORAGE_DIR. db: files in PostgreSQL, for hosts without a lasting disk (Vercel).
  STORAGE_BACKEND: z.enum(['disk', 'db']).default('disk'),
  // A public demonstration with fictional data only: shows the mobile code on screen and allows the sample AI provider.
  DEMO_SITE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Hosted databases give one owner URL; the app role's URL is built from it with this password.
  APP_DB_PASSWORD: z.string().regex(/^[A-Za-z0-9]{24,}$/).optional(),
  // A direct (unpooled) owner connection for migrations, if the host gives one.
  DATABASE_URL_UNPOOLED: z.string().optional(),
  // Vercel Cron sends it as a bearer token.
  CRON_SECRET: z.string().min(16).optional(),
  // Signs short-lived file links. Must be set to a long random value in production.
  FILE_SIGNING_SECRET: z.string().min(16).default('dev-only-file-signing-secret'),
  // Email (PRD §6.3): smtp://host:port, e.g. Mailpit at smtp://localhost:1025. Unset: written to the log.
  MAIL_SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Malwa Institute <office@malwainstitute.example>'),
  // AI gateway (PRD §6.9 / Phase 9): unset means the gateway is off and people type the fields.
  ANTHROPIC_API_KEY: z.string().optional(),
  // claude: the model, when ANTHROPIC_API_KEY is set. demo: a fixed sample reading for trying the screens without a key (never in production). off: people type everything.
  AI_PROVIDER: z.enum(['claude', 'demo', 'off']).default('claude'),
  AI_MODEL: z.string().default('claude-opus-5-6'),
  // Rupees per US dollar, to keep the daily limit in rupees.
  AI_INR_PER_USD: z.coerce.number().positive().default(85),
  AI_DAILY_LIMIT_PAISE: z.coerce.number().int().min(0).default(20_000),
  // Payment gateway (P1). sandbox: a pretend checkout signs its own events with this secret. off: no online payment.
  GATEWAY_MODE: z.enum(['sandbox', 'off']).default('sandbox'),
  // Shared with the provider; signs every webhook (PRD §15.1). Must be set to a long random value in production.
  GATEWAY_WEBHOOK_SECRET: z.string().min(16).default('dev-only-gateway-secret-change-me'),
})

export const config = Env.parse(process.env)
if (config.APP_DB_PASSWORD && !process.env.APP_DATABASE_URL) {
  const u = new URL(config.DATABASE_URL)
  u.username = 'campus_app'
  u.password = config.APP_DB_PASSWORD
  config.APP_DATABASE_URL = u.toString()
}
if (config.NODE_ENV === 'production' && config.AI_PROVIDER === 'demo' && !config.DEMO_SITE) throw new Error('AI_PROVIDER=demo gives sample readings and is not allowed in production.')
if (config.NODE_ENV === 'production' && config.FILE_SIGNING_SECRET.startsWith('dev-only')) {
  throw new Error('Set FILE_SIGNING_SECRET in production.')
}
if (config.NODE_ENV === 'production' && config.GATEWAY_WEBHOOK_SECRET.startsWith('dev-only')) {
  throw new Error('Set GATEWAY_WEBHOOK_SECRET in production.')
}
export type Config = typeof config
