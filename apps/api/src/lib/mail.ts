import { connect } from 'node:net'
import { config } from '../config.js'

export type Mail = { to: string; subject: string; text: string }

/** Sent mail in tests, and a switch to make the provider fail (§6.3 I: provider is down). */
export const testOutbox: Mail[] = []
export const testMail = { down: false }

/**
 * Email adapter (PRD §6.3). SMTP to MAIL_SMTP_URL, such as Mailpit in
 * development; in tests mail is kept in memory; with no URL it goes to the log.
 */
export async function sendMail(m: Mail): Promise<void> {
  if (config.NODE_ENV === 'test') {
    if (testMail.down) throw new Error('Mail provider unavailable')
    testOutbox.push(m)
    return
  }
  if (!config.MAIL_SMTP_URL) {
    console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}`)
    return
  }
  await smtp(new URL(config.MAIL_SMTP_URL), m)
}

/** A minimal SMTP conversation: enough for Mailpit and relays that need no login. */
function smtp(url: URL, m: Mail) {
  const from = config.MAIL_FROM.match(/<(.+)>/)?.[1] ?? config.MAIL_FROM
  const body = [
    `From: ${config.MAIL_FROM}`,
    `To: ${m.to}`,
    `Subject: =?UTF-8?B?${Buffer.from(m.subject).toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(m.text).toString('base64').replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n')
  const steps = [`EHLO campus-intelligence`, `MAIL FROM:<${from}>`, `RCPT TO:<${m.to}>`, 'DATA', `${body}\r\n.`, 'QUIT']
  return new Promise<void>((resolve, reject) => {
    const sock = connect(Number(url.port || 25), url.hostname)
    sock.setTimeout(10_000, () => sock.destroy(new Error('SMTP timeout')))
    let i = 0
    let buf = ''
    sock.on('data', (d) => {
      buf += d.toString()
      if (!/\r\n$/.test(buf) || /^\d{3}-/m.test(buf.split('\r\n').filter(Boolean).pop() ?? '')) return
      const code = Number(buf.slice(0, 3))
      buf = ''
      if (code >= 400) return sock.destroy(new Error(`SMTP ${code}`))
      if (i < steps.length) sock.write(`${steps[i++]}\r\n`)
      else sock.end()
    })
    sock.on('error', reject)
    sock.on('close', () => (i >= steps.length ? resolve() : reject(new Error('SMTP closed early'))))
  })
}

/** "s****@guardian.example": contacts in reports are masked (§6.3 H). */
export const mask = (email: string) => email.replace(/^(.)[^@]*/, (_, a) => `${a}****`)
