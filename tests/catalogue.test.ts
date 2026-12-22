import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { aliasesOf, assignRoles, fittingKinds, match } from '../src/catalogue.ts'
import type { Inventory, Item, Kind } from '../src/ha.ts'
import { prepare, saveSelection } from '../src/setup.ts'
import { openStore, type Store } from '../src/store.ts'
import { factsOn, FakeClock, zone } from './fake-source.ts'

const device = (id: string, kind: Kind, more: Partial<Item> = {}): Item => ({
  id,
  registryId: `reg-${id}`,
  area: null,
  label: `Label of ${id}`,
  kind,
  unit: null,
  role: null,
  selected: true,
  ...more,
})

const plug = device('sensor.plug', 'power', { unit: 'W', area: 'Cellar' })
const profile = { startWatts: 10, idleWatts: 5 }
const washer = { ...plug, role: 'plug:washer', profile }
const officeAir = device('sensor.office_air', 'co2', { unit: 'ppm', area: 'Office' })
const officePresence = device('binary_sensor.office', 'presence', { area: 'Office' })
const hallPresence = device('binary_sensor.hall', 'presence', { area: 'Hall' })
const hallMotion = device('binary_sensor.hall_motion', 'motion', { area: 'Hall' })
const meter = device('sensor.meter', 'energy', { unit: 'kWh' })
const importMeter = { ...meter, role: 'grid' }
const bell = device('event.bell', 'doorbell', { label: 'Front door' })
const dryer = device('sensor.dryer', 'cycle', { label: 'Dryer' })
const contact = device('binary_sensor.flap', 'contact')
const flap = { ...contact, role: 'flap' }

const status = (id: string, items: Item[]) => match(items).find((m) => m.id === id)?.status
/** Every match that is not 'missing', by id. */
const found = (...items: Item[]) =>
  Object.fromEntries(
    match(items).flatMap((m) => (m.status === 'missing' ? [] : [[m.id, m.status]])),
  )
const roles = (...items: Item[]) => assignRoles(items).map((i) => i.role)

const STORIES = [
  'presence',
  'motionNights',
  'grid',
  'gridNight',
  'air',
  'airGap',
  'cycles',
  'doorbell',
  'quiet',
  'flap',
  'flapNight',
]

describe('match', () => {
  it('Unknown plugs need confirmation', () => {
    expect(status('cycles', [plug])).toBe('confirm')
  })
  it('Different rooms cannot support air comparisons', () => {
    expect(status('airGap', [officeAir, hallPresence])).toBe('missing')
  })
  it('A meter alone can tell a story', () => {
    expect(status('grid', [importMeter])).toBe('ready')
  })

  it('names what is missing for each story of a home without devices', () => {
    const matches = match([])
    expect(matches.map((m) => m.id)).toEqual(STORIES)
    for (const m of matches) {
      expect(m).toMatchObject({ status: 'missing', aliases: [] })
      expect(m.reason).toMatch(/^Needs .+\.$/)
    }
  })

  it('says that the grid stories need long-term statistics', () => {
    const reasons = match([]).flatMap((m) => (m.id.startsWith('grid') ? [m.reason] : []))
    expect(reasons).toEqual(Array(2).fill(expect.stringContaining('long-term statistics')))
  })

  it.each([false, undefined])('treats a device with selected %s as absent', (selected) => {
    const all = [officeAir, officePresence, importMeter, washer, bell, dryer, flap, meter]
    expect(match(all.map((i) => ({ ...i, selected })))).toEqual(match([]))
  })

  it.each<[string, Item[], Record<string, string>]>([
    ['presence', [officePresence], { 'presence:Office': 'ready' }],
    ['motion', [hallMotion], { 'motionNights:Hall': 'ready' }],
    ['a grid meter', [importMeter], { grid: 'ready', gridNight: 'ready' }],
    ['CO2', [officeAir], { 'air:Office': 'ready' }],
    [
      'CO2 and presence of one room',
      [officeAir, officePresence, hallPresence],
      {
        'presence:Office': 'ready',
        'presence:Hall': 'ready',
        'air:Office': 'ready',
        'airGap:Office': 'ready',
      },
    ],
    ['a cycle sensor', [dryer], { 'cycles:Dryer': 'ready' }],
    ['a profiled plug', [washer], { 'cycles:washer': 'ready' }],
    ['a doorbell', [bell], { 'doorbell:Front door': 'ready', 'quiet:Front door': 'ready' }],
    ['a pet flap', [flap], { flap: 'ready', flapNight: 'ready' }],
  ])('offers the stories of %s', (_name, items, expected) => {
    expect(found(...items)).toEqual(expected)
  })

  it.each<[string, Item, Record<string, string>]>([
    ['an energy meter', meter, { grid: 'confirm', gridNight: 'confirm' }],
    ['a contact', contact, { flap: 'confirm', flapNight: 'confirm' }],
    ['a plug without a name', { ...washer, role: 'plug' }, { cycles: 'confirm' }],
    ['a plug without a profile', { ...plug, role: 'plug:washer' }, { 'cycles:washer': 'confirm' }],
    ['presence without a room', { ...officePresence, area: null }, { presence: 'confirm' }],
    ['motion without a room', { ...hallMotion, area: ' ' }, { motionNights: 'confirm' }],
    ['CO2 without a room', { ...officeAir, area: null }, { air: 'confirm' }],
    ['CO2 with a role without a room', { ...officeAir, role: 'co2' }, { air: 'confirm' }],
    ['an unknown entity', device('sensor.odd', 'other'), {}],
  ])('asks about %s', (_name, item, expected) => {
    expect(found(item)).toEqual(expected)
  })

  it.each([
    { startWatts: 5, idleWatts: 10 },
    { startWatts: 5, idleWatts: 0 },
    { startWatts: NaN, idleWatts: 5 },
    { startWatts: Infinity, idleWatts: 5 },
    { startWatts: '10', idleWatts: '5' } as unknown as typeof profile,
    null as unknown as typeof profile,
  ])('does not accept the profile %j', (bad) => {
    expect(status('cycles:washer', [{ ...washer, profile: bad }])).toBe('confirm')
  })

  it('never takes two unknown rooms for the same room', () => {
    const [air, presence] = [officeAir, officePresence].map((i) => ({ ...i, area: null }))
    expect(status('airGap', [air!, presence!])).toBe('confirm')
    expect(status('airGap', [air!, officePresence])).toBe('confirm')
    expect(status('airGap', [officeAir, presence!])).toBe('confirm')
    expect(status('airGap', [air!])).toBe('missing')
    const named = [
      { ...air!, role: 'co2' },
      { ...presence!, role: 'presence' },
    ]
    expect(status('airGap', named)).toBe('confirm')
  })

  it('keeps a confirmed meter ready beside a meter without a role', () => {
    const solar = { ...meter, id: 'sensor.solar' }
    for (const items of [
      [importMeter, solar],
      [solar, importMeter],
    ])
      expect(match(items).filter((m) => m.id === 'grid')).toMatchObject([{ status: 'ready' }])
  })

  it('asks about a new plug beside a confirmed one', () => {
    expect(found(washer, { ...plug, id: 'sensor.other_plug' })).toEqual({
      'cycles:washer': 'ready',
      cycles: 'confirm',
    })
  })

  it('needs a choice between two devices with one role', () => {
    const second = { ...officeAir, id: 'sensor.second_air' }
    expect(found(officeAir, second, officePresence)).toEqual({
      'presence:Office': 'ready',
      'air:Office': 'confirm',
      'airGap:Office': 'confirm',
    })
    expect(status('grid', [importMeter, { ...importMeter, id: 'sensor.b' }])).toBe('confirm')
    const unprofiled = { ...washer, id: 'sensor.b', profile: undefined }
    expect(status('cycles:washer', [washer, unprofiled])).toBe('confirm')
  })

  it('counts an appliance by its cycle state when a plug has the same name', () => {
    const state = { ...dryer, role: 'cycle:washer' }
    const matches = match([washer, state]).filter((m) => m.id.startsWith('cycles'))
    expect(matches).toMatchObject([{ id: 'cycles:washer', status: 'ready', aliases: ['cycle-1'] }])
  })

  it.each<[string, Item]>([
    ['an energy meter without a unit', { ...meter, unit: null }],
    ['CO2 in percent', { ...officeAir, unit: '%' }],
    ['an unknown role', { ...meter, role: 'solar' }],
    ['a role outside the grammar', { ...meter, role: 'grid#b' }],
    ['a role with a version', { ...meter, role: 'grid:a@2' }],
  ])('has no story for %s', (_name, item) => {
    expect(found(item)).toEqual({})
  })

  it.each<[string, Item, string[]]>([
    ['grid in W', { ...plug, role: 'grid' }, ['grid', 'gridNight']],
    ['grid without a unit', { ...importMeter, unit: null }, ['grid', 'gridNight']],
    ['a plug in kWh', { ...meter, role: 'plug:washer', profile }, ['cycles:washer']],
    ['CO2 in percent', { ...officeAir, role: 'co2:Office', unit: '%' }, ['air:Office']],
    ['CO2 on presence', { ...officePresence, role: 'co2:Office' }, ['air:Office']],
    ['presence on motion', { ...hallMotion, role: 'presence:Hall' }, ['presence:Hall']],
    ['a flap on a doorbell', { ...bell, role: 'flap' }, ['flap', 'flapNight']],
  ])('asks for a new choice for %s', (_name, item, ids) => {
    const matches = match([item]).filter((m) => m.status !== 'missing')
    expect(matches.map((m) => m.id)).toEqual(ids)
    for (const m of matches) {
      expect(m).toMatchObject({ status: 'confirm', aliases: [`${item.kind}-1`] })
      expect(m.reason).toMatch(/no longer fits its role.+choose again or deselect it/)
    }
  })

  it('asks about a device that no longer fits, beside others that do', () => {
    const moved = { ...hallMotion, role: 'presence:Office#b' }
    const items = [officePresence, moved, officeAir]
    expect(found(...items)).toEqual({
      'presence:Office': 'confirm',
      'air:Office': 'ready',
      'airGap:Office': 'confirm',
    })
    const both = match([importMeter, { ...plug, role: 'grid' }]).find((m) => m.id === 'grid')
    expect(both?.reason).toMatch(/no longer fits/)
  })

  const other = (id: string, role: string, more: Partial<Item> = {}) =>
    device(id, 'other', { role, ...more })
  it.each<[Item, boolean]>([
    [other('binary_sensor.x', 'presence:x'), true],
    [other('light.x', 'presence:x'), false],
    [other('binary_sensor.x', 'motion:x'), true],
    [other('sensor.x', 'motion:x'), false],
    [other('binary_sensor.x', 'flap'), true],
    [other('switch.x', 'flap'), false],
    [other('sensor.x', 'co2:x', { unit: 'ppm' }), true],
    [other('number.x', 'co2:x', { unit: 'ppm' }), false],
    [other('sensor.x', 'co2:x'), false],
    [other('sensor.x', 'grid', { unit: 'MWh' }), true],
    [other('sensor.x', 'grid', { unit: 'm³' }), false],
    [other('sensor.x', 'plug:x', { unit: 'kW', profile }), true],
    [other('sensor.x', 'plug:x', { unit: 'A', profile }), false],
    [other('sensor.x', 'cycle:x'), true],
    [other('binary_sensor.x', 'cycle:x'), true],
    [other('sensor.x', 'cycle:x', { unit: '°C' }), false],
    [other('event.x', 'doorbell'), true],
    [other('binary_sensor.x', 'doorbell'), true],
    [other('camera.x', 'doorbell'), false],
  ])('checks a manual role: %j', (item, ready) => {
    expect(new Set(Object.values(found(item)))).toEqual(new Set([ready ? 'ready' : 'confirm']))
  })

  it('names devices by kind and number, in the given order', () => {
    const items = [{ ...officeAir, id: 'sensor.off', selected: false }, officePresence, officeAir]
    const twin = { ...officePresence, id: 'binary_sensor.office_b' }
    const aliases = aliasesOf([...items, twin, meter])
    expect([...aliases].map(([alias, item]) => [alias, item.id])).toEqual([
      ['presence-1', officePresence.id],
      ['co2-1', officeAir.id],
      ['presence-2', twin.id],
      ['energy-1', meter.id],
    ])
    const matches = match([...items, twin, meter])
    const of = (id: string) => matches.find((m) => m.id === id)?.aliases
    expect(of('airGap:Office')).toEqual(['presence-1', 'co2-1', 'presence-2'])
    expect(of('air:Office')).toEqual(['co2-1'])
    expect(of('grid')).toEqual(['energy-1'])
  })

  it('keeps ids, rooms and labels out of the reasons and aliases', () => {
    const secret = (id: string, kind: Kind, more: Partial<Item> = {}) =>
      device(`sensor.zebra_${id}`, kind, { area: 'Zebra room', label: 'Zebra label', ...more })
    const matches = match([
      secret('a', 'co2', { unit: 'ppm' }),
      secret('b', 'co2', { unit: 'ppm' }),
      secret('c', 'presence'),
      secret('d', 'motion', { area: null }),
      secret('e', 'power', { unit: 'W', role: 'plug:zebra' }),
      secret('f', 'energy', { unit: 'kWh' }),
      secret('g', 'contact'),
      secret('h', 'doorbell'),
    ])
    for (const { aliases, reason } of matches) {
      expect(JSON.stringify([aliases, reason])).not.toMatch(/zebra/i)
      expect(reason).toMatch(/^[A-Z][^.]+\.$/)
    }
  })
})

describe('fittingKinds', () => {
  it.each<[string, Item, string[]]>([
    ['a known kind', officePresence, ['presence']],
    ['a known kind with another unit', { ...officeAir, unit: '%' }, []],
    ['another sensor in ppm', device('sensor.x', 'other', { unit: 'ppm' }), ['co2']],
    ['another sensor without a unit', device('sensor.x', 'other'), ['cycle']],
    [
      'another binary sensor',
      device('binary_sensor.x', 'other'),
      ['presence', 'motion', 'cycle', 'doorbell', 'flap'],
    ],
    ['another domain', device('light.x', 'other'), []],
  ])('offers %s only the roles that it can have', (_name, item, kinds) => {
    expect(fittingKinds(item)).toEqual(kinds)
  })
})

describe('assignRoles', () => {
  it('gives each clear kind a role, and guesses no other', () => {
    expect(roles(officePresence, hallMotion, officeAir, bell, dryer)).toEqual([
      'presence:Office#binary_sensor.office',
      'motion:Hall#binary_sensor.hall_motion',
      'co2:Office',
      'doorbell:Front door',
      'cycle:Dryer',
    ])
    expect(roles(meter, plug, contact, device('sensor.odd', 'other'))).toEqual(Array(4).fill(null))
  })

  it('leaves its input, given roles and unselected devices alone', () => {
    const items = [{ ...bell, role: 'doorbell' }, { ...dryer, selected: false }, officeAir]
    const before = structuredClone(items)
    expect(roles(...items)).toEqual(['doorbell', null, 'co2:Office'])
    expect(items).toEqual(before)
  })

  it('changes nothing when it runs again', () => {
    const once = assignRoles([bell, { ...bell, id: 'event.b' }, officePresence, meter, officeAir])
    expect(assignRoles(once)).toEqual(once)
  })

  it('gives devices with one label different scopes', () => {
    const [b, c] = [
      { ...bell, id: 'event.b' },
      { ...bell, id: 'event.c' },
    ]
    expect(roles(bell, b, { ...c, role: 'doorbell:Front door' })).toEqual([
      'doorbell:Front door 2',
      'doorbell:Front door 3',
      'doorbell:Front door',
    ])
  })

  it('never shares the name of an appliance by accident', () => {
    const washing = { ...dryer, label: 'washer' }
    const twin = { ...washing, id: 'sensor.twin' }
    const named = { ...bell, label: 'washer' }
    expect(roles(washing, twin, washer, named)).toEqual([
      'cycle:washer 2',
      'cycle:washer 3',
      'plug:washer',
      'doorbell:washer',
    ])
  })

  it('tells apart a renamed sensor and a new one under its old id', () => {
    const renamed = {
      ...officePresence,
      id: 'binary_sensor.new',
      role: `presence:Office#${officePresence.id}`,
    }
    expect(new Set(roles(officePresence, renamed)).size).toBe(2)
    expect(found(officePresence, renamed)).toEqual({ 'presence:Office': 'ready' })
  })

  it('makes a valid scope of any name, and keeps similar rooms apart', () => {
    const rooms = ['Room #1', 'Room :1', 'Room @1']
    const items = rooms.map((area, i) => ({ ...officeAir, id: `sensor.${i}`, area }))
    expect(Object.values(found(...items))).toEqual(['ready', 'ready', 'ready'])
    expect(found({ ...bell, label: 'Ring: #1 @home' })).not.toEqual({})
    expect(roles({ ...bell, label: ' ' })).toEqual(['doorbell:event.bell'])
  })
})

it('runs in a browser', async () => {
  const result = await build({
    entryPoints: ['src/catalogue.ts'],
    bundle: true,
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  expect(result.errors).toEqual([])
})

describe('setup', () => {
  let clock: FakeClock
  let db: Store
  beforeEach(() => {
    clock = new FakeClock('2026-12-14T12:00')
    db = openStore(':memory:', clock.now)
    db.setZone(zone)
  })
  afterEach(() => db.close())

  const registry = (...items: Item[]): Inventory => ({ mode: 'registry', items })
  const chosen = (item: Item) => ({ ...item, selected: true })
  const stored = () => db.selection().items.map((i) => [i.id, i.role])
  const presenceFact = {
    metric: 'presence:Office',
    date: '2026-12-14',
    mappingVersion: 1,
    numerator: 60,
    denominator: null,
    validSeconds: 60,
    expectedSeconds: 60,
    quality: 'observed',
  } as const

  it('saves the chosen stories with the resolved roles', () => {
    saveSelection(db, [officePresence, washer, { ...bell, selected: false }], ['presence:Office'])
    expect(db.selection().ids).toEqual(['presence:Office'])
    expect(stored()).toEqual([
      [officePresence.id, `presence:Office#${officePresence.id}`],
      [washer.id, 'plug:washer'],
    ])
    expect(db.active()).toBe(true)
  })

  it.each([['cycles'], ['air:Office'], ['air'], ['presence:Hall'], ['invented']])(
    'refuses the story %s, and writes nothing',
    (id) => {
      saveSelection(db, [officePresence], ['presence:Office'])
      const before = db.selection()
      const items = [officePresence, plug, officeAir, { ...officeAir, id: 'sensor.b' }]
      expect(() => saveSelection(db, items, ['presence:Office', id])).toThrow(/not ready/)
      expect(db.selection()).toEqual(before)
    },
  )

  it('can save no stories', () => {
    saveSelection(db, [officePresence], ['presence:Office'])
    saveSelection(db, [officePresence], [])
    expect(db.selection()).toMatchObject({ ids: [], items: [{ id: officePresence.id }] })
    saveSelection(db, [], [])
    expect(db.selection().items).toEqual([])
  })

  it('does not store what is unfinished, and does not let it block other stories', () => {
    const items = [
      importMeter,
      { ...plug, role: 'plug:washer' },
      { ...plug, id: 'sensor.w', role: 'co2:Attic' },
      { ...meter, id: 'sensor.solar', role: 'solar' },
      contact,
      officeAir,
      { ...officeAir, id: 'sensor.b' },
    ]
    saveSelection(db, items, ['grid'])
    expect(stored()).toEqual([[importMeter.id, 'grid']])
  })

  describe('with a stored device that changed its class', () => {
    const second = device('binary_sensor.office_b', 'presence', { area: 'Office' })
    const ids = ['presence:Office', 'air:Office', 'airGap:Office']
    const changed = (): Item[] =>
      prepare(
        registry(officePresence, { ...second, kind: 'motion' }, officeAir, importMeter),
        db.selection(),
      )
    beforeEach(() => saveSelection(db, [officePresence, second, officeAir], ids))

    it.each([[ids], [['air:Office']], [[]]])('refuses to save %j, and writes nothing', (chosen) => {
      const before = db.selection()
      expect(() => saveSelection(db, changed(), chosen)).toThrow(/not ready|choose again/)
      expect(db.selection()).toEqual(before)
    })

    it('removes it when the owner deselects it', () => {
      const items = changed().map((i) => (i.id === second.id ? { ...i, selected: false } : i))
      saveSelection(db, items, ids)
      expect(stored().map(([id]) => id)).toEqual([officePresence.id, officeAir.id])
      expect(db.selection().versions['presence:Office']?.version).toBe(2)
    })
  })

  it('never drops a stored device that takes the role of another', () => {
    const tumbler = { ...washer, id: 'sensor.tumbler', registryId: 'reg-t', role: 'plug:tumbler' }
    saveSelection(db, [washer, tumbler], [])
    const items = [washer, { ...tumbler, role: washer.role }]
    expect(() => saveSelection(db, items, [])).toThrow(/choose again/)
  })

  it('ignores an unselected device that has a role', () => {
    const old = { ...importMeter, id: 'sensor.old', registryId: 'reg-old', selected: false }
    const unreviewed = { ...flap, selected: undefined }
    saveSelection(db, [old, unreviewed, importMeter], ['grid'])
    expect(stored()).toEqual([[importMeter.id, 'grid']])
  })

  it('keeps the known sensor and its version while a second one needs a choice', () => {
    saveSelection(db, [officeAir], ['air:Office'])
    const second = { ...officeAir, id: 'sensor.b', registryId: 'reg-b' }
    saveSelection(db, [second, officeAir], [])
    expect(stored()).toEqual([[officeAir.id, 'co2:Office']])
    expect(db.selection().versions['presence:Office']?.version).toBe(1)
  })

  it('starts a new version tomorrow for another source, and none for a label', () => {
    const save = (item: Item) => saveSelection(db, [item], ['doorbell:Front door'])
    save(bell)
    const [known] = prepare(registry({ ...bell, label: 'Garden gate' }), db.selection())
    save(known!)
    expect(db.selection()).toMatchObject({
      items: [{ label: 'Garden gate', role: 'doorbell:Front door' }],
      versions: { 'doorbell:Front door': { version: 1 } },
    })
    save({ ...bell, id: 'event.b', registryId: 'reg-b' })
    expect(db.selection().versions['doorbell:Front door']).toEqual({
      version: 2,
      start: '2026-12-15',
    })
  })

  it('keeps the version of a doorbell named after a room when the room changes', () => {
    const office = { ...bell, label: 'Office' }
    saveSelection(db, [office], ['doorbell:Office'])
    const [known] = db.selection().items
    saveSelection(db, [known!, officePresence].map(chosen), ['doorbell:Office', 'presence:Office'])
    saveSelection(db, [chosen(known!)], ['doorbell:Office'])
    expect(db.selection().versions).toMatchObject({
      'doorbell:Office': { version: 1 },
      'presence:Office': { version: 2 },
    })
  })

  it('stores a selection that the store can delete again', () => {
    saveSelection(db, [officePresence, importMeter], ['presence:Office', 'grid'])
    db.put(presenceFact)
    db.deleteStories(['presence:Office'])
    expect(factsOn(db, '2026-12-14')).toEqual({})
    expect(stored()).toEqual([[importMeter.id, 'grid']])
  })

  describe('prepare', () => {
    const fresh = (item: Item, more: Partial<Item> = {}): Item => ({
      ...item,
      role: undefined,
      selected: undefined,
      profile: undefined,
      ...more,
    })

    it('selects only known devices, with their role and profile', () => {
      saveSelection(db, [washer], ['cycles:washer'])
      const bedroom = fresh(hallMotion, { area: 'Bedroom' })
      expect(prepare(registry(fresh(plug), bedroom), db.selection())).toEqual([
        washer,
        { ...bedroom, selected: false, role: null },
      ])
      saveSelection(db, [], [])
      expect(prepare(registry(fresh(bell)), db.selection())).toMatchObject([
        { selected: false, role: null },
      ])
    })

    it('follows a renamed or moved device by its registry id, not a stranger under its old id', () => {
      saveSelection(db, [officePresence], ['presence:Office'])
      const items = registry(
        fresh(officePresence, { registryId: 'reg-new' }),
        fresh(officePresence, { registryId: null }),
        fresh(officePresence, { id: 'binary_sensor.renamed', area: 'Study' }),
      )
      expect(prepare(items, db.selection()).map((i) => i.selected)).toEqual([false, false, true])
      saveSelection(db, prepare(items, db.selection()), ['presence:Office'])
      expect(db.selection()).toMatchObject({
        items: [{ id: 'binary_sensor.renamed' }],
        versions: { 'presence:Office': { version: 1 } },
      })
    })

    it('takes no entity without a registry id for a known one while the registry works', () => {
      saveSelection(db, [officePresence], ['presence:Office'])
      const stranger = fresh(officePresence, { registryId: null, label: 'Stranger' })
      expect(prepare(registry(stranger), db.selection())).toMatchObject([
        { label: 'Stranger', selected: false, role: null },
        { label: officePresence.label, selected: true },
      ])
    })

    it('keeps a stored device that Home Assistant lacks now, through a save of another story', () => {
      saveSelection(db, [officePresence, washer], ['presence:Office', 'cycles:washer'])
      const [presence, plugged] = db.selection().items
      const inventory = registry(fresh(plug), fresh(importMeter))
      db.matchInventory(inventory)
      const items = prepare(inventory, db.selection())
      expect(items).toHaveLength(3)
      expect(items[2]).toEqual({ ...presence, selected: true })
      const chosen = items.map((i) =>
        i.id === importMeter.id ? { ...i, selected: true, role: 'grid' } : i,
      )
      clock.time += 86_400_000
      saveSelection(db, chosen, ['presence:Office', 'cycles:washer', 'grid'])
      expect(stored()).toHaveLength(3)
      expect(db.selection().items).toEqual(expect.arrayContaining([presence, plugged]))
      expect(Object.values(db.selection().versions).map((v) => v.version)).toEqual([1, 1, 1])
      expect(db.status().review).toEqual([officePresence.id])
    })

    it('uses the entity id when there is no registry id', () => {
      const manual = { ...officePresence, registryId: null }
      saveSelection(db, [officePresence], ['presence:Office'])
      expect(prepare({ mode: 'manual', items: [fresh(manual)] }, db.selection())[0]?.selected).toBe(
        true,
      )
      saveSelection(db, [], [])
      saveSelection(db, [manual], ['presence:Office'])
      expect(prepare(registry(fresh(officePresence)), db.selection())[0]?.selected).toBe(true)
    })
  })
})
