import { types } from 'node:util'

// One synthetic allocation, not authentication or a source of fresh IDs. A
// caller's copy, even with identical fields, is not the host binding.
export const fixtureLaunchHost = Object.freeze({
  runId: 'fixture-run-01', attemptId: 'attempt-01', owner: 'fixture-owner-01', privateRoot: '/fixture/private',
} as const)
export type FixtureLaunchHost = typeof fixtureLaunchHost

const { runId, attemptId, owner, privateRoot } = fixtureLaunchHost
const home = `${privateRoot}/${runId}-${attemptId}` as const
const cwd = '/fixture/project'
const executable = Object.freeze({
  package: '@future-agi/omega', version: '1.5.0', path: `${cwd}/node_modules/@future-agi/omega/omega-launch.cjs`,
} as const)

// Required observations for this allocation only. A clean HOME limits discovery;
// it is not a sandbox. The independent isolation facts below are fixtures, not
// OS checks. Real allocation and enforcement are deferred to separately
// authorized, bounded work; a matching fixture never authorizes a launch.
const required = {
  runId, attemptId,
  isolation: {
    status: 'enforced', filesystem: 'read-only-project-and-private-home', network: 'denied',
    subprocesses: 'denied', inheritedHandles: 'none', inheritedEnvironment: 'none',
    credentialAccess: 'denied', globalSkills: 'denied',
  },
  paths: { symlinkFree: true, trustedAncestors: true, writableByOthers: false },
  executable: { ...executable, kind: 'regular-file', owner, mode: 0o500 },
  cwd: { path: cwd, kind: 'directory', owner, mode: 0o500, fixtureInputsOnly: true },
  privateRoot: { path: privateRoot, kind: 'directory', owner, mode: 0o700 },
  home: { path: home, kind: 'directory', owner, mode: 0o700, fresh: true, empty: true, exclusive: true },
} as const

type Pin = string | number | boolean | { readonly [key: string]: Pin }

// Only the host pin controls traversal. Never evaluate candidate accessors,
// coerce a value, or inspect a proxy (including a revoked one).
function matches(value: unknown, pin: Pin): boolean {
  if (typeof pin !== 'object') return value === pin
  if (value === null || typeof value !== 'object' || types.isProxy(value)
    || Object.getPrototypeOf(value) !== Object.prototype || !Object.isFrozen(value)) return false

  const entries = Object.entries(pin)
  if (Reflect.ownKeys(value).length !== entries.length) return false
  return entries.every(([key, expected]) => {
    const field = Object.getOwnPropertyDescriptor(value, key)
    return !!field?.enumerable && Object.hasOwn(field, 'value') && matches(field.value, expected)
  })
}

// No request, ambient environment, reader or dispatch callback is an input.
// The two tokens describe an inert echo fixture, not a verified CLI invocation.
export function planFixtureLaunch(host: FixtureLaunchHost, observations: unknown) {
  if (arguments.length !== 2 || host !== fixtureLaunchHost || !matches(observations, required)) return null

  const env: Readonly<{ HOME: typeof home }> = Object.freeze({ __proto__: null, HOME: home } as const)
  return Object.freeze({
    kind: 'fixture-preflight', executable, cwd, argv: Object.freeze(['echo', 'fixture-ping'] as const), env,
  } as const)
}
