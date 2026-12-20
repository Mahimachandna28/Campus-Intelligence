import { describe, expect, it } from 'vitest'
import { CsvError, parseCsv, toCsv } from '../src/lib/csv.js'

describe('CSV reader', () => {
  it('reads quotes, commas inside quotes, CRLF and an Excel BOM', () => {
    const { header, rows } = parseCsv('\uFEFFCode,Name\r\nLAB-1,"Lab 1, Main block"\r\nHALL,"The ""big"" hall"\r\n')
    expect(header).toEqual(['code', 'name'])
    expect(rows).toEqual([
      { line: 2, values: { code: 'LAB-1', name: 'Lab 1, Main block' } },
      { line: 3, values: { code: 'HALL', name: 'The "big" hall' } },
    ])
  })

  it('keeps spreadsheet line numbers across blank lines and multi-line values', () => {
    const { rows } = parseCsv('code,note\nA,"two\nlines"\n\nB,x\n')
    expect(rows.map((r) => r.line)).toEqual([2, 5])
  })

  it('says which line has the wrong number of values', () => {
    expect(() => parseCsv('a,b\n1,2\n3\n')).toThrow(new CsvError(3, 'Expected 2 values, found 1.'))
  })

  it('refuses an empty file, a repeated column and an open quote', () => {
    expect(() => parseCsv('\n\n')).toThrow('empty')
    expect(() => parseCsv('a,A\n1,2')).toThrow('appears twice')
    expect(() => parseCsv('a\n"open')).toThrow('not closed')
  })

  it('writes what it reads', () => {
    const text = toCsv(['code', 'name'], [{ code: 'X', name: 'a, "b"' }])
    expect(parseCsv(text).rows[0].values).toEqual({ code: 'X', name: 'a, "b"' })
  })
})
