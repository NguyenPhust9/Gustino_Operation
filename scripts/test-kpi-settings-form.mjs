import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

// Execute the actual component with a small hook scheduler to exercise form actions.
let slots = [], cursor = 0, effects = [], changed = false
const hooks = {
  useState(initial) {
    const i = cursor++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], (value) => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; changed = true } }]
  },
  useEffect(effect, deps) {
    const i = cursor++
    if (!slots[i] || deps.some((value, j) => !Object.is(value, slots[i][j]))) { slots[i] = deps; effects.push(effect) }
  },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}
let snapshot = { available: true, revision: 1 }
const positions = ['pg_part_time', 'pg_full_time', 'shift_leader']
let serverRows = positions.map((position) => ({ branchId: 'a', position, weekdayTarget: 500000, weekendTarget: 650000, monthlyTarget: 13900000 }))
let saveError = '', writes = 0
const code = ts.transpileModule(readFileSync(new URL('../src/components/KpiSettingsPanel.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const mocks = {
  react: hooks, 'react/jsx-runtime': jsx,
  '../lib/commission': { branchPositionKpis: (branchId) => serverRows.map((row) => ({ ...row, branchId })) },
  '../lib/kpiSettings': { getKpiSettingsSnapshot: () => snapshot, subscribeKpiSettings: () => () => {}, KPI_SETUP_MESSAGE: 'Setup required',
    savePositionKpis: async (_user, _branch, rows) => { writes++; if (saveError) throw new Error(saveError); serverRows = rows; snapshot = { ...snapshot, revision: snapshot.revision + 1 } },
  },
}
const module = { exports: {} }
new Function('require', 'module', 'exports', code)((name) => mocks[name] || {}, module, module.exports)
const { KpiSettingsPanel } = module.exports
let props = { user: { role: 'admin' }, branches: [] }
let tree
function render() {
  let loops = 0
  do {
    changed = false; cursor = 0; effects = []
    tree = KpiSettingsPanel(props)
    effects.forEach((effect) => effect())
    if (++loops > 15) throw new Error('Render loop')
  } while (changed)
  return tree
}
function all(node = tree) {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap((child) => all(child))
  return [node, ...all(node.props?.children ?? null)]
}
const get = (type, filter = () => true) => all().find((node) => node.type === type && filter(node))
render()
assert.equal(get('select').props.value, '')
props = { ...props, branches: [{ id: 'a', name: 'Branch A' }, { id: 'b', name: 'Branch B' }] }
render()
assert.equal(get('select').props.value, 'a', 'Asynchronously loaded branches must select first available branch')
assert.equal(all().filter((node) => node.type === 'input').length, 9)
get('input').props.onChange({ target: { value: '900000' } }); render()
assert.equal(get('select').props.disabled, true, 'Unsaved edits cannot silently switch branches')
snapshot = { ...snapshot, revision: snapshot.revision + 1 }; render()
assert.equal(get('input').props.value, '900000', 'Background refresh preserves dirty input')
get('input').props.onChange({ target: { value: '1.5' } }); render()
await tree.props.onSubmit({ preventDefault() {} }); render()
assert.equal(writes, 0, 'Invalid numeric draft stays on client')
assert.ok(get('p', (node) => node.props.role === 'alert'))
get('input').props.onChange({ target: { value: '900000' } }); render()
saveError = 'write failed'
await tree.props.onSubmit({ preventDefault() {} }); render()
assert.equal(get('input').props.value, '900000', 'Server failure preserves editable draft')
assert.equal(get('select').props.disabled, true)
saveError = ''
await tree.props.onSubmit({ preventDefault() {} }); render()
assert.equal(get('input').props.value, '900000')
assert.equal(get('select').props.disabled, false)
assert.ok(get('p', (node) => node.props.role === 'status'))
get('select').props.onChange({ target: { value: 'b' } }); render()
assert.equal(get('select').props.value, 'b')
snapshot = { ...snapshot, available: false }; render()
assert.ok(all().filter((node) => node.type === 'fieldset').every((node) => node.props.disabled))
props = { ...props, user: { role: 'manager' } }; render()
assert.equal(tree, null, 'Editor must not render for manager')
console.log('KPI_SETTINGS_FORM_OK')
