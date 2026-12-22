import { baseOf, type Transport } from './ha.ts'
import { isRecord } from './history.ts'

const MAX_BYTES = 256 * 1024

let connection: { endpoint: string; token: string; fetch: Transport['fetch'] } | null = null

/** Sets the one connection of this process. */
export function configure(
  url: string,
  token: string,
  fetch: Transport['fetch'] = globalThis.fetch,
): void {
  const endpoint = `${baseOf(url)}/api/services/ai_task/generate_data?return_response`
  connection = { endpoint, token, fetch }
}

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('The reply is too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString()
}

/**
 * Sends one text to an AI Task of Home Assistant, and returns its unchecked data. No error
 * contains the token, the text or the reply.
 */
export async function send(
  provider: string,
  instructions: string,
  signal: AbortSignal,
): Promise<unknown> {
  if (!connection) throw new Error('The AI Task has no connection to Home Assistant')
  const { endpoint, token, fetch } = connection
  const request = {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ task_name: 'Story suggestions', instructions, entity_id: provider }),
    // A redirect could take the text to another host.
    redirect: 'error' as const,
    signal,
  }
  // The original errors can quote the request headers or the reply.
  const response = await fetch(endpoint, request).catch(() => null)
  if (!response) throw new Error('The AI Task request failed')
  if (!response.ok) throw new Error(`Home Assistant refused the AI Task (${response.status})`)
  try {
    const reply: unknown = JSON.parse(await readBounded(response))
    // The rest of the reply can hold names of the home.
    const result = isRecord(reply) ? reply.service_response : null
    return isRecord(result) ? result.data : null
  } catch {
    throw new Error('Home Assistant sent an unusable AI Task reply')
  }
}
