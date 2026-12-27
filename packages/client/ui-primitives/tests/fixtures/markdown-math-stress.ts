/** Exercise the settled Markdown parser on repeated delimiters in a plain Node process. */
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { Nodes } from 'mdast'
import type {} from '../../src/client/markdown/math.ts'

// The parser imports file type metadata alongside the icon component's styles.
const css = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {}' }
    return nextLoad(url, context)
  },
})
const { parseGfmWithMath } = await import('../../src/client/markdown/parse.ts').finally(() => { css.deregister() })

const openers = [
  '$x ', '$$x$$$ ', '$$$\n', '- $$\n  x\n\n', '> $$\n> x\n\n', 'text\n$$\nx\n\n', '\\(x ', '\\[\nx\n\n',
  '- a\n$$\nx\n\n', '- a\n\\[\nx\n\\[\n', '$\\frac{$ x ', '$$\\frac{$$ ', '$$\n\\frac{\n$$\n\n', '\\(\\frac{\\) ',
]

function containsFormula(node: Nodes): boolean {
  if (node.type === 'math' || node.type === 'inlineMath') return true
  return 'children' in node && node.children.some(containsFormula)
}

for (const opener of openers) {
  const source = opener.repeat(6_400)
  const startedAt = performance.now()
  const document = parseGfmWithMath(source)
  const elapsedMs = performance.now() - startedAt
  const label = JSON.stringify(opener)
  assert.ok(!containsFormula(document), `${label} produced a formula`)
  assert.ok(elapsedMs < 3_000, `${label} took ${elapsedMs.toFixed(0)} ms to parse`)
}
