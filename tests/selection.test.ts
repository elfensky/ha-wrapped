import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import type { Item, Kind } from '../src/ha.ts'
import { restartedScopes, settle, type Confirmed } from '../src/selection.ts'

const device = (id: string, kind: Kind, role: string | null, more: Partial<Item> = {}): Item => ({
  id,
  registryId: `reg-${id}`,
  area: 'Office',
  label: `Label of ${id}`,
  kind,
  unit: null,
  role,
  selected: true,
  ...more,
})
const saved = (...items: Item[]) => items as Confirmed[]

const ppm = { unit: 'ppm' }
const air = device('sensor.air', 'co2', 'co2:Office', ppm)
const secondAir = device('sensor.b', 'co2', null, ppm)
const desk = device('binary_sensor.desk', 'presence', 'presence:Office#desk')
const door = device('binary_sensor.door', 'presence', 'presence:Office#door')
const meter = device('sensor.meter', 'energy', 'grid', { unit: 'kWh' })
const profile = { startWatts: 10, idleWatts: 5 }
const plug = device('sensor.plug', 'power', 'plug:washer', { unit: 'W', profile })
const cycle = device('sensor.cycle', 'cycle', 'cycle:washer')

const ids = (items: Item[]) => items.map((i) => i.id)

describe('settle', () => {
  it('keeps confirmed devices, and loses none that was not stored', () => {
    const open = device('sensor.solar', 'energy', null, { unit: 'kWh' })
    const { kept, lost, rivals } = settle([], [air, meter, open, { ...plug, selected: false }])
    expect(ids(kept)).toEqual([air.id, meter.id])
    expect(lost).toEqual([])
    expect(rivals).toEqual([])
  })

  it('keeps the stored device of two rivals, and neither of two new ones', () => {
    const after = settle(saved(air), [secondAir, air])
    expect(ids(after.kept)).toEqual([air.id])
    expect(after.rivals.map(ids)).toEqual([[secondAir.id, air.id]])
    expect(after.lost).toEqual([])
    expect(settle([], [secondAir, air]).kept).toEqual([])
  })

  it('names a stored device that takes the role of another, and one without a role', () => {
    const tumbler = { ...plug, id: 'sensor.t', registryId: 'reg-t', role: 'plug:tumbler' }
    const known = saved(plug, tumbler)
    expect(ids(settle(known, [plug, { ...tumbler, role: plug.role }]).lost)).toEqual([tumbler.id])
    expect(ids(settle(saved(meter), [{ ...meter, role: null }]).lost)).toEqual([meter.id])
  })

  it('never keeps two devices with one role, also when both look like the stored one', () => {
    const stranger = { ...air, registryId: null }
    const { kept, lost } = settle(saved(air), [stranger, air])
    expect(kept).toHaveLength(1)
    expect(lost).toHaveLength(1)
  })

  it('takes no two devices without a name for rivals', () => {
    const roomless = [air, secondAir].map((i) => ({ ...i, area: null, role: 'co2' }))
    expect(settle([], roomless).rivals).toEqual([])
  })

  it('drops a plug beside the cycle of the same appliance', () => {
    expect(ids(settle([], [plug, cycle]).kept)).toEqual([cycle.id])
  })
})

describe('restartedScopes', () => {
  it.each<[string, Item[], Item[], string[]]>([
    ['nothing changed', [air, desk], [desk, air], []],
    ['a label changed', [air], [{ ...air, label: 'New' }], []],
    ['a new room', [air], [air, { ...desk, role: 'presence:Hall#desk' }], []],
    ['a new kind joins the room', [air], [air, desk], []],
    ['a second presence device in the room', [desk], [desk, door], ['presence:Office']],
    ['a removed presence device', [air, desk], [air], ['presence:Office']],
    ['another source', [meter], [{ ...meter, id: 'x', registryId: 'x' }], ['grid']],
    [
      'another profile',
      [plug],
      [{ ...plug, profile: { ...profile, idleWatts: 4 } }],
      ['cycle:washer'],
    ],
  ])('after %s', (_name, before, after, scopes) => {
    expect([...restartedScopes(saved(...before), saved(...after))]).toEqual(scopes)
  })
})

it('runs in a browser', async () => {
  const { outputFiles } = await build({
    entryPoints: ['src/selection.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  expect(outputFiles[0]!.text).not.toMatch(/Temporal|node:/)
})
