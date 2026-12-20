/**
 * A small CSV reader (RFC 4180): commas, double-quoted fields, "" inside
 * quotes, CRLF or LF line ends, and a byte-order mark from Excel. Returns the
 * header and each row as a map, with the line number a person sees in their
 * spreadsheet, so an error can say "row 7".
 */
export type CsvRow = { line: number; values: Record<string, string> }

export class CsvError extends Error {
  constructor(public line: number, message: string) {
    super(message)
  }
}

export function parseCsv(text: string): { header: string[]; rows: CsvRow[] } {
  const records = splitRecords(text.replace(/^\uFEFF/, ''))
  const nonEmpty = records.filter((r) => !(r.cells.length === 1 && r.cells[0].trim() === ''))
  if (!nonEmpty.length) throw new CsvError(1, 'The file is empty.')
  const [head, ...body] = nonEmpty
  const header = head.cells.map((h) => h.trim().toLowerCase())
  const dup = header.find((h, i) => header.indexOf(h) !== i)
  if (dup) throw new CsvError(head.line, `The column "${dup}" appears twice.`)
  const rows = body.map((r) => {
    if (r.cells.length !== header.length) {
      throw new CsvError(r.line, `Expected ${header.length} values, found ${r.cells.length}.`)
    }
    return { line: r.line, values: Object.fromEntries(header.map((h, i) => [h, r.cells[i].trim()])) }
  })
  return { header, rows }
}

function splitRecords(text: string) {
  const out: { line: number; cells: string[] }[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let start = 1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else {
        if (ch === '\n') line++
        cell += ch
      }
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === ',') {
      cells.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      cells.push(cell)
      out.push({ line: start, cells })
      cells = []
      cell = ''
      line++
      start = line
    } else cell += ch
  }
  if (quoted) throw new CsvError(start, 'A quoted value is not closed.')
  if (cell !== '' || cells.length) {
    cells.push(cell)
    out.push({ line: start, cells })
  }
  return out
}

/** Writes rows as CSV, quoting only where needed. Used for templates. */
export function toCsv(header: readonly string[], rows: Record<string, string>[]) {
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return [header.join(','), ...rows.map((r) => header.map((h) => q(r[h] ?? '')).join(','))].join('\r\n') + '\r\n'
}
