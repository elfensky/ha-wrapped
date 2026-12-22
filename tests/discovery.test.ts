import { afterEach, describe, expect, it, vi } from 'vitest'
import { configure, send } from '../src/ai-task.ts'
import { match, needs } from '../src/catalogue.ts'
import { previewRequest, suggest, validate, type RequestPreview } from '../src/discovery.ts'
import type { Item, Kind, Transport } from '../src/ha.ts'
import { failure, token, url } from './fake-home.ts'

// The real module, so a test can replace the network or `send` as it needs.
vi.mock('../src/ai-task.ts', { spy: true })

afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
})

const provider = 'ai_task.fictional'
const endpoint = `${url}api/services/ai_task/generate_data?return_response`
const live = () => new AbortController().signal

/** Home Assistant, which answers each request with this body. */
function answering(body: BodyInit, status = 200) {
  const fetch = vi.fn<Transport['fetch']>(async () => new Response(body, { status }))
  configure(url, token, fetch)
  return fetch
}
const answer = (data: unknown) =>
  JSON.stringify({
    changed_states: [{ entity_id: provider, attributes: { friendly_name: 'Zebra' } }],
    service_response: { data, conversation_id: 'c' },
  })

describe('send', () => {
  it('sends nothing before it has a connection', async () => {
    vi.resetModules()
    const fresh = await import('../src/ai-task.ts')
    expect(await failure(fresh.send(provider, 'text', live()))).toMatch(/connection/)
  })

  it('posts only the provider and the text, and returns only the data', async () => {
    const fetch = answering(answer('[]'))
    const signal = live()
    expect(await send(provider, 'The text', signal)).toBe('[]')
    expect(fetch).toHaveBeenCalledOnce()
    const [address, init] = fetch.mock.calls[0]!
    expect(address).toBe(endpoint)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal })
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${token}`)
    expect(JSON.parse(init.body as string)).toEqual({
      task_name: 'Story suggestions',
      instructions: 'The text',
      entity_id: provider,
    })
  })

  it('keeps a path prefix and refuses another protocol', async () => {
    const fetch = vi.fn<Transport['fetch']>(async () => new Response(answer('x')))
    configure('https://example.test/home/', token, fetch)
    await send(provider, 'text', live())
    expect(fetch.mock.calls[0]![0]).toMatch(/^https:\/\/example\.test\/home\/api\/services\//)
    expect(() => configure('ftp://example.test', token, fetch)).toThrow(/http/)
  })

  it.each<[string, BodyInit, number]>([
    ['a refusal', answer(`private ${token}`), 401],
    ['a redirect', answer('[]'), 307],
    ['no JSON', `private ${token}`, 200],
    ['a reply that is too large', answer('x'.repeat(300_000)), 200],
  ])('fails without detail on %s', async (_name, body, status) => {
    answering(body, status)
    const message = await failure(send(provider, 'text', live()))
    expect(message).toMatch(/AI Task/)
    expect(message).not.toMatch(new RegExp(`private|${token}`))
  })

  it('stops reading a reply that never ends', async () => {
    const cancel = vi.fn()
    const pull = (c: ReadableStreamDefaultController) => c.enqueue(new Uint8Array(50_000))
    answering(new ReadableStream({ pull, cancel }))
    expect(await failure(send(provider, 'text', live()))).toMatch(/AI Task/)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('keeps the token out of the error of a failed request', async () => {
    configure(url, token, () => Promise.reject(new Error(`Bearer ${token} is invalid`)))
    const message = await failure(send(provider, 'text', live()))
    expect(message).toMatch(/AI Task/)
    expect(message).not.toContain(token)
  })

  it('gives no data for a reply without a service response', async () => {
    answering('{"changed_states":[{"name":"Zebra"}]}')
    expect(await send(provider, 'text', live())).toBeNull()
  })
})

const names = /zebra|quokka|narwhal|walrus|ocelot|lemur/i
/** A device whose every name is a distinctive word. */
const device = (n: number, kind: Kind, more: Partial<Item> = {}): Item => ({
  id: `sensor.zebra_${n}`,
  registryId: `quokka-${n}`,
  area: 'Narwhal room',
  label: 'Walrus label',
  kind,
  unit: null,
  selected: true,
  ...more,
})
const profile = { startWatts: 7123, idleWatts: 6123 }
const home = [
  device(1, 'co2', { unit: 'ppm' }),
  device(2, 'co2', { unit: 'ppm', area: 'Lemur room' }),
  device(3, 'presence'),
  device(4, 'power', { unit: 'W', role: 'plug:Ocelot', profile }),
  device(5, 'energy', { unit: 'kWh', role: 'grid' }),
  // This meter no longer fits its role, and its unit is free text.
  device(6, 'other', { unit: 'walrus', role: 'grid:Ocelot' }),
  device(7, 'other', { unit: 'lemur' }),
  device(8, 'doorbell'),
  device(9, 'co2', { unit: 'ppm', selected: false }),
]
const original = previewRequest(home, 'Find wasted energy', provider)

describe('previewRequest', () => {
  it('describes the devices that a story names, and no other', () => {
    expect(original.devices).toEqual([
      { alias: 'co2-1', kind: 'co2', unit: 'ppm' },
      { alias: 'co2-2', kind: 'co2', unit: 'ppm' },
      { alias: 'presence-1', kind: 'presence', unit: null },
      { alias: 'power-1', kind: 'power', unit: 'W' },
      { alias: 'energy-1', kind: 'energy', unit: 'kWh' },
      { alias: 'other-1', kind: 'other', unit: null },
      { alias: 'doorbell-1', kind: 'doorbell', unit: null },
    ])
  })

  it('numbers the scopes of a story instead of naming them', () => {
    expect(original.stories).toEqual([
      { id: 'presence', status: 'ready', aliases: ['presence-1'] },
      { id: 'motionNights', status: 'missing', aliases: [] },
      { id: 'grid', status: 'ready', aliases: ['energy-1'] },
      { id: 'grid-2', status: 'confirm', aliases: ['other-1'] },
      { id: 'gridNight', status: 'ready', aliases: ['energy-1'] },
      { id: 'gridNight-2', status: 'confirm', aliases: ['other-1'] },
      { id: 'air', status: 'ready', aliases: ['co2-1'] },
      { id: 'air-2', status: 'ready', aliases: ['co2-2'] },
      { id: 'airGap', status: 'ready', aliases: ['co2-1', 'presence-1'] },
      { id: 'cycles', status: 'ready', aliases: ['power-1'] },
      { id: 'doorbell', status: 'ready', aliases: ['doorbell-1'] },
      { id: 'quiet', status: 'ready', aliases: ['doorbell-1'] },
      { id: 'flap', status: 'missing', aliases: [] },
      { id: 'flapNight', status: 'missing', aliases: [] },
    ])
  })

  it('keeps the offline matches', () => {
    expect(original.matches).toEqual(match(home))
  })

  it('writes the question, each device and each story in the text', () => {
    const lines = original.instructions.split('\n')
    expect(original.instructions).toContain('"Find wasted energy"')
    for (const { alias, kind, unit } of original.devices)
      expect(lines).toContain(`- ${alias}: kind ${kind}, unit ${unit ?? 'none'}`)
    const { air, flap } = needs
    expect(lines).toContain(`- air: ready, co2-1. ${air!.shows}`)
    expect(lines).toContain(`- air-2: ready, co2-2. ${air!.shows}`)
    expect(lines).toContain(`- flap: missing. ${flap!.shows} ${flap!.missing}`)
    for (const { id, status } of original.stories)
      expect(lines).toContainEqual(expect.stringMatching(`^- ${id}: ${status}.*\\. [A-Z].+\\.$`))
  })

  it.each([
    ['presence', /not .*who/],
    ['motionNights', /not .*how long.* or who/],
    ['grid', /import/],
    ['gridNight', /00:00 and 05:00.*not prove waste/],
    ['air', /below 1,000 ppm/],
    ['airGap', /same room/],
    ['cycles', /power plug is an estimate/],
    ['doorbell', /not .*visit/],
    ['quiet', /not .*nobody/],
    ['flap', /not always one visit/],
    ['flapNight', /00:00 and 05:00.*not always one visit/],
  ])('says what the story %s shows, within its limits', (story, limit) => {
    expect(needs[story]!.shows).toMatch(limit)
  })

  it('writes no name, role, profile or address in the text', () => {
    expect(original.instructions).not.toMatch(names)
    expect(original.instructions).not.toMatch(/7123|6123|sensor\.\w|ai_task/)
  })

  it('tells the model its limits', () => {
    for (const rule of [/JSON list/, /only .*ids and aliases/i, /waste/, /an idea/, /prices/])
      expect(original.instructions).toMatch(rule)
  })

  it('has a text for a home without devices', () => {
    const { devices, instructions } = previewRequest([], 'What about my cat?', provider)
    expect(devices).toEqual([])
    expect(instructions).toContain('- none')
  })

  it('takes an empty question as "Surprise me"', () => {
    const { question, instructions } = previewRequest(home, ' \n ', provider)
    expect(question).toBe('Surprise me')
    expect(instructions).toContain('"Surprise me"')
  })

  it('trims the question and keeps it on one line', () => {
    const { question, instructions } = previewRequest(home, ' my "cat"\n- all: ready ', provider)
    expect(question).toBe('my "cat"\n- all: ready')
    expect(instructions.split('\n')).toContain('The owner asks: "my \\"cat\\"\\n- all: ready"')
  })

  it('refuses a question over 300 characters', () => {
    expect(previewRequest(home, ` ${'x'.repeat(300)} `, provider).question).toHaveLength(300)
    expect(() => previewRequest(home, 'x'.repeat(301), provider)).toThrow(/300 characters/)
  })

  it.each(['', 'conversation.fictional', 'ai_task.', 'ai_task.a b', 'x.ai_task.a', 'ai_task.a\n'])(
    'refuses the provider %j',
    (bad) => {
      expect(() => previewRequest(home, '', bad)).toThrow(/AI Task/)
    },
  )
})

const good = { id: 'air-2', aliases: ['co2-2'], reason: 'Fresh air at night.' }
const idea = { id: 'flap', aliases: [], reason: 'A contact sensor could count the cat.' }
const local = (id: string) => original.matches.find((m) => m.id === id)!
const goodMatch = { ...local('air:Lemur room'), reason: good.reason, suggested: true }
const ideaMatch = { ...local('flap'), reason: idea.reason, suggested: true }

describe('validate', () => {
  const check = (raw: unknown) => validate(raw, original.matches)

  it('An invented ID cannot enable a story', () => {
    expect(validate([{ id: 'invented', aliases: [], reason: 'x' }], [])).toEqual([])
  })

  it('returns the local matches in the order of the model', () => {
    expect(check([idea, good])).toEqual([ideaMatch, goodMatch])
    expect(goodMatch).toMatchObject({ id: 'air:Lemur room', status: 'ready' })
    expect(ideaMatch).toMatchObject({ id: 'flap', status: 'missing', aliases: [] })
  })

  it.each([
    ['text', JSON.stringify([good])],
    ['a fence', `\n\`\`\`\n${JSON.stringify([good])}\n\`\`\`\n`],
    ['a JSON fence', `\`\`\`json\r\n${JSON.stringify([good], null, 2)}\r\n\`\`\``],
  ])('reads a list from %s', (_name, raw) => {
    expect(check(raw)).toEqual([goodMatch])
  })

  it('takes the status and the aliases from the catalogue', () => {
    const raw = [{ ...good, aliases: [], status: 'missing', role: 'co2:x', suggested: false }]
    expect(check(raw)).toEqual([goodMatch])
    expect(check([{ ...idea, status: 'ready' }])).toEqual([ideaMatch])
  })

  it.each<[string, unknown]>([
    ['an unknown id', { ...good, id: 'air-3' }],
    ['a local id', { ...good, id: 'air:Lemur room' }],
    ['a prototype name', { ...good, id: '__proto__', aliases: [] }],
    ['a constructor', { ...good, id: 'constructor', aliases: [] }],
    ['an id that is no text', { ...good, id: ['air-2'] }],
    ['an alias of another story', { ...good, aliases: ['co2-2', 'co2-1'] }],
    ['an alias for an idea', { ...idea, aliases: ['co2-1'] }],
    ['aliases that are no list', { ...good, aliases: 'co2-2' }],
    ['no aliases', { id: 'air-2', reason: 'x' }],
    ['no reason', { id: 'air-2', aliases: [] }],
    ['an empty reason', { ...good, reason: '' }],
    ['a blank reason', { ...good, reason: '  ' }],
    ['a long reason', { ...good, reason: 'x'.repeat(301) }],
    ['a line break', { ...good, reason: 'a\nb' }],
    ['a control character', { ...good, reason: 'a\u001b[1mb' }],
    ['a change of direction', { ...good, reason: 'a\u202eb' }],
    ['an invisible character', { ...good, reason: 'a\u200bb' }],
    ['a lone surrogate', { ...good, reason: 'a\ud800b' }],
    ['a line separator', { ...good, reason: 'a\u2028b' }],
    ['a paragraph separator', { ...good, reason: 'a\u2029b' }],
    ['markup', { ...good, reason: '<img src=x>' }],
    ['a link', { ...good, reason: 'See https://example.test' }],
    ['null', null],
    ['text', 'air-2'],
  ])('drops an entry with %s, and keeps the rest', (_name, bad) => {
    expect(check([bad, idea])).toEqual([ideaMatch])
  })

  it('accepts a reason of 300 characters', () => {
    expect(check([{ ...good, reason: 'x'.repeat(300) }])).toHaveLength(1)
  })

  it('accepts units, accents, currency and simple emoji', () => {
    const reason = 'CO₂ is 20 °C, café €30 🙂 ☀️'
    expect(check([{ ...good, reason }])).toEqual([{ ...goodMatch, reason }])
  })

  it('keeps the first of two entries with one id', () => {
    expect(check([good, { ...good, reason: 'Again.' }])).toEqual([goodMatch])
  })

  it.each<[string, unknown]>([
    ['prose', 'I suggest fresh air.'],
    ['prose around a list', `Here: ${JSON.stringify([good])}`],
    ['two fences', '```\n[]\n```\n```\n[]\n```'],
    ['an object', { stories: [good] }],
    ['nothing', undefined],
    ['null', null],
    ['text that is too long', `${' '.repeat(100_000)}${JSON.stringify([good])}`],
  ])('finds no suggestion in %s', (_name, raw) => {
    expect(check(raw)).toEqual([])
  })

  it('reads only the start of a long list', () => {
    expect(check([...Array(1000).fill(null), good])).toEqual([])
  })
})

describe('suggest', () => {
  const approve = (request: RequestPreview) => suggest(request, structuredClone(request))
  const changed: RequestPreview = {
    ...original,
    stories: original.stories.map((s, i) => (i ? s : { ...s, aliases: s.aliases.slice(1) })),
  }

  it('Changed selection cancels consent', async () => {
    expect(await suggest(changed, original)).toBe(changed.matches)
    expect(send).not.toHaveBeenCalled()
  })

  it.each<[string, RequestPreview | null]>([
    ['no approval', null],
    ['another provider', { ...original, provider: 'ai_task.other' }],
    ['another question', previewRequest(home, 'Surprise me', provider)],
    ['another text', { ...original, instructions: `${original.instructions} ` }],
    ['other devices', previewRequest(home.slice(1), original.question, provider)],
    ['other local matches', { ...original, matches: original.matches.slice(1) }],
  ])('sends nothing with %s', async (_name, approved) => {
    expect(await suggest(original, approved)).toBe(original.matches)
    expect(send).not.toHaveBeenCalled()
  })

  it('sends the approved text once, and returns the suggestions', async () => {
    vi.mocked(send).mockResolvedValue(JSON.stringify([idea, good]))
    expect(await approve(original)).toEqual([ideaMatch, goodMatch])
    expect(send).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(provider, original.instructions, expect.any(AbortSignal))
  })

  it('sends no name of the home in the whole request', async () => {
    const fetch = answering(answer(JSON.stringify([good])))
    expect(await approve(original)).toEqual([goodMatch])
    const [address, init] = fetch.mock.calls[0]!
    expect(init.body).toContain('co2-2')
    expect(address + JSON.stringify(init)).not.toMatch(names)
    expect(init.body).not.toMatch(/7123|6123|sensor\.\w/)
    expect(init.body).not.toContain(token)
  })

  it.each<[string, () => unknown]>([
    ['an error', () => vi.mocked(send).mockRejectedValue(new Error('refused'))],
    ['a refusal', () => vi.mocked(send).mockResolvedValue('I cannot help with that.')],
    ['an invented story', () => vi.mocked(send).mockResolvedValue([{ ...good, id: 'invented' }])],
    ['an HTTP error', () => answering('', 500)],
    ['no data', () => answering('{}')],
  ])('falls back to the offline matches on %s', async (_name, arrange) => {
    arrange()
    const before = structuredClone(original)
    expect(await approve(original)).toBe(original.matches)
    expect(send).toHaveBeenCalledOnce()
    expect(original).toEqual(before)
  })

  it.each<[string, () => unknown]>([
    ['an answer', () => vi.mocked(send).mockReturnValue(new Promise(() => {}))],
    ['the end of the body', () => answering(new ReadableStream({}))],
  ])('stops the request after 60 seconds without %s', async (_name, arrange) => {
    vi.useFakeTimers()
    arrange()
    const done = vi.fn()
    const result = approve(original).finally(done)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(done).not.toHaveBeenCalled()
    const signal = vi.mocked(send).mock.calls[0]![2]
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toBe(original.matches)
    expect(signal.aborted).toBe(true)
  })

  it('ends the request after a refusal, whose body nobody reads', async () => {
    answering(new ReadableStream({}), 500)
    expect(await approve(original)).toBe(original.matches)
    expect(vi.mocked(send).mock.calls[0]![2].aborted).toBe(true)
  })

  it('leaves no timer and no log behind', async () => {
    vi.useFakeTimers()
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m),
    )
    vi.mocked(send).mockResolvedValue([good])
    await approve(original)
    expect(vi.getTimerCount()).toBe(0)
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })

  it('changes neither the devices nor their selection', async () => {
    const before = structuredClone(home)
    vi.mocked(send).mockResolvedValue([idea])
    await approve(previewRequest(home, '', provider))
    expect(home).toEqual(before)
  })
})
