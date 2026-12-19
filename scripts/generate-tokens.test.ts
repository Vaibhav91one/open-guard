import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { generateTokens } from './generate-tokens'

// Independent source declarations, including the site's split screen aliases.
const darkRule = `@media screen and (prefers-color-scheme:dark){
:root{
  --brand-canvas:var(--brand-dark-canvas);--brand-panel:var(--brand-dark-panel);
  --brand-ink:var(--brand-dark-ink);--brand-muted:var(--brand-dark-muted);
  --brand-accent:var(--brand-dark-accent);--brand-on-accent:var(--brand-dark-on-accent);
  --brand-line:var(--brand-dark-line);--brand-edge:var(--brand-dark-edge);
  --brand-positive:var(--brand-dark-positive);--brand-blocked:var(--brand-dark-blocked);
  --brand-pending:var(--brand-dark-pending);
}
}`
const source = `
:root{
  --brand-light-canvas:#FBF8F1;--brand-light-panel:#FFFDFA;--brand-light-ink:#24272C;
  --brand-light-muted:#535963;--brand-light-accent:#2147BD;--brand-light-on-accent:#FFFFFF;
  --brand-light-line:#D7D1C7;--brand-light-edge:#716C65;--brand-light-positive:#246044;
  --brand-light-blocked:#A32537;--brand-light-pending:#7B5317;
  --brand-dark-canvas:#181A22;--brand-dark-panel:#222630;--brand-dark-ink:#F4F1E8;
  --brand-dark-muted:#CBCBD3;--brand-dark-accent:#A8BAFF;--brand-dark-on-accent:#101637;
  --brand-dark-line:#3B404C;--brand-dark-edge:#8C92A3;--brand-dark-positive:#9BD7B5;
  --brand-dark-blocked:#FFB5BD;--brand-dark-pending:#EACD96;
  --brand-canvas:var(--brand-light-canvas);--brand-panel:var(--brand-light-panel);
  --brand-ink:var(--brand-light-ink);--brand-muted:var(--brand-light-muted);
  --brand-accent:var(--brand-light-accent);--brand-on-accent:var(--brand-light-on-accent);
  --brand-line:var(--brand-light-line);--brand-edge:var(--brand-light-edge);
  --brand-positive:var(--brand-light-positive);--brand-blocked:var(--brand-light-blocked);
  --brand-pending:var(--brand-light-pending);
  --brand-font:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  --brand-size-note:14px;--brand-size-body:16px;--brand-size-subtitle:20px;--brand-size-title:32px;
  --brand-weight-body:400;--brand-weight-label:600;--brand-weight-title:700;
  --brand-track-heading:-.025em;--brand-gap-1:4px;--brand-radius:2px;
}
${darkRule}
:root {
  --og-motion-out:cubic-bezier(.23,1,.32,1);
  --og-press-ms:120ms;--og-confirm-in-ms:180ms;--og-confirm-out-ms:100ms;--og-other:1ms;
}
:root{--brand-light-on-blocked:#FFFFFF;--brand-dark-on-blocked:#181A22;--brand-on-blocked:var(--brand-light-on-blocked)}
@media (prefers-color-scheme: dark) { :root { --brand-on-blocked: var(--brand-dark-on-blocked); } }
/* :root{--brand-dark-accent:#000000} */
body { --brand-radius: 9px; }
`

it('matches the checked-in CSS byte for byte from independent raw input', () => {
  const checkedIn = readFileSync(new URL('../web/src/tokens.generated.css', import.meta.url), 'utf8')
  expect(generateTokens(source)).toBe(checkedIn)
})

it('uses the supplied values and excludes unrelated styles and tokens', () => {
  const css = generateTokens(source.replace('32px', '36px').replace('radius:2px', 'radius:3px'))
  expect(css).toContain('--brand-size-title: 36px;')
  expect(css).toContain('--brand-radius: 3px;')
  expect(css).not.toMatch(/--brand-size-(note|subtitle)|--brand-gap|--og-other|body \{/)
  expect(css.match(/--brand-(light|dark)-[\w-]+:/g)).toHaveLength(24)
  expect(css.match(/--og-[\w-]+:/g)).toHaveLength(4)
})

it.each([
  ['--brand-size-title', '40px'],
  ['--brand-radius', '9px'],
  ['--brand-ink', 'var(--brand-dark-ink)'],
  ['--og-press-ms', '1ms'],
])('rejects earlier !important on %s despite a later normal declaration', (name, value) => {
  expect(() => generateTokens(`:root { ${name}: ${value} !important; }${source}`)).toThrow(name)
})

it('rejects an important dark alias even when another dark rule redeclares it', () => {
  const earlier = '@media (prefers-color-scheme: dark) { :root { --brand-ink: var(--brand-light-ink) !IMPORTANT; } }'
  expect(() => generateTokens(source.replace(darkRule, earlier + darkRule))).toThrow('--brand-ink')
})

it('ignores !important outside the selected tokens and active roots', () => {
  const ignored = `:root { --brand-gap-1: 9px !important; }
    body { --brand-radius: 9px !important; }
    @media print { :root { --brand-ink: red !important; } }`
  expect(generateTokens(source + ignored)).toBe(generateTokens(source))
})

it('requires the dark alias to win over the base alias in source order per color', () => {
  const light = ':root { --brand-ink: var(--brand-light-ink); }'
  const dark = '@media (prefers-color-scheme: dark) { :root { --brand-ink: var(--brand-dark-ink); } }'
  expect(() => generateTokens(darkRule + source.replace(darkRule, ''))).toThrow('--brand-canvas')
  expect(() => generateTokens(source + light)).toThrow('--brand-ink')
  expect(generateTokens(source + light + dark)).toBe(generateTokens(source))
})

it('rejects a winning dark override for a token emitted once for both schemes', () => {
  const dark = '@media (prefers-color-scheme: dark) { :root { --brand-radius: 9px; } }'
  expect(() => generateTokens(source + dark)).toThrow('--brand-radius')
  expect(generateTokens(dark + source)).toBe(generateTokens(source))
})

it('ignores unindented print roots and nested dark preferences, regardless of source order', () => {
  const print = `@media print {
:root { --brand-radius:9px; --brand-dark-accent:#000000; --og-press-ms:1ms; }
@media (prefers-color-scheme: dark) { :root { --brand-accent:var(--brand-light-accent); } }
}`
  const checkedIn = readFileSync(new URL('../web/src/tokens.generated.css', import.meta.url), 'utf8')
  expect(generateTokens(`${print}\n${source}\n${print}`)).toBe(checkedIn)
  expect(() => generateTokens(source.replace('--brand-radius:2px;', '') + print)).toThrow('--brand-radius')
})

it('reads indented top-level roots and only direct aliases of top-level dark media', () => {
  expect(generateTokens(source.replaceAll('\n:root', '\n  :root'))).toBe(generateTokens(source))
  expect(() => generateTokens(source.replace(darkRule, `@media print { ${darkRule} }`))).toThrow('--brand-canvas')
  expect(() => generateTokens(source.replace('screen and', 'print and'))).toThrow('--brand-canvas')
  expect(() => generateTokens(source.replace(darkRule, darkRule.replace(':root', '.sample')))).toThrow('--brand-canvas')
  expect(() => generateTokens(source.replace('var(--brand-dark-accent)', 'var(--brand-light-accent)'))).toThrow('--brand-accent')
  expect(() => generateTokens(source.replace('var(--brand-light-ink)', 'var(--external)'))).toThrow('--brand-ink')
})

it.each([
  ['@media print { :root { --brand-radius:1px }', 'Unclosed block'],
  [':root { --brand-radius:2px; }}', 'Unexpected }'],
  ['/* unfinished', 'Unclosed comment'],
])('rejects malformed CSS: %s', (malformed, reason) => {
  expect(() => generateTokens(source + malformed)).toThrow(reason)
})

it('rejects missing or nonliteral inputs', () => {
  expect(() => generateTokens('')).toThrow('--brand-light-canvas')
  expect(() => generateTokens(source.replace('#A8BAFF', 'var(--external)'))).toThrow('--brand-dark-accent')
  expect(() => generateTokens(source.replace('system-ui', 'url(font)'))).toThrow('--brand-font')
  expect(() => generateTokens(source.replace('radius:2px', 'radius:var(--r)'))).toThrow('--brand-radius')
  expect(() => generateTokens(source.replace('radius:2px', 'radius:2px !important'))).toThrow('--brand-radius')
})

it.each([
  '.,1,.32,1', '0.2.3,1,.32,1', '1.,1,.32,1', '0,1,1', '0,1,1,1,1',
  '0,1e999,1,1', '0,1,1,NaN', '0,1,1,0x1', '-.01,1,1,1', '1.01,1,1,1',
  '0,1,-.01,1', '0,1,1.01,1', '0/**/.2,0,1,1',
])('rejects invalid cubic-bezier(%s)', points => {
  expect(() => generateTokens(source.replace('.23,1,.32,1', points))).toThrow('--og-motion-out')
})

it('allows both x boundaries and finite y overshoot', () => {
  const points = '0, -0.1, 1, +1.2e0'
  expect(generateTokens(source.replace('.23,1,.32,1', points))).toContain(`cubic-bezier(${points})`)
})
