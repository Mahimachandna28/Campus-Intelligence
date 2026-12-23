import { on } from '../../worker/registry.js'
import { sendInvitation } from './accept.js'

on('user_invited', async (db, e) => sendInvitation(db, e.aggregate_id as string))
