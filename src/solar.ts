import type { EnergyConfig, Hour } from './energy-types.ts'

export type SolarOptions = { panels?: number; watts?: number; battery?: number }

type Sample = { load: number; rate: number; output: number; cheap: boolean } | null

const efficiency = 0.9
const powerLimit = (capacity: number) => Math.min(5, capacity / 2)

function simulate(
  samples: Sample[],
  panels: number,
  exportRate: number,
  baseline: number,
  battery = 0,
) {
  let generated = 0,
    direct = 0,
    imported = 0,
    exported = 0,
    cost = 0
  let charged = 0,
    discharged = 0,
    stored = 0
  const limit = powerLimit(battery)
  for (const sample of samples) {
    if (!sample) {
      stored = 0
      continue
    }
    const { load, rate, output, cheap } = sample
    const production = output * panels
    const used = Math.min(production, load)
    const gridCharge = panels === 0 && cheap
    const surplus = production - used
    const demand = load - used
    // State is usable output. Account for the full round-trip loss on the way in.
    const charge = Math.min(limit, gridCharge ? limit : surplus, (battery - stored) / efficiency)
    const discharge = gridCharge ? 0 : Math.min(limit, stored, demand)
    stored = Math.min(battery, stored + charge * efficiency - discharge)
    charged += charge
    discharged += discharge
    generated += production
    direct += used
    const bought = demand - discharge + (gridCharge ? charge : 0)
    const sold = gridCharge ? 0 : surplus - charge
    imported += bought
    exported += sold
    cost += bought * rate - sold * exportRate
  }
  return {
    panels,
    generated,
    direct,
    charged,
    discharged,
    imported,
    exported,
    cost,
    saving: baseline - cost,
  }
}

export function solarReport(hours: Hour[], config: EnergyConfig, options: SolarOptions) {
  const { profile, source, link, exportRate } = config.solar!
  const { panels = 5, watts = config.solar!.watts, battery = 5 } = options
  const samples: Sample[] = []
  const low = Math.min(config.rate.day, config.rate.night)
  const high = Math.max(config.rate.day, config.rate.night)
  const shift = high * efficiency - low > Number.EPSILON
  let cost = 0,
    load = 0,
    measured = 0
  for (const { date, hour, dayRate, grid } of hours) {
    if (grid === null) {
      samples.push(null)
      continue
    }
    measured++
    const rate = dayRate ? config.rate.day : config.rate.night
    const output = (profile[Number(date.slice(5, 7)) - 1]![hour]! * watts) / 1000
    samples.push({ load: grid, rate, output, cheap: rate === low })
    load += grid
    cost += grid * rate
  }
  const sizes = [...new Set([1, 2, 5, 10, panels])].sort((a, b) => a - b)
  const panelsOnly = sizes.map((count) => simulate(samples, count, exportRate, cost))
  const batteryOnly = simulate(samples, 0, exportRate, cost, shift ? battery : 0)
  const both = simulate(samples, panels, exportRate, cost, battery)
  const batterySaving = panelsOnly.find((row) => row.panels === panels)!.cost - both.cost
  return {
    from: hours[0]?.date ?? null,
    to: hours.at(-1)?.date ?? null,
    source,
    link,
    measured,
    expected: hours.length,
    panels,
    watts,
    battery,
    assumptions: { efficiency, power: powerLimit(battery), shift, exportRate, rate: config.rate },
    results: measured ? { cost, load, panelsOnly, batteryOnly, both, batterySaving } : null,
  }
}

export type SolarReport = ReturnType<typeof solarReport>
