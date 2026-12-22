export type Rate = {
  day: number
  night: number
  start: number
  end: number
  weekdaysOnly: boolean
  second?: { start: number; end: number }
}
export type Meter = { id: string; name: string; room: string }
export type EnergyConfig = {
  meters: Meter[]
  rate: Rate
  grid: string
  solar?: { profile: number[][]; source: string; link?: string; watts: number; exportRate: number }
}

/** One actual hour. Both sides of a clock change stay in order. */
export type Hour = {
  month: string
  date: string
  hour: number
  dayRate: boolean
  grid: number | null
  meters: (number | null)[]
}
export type Usage = {
  kwh: number | null
  cost: number | null
  hours: number
  expected: number
}
export type Series = {
  name: string
  room: string
  months: Usage[]
  total: Usage
  children?: Series[]
}
export type Costs = {
  months: string[]
  rate: Rate
  grid: Series
  rooms: Series[]
  from: string
  to: string
  zone: string
  demo: boolean
}
