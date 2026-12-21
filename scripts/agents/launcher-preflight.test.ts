import assert from 'node:assert/strict'
import { it } from 'vitest'
import { fixtureLaunchHost as host, planFixtureLaunch } from './launcher-preflight'

// Independent, inert observations. No allocation, stat, environment lookup or CLI probe.
const owner = 'fixture-owner-01'
const home = '/fixture/private/fixture-run-01-attempt-01'
const executable = {
  package: '@future-agi/omega', version: '1.5.0', path: '/fixture/project/node_modules/@future-agi/omega/omega-launch.cjs',
}
const observed = Object.freeze({
  runId: 'fixture-run-01', attemptId: 'attempt-01',
  isolation: Object.freeze({
    status: 'enforced', filesystem: 'read-only-project-and-private-home', network: 'denied',
    subprocesses: 'denied', inheritedHandles: 'none', inheritedEnvironment: 'none',
    credentialAccess: 'denied', globalSkills: 'denied',
  }),
  paths: Object.freeze({ symlinkFree: true, trustedAncestors: true, writableByOthers: false }),
  executable: Object.freeze({ ...executable, kind: 'regular-file', owner, mode: 0o500 }),
  cwd: Object.freeze({ path: '/fixture/project', kind: 'directory', owner, mode: 0o500, fixtureInputsOnly: true }),
  privateRoot: Object.freeze({ path: '/fixture/private', kind: 'directory', owner, mode: 0o700 }),
  home: Object.freeze({ path: home, kind: 'directory', owner, mode: 0o700, fresh: true, empty: true, exclusive: true }),
})

function deny(...candidates: unknown[]) {
  for (const candidate of candidates) assert.equal(planFixtureLaunch(host, candidate), null)
}

const locations = ['executable', 'cwd', 'privateRoot', 'home'] as const
type Section = typeof locations[number] | 'isolation' | 'paths'
function denyChanges(section: Section, ...changes: object[]) {
  for (const change of changes) {
    deny(Object.freeze({ ...observed, [section]: Object.freeze({ ...observed[section], ...change }) }))
  }
}

it('returns only the immutable local echo fixture plan and a prototype-free HOME-only environment', () => {
  const plan = planFixtureLaunch(host, observed)
  assert.ok(plan)
  assert.deepEqual(plan, {
    kind: 'fixture-preflight', executable, cwd: '/fixture/project', argv: ['echo', 'fixture-ping'],
    env: { __proto__: null, HOME: home },
  })
  assert.equal(Object.getPrototypeOf(plan.env), null)
  assert.deepEqual(Reflect.ownKeys(plan.env), ['HOME'])
  assert.notEqual(plan.executable, observed.executable)
  for (const value of [host, plan, plan.executable, plan.argv, plan.env]) assert.ok(Object.isFrozen(value))
  // Planning is deterministic, not a reservation or proof of freshness on reuse.
  assert.deepEqual(planFixtureLaunch(host, observed), plan)
})

it('requires the exact host binding, not a run ID, a copy or a caller-selected allocation', () => {
  for (const identity of [null, undefined, host.runId, {}, Object.freeze({ ...host }), new Proxy(host, {}),
    Object.freeze({ ...host, privateRoot: '/fixture/other' }), Object.freeze({ ...host, owner: 'other' }),
  ]) assert.equal(Reflect.apply(planFixtureLaunch, undefined, [identity, observed]), null)

  for (const field of ['runId', 'attemptId']) {
    for (const id of ['', 'other-01', '.', '..', '../escape', '/absolute', 'a/b', 'a\\b', 'x\0', 'x\n', 'x'.repeat(4096)]) {
      deny(Object.freeze({ ...observed, [field]: id }))
      const copy = Object.freeze({ ...host, [field]: id })
      assert.equal(Reflect.apply(planFixtureLaunch, undefined, [copy, observed]), null)
    }
  }
})

it('does not substitute a clean HOME or available facilities for enforced isolation observations', () => {
  deny(Object.freeze({ home: observed.home }), Object.freeze({ ...observed, isolation: true }))
  denyChanges('isolation', { status: 'available' }, { status: 'requested' }, { filesystem: 'home-only' },
    { network: 'unknown' }, { subprocesses: 'allowed' }, { inheritedHandles: 'open' },
    { inheritedEnvironment: 'filtered' }, { credentialAccess: 'allowed' }, { globalSkills: 'enabled' })
  denyChanges('home', { fresh: false }, { empty: false }, { exclusive: false })
  denyChanges('cwd', { fixtureInputsOnly: false })
})

it('pins the local package, version, exact locations, kinds, owners and private permissions', () => {
  denyChanges('executable', { package: 'omega' }, { version: '1.5.1' }, { version: '1.5.0 ' },
    { path: 'omega' }, { path: '/fixture/project/node_modules/.bin/omega' }, { kind: 'directory' }, { mode: 0o400 })
  denyChanges('paths', { symlinkFree: false }, { trustedAncestors: false }, { writableByOthers: true })
  for (const location of locations) {
    const { path } = observed[location]
    denyChanges(location, { kind: 'symlink' }, { owner: 'other' }, { mode: 0o755 }, { mode: 0o777 })
    if (location !== 'executable') denyChanges(location, { kind: 'regular-file' })
    for (const other of ['', '/', '.', '~', '../other', '/fixture/other', '/fixture/project-old', `${path}/..`,
      `${path}/.`, `${path}/`, `${path}\0`, `${path}\n`, path.replace('/fixture/', '/fixture//'), 'C:\\fake',
    ]) denyChanges(location, { path: other })
  }
})

it('requires every observation and refuses extensions, including hidden or symbolic fields', () => {
  function omissions(record: object) {
    return Object.keys(record).map(key => Object.freeze(Object.fromEntries(
      Object.entries(record).filter(([name]) => key !== name),
    )))
  }
  deny(...omissions(observed), Object.freeze({ ...observed, [Symbol('extra')]: true }),
    Object.freeze(Object.defineProperty({ ...observed }, 'extra', { value: undefined })))
  for (const section of ['isolation', 'paths', ...locations] as const) {
    for (const incomplete of omissions(observed[section])) deny(Object.freeze({ ...observed, [section]: incomplete }))
    denyChanges(section, { extra: undefined }, { [Symbol('extra')]: true }, { ['__proto__']: {} })
  }
})

it('rejects even apparently safe argv or environment overrides, without emitting partial plans', () => {
  for (const override of [
    { argv: Object.freeze(['echo', 'fixture-ping']) }, { argv: ['echo', 'other'] }, { argv: ['live'] },
    { argv: ['echo', 'fixture-ping', '--extra'] }, { shell: true }, { provider: 'other' },
    { env: Object.freeze({ HOME: home }) }, { env: { HOME: '/fixture/ambient', UNKNOWN: 'fake' } },
    { HOME: home }, { inheritEnv: true }, { env: undefined },
  ]) {
    deny(Object.freeze({ ...observed, ...override }))
    denyChanges('executable', override)
    assert.equal(Reflect.apply(planFixtureLaunch, undefined, [host, observed, override]), null)
  }
})

it('rejects malformed, mutable or inherited data without invoking accessors, coercion or proxy traps', () => {
  const calls: string[] = []
  function get(): never { calls.push('read'); throw new Error('unexpected read') }
  function set(): never { calls.push('write'); throw new Error('unexpected write') }
  const traps = { get, set, getPrototypeOf: get, isExtensible: get, ownKeys: get, getOwnPropertyDescriptor: get,
    defineProperty: set, deleteProperty: set, preventExtensions: set, setPrototypeOf: set }
  const revoked = Proxy.revocable(observed.home, {})
  revoked.revoke()
  const cycle: { home?: unknown } = { ...observed }
  cycle.home = cycle
  deny(null, undefined, true, 'fixture', Object.freeze([]), { ...observed }, Object.seal({ ...observed }),
    Object.freeze({ ...observed, home: { ...observed.home } }), Object.freeze(cycle),
    Object.freeze(Object.assign(Object.create({ env: 'inherited' }), observed)),
    Object.freeze(Object.defineProperty({ ...observed }, 'runId', { enumerable: false })),
    Object.freeze(Object.defineProperty({ ...observed }, 'home', { get, set })),
    Object.freeze({ ...observed, home: Object.freeze(Object.defineProperty({ ...observed.home }, 'path', { get, set })) }),
    Object.freeze(Object.defineProperty({ ...observed }, 'env', { get, set })),
    new Proxy(observed, traps), Object.freeze({ ...observed, home: new Proxy(observed.home, traps) }),
    Object.freeze({ ...observed, home: revoked.proxy }))
  denyChanges('home', { path: Object.freeze({ toString: get, [Symbol.toPrimitive]: get }) },
    { mode: '0700' }, { fresh: 1 }, { owner: null })
  assert.equal(Reflect.apply(planFixtureLaunch, undefined, [new Proxy(host, traps), observed]), null)
  assert.deepEqual(calls, [])
})

it('never consults the caller environment or dispatches injected effects on success or denial', () => {
  const calls: string[] = []
  const forbidden = (name: string) => (): never => { calls.push(name); throw new Error(name) }
  const effects = {
    readFixture: forbidden('reader'), liveProvider: forbidden('provider'), runAgent: forbidden('agent'),
    launch: forbidden('launch'), mkdir: forbidden('mkdir'), inspectHome: forbidden('home'),
    lookupCredential: forbidden('credential'), connect: forbidden('network'),
  }
  const env = new Proxy(Object.freeze({
    HOME: '/fixture/ambient', PATH: '/fixture/other', NODE_OPTIONS: 'fake', GITHUB_TOKEN: 'fake',
    OPENAI_API_KEY: 'fake', UNKNOWN: 'fake',
  }), {
    get: forbidden('env read'), has: forbidden('env lookup'), ownKeys: forbidden('env enumeration'),
    getOwnPropertyDescriptor: forbidden('env descriptor'), set: forbidden('env write'),
    defineProperty: forbidden('env define'), deleteProperty: forbidden('env delete'),
  })
  const caller = Object.freeze({
    get env() { calls.push('ambient environment'); return env },
    ...effects, planFixtureLaunch,
  })
  const plan = caller.planFixtureLaunch(host, observed)
  assert.ok(plan)
  assert.deepEqual(plan.env, { __proto__: null, HOME: home })
  assert.equal(caller.planFixtureLaunch(host, Object.freeze({ ...observed, env })), null)
  for (const [key, effect] of Object.entries(effects)) {
    deny(Object.freeze({ ...observed, [key]: effect }))
    assert.equal(Reflect.apply(planFixtureLaunch, caller, [host, observed, effect]), null)
  }
  assert.deepEqual(calls, [])
})
