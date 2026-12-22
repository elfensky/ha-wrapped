import { isDeepStrictEqual } from 'node:util'
import { send } from './ai-task.ts'
import { aliasesOf, isKnownUnit, match, needs, split, type Match } from './catalogue.ts'
import type { Item, Kind } from './ha.ts'
import { isRecord } from './history.ts'

export type RequestPreview = {
  /** The entity id of the AI Task. */
  provider: string
  question: string
  /** The exact and complete text for the model. */
  instructions: string
  devices: { alias: string; kind: Kind; unit: string | null }[]
  stories: { id: string; status: Match['status']; aliases: string[] }[]
  /** The offline result. It never leaves the service, because its ids can name rooms. */
  matches: Match[]
}

const MAX_TEXT = 300
const MAX_ANSWER = 100_000
const MAX_ENTRIES = 200
/** The page names this limit, and waits longer than it. */
export const PATIENCE = 60_000

/** The matches by the id that the model sees. A scope can name a room, so a number replaces it. */
function numbered(matches: Match[]): Map<string, Match> {
  const counts = new Map<string, number>()
  return new Map(
    matches.map((m) => {
      const [story] = split(m.id)
      const count = (counts.get(story) ?? 0) + 1
      counts.set(story, count)
      return [count === 1 ? story : `${story}-${count}`, m]
    }),
  )
}

type Content = Pick<RequestPreview, 'question' | 'devices' | 'stories'>

function write({ question, devices, stories }: Content): string {
  const deviceLines = devices.map((d) => `- ${d.alias}: kind ${d.kind}, unit ${d.unit ?? 'none'}`)
  const storyLines = stories.map(({ id, status, aliases }) => {
    const { shows, missing } = needs[id.replace(/-\d+$/, '')]!
    return status === 'missing'
      ? `- ${id}: missing. ${shows} ${missing}`
      : `- ${id}: ${status}, ${aliases.join(', ')}. ${shows}`
  })
  // As JSON, the question cannot add a line that looks like a device, a story or a rule.
  return `Suggest stories for an illustrated calendar recap of a home. Rank the stories below by how well they answer the owner, and explain each choice.

The owner asks: ${JSON.stringify(question)}

Devices, by alias:
${deviceLines.join('\n') || '- none'}

Stories, by id, with their status, the aliases of their devices and what they show:
${storyLines.join('\n')}

Meaning of the status:
- ready: the devices measure what the story needs.
- confirm: the owner must first confirm a device.
- missing: the story is only an idea and needs a device that the owner must add.

Rules:
- Answer with only a JSON list of objects: [{"id": "...", "aliases": ["..."], "reason": "..."}]. Put the best story first.
- Use only the ids and aliases listed above. Use each id at most once, with aliases of that story. A missing story has an empty list of aliases.
- Write each reason as one line of plain text of at most ${MAX_TEXT} characters, without markup or links.
- Consumption alone does not prove waste. Say so when the owner asks about waste.
- Say that a missing story is an idea, and name the device that it needs.
- Do not promise prices or savings.`
}

/** Builds the request that the owner must approve. Sends nothing. */
export function previewRequest(items: Item[], question: string, provider: string): RequestPreview {
  if (!/^ai_task\.[a-z0-9_]+$/.test(provider)) throw new Error('Choose an AI Task as the provider')
  const asked = question.trim() || 'Surprise me'
  if (asked.length > MAX_TEXT)
    throw new Error(`The question can have at most ${MAX_TEXT} characters`)
  const matches = match(items)
  const used = new Set(matches.flatMap((m) => m.aliases))
  const devices = [...aliasesOf(items)].flatMap(([alias, { kind, unit }]) =>
    used.has(alias) ? [{ alias, kind, unit: isKnownUnit(unit) ? unit : null }] : [],
  )
  const stories = [...numbered(matches)].map(([id, { status, aliases }]) => ({
    id,
    status,
    aliases,
  }))
  const content = { question: asked, devices, stories }
  return { provider, ...content, instructions: write(content), matches }
}

/** The list in an answer: text, perhaps in one Markdown code fence, or a list. */
function listIn(raw: unknown): unknown[] {
  let value = raw
  if (typeof raw === 'string' && raw.length <= MAX_ANSWER) {
    const [, fenced] = /^```(?:json)?([^]*)```$/i.exec(raw.trim()) ?? []
    try {
      value = JSON.parse(fenced ?? raw)
    } catch {
      return []
    }
  }
  return Array.isArray(value) ? value.slice(0, MAX_ENTRIES) : []
}

// A format character can reorder or hide text.
const isPlainText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= MAX_TEXT &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<]|:\/\//u.test(value)

/**
 * The allowed matches that an untrusted answer suggests, in its order. Only the reason comes from
 * the answer.
 */
export function validate(raw: unknown, allowed: Match[]): Match[] {
  const open = numbered(allowed)
  return listIn(raw).flatMap((entry): Match[] => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return []
    const { id, aliases, reason } = entry
    const known = open.get(id)
    if (!known || !isPlainText(reason) || !Array.isArray(aliases)) return []
    if (!aliases.every((alias) => known.aliases.includes(alias))) return []
    open.delete(id)
    return [{ ...known, reason, suggested: true }]
  })
}

/**
 * Asks the AI Task only when the owner approved exactly this request. Without approval or a usable
 * answer, returns the offline matches.
 */
export async function suggest(
  request: RequestPreview,
  approved: RequestPreview | null,
): Promise<Match[]> {
  const { provider, instructions, matches } = request
  if (!isDeepStrictEqual(request, approved)) return matches
  const aborter = new AbortController()
  const late = Promise.withResolvers<never>()
  const timeout = () => late.reject(new Error('The AI Task did not answer in time'))
  const timer = setTimeout(timeout, PATIENCE)
  try {
    const raw = await Promise.race([send(provider, instructions, aborter.signal), late.promise])
    const suggestions = validate(raw, matches)
    return suggestions.length ? suggestions : matches
  } catch {
    return matches
  } finally {
    clearTimeout(timer)
    // An unread reply would keep its connection open.
    aborter.abort()
  }
}
