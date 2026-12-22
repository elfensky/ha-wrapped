// @vitest-environment jsdom
import { it, expect, vi } from 'vitest'
import { demoEnergy } from '../src/energy-service.ts'

it('opens a linked energy report and ignores a late reply after navigation', async () => {
  document.body.replaceChildren(
    document.createElement('header'),
    Object.assign(document.createElement('main'), { id: 'app' }),
  )
  location.hash = 'costs'
  const report = await demoEnergy().costs()
  const slow = Promise.withResolvers<Response>()
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ ids: ['grid'], removed: [], demo: true, energy: { solar: true } }),
    )
    .mockReturnValueOnce(slow.promise)
    .mockImplementation(async () => Response.json(report))
  vi.stubGlobal('fetch', fetch)
  try {
    await import('../web/main.ts')
    await vi.waitFor(() =>
      expect(document.querySelector('a[href="#costs"]')?.getAttribute('aria-current')).toBe('page'),
    )
    expect(document.querySelector('a[href="#solar"]')).not.toBeNull()
    location.hash = 'timing'
    await vi.waitFor(() => expect(document.querySelector('.timing')).not.toBeNull())
    expect(document.activeElement).toBe(document.querySelector('a[href="#timing"]'))
    slow.resolve(Response.json(report))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(document.querySelector('.costs')).toBeNull()
    expect(document.querySelector('.timing')).not.toBeNull()
    expect(document.body.textContent).toContain('Fictional demo')
  } finally {
    vi.unstubAllGlobals()
  }
})
