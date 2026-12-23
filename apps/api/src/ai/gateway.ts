import Anthropic from '@anthropic-ai/sdk'
import { betaStandardSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/standard-schema'
import { config } from '../config.js'
import type { Db } from '../db/pool.js'
import { ApiError } from '../lib/errors.js'
import { publish } from '../lib/outbox.js'
import type { Task } from './prompts.js'

export type Block = { type: 'text'; text: string } | { type: 'image'; mime: 'image/png' | 'image/jpeg'; data: string } | { type: 'pdf'; data: string }

/** What a provider returns: the parsed output (or null), why it stopped, and the tokens used. */
export type ProviderResult = { output: unknown | null; stop: string; model: string; inputTokens: number; outputTokens: number }
export interface Provider {
  run(task: Task<unknown>, content: Block[]): Promise<ProviderResult>
}
export class InvalidOutput extends Error {}
export class Timeout extends Error {}

// US dollars per million tokens (input, output). Unknown models are priced as the dearest listed.
const PRICE: Record<string, [number, number]> = {
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-6': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-fable-5-2': [8, 40],
}
export const costPaise = (model: string, input: number, output: number) => {
  const [i, o] = model === 'demo' ? [0, 0] : (PRICE[model] ?? [8, 40])
  return ((input * i + output * o) / 1e6) * config.AI_INR_PER_USD * 100
}

/** Claude through the official SDK, with checked JSON output and server-side fallback on a refusal. */
export class ClaudeProvider implements Provider {
  private client: Anthropic
  constructor(apiKey: string) {
    // One retry for a network error (§13.3); timeouts per task below.
    this.client = new Anthropic({ apiKey, maxRetries: 1 })
  }
  async run(task: Task<unknown>, content: Block[]): Promise<ProviderResult> {
    const blocks = content.map((b) =>
      b.type === 'text'
        ? { type: 'text' as const, text: b.text }
        : b.type === 'image'
          ? { type: 'image' as const, source: { type: 'base64' as const, media_type: b.mime, data: b.data } }
          : { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: b.data } },
    )
    try {
      const r = await this.client.beta.messages.parse(
        {
          model: config.AI_MODEL,
          max_tokens: task.maxTokens,
          system: task.system,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { format: betaStandardSchemaOutputFormat(task.schema), effort: task.effort },
          messages: [{ role: 'user', content: blocks }],
        },
        { timeout: task.timeoutMs },
      )
      return {
        output: r.stop_reason === 'end_turn' ? (r.parsed_output ?? null) : null,
        stop: r.stop_reason ?? 'unknown',
        model: r.model,
        inputTokens: r.usage.input_tokens,
        outputTokens: r.usage.output_tokens,
      }
    } catch (e) {
      if (e instanceof Anthropic.APIConnectionTimeoutError) throw new Timeout('The model took too long')
      if (e instanceof Anthropic.APIError) throw e
      // parse() throws a plain error when the reply is not valid JSON for the schema.
      throw new InvalidOutput((e as Error).message)
    }
  }
}

/**
 * Fixed answers so the screens can be tried without a key. It reads nothing:
 * the name is a sample, so the name check shows its warning.
 */
class DemoProvider implements Provider {
  async run(task: Task<unknown>, content: Block[]): Promise<ProviderResult> {
    await new Promise((r) => setTimeout(r, 1400))
    const base = { stop: 'end_turn', model: 'demo', inputTokens: 0, outputTokens: 0 }
    if (task.name === 'read-marksheet')
      return {
        ...base,
        output: {
          readable: true,
          name_on_document: 'SAMPLE STUDENT',
          percent: 71.6,
          total_obtained: 358,
          total_maximum: 500,
          issued_on: '2026-05-18',
          board: 'Sample board (demo)',
          boxes: { name_on_document: { x: 0.12, y: 0.16, w: 0.5, h: 0.06 }, percent: { x: 0.6, y: 0.62, w: 0.22, h: 0.07 }, issued_on: { x: 0.12, y: 0.84, w: 0.3, h: 0.05 } },
          unsure: ['issued_on'],
        },
      }
    if (task.name === 'answer-policy') {
      // The demo quotes the first passage's opening sentence, with its source.
      const all = content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
      const m = all.match(/^\[1\] (.+?)\n([^\n]+)/m)
      if (!m) return { ...base, output: { found: false, sentences: [] } }
      const first = m[2].split(/(?<=\.)\s/)[0]
      return { ...base, output: { found: true, sentences: [{ text: `${m[1]} covers this (demo answer).`, sources: [1] }, { text: first, sources: [1] }] } }
    }
    const text = content.map((b) => (b.type === 'text' ? b.text : '')).join(' ').toLowerCase()
    const [office, reason] = /fee|pay|instal|receipt|refund|upi/.test(text)
      ? ['Accounts office', 'Asks about a fee or a payment (demo)']
      : /class|lab|timetable|room|period/.test(text)
        ? ['Timetable office', 'Asks about classes or the timetable (demo)']
        : /certificate|complain|rule/.test(text)
          ? ['Registrar office', 'Asks about a certificate or a rule (demo)']
          : ['Admissions office', 'A general question (demo)']
    return { ...base, output: { office, reason } }
  }
}

let override: Provider | null | undefined
/** Tests put a fake provider here; `null` turns the model off. */
export const setProvider = (p: Provider | null | undefined) => (override = p)
const provider = (): Provider | null => {
  if (override !== undefined) return override
  if (config.AI_PROVIDER === 'demo') return new DemoProvider()
  return config.AI_PROVIDER === 'claude' && config.ANTHROPIC_API_KEY ? new ClaudeProvider(config.ANTHROPIC_API_KEY) : null
}
export const aiEnabled = () => provider() !== null

export async function spentToday(db: Db) {
  return Number((await db.query(`SELECT coalesce(sum(cost_paise), 0) AS p FROM ai_call WHERE created_at >= (now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata'`)).rows[0].p)
}

export type Outcome<T> = { mode: 'ai'; call_id: string; output: T; problems: string[] } | { mode: 'manual'; call_id: string | null; reason: string }

/**
 * One model call with every control around it (PRD §13.3): the daily rupee
 * limit, a timeout, a schema check, one repair attempt for bad JSON, the
 * task's own business checks, and a row in ai_call. Anything short of a
 * checked result is handed back to a person ("manual"), never guessed.
 */
export async function runTask<T>(
  db: Db,
  task: Task<T>,
  content: Block[],
  opts: { object?: { type: string; id: string }; check?: (out: T) => string[] } = {},
): Promise<Outcome<T>> {
  const p = provider()
  const log = async (row: { status: string; model?: string; problems?: string[]; inputTokens?: number; outputTokens?: number; cost?: number; ms?: number; attempts?: number }) =>
    (
      await db.query(
        `INSERT INTO ai_call (task, prompt_version, model, object_type, object_id, status, problems, input_tokens, output_tokens, cost_paise, latency_ms, attempts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [task.name, task.version, row.model ?? null, opts.object?.type ?? null, opts.object?.id ?? null, row.status, row.problems ? JSON.stringify(row.problems) : null, row.inputTokens ?? 0, row.outputTokens ?? 0, row.cost ?? 0, row.ms ?? 0, row.attempts ?? 1],
      )
    ).rows[0].id as string
  if (!p) return { mode: 'manual', call_id: null, reason: 'Reading by AI is off here. Type the values from the document.' }

  const limit = config.AI_DAILY_LIMIT_PAISE
  const spent = await spentToday(db)
  if (spent >= limit) throw new ApiError(429, 'DAILY_AI_LIMIT', "Today's AI limit is used up. Type the values; AI returns tomorrow.", [], { spent_paise: Math.round(spent), limit_paise: limit })

  const started = Date.now()
  let attempts = 0
  let tokensIn = 0
  let tokensOut = 0
  let model = config.AI_MODEL
  let result: ProviderResult | null = null
  let status = 'ok'
  let problems: string[] = []
  // One repair attempt for output that does not parse.
  while (attempts < 2 && !result) {
    attempts++
    try {
      const r = await p.run(task as Task<unknown>, content)
      tokensIn += r.inputTokens
      tokensOut += r.outputTokens
      model = r.model
      if (r.stop === 'refusal') status = 'refused'
      else if (r.output === null) status = 'invalid'
      else status = 'ok'
      result = r
      if (status === 'invalid' && attempts < 2) result = null
    } catch (e) {
      if (e instanceof InvalidOutput) {
        status = 'invalid'
        problems = [e.message.slice(0, 200)]
        continue
      }
      status = e instanceof Timeout ? 'timeout' : 'error'
      problems = [(e as Error).message.slice(0, 200)]
      break
    }
  }
  let output: T | null = null
  if (result && status === 'ok') {
    const parsed = task.schema.safeParse(result.output)
    if (!parsed.success) {
      status = 'invalid'
      problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    } else {
      output = parsed.data
      problems = opts.check?.(output) ?? []
      if (problems.length) status = 'check_failed'
    }
  }
  const cost = costPaise(model, tokensIn, tokensOut)
  const id = await log({ status, model, problems, inputTokens: tokensIn, outputTokens: tokensOut, cost, ms: Date.now() - started, attempts })
  // At 80% an administrator is warned, once a day.
  if (spent < 0.8 * limit && spent + cost >= 0.8 * limit) await publish(db, 'ai_limit_warning', { type: 'ai_call', id }, { spent_paise: Math.round(spent + cost), limit_paise: limit })
  if (status === 'ok' && output) return { mode: 'ai', call_id: id, output, problems: [] }
  const why: Record<string, string> = {
    invalid: 'The reading could not be checked.',
    check_failed: `The reading did not pass the checks (${problems.join('; ')}).`,
    refused: 'The model declined this document.',
    timeout: 'The model took too long.',
    error: 'The model could not be reached.',
  }
  return { mode: 'manual', call_id: id, reason: `${why[status] ?? 'No reading.'} Type the values from the document.` }
}

/** Records what the person did with a suggestion: accepted as is, edited, or rejected. */
export async function review(db: Db, callId: string, decision: 'accepted' | 'edited' | 'rejected') {
  await db.query(`UPDATE ai_call SET review = $2, reviewed_by = current_actor(), reviewed_at = now(), version = version + 1 WHERE id = $1 AND review IS NULL`, [callId, decision])
}
