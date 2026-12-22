import { isRecord } from './history.ts'

// Before 2026.10.2, Supervisor opened an app with `panel_admin` for every user of Home Assistant.
const [YEAR, MONTH, PATCH] = [2026, 10, 2]
const NEEDED = `${YEAR}.${MONTH}.${PATCH}`
const PATIENCE = 10_000

/** Throws when this Supervisor does not prove that it admits only administrators to the app. */
export async function requireAdminRule(base: string, token: string): Promise<void> {
  const reply: unknown = await fetch(`${base}/info`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(PATIENCE),
  })
    .then((response) => (response.ok ? response.json() : null))
    // The original error can quote the request.
    .catch(() => null)
  const version = isRecord(reply) && isRecord(reply.data) ? reply.data.supervisor : null
  const parts = /^(\d+)\.(\d+)\.(\d+)(\.?[a-z]+\d+)?$/.exec(String(version))
  if (!parts)
    throw new Error(
      `Supervisor did not give its version. HA Wrapped needs ${NEEDED} or later, so it does not start.`,
    )
  const [, year, month, patch, build] = parts
  const age = Number(year) - YEAR || Number(month) - MONTH || Number(patch) - PATCH
  // A development build has the number of the next release, and can come before the rule.
  if (age < 0 || (age === 0 && build))
    throw new Error(
      `HA Wrapped needs Home Assistant Supervisor ${NEEDED} or later. An earlier one opens this app for every user.`,
    )
}
