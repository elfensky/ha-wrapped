import { readFileSync } from 'node:fs'
import { parseEnergy } from './energy-config.ts'
import type { Server } from 'node:http'
import { baseOf } from './ha.ts'
import { createServer, stopServer, type Config } from './server.ts'
import { requireAdminRule } from './supervisor.ts'

type Environment = Record<string, string | undefined>

function portFrom(text: string): number {
  if (!/^\d{1,5}$/.test(text) || Number(text) > 65_535)
    throw new Error('PORT must be a number from 0 to 65535')
  return Number(text)
}

function originFrom(text: string): string {
  if (!/^https?:/.test(text) || URL.parse(text)?.origin !== text)
    throw new Error(
      'PUBLIC_ORIGIN must be an origin without a path, such as https://wrapped.example',
    )
  return text
}

/** The token is in a file, because a variable is visible to every tool that lists the container. */
function tokenFrom(path: string | undefined): string {
  let token = ''
  try {
    token = path ? readFileSync(path, 'utf8').trim() : ''
  } catch {
    // The text below also fits a file that cannot be read.
  }
  if (!/^\S+$/.test(token)) throw new Error('HA_TOKEN_FILE must name a file with one token')
  return token
}

/** Reads the configuration. An empty variable counts as none. No error contains the token. */
export function configFrom(env: Environment): Config {
  const listener = {
    host: env.HOST || '127.0.0.1',
    port: portFrom(env.PORT || '8080'),
    // The bundle lies beside the files of the page.
    assets: env.ASSETS || import.meta.dirname,
  }
  const database = env.DATABASE_FILE || '/data/ha-wrapped.db'
  const publicOrigin = env.PUBLIC_ORIGIN ? originFrom(env.PUBLIC_ORIGIN) : undefined
  switch (env.MODE || 'demo') {
    case 'demo':
      return { mode: 'demo', ...listener, publicOrigin }
    case 'standalone': {
      const url = baseOf(env.HA_URL ?? '')
      const token = tokenFrom(env.HA_TOKEN_FILE)
      const energy = env.ENERGY_FILE
        ? parseEnergy(readFileSync(env.ENERGY_FILE, 'utf8'))
        : undefined
      return { mode: 'standalone', ...listener, publicOrigin, url, token, database, energy }
    }
    case 'ingress': {
      const token = env.SUPERVISOR_TOKEN
      if (!token)
        throw new Error('SUPERVISOR_TOKEN is missing. Only Supervisor can start this mode.')
      return { mode: 'ingress', ...listener, url: 'http://supervisor/core', token, database }
    }
  }
  throw new Error('MODE must be demo, standalone or ingress')
}

/** Runs the service until a signal. Returns null when it cannot start. */
export async function run(
  env: Environment,
  supervisor = 'http://supervisor',
): Promise<Server | null> {
  try {
    const config = configFrom(env)
    if (config.mode === 'ingress') await requireAdminRule(supervisor, config.token)
    const server = await createServer(config)
    let stopping = false
    const stop = async () => {
      if (stopping) return
      stopping = true
      await stopServer(server)
      // A slow connection to Home Assistant would otherwise keep the process.
      process.exit(0)
    }
    process.on('SIGTERM', () => void stop())
    process.on('SIGINT', () => void stop())
    console.log(`HA Wrapped listens on ${config.host}:${config.port} in mode ${config.mode}`)
    return server
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
    return null
  }
}

if (import.meta.main) await run(process.env)
