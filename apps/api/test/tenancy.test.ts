import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMIN, OTHER_ORG_REGISTRAR, signIn, testApp } from './helpers.js'
import { appPool, ownerPool } from '../src/db/pool.js'
import { withTx } from '../src/db/tx.js'

let app: FastifyInstance
let malwa: string
let narmada: string
let narmadaUser: string
beforeAll(async () => {
  app = await testApp()
  const orgs = (await ownerPool.query('SELECT id, slug FROM organization')).rows
  malwa = orgs.find((o) => o.slug === 'malwa')!.id
  narmada = orgs.find((o) => o.slug === 'narmada')!.id
  narmadaUser = (await ownerPool.query('SELECT id FROM app_user WHERE email = $1', [OTHER_ORG_REGISTRAR])).rows[0].id
})
afterAll(() => app.close())

const ctx = (organizationId: string) => ({ organizationId, actorId: '00000000-0000-0000-0000-000000000000', requestId: 'req_test' })

describe('tenant isolation (PRD §11.2, §15.1)', () => {
  it('a query without a WHERE clause still sees only its own organization', async () => {
    const rows = await withTx(ctx(malwa), async (db) => (await db.query('SELECT DISTINCT organization_id FROM app_user')).rows)
    expect(rows).toEqual([{ organization_id: malwa }])
  })

  it('with no tenant set, the application role sees nothing at all', async () => {
    const { rows } = await appPool.query('SELECT count(*)::int AS n FROM app_user')
    expect(rows[0].n).toBe(0)
  })

  it('cannot write a row into another organization', async () => {
    await expect(
      withTx(ctx(malwa), (db) =>
        db.query(`INSERT INTO app_user (organization_id, email, full_name, roles) VALUES ($1, 'x@y.example', 'Intruder', '{teacher}')`, [narmada]),
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('another organization’s user looks exactly like a missing one (404)', async () => {
    const { cookie } = await signIn(app, ADMIN)
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${narmadaUser}`,
      headers: { cookie, 'if-match': '1' },
      payload: { status: 'disabled' },
    })
    expect(res.statusCode).toBe(404)
    const missing = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${crypto.randomUUID()}`,
      headers: { cookie, 'if-match': '1' },
      payload: { status: 'disabled' },
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error.message).toBe(res.json().error.message)
  })

  it('the user list of one institution never contains the other', async () => {
    const { cookie } = await signIn(app, ADMIN)
    const res = await app.inject({ url: '/api/v1/admin/users?page_size=100', headers: { cookie } })
    const emails = res.json().items.map((u: { email: string }) => u.email)
    expect(emails).not.toContain(OTHER_ORG_REGISTRAR)
    expect(emails.every((e: string) => e.endsWith('.example'))).toBe(true)
  })
})

describe('audit history cannot be altered quietly (PRD §11.1)', () => {
  it('the application role may insert and read but not update or delete', async () => {
    await expect(withTx(ctx(malwa), (db) => db.query(`UPDATE audit_event SET action = 'x.y'`))).rejects.toThrow(/permission denied/)
    await expect(withTx(ctx(malwa), (db) => db.query('DELETE FROM audit_event'))).rejects.toThrow(/permission denied/)
  })
})
