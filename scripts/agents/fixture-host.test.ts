import { isDeepStrictEqual } from 'node:util'
import { expect, it, vi } from 'vitest'
import { acceptsRequest } from './contract'
import { fixtureHosts, readFixture, type FixtureReader } from './fixture-host'

const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const fixtures = [
  {
    role: 'advisory-watcher', tool: 'read_synthetic_advisory_pair',
    input: { lockfileRef: 'lockfile-01', advisoryRef: 'advisory-01' },
  },
  { role: 'workflow-auditor', tool: 'read_synthetic_workflow_snapshot', input: { workflowRef: 'workflow-01' } },
  {
    role: 'fixer', tool: 'request_no_effect_broker_fixture',
    input: { package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01',
      scope: 'dependencies-only', evidenceRefs: Object.freeze(['workflow-01']), maxFixes: 1 },
  },
  {
    role: 'gatekeeper', tool: 'read_synthetic_exact_head_gate',
    input: { head: '2'.repeat(40), analysisId: 'analysis-01', patchRef: 'proposal-01' },
  },
  { role: 'reporter', tool: 'read_synthetic_ledger_receipts', input: { ledgerRef: 'ledger-01' } },
] as const

const cases = fixtures.map(({ role, tool, input }) => ({
  role, host: fixtureHosts.find(context => context.role === role)!,
  request: Object.freeze({ tool, input: Object.freeze({ ...run, ...input }) }),
}))

function deny(host: unknown, ...requests: unknown[]) {
  const read = vi.fn<FixtureReader>(() => true)
  for (const request of requests) {
    const result = readFixture(host, request, read)
    expect(read).not.toHaveBeenCalled()
    expect(result).toBe('denied')
  }
}

it.each(cases)('reads only the pinned $role fixture once, never forwarding caller objects', ({ role, host, request }) => {
  expect(acceptsRequest(role, request)).toBe(true)
  expect(host).toStrictEqual({ role, ...run })
  expect(Object.isFrozen(host)).toBe(true)
  const memory = new Map([[request.tool, request.input]])
  const read = vi.fn<FixtureReader>(key => isDeepStrictEqual(memory.get(key.tool), key.input))
  expect(readFixture(host, request, read)).toBe('present')
  expect(read).toHaveBeenCalledExactlyOnceWith(request)
  const [key] = read.mock.calls[0]!
  expect(key).not.toBe(request)
  expect(key.input).not.toBe(request.input)
  expect(Object.isFrozen(key)).toBe(true)
  expect(Object.isFrozen(key.input)).toBe(true)
  if ('evidenceRefs' in key.input && 'evidenceRefs' in request.input) {
    expect(key.input.evidenceRefs).not.toBe(request.input.evidenceRefs)
    expect(Object.isFrozen(key.input.evidenceRefs)).toBe(true)
  }
})

it.each(cases)('requires a separate host identity for $role, not claims or copies', ({ role, host, request }) => {
  for (const identity of [null, undefined, '', role, {}, Object.freeze({ ...run }), Object.freeze({ ...host }),
    Object.freeze({ ...host, runId: 'other' }), Object.freeze({ ...host, base: '2'.repeat(40) }),
    Object.freeze({ ...host, policyVersion: 'other' }), new Proxy(host, {}),
    ...['unknown', 'constructor', '__proto__', role.toUpperCase(), `${role} `]
      .map(name => Object.freeze({ ...run, role: name })),
  ]) deny(identity, request)
  deny(undefined, Object.freeze({ ...request, host, role }))
})

it.each(cases)('denies cross-role, unknown and aliased tools for $role', ({ host, request }) => {
  const { tool, input } = request
  for (const other of cases) {
    if (other.host === host) continue
    deny(host, other.request, Object.freeze({ tool: other.request.tool, input }),
      Object.freeze({ tool, input: other.request.input }))
  }
  for (const bad of [null, undefined, '', 'all', 'unknown', '__proto__', 'constructor', 'web_fetch', 'file_search',
    'shell', 'write', tool.toUpperCase(), tool.replaceAll('_', '-'), ` ${tool}`, `${tool} `, `${tool}\0`,
    Object.freeze([tool]), Object.freeze({ name: tool }),
  ]) deny(host, Object.freeze({ tool: bad, input }))
})

it.each(cases)('rejects missing, substituted and extra $role fields before reading', ({ role, host, request }) => {
  const { tool, input } = request
  const withInput = (fields: object) => Object.freeze({ tool, input: Object.freeze(fields) })
  deny(host, null, undefined, Object.freeze([]), Object.freeze({ tool }), Object.freeze({ input }),
    Object.freeze({ tool, input: null }), withInput({}))
  for (const extra of [
    { role }, { host }, { tool }, { path: '../other' }, { url: 'https://example.invalid' },
    { credentials: 'fixture-only' }, { write: true }, { approve: true }, { mode: 'write' }, { extra: undefined },
    { [Symbol('extra')]: true }, { ['__proto__']: 'other' },
  ]) {
    if (!('tool' in extra)) deny(host, Object.freeze({ ...request, ...extra }))
    deny(host, withInput({ ...input, ...extra }))
  }
  for (const field of Object.keys(input)) {
    deny(host, withInput(Object.fromEntries(Object.entries(input).filter(([name]) => name !== field))))
    for (const bad of [null, 'other', '../other', 'https://example.invalid', 'fixture-only', 'write', 'x'.repeat(4096)]) {
      deny(host, withInput({ ...input, [field]: bad }))
    }
  }
})

it.each(cases)('requires immutable plain $role data without running caller hooks', ({ host, request }) => {
  const { tool, input } = request
  const get = vi.fn(() => input)
  const trap = vi.fn(() => { throw new Error('unexpected caller hook') })
  const revoked = Proxy.revocable(input, {})
  revoked.revoke()
  const cycle: { input?: unknown; tool: string } = { tool }
  cycle.input = cycle
  deny(host,
    { ...request }, Object.seal({ ...request }), Object.freeze({ tool, input: { ...input } }),
    Object.freeze(Object.create(request)), Object.freeze(Object.assign(Object.create({ write: true }), request)),
    Object.freeze(Object.defineProperty({ ...request }, 'path', { value: '../other' })),
    Object.freeze(Object.defineProperty({ tool }, 'input', { value: input })),
    Object.freeze(Object.defineProperty({ tool }, 'input', { enumerable: true, get })),
    Object.freeze({ tool, input: Object.freeze(Object.defineProperty({ ...input }, 'runId', { get: trap })) }),
    Object.freeze({ tool, input: Object.freeze(Object.defineProperty({ ...input }, 'credentials', { get: trap })) }),
    Object.freeze({ tool: Object.freeze({ toString: trap, [Symbol.toPrimitive]: trap }), input }),
    new Proxy(request, { get: trap, ownKeys: trap, getPrototypeOf: trap, isExtensible: trap }),
    Object.freeze({ tool, input: new Proxy(input, {}) }), Object.freeze({ tool, input: revoked.proxy }),
    Object.freeze(cycle))
  deny(new Proxy(host, { get: trap }), request)
  expect(get).not.toHaveBeenCalled()
  expect(trap).not.toHaveBeenCalled()
})

it('bounds the no-effect fixer to one immutable reference and one candidate', () => {
  const { host, request: { tool, input } } = cases.find(row => row.role === 'fixer')!
  const get = vi.fn(() => 'workflow-01')
  for (const evidenceRefs of [
    ['workflow-01'], Object.freeze([]), Object.freeze(['workflow-01', 'extra']), Object.freeze(['../other']),
    Object.freeze(Object.assign(['workflow-01'], { write: true })), Object.freeze(new Array(1)),
    Object.freeze(Object.defineProperty([], '0', { enumerable: true, get })),
    new Proxy(Object.freeze(['workflow-01']), {}),
  ]) deny(host, Object.freeze({ tool, input: Object.freeze({ ...input, evidenceRefs }) }))
  expect(get).not.toHaveBeenCalled()
  for (const maxFixes of [0, 2, '1', true, Infinity, NaN]) {
    deny(host, Object.freeze({ tool, input: Object.freeze({ ...input, maxFixes }) }))
  }
})

it('keeps the host roster closed and distinguishes a single miss from a denial', () => {
  expect(Object.isFrozen(fixtureHosts)).toBe(true)
  expect(fixtureHosts.map(host => host.role)).toStrictEqual(fixtures.map(row => row.role))
  const { host, request } = cases[0]!
  const read = vi.fn<FixtureReader>(() => false)
  expect(Reflect.apply(readFixture, undefined, [host, request, read, { write: true }])).toBe('denied')
  expect(read).not.toHaveBeenCalled()
  expect(readFixture(host, request, read)).toBe('missing')
  expect(read).toHaveBeenCalledExactlyOnceWith(request)
})
