/**
 * The current time, in one place, so rules that depend on the clock (quiet
 * hours, the weekly limit, the 18th birthday) can be tested at any hour.
 */
let fixed: Date | null = null
export const now = () => (fixed ? new Date(fixed) : new Date())
/** Tests only. */
export function setNow(d: Date | null) {
  fixed = d
}

/** Hour and minute in India (UTC+5:30, no daylight saving). */
export function istParts(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60_000)
  return { hour: ist.getUTCHours(), minute: ist.getUTCMinutes(), date: ist.toISOString().slice(0, 10) }
}

/** Quiet hours are 20:00 to 08:00 (§6.3 G): the next moment a normal message may leave. */
export function afterQuietHours(d: Date): Date {
  const { hour } = istParts(d)
  if (hour >= 8 && hour < 20) return d
  const ist = new Date(d.getTime() + 330 * 60_000)
  if (hour >= 20) ist.setUTCDate(ist.getUTCDate() + 1)
  ist.setUTCHours(8, 0, 0, 0)
  return new Date(ist.getTime() - 330 * 60_000)
}
