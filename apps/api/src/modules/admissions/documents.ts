import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { review } from '../../ai/gateway.js'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { putFile } from '../../lib/storage.js'
import { ifMatch } from '../../lib/versioning.js'
import { applicationView } from './applications.js'
import { docLabel, docView, loadApp, requiredDocs, setStatus, type AppRow } from './common.js'

const UPLOAD_OPEN = ['draft', 'submitted', 'in_review'] as const

/** Reads one file and its kind from a multipart form. The kind field must come first. */
export async function readUpload(req: FastifyRequest) {
  if (!req.isMultipart()) throw badRequest('MULTIPART_REQUIRED', 'Send the file as multipart/form-data.')
  const part = await req.file()
  if (!part) throw badRequest('FILE_REQUIRED', 'Choose a file to upload.')
  const kindField = part.fields.kind as { value?: unknown } | undefined
  const kind = z.string().regex(/^[a-z0-9_]{2,40}$/).safeParse(kindField?.value)
  if (!kind.success) throw badRequest('BAD_REQUEST', 'Say which document this is.', [{ name: 'kind', problem: 'required before the file' }])
  let buf: Buffer
  try {
    buf = await part.toBuffer()
  } catch (e) {
    if ((e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw unprocessable('FILE_TOO_LARGE', 'Files can be at most 10 MB.')
    throw e
  }
  return { kind: kind.data, buf, filename: part.filename.slice(0, 200) }
}

/**
 * Stores a document for an application; an earlier file of the same kind is
 * kept as "replaced" for the history. A verified document cannot be replaced.
 */
export async function addDocument(db: Db, a: AppRow, kind: string, buf: Buffer, filename: string) {
  if (!(UPLOAD_OPEN as readonly string[]).includes(a.status)) throw conflict('WRONG_STATUS', `Documents cannot change once an application is ${a.status.replace('_', ' ')}.`)
  const required = await requiredDocs(db, a.programme_id)
  if (!required.includes(kind) && kind !== 'other') {
    throw unprocessable('INVALID', `This programme does not ask for "${kind}".`, [{ name: 'kind', problem: `one of ${[...required, 'other'].join(', ')}` }])
  }
  const prev = (await db.query(`SELECT id, status FROM application_document WHERE application_id = $1 AND kind = $2 AND status <> 'replaced' FOR UPDATE`, [a.id, kind])).rows[0]
  if (prev?.status === 'verified') throw conflict('ALREADY_VERIFIED', `The ${docLabel(kind).toLowerCase()} is already verified.`)
  const file = await putFile(buf)
  if (prev) await db.query(`UPDATE application_document SET status = 'replaced', version = version + 1 WHERE id = $1`, [prev.id])
  const { rows } = await db.query(
    `INSERT INTO application_document (application_id, kind, file_key, sha256, mime, size_bytes, original_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [a.id, kind, file.key, file.sha256, file.mime, file.size, filename || null],
  )
  await audit(db, prev ? 'document.replace' : 'document.upload', { type: 'application_document', id: rows[0].id }, { after: { application_no: a.application_no, kind, sha256: file.sha256, size_bytes: file.size } })
  await publish(db, 'document_uploaded', { type: 'application', id: a.id }, { kind })
  return rows[0]
}

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

async function loadDoc(db: Db, a: AppRow, id: string) {
  const d = (await db.query(`SELECT * FROM application_document WHERE id = $1 AND application_id = $2 FOR UPDATE`, [id, a.id])).rows[0]
  if (!d) throw notFound('No such document on this application.')
  if (d.status === 'replaced') throw conflict('WRONG_STATUS', 'A newer file replaced this document.')
  return d
}

/** The first decision on a document starts the review. */
async function startReview(db: Db, a: AppRow) {
  if (a.status === 'submitted') await setStatus(db, a, 'in_review', ['submitted'])
}

export async function documentRoutes(app: FastifyInstance) {
  app.post('/api/v1/applications/:no/documents', { config: { access: 'application.write' } }, async (req, reply) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const up = await readUpload(req)
    const doc = await withTx(req.ctx(), async (db) => addDocument(db, await loadApp(db, no, true), up.kind, up.buf, up.filename))
    return reply.status(201).send(docView(doc))
  })

  /**
   * Verify (PRD §6.1 F4–F5): the officer compares the image with the fields
   * (typed, or suggested by a model) and confirms them. A name that differs
   * from the application is flagged for a person, never a refusal.
   */
  app.post('/api/v1/applications/:no/documents/:id/verify', { config: { access: 'document.verify' } }, async (req) => {
    const { no, id } = z.object({ no: z.string().max(30), id: z.string().uuid() }).parse(req.params)
    const body = z
      .object({
        fields: z
          .object({
            name_on_document: z.string().trim().max(120).optional(),
            percent: z.number().min(0).max(100).multipleOf(0.01).optional(),
            issued_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          })
          .strict()
          .default({}),
      })
      .strict()
      .parse(req.body ?? {})
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      const d = await loadDoc(db, a, id)
      if (d.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this document. Reload it.', { current_version: d.version })
      if (d.status === 'verified') throw conflict('ALREADY_VERIFIED', 'This document is already verified.')
      // The Class 12 result counts only from a verified mark sheet.
      if (d.kind === 'class_12_marksheet' && body.fields.percent === undefined) {
        throw unprocessable('INVALID', 'Type the result shown on the mark sheet.', [{ name: 'fields.percent', problem: 'required for the mark sheet' }])
      }
      await db.query(
        `UPDATE application_document SET status = 'verified', fields = $2, verified_by = current_actor(), verified_at = now(), return_reason = NULL, version = version + 1 WHERE id = $1`,
        [id, JSON.stringify(body.fields)],
      )
      if (body.fields.percent !== undefined && d.kind === 'class_12_marksheet') {
        await db.query(`UPDATE application SET class_12_percent = $2, version = version + 1 WHERE id = $1`, [a.id, body.fields.percent])
      }
      // The officer's decision on a model's reading, kept with the call (§13.3).
      const ai = d.suggested?._ai as { call_id?: string } | undefined
      if (ai?.call_id) {
        const same = (['name_on_document', 'percent', 'issued_on'] as const).every((k) => (body.fields[k] ?? null) === (d.suggested[k] ?? null))
        await review(db, ai.call_id, same ? 'accepted' : 'edited')
      }
      await startReview(db, a)
      const nameDiffers = !!body.fields.name_on_document && normalise(body.fields.name_on_document) !== normalise(a.full_name)
      await audit(db, 'document.verify', { type: 'application_document', id }, { before: { status: d.status }, after: { status: 'verified', fields: body.fields, name_differs: nameDiffers } })
      return { ...(await applicationView(db, await loadApp(db, no))), name_differs: nameDiffers }
    })
  })

  /** Return with a reason in simple words (PRD §6.1 I). */
  app.post('/api/v1/applications/:no/documents/:id/return', { config: { access: 'document.verify' } }, async (req) => {
    const { no, id } = z.object({ no: z.string().max(30), id: z.string().uuid() }).parse(req.params)
    const body = z.object({ reason: z.string().trim().min(5, 'say what is wrong in a few words').max(300) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      const d = await loadDoc(db, a, id)
      if (d.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this document. Reload it.', { current_version: d.version })
      if (d.status === 'verified') throw new ApiError(409, 'ALREADY_VERIFIED', 'A verified document cannot be returned.')
      await db.query(`UPDATE application_document SET status = 'returned', return_reason = $2, version = version + 1 WHERE id = $1`, [id, body.reason])
      const ai = d.suggested?._ai as { call_id?: string } | undefined
      if (ai?.call_id) await review(db, ai.call_id, 'rejected')
      await startReview(db, a)
      await audit(db, 'document.return', { type: 'application_document', id }, { before: { status: d.status }, after: { status: 'returned', reason: body.reason } })
      // ParentConnect tells the applicant (Phase 7).
      await publish(db, 'document_returned', { type: 'application', id: a.id }, { application_no: a.application_no, kind: d.kind, reason: body.reason })
      return applicationView(db, await loadApp(db, no))
    })
  })
}
