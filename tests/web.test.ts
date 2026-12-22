import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { needs } from '../src/catalogue.ts'
import type { Fact } from '../src/measure.ts'
import { summarize } from '../src/stories.ts'
import { windowFor } from '../src/time.ts'
import { api } from '../web/api.ts'
import { samples, titleOf } from '../web/samples.ts'
import { failure } from './fake-home.ts'

afterEach(() => vi.unstubAllGlobals())

function answering(body: string, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('api', () => {
  const preview = { provider: 'ai_task.x' } as Parameters<typeof api.suggest>[0]
  it.each<[string, () => Promise<unknown>, unknown]>([
    [
      'api/preview',
      () => api.previewRequest([], 'Why?', 'ai_task.x'),
      { items: [], question: 'Why?', provider: 'ai_task.x' },
    ],
    ['api/suggest', () => api.suggest(preview), preview],
    ['api/selection', () => api.saveSelection([], ['grid']), { items: [], ids: ['grid'] }],
    ['api/pause', () => api.pause(false), { paused: false }],
    ['api/delete', () => api.deleteStories(['grid', 'gridNight']), { ids: ['grid', 'gridNight'] }],
    ['api/reset', () => api.reset(), { confirm: 'reset' }],
  ])('posts JSON to the relative address %s', async (path, call, body) => {
    const fetch = answering('null')
    await call()
    const [address, init] = fetch.mock.calls[0]!
    expect(address).toBe(path)
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(init!.body as string)).toEqual(body)
  })

  it('reads the inventory and a recap', async () => {
    const fetch = answering('{"name":"Fictional home"}')
    expect(await api.inventory()).toEqual({ name: 'Fictional home' })
    await api.recap('week', '2026-12-14')
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([
      'api/inventory',
      'api/recap?period=week&anchor=2026-12-14',
    ])
    expect(fetch.mock.calls[0]![1]?.method).toBeUndefined()
  })

  it('rejects with the message of the server', async () => {
    answering('{"error":"A chosen story is not ready"}', 400)
    expect(await failure(api.saveSelection([], []))).toBe('A chosen story is not ready')
  })

  it.each([
    ['an error without a message', '{}', 500],
    ['an error page', '<h1>Bad gateway</h1>', 502],
    ['a login page in place of the reply', '<h1>Log in</h1>', 200],
  ])('rejects with a fixed text after %s', async (_, body, status) => {
    answering(body, status)
    expect(await failure(api.saveSelection([], []))).toMatch(/^The service did not answer/)
  })

  it('rejects with a fixed text when the network fails', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('private detail')))
    expect(await failure(api.inventory())).toMatch(/^The service did not answer/)
  })
})

describe('samples', () => {
  it('has a title and a fictional example for every story', () => {
    expect(Object.keys(samples)).toEqual(Object.keys(needs))
  })

  it.each(['', ':living_room', ':Office'])('names each story as the recap does, in %j', (scope) => {
    const facts = Object.values(needs).flatMap((need) =>
      need.facts.map((fact): Fact => ({
        metric: fact + scope,
        date: '2026-12-14',
        mappingVersion: 1,
        numerator: 1,
        denominator: 1,
        validSeconds: 1,
        expectedSeconds: 1,
        quality: 'observed',
      })),
    )
    const week = windowFor('2026-12-14', 'week', 'Europe/Brussels', '2026-12-21')
    const summaries = summarize(facts, 'week', week)
    expect(summaries).toHaveLength(Object.keys(needs).length)
    for (const { id, title } of summaries) expect(titleOf(id)).toBe(title)
  })
})

describe('page', () => {
  it('bundles for a browser, without a Node module or Temporal', async () => {
    const { outputFiles, errors } = await build({
      entryPoints: ['web/main.ts'],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      logLevel: 'silent',
    })
    expect(errors).toEqual([])
    expect(outputFiles[0]!.text).not.toMatch(
      /node:|Temporal|innerHTML|outerHTML|insertAdjacentHTML/,
    )
  })

  it('keeps the focus ring off the letters of a title', async () => {
    const css = await readFile('web/style.css', 'utf8')
    const inside = [...css.matchAll(/([^{}]+)\{[^}]*outline-offset: -/g)].map((m) => m[1])
    expect(inside.join()).not.toMatch(/\bh1\b/)
  })

  it('gives the focus ring of the filled period another colour than its fill', async () => {
    const css = await readFile('web/recap.css', 'utf8')
    const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split('}')[0]
    const filled = ".periods [aria-pressed='true']"
    expect(rule(filled)).toContain('background: var(--ink)')
    expect(rule(`${filled}:focus-visible`)).toContain('outline-color: var(--paper)')
  })

  it('moves the marker of a wait, except with reduced motion', async () => {
    const css = await readFile('web/style.css', 'utf8')
    expect(css).toMatch(/\n\.marker \{[^}]*animation: [^}]*infinite/)
    // This selector reaches elements only, so the marker is no pseudo-element.
    expect(css).toMatch(/reduced-motion: reduce\) \{\s*\* \{\s*animation: none !important/)
    expect(css).not.toMatch(/\.marker::/)
  })

  it('allows a strict content security policy', async () => {
    const [html, ...css] = await Promise.all(
      ['web/index.html', 'web/style.css', 'web/recap.css'].map((path) => readFile(path, 'utf8')),
    )
    expect(html).not.toMatch(/<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/i)
    expect(html! + css.join()).not.toMatch(/https?:|\/\/|@import|url\(/)
    expect(html).toContain('src="main.js"')
    expect(html).toContain('href="style.css"')
    expect(html).toContain('href="recap.css"')
  })
})
