// Supabase branch of changeOwnPassword, with a stubbed auth client.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const js = ts.transpileModule(readFileSync(new URL('../src/lib/changePassword.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function setup({ signIn = null, update = null, sessionUser = { id: 'u', email: 'u@x' }, others = async () => ({}) } = {}) {
  const calls = []
  const auth = {
    getSession: async () => ({ data: { session: sessionUser && { user: sessionUser } } }),
    signInWithPassword: async (input) => { calls.push(['signIn', input]); return { error: signIn } },
    updateUser: async (input) => { calls.push(['update', input]); return { error: update } },
    signOut: (input) => { calls.push(['signOut', input]); return others() },
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', js)(() => ({ supabase: { auth }, shouldUseLanApi: () => false }), module, module.exports)
  return { ...module.exports, calls }
}
const user = { id: 'u' }
let t = setup()
await t.changeOwnPassword(user, 'old123', 'new123')
assert.deepEqual(t.calls, [['signIn', { email: 'u@x', password: 'old123' }], ['update', { password: 'new123' }], ['signOut', { scope: 'others' }]])
t = setup({ signIn: { code: 'invalid_credentials', message: 'Invalid login credentials' } })
await assert.rejects(t.changeOwnPassword(user, 'bad', 'new123'), /hiện tại không đúng/)
assert.equal(t.calls.length, 1, 'Wrong current password never reaches the update')
await assert.rejects(setup({ update: { code: 'weak_password', message: '' } }).changeOwnPassword(user, 'old123', 'new123'), /dễ đoán/)
await assert.rejects(setup({ sessionUser: null }).changeOwnPassword(user, 'old123', 'new123'), /hết hạn/)
await assert.rejects(setup({ sessionUser: { id: 'other', email: 'o@x' } }).changeOwnPassword(user, 'old123', 'new123'), /hết hạn/)
await setup({ others: async () => { throw new Error('offline') } }).changeOwnPassword(user, 'old123', 'new123')
assert.equal(t.newPasswordError('old123', 'new123', 'new123'), '')
for (const args of [['', 'new123', 'new123'], ['old123', 'new', 'new'], ['old123', ' new123', ' new123'], ['old123', 'old123', 'old123'], ['old123', 'new123', 'new124']]) assert.ok(t.newPasswordError(...args))
console.log('CHANGE_PASSWORD_OK')
