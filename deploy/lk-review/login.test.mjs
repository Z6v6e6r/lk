import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const page = readFileSync(new URL('login.html', import.meta.url), 'utf8')
const script = page.match(/<script>([\s\S]+)<\/script>/)[1]

function mount(status, html = '<!doctype html><html></html>') {
  const field = () => ({ focus() {}, value: 'example' })
  const submit = {}, exit = {}, error = {}, requests = []
  const pass = field(), login = field()
  const header = { hidden: true, querySelector: () => exit }
  const form = { querySelector: () => submit, reset() { pass.value = login.value = '' } }
  const fields = { header, main: {}, form, '#login': login, '#pass': pass, '#error': error }
  const document = {
    querySelector: key => fields[key],
    createElement: () => ({
      focus() {}, setAttribute(key, value) { this[key] = value },
      remove() { delete fields.iframe },
    }),
    body: { append(frame) { fields.iframe = frame } },
  }
  runInNewContext(script, {
    document, window: { addEventListener() {} }, navigator: {}, btoa, AbortController,
    setTimeout() {}, clearTimeout() {},
    async fetch(url, options) {
      requests.push({ url, ...options })
      return { status, headers: { get: () => 'text/html' }, text: async () => html }
    },
  })
  return { fields, pass, exit, error, requests, signIn: () => form.onsubmit({ preventDefault() {} }) }
}

test('Only the review path receives credentials and the frame has an opaque origin', async () => {
  const { signIn, requests, fields, exit, pass } = mount(200)
  await signIn()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/lk/review/cabinet')
  assert.equal(requests[0].credentials, 'omit')
  assert.equal(requests[0].redirect, 'error')
  assert.equal(requests[0].cache, 'no-store')
  assert.equal(fields.iframe.sandbox, 'allow-scripts')
  assert.equal(pass.value, '')
  exit.onclick()
  assert.equal(fields.iframe, undefined)
  assert.equal(fields.header.hidden, true)
})

for (const status of [401, 403, 429, 500, 200]) {
  test('Fail closed on rejection or incomplete HTML (' + status + ')', async () => {
    const { signIn, pass, error, fields } = mount(status, '<!doctype html><html>')
    await signIn()
    assert.equal(fields.iframe, undefined)
    assert.equal(pass.value, '')
    assert.ok(error.textContent)
  })
}
