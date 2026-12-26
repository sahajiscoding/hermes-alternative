/**
 * Five-field cron expressions ("0 9 * * 1-5"): minute hour day-of-month
 * month day-of-week. Pure and shared so Settings can validate an
 * expression and book a task's first run with the same rules the
 * scheduler uses. Day-of-week 0 and 7 are both Sunday; when both day
 * fields are restricted either may match, as in classic cron.
 */
/** Parses one cron field (a star, a step like /15, a range, or a list) into the values it allows. */
export function cronField(field: string, min: number, max: number, label: string): Set<number> {
  const allowed = new Set<number>()
  for (const part of field.split(',')) {
    const [range, stepText] = part.split('/')
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step in the ${label} field: “${field}”`)
    let lo = min
    let hi = max
    if (range !== '*') {
      const bounds = range.split('-')
      lo = Number(bounds[0])
      hi = bounds.length > 1 ? Number(bounds[1]) : lo
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
        throw new Error(`The ${label} field is out of range: “${field}” (allowed ${min}–${max})`)
      }
    }
    for (let value = lo; value <= hi; value += step) allowed.add(value)
  }
  if (!allowed.size) throw new Error(`The ${label} field allows nothing: “${field}”`)
  return allowed
}

export interface CronExpression {
  minute: Set<number>
  hour: Set<number>
  dayOfMonth: Set<number>
  month: Set<number>
  dayOfWeek: Set<number>
  domRestricted: boolean
  dowRestricted: boolean
}

export function parseCron(expression: string): CronExpression {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new Error('A cron schedule has five fields: minute hour day-of-month month day-of-week — e.g. “0 9 * * 1-5”.')
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields
  // Day-of-week 0 and 7 are both Sunday.
  const dow = cronField(dayOfWeek, 0, 7, 'day-of-week')
  if (dow.has(7)) {
    dow.delete(7)
    dow.add(0)
  }
  return {
    minute: cronField(minute, 0, 59, 'minute'),
    hour: cronField(hour, 0, 23, 'hour'),
    dayOfMonth: cronField(dayOfMonth, 1, 31, 'day-of-month'),
    month: cronField(month, 1, 12, 'month'),
    dayOfWeek: dow,
    domRestricted: fields[2] !== '*',
    dowRestricted: fields[4] !== '*',
  }
}

/** The next minute a cron expression fires after `from` (searches up to about a year ahead). */
export function nextCronAfter(expression: string, from: number): number {
  const cron = parseCron(expression)
  const next = new Date(from)
  next.setSeconds(0, 0)
  next.setMinutes(next.getMinutes() + 1)
  const deadline = from + 366 * 24 * 60 * 60_000
  while (next.getTime() <= deadline) {
    const domOk = cron.dayOfMonth.has(next.getDate())
    const dowOk = cron.dayOfWeek.has(next.getDay())
    // Standard cron: when both day fields are restricted, either may match.
    const dayOk =
      cron.domRestricted && cron.dowRestricted
        ? domOk || dowOk
        : (!cron.domRestricted || domOk) && (!cron.dowRestricted || dowOk)
    if (
      dayOk &&
      cron.month.has(next.getMonth() + 1) &&
      cron.hour.has(next.getHours()) &&
      cron.minute.has(next.getMinutes())
    ) {
      return next.getTime()
    }
    next.setMinutes(next.getMinutes() + 1)
  }
  throw new Error(`“${expression}” doesn’t fire in the next year — check the day fields.`)
}


