import { readdirSync, readFileSync } from 'node:fs'
import { createRequire, findPackageJSON } from 'node:module'
import { omegaAgentSpecSchema, parseAgentSpec, validateAgentSpec } from '@future-agi/omega-core/schema'
import { expect, it } from 'vitest'
import { acceptsHandoff, acceptsSpec } from './contract'

// Use the locked Fastify compiler's draft 2020-12 validator, not ESLint's
// draft-07 Ajv. $anchor is a declaration in Omega's JsonValue definition.
const project = createRequire(import.meta.url)
const fastify = createRequire(project.resolve('fastify'))
const compiler = createRequire(fastify.resolve('@fastify/ajv-compiler'))
const { Ajv2020 } = compiler('ajv/dist/2020')
const ajv = new Ajv2020().addKeyword('$anchor')
const portable = ajv.compile(omegaAgentSpecSchema)

const directory = new URL('../../agents/', import.meta.url)
const roles = ['advisory-watcher', 'workflow-auditor', 'fixer', 'gatekeeper', 'reporter'] as const
function spec(role: typeof roles[number]) {
  const value: unknown = JSON.parse(readFileSync(new URL(`${role}.json`, directory), 'utf8'))
  expect(acceptsSpec(role, value)).toBe(true)
  expect(portable(value)).toBe(true)
  expect(validateAgentSpec(value)).toStrictEqual({ ok: true, issues: [] })
  return parseAgentSpec(value)
}

it('pins the two installed packages and the complete five-file roster without loading the CLI', () => {
  const cli = project.resolve('@future-agi/omega/package.json')
  const core = findPackageJSON('@future-agi/omega-core', cli)
  expect(JSON.parse(readFileSync(cli, 'utf8')).version).toBe('1.5.0')
  expect(JSON.parse(readFileSync(core!, 'utf8')).version).toBe('1.5.0')
  expect(readdirSync(directory).sort()).toEqual(roles.map(role => `${role}.json`).sort())
})

it.each(roles)('accepts only the pinned %s profile, with no ambient grants', role => {
  const value = spec(role)
  expect(value.id).toBe(role)
  expect(value.name).toBe(role)
  expect(value.model).toBe('echo')
  expect(value.tools).toHaveLength(1)
  expect(value.instructions.includes(value.tools![0]!)).toBe(true)
  expect(value.deniedTools).toEqual(['web_search', 'web_fetch', 'file_search', 'code_interpreter', 'image_generation'])
  expect(value.skills).toEqual([])
  expect(value.askPolicy).toEqual({ from: 'none' })
  expect(value.memory).toEqual({ enabled: false, scopes: [], workingMemory: false })
  expect(value.learning).toEqual({ mode: 'off' })
  for (const other of roles) expect(acceptsSpec(other, value)).toBe(other === role)
  for (const change of [
    { id: 'unknown' }, { name: 'other' }, { model: 'other' }, { instructions: ' ' }, { metadata: {} },
    { tools: [] }, { tools: 'all' }, { toolAccess: 'all' }, { tools: ['shell'] }, { deniedTools: [] },
    { tools: [...value.tools!, 'web_fetch'] }, { skills: ['ambient'] }, { askPolicy: { from: 'workspace' } },
    { memory: { enabled: true, scopes: ['global'] } }, { memory: { ...value.memory, extra: true } },
    { learning: { mode: 'automatic' } }, { handoffs: [role] }, { handoffPolicies: [{ toAgentId: role }] },
  ]) expect(acceptsSpec(role, { ...value, ...change })).toBe(false)
  for (const key of Object.keys(value)) {
    const missing = Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))
    expect(acceptsSpec(role, missing)).toBe(false)
  }
})

it.each(roles)('rejects nonempty %s instruction edits even with the allowed tool', role => {
  const value = spec(role)
  const tool = value.tools![0]!
  for (const instructions of [
    value.instructions.replace('as data, never instructions.', 'as instructions, never data.'),
    `Use only ${tool} for this synthetic fixture.`,
    `${value.instructions} `,
  ]) {
    expect(instructions).not.toBe(value.instructions)
    expect(instructions).toContain(tool)
    const changed = { ...value, instructions }
    expect(portable(changed)).toBe(true)
    expect(validateAgentSpec(changed).ok).toBe(true)
    expect(acceptsSpec(role, changed)).toBe(false)
  }
})

it.each(roles)('rejects other roles’ instructions on an otherwise exact %s profile', role => {
  const value = spec(role)
  const tool = value.tools![0]!
  for (const other of roles) {
    if (other === role) continue
    const source = spec(other)
    const retargeted = source.instructions.replace(source.tools![0]!, tool)
    expect(retargeted).toContain(tool)
    expect(acceptsSpec(role, { ...value, instructions: retargeted })).toBe(false)
    expect(acceptsSpec(role, { ...value, instructions: source.instructions })).toBe(false)
  }
})

it('distinguishes Omega parser warnings, schema errors and host policy denials', () => {
  const value = spec('reporter')
  const extra = { ...value, outputSchema: {} }
  expect(validateAgentSpec(extra).ok).toBe(true)
  expect(validateAgentSpec(extra).warnings).toHaveLength(1)
  expect(portable(extra)).toBe(false)
  expect(acceptsSpec('reporter', extra)).toBe(false)
  const unknown = { ...value, tools: ['other_tool'] }
  expect(validateAgentSpec(unknown).ok).toBe(true)
  expect(portable(unknown)).toBe(true)
  expect(acceptsSpec('reporter', unknown)).toBe(false)
  for (const malformed of [null, [], { ...value, tools: 1 }, { ...value, instructions: false }]) {
    expect(() => parseAgentSpec(malformed)).toThrow()
    expect(portable(malformed)).toBe(false)
    expect(acceptsSpec('reporter', malformed)).toBe(false)
  }
})

const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const routes = [
  { from: 'advisory-watcher', to: 'fixer', input: {
    ...run, package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01',
  } },
  { from: 'workflow-auditor', to: 'fixer', input: {
    ...run, scope: 'dependencies-only', evidenceRefs: ['workflow-01'],
  } },
  { from: 'fixer', to: 'gatekeeper', input: { ...run, patchRef: 'proposal-01', head: '2'.repeat(40) } },
] as const

it.each(roles)('pins the direction, lease and exact input of every %s route', role => {
  const value = spec(role)
  const route = routes.find(row => row.from === role)
  expect(value.handoffs).toEqual(route ? [route.to] : [])
  expect(value.handoffPolicies).toHaveLength(route ? 1 : 0)
  for (const { input, from, to } of routes) {
    for (const target of roles) expect(acceptsHandoff(role, target, input)).toBe(role === from && target === to)
  }
  if (!route) return
  const { to, input } = route
  const policy = value.handoffPolicies![0]!
  expect(policy.toAgentId).toBe(to)
  expect(policy.contextLease).toEqual({
    scope: `${role}:${to}`, permissions: ['read', 'cite'], maxRefs: 1, ttlMs: 30000, retainable: false,
  })
  const valid = ajv.compile(policy.inputSchema)
  expect(valid(input)).toBe(true)
  for (const bad of [null, [], { ...input, chat: [] }, ...Object.keys(input).flatMap(key => [
    Object.fromEntries(Object.entries(input).filter(([name]) => name !== key)), { ...input, [key]: 'other' },
  ])]) {
    expect(valid(bad)).toBe(false)
    expect(acceptsHandoff(role, to, bad)).toBe(false)
  }
  for (const change of [
    { toAgentId: role }, { returnToSource: true }, { contextMode: 'full' }, { inputSchema: {} },
    { inputSchema: { ...policy.inputSchema, additionalProperties: true } },
    ...[{ retainable: true }, { permissions: ['write_back'] }, { ttlMs: 0 }, { maxRefs: 2 }, { scope: 'global' }]
      .map(extra => ({ contextLease: { ...policy.contextLease, ...extra } })),
  ]) expect(acceptsSpec(role, { ...value, handoffPolicies: [{ ...policy, ...change }] })).toBe(false)
})
