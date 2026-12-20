import type { z } from 'zod'
import type { Permission } from '../../auth/permissions.js'
import type { FieldProblem } from '../../lib/errors.js'

/** How a CSV column becomes a typed value. Text needs no entry. */
export type CsvType = 'int' | 'num' | 'bool' | 'list'

/**
 * One kind of master record (PRD §5.1). Every kind gets the same list, read,
 * create, change and CSV import endpoints, with the same checks, history and
 * events, so a new kind is a description, not new code.
 */
export type MasterSpec = {
  /** URL segment: /api/v1/masters/{path}. */
  path: string
  /** Table name; comes from code, never from a request. */
  table: string
  /** Name in history and events, e.g. "room". */
  object: string
  /** Shown in the Setup screen. */
  label: string
  /** Columns returned to the client. */
  columns: readonly string[]
  /** Body for create. A change accepts any subset, minus `fixed`. */
  create: z.ZodObject<z.ZodRawShape>
  /** Fields that cannot change once created (e.g. the programme of a course). */
  fixed?: readonly string[]
  /** Checks across fields, returned as field problems (zod refinements would block .partial()). */
  check?: (body: Record<string, unknown>) => FieldProblem[]
  /**
   * Fields that point to another record, with that record's table. Foreign
   * keys ignore row-level security, so each link is looked up as the
   * signed-in organization first: a link to another institution's record
   * is refused as if it did not exist.
   */
  refs?: Record<string, string>
  /** Values the server sets on create, as SQL (e.g. approved_by = current_actor()). */
  serverValues?: Record<string, string>
  /** Changes are allowed only while this SQL condition holds, e.g. status = 'draft'. */
  editableWhen?: { sql: string; message: string }
  /** Equality filters for the list. */
  filters?: z.ZodRawShape
  /** Columns searched by ?q=. */
  search?: readonly string[]
  /** SQL text expression to sort by; the cursor carries its value. */
  sort: string
  read: Permission
  manage: Permission
  csv?: {
    /** Columns a file may have, in the order of the template. */
    columns: readonly string[]
    types?: Record<string, CsvType>
    /** Turn readable columns into links, e.g. programme_code to programme_id. */
    lookups?: Record<string, { from: readonly string[]; sql: string; label: string }>
    /** An example row for the downloadable template. */
    example: Record<string, string>
  }
}
