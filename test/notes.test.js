'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { kOptions } = require('fastify/lib/symbols')
const { AJV_CUSTOM_OPTIONS, assessBody, build } = require('../notes-app')

const root = path.join(__dirname, '..')

function appFor (t, opts) {
  const app = build(opts)
  t.after(() => app.close())
  assert.equal(app.server.listening, false)
  return app
}

async function snapshot (app) {
  const res = await app.inject({ method: 'GET', url: '/notes/n1' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers.etag, `"v${res.json().version}"`)
  return { body: res.json(), etag: res.headers.etag }
}

async function putRaw (app, spec) {
  const headers = { 'content-type': spec.contentType || 'application/json' }
  if (Object.hasOwn(spec, 'etag')) headers['if-match'] = spec.etag
  return app.inject({
    method: 'PUT',
    url: spec.url || '/notes/n1',
    headers,
    payload: spec.payload
  })
}

async function expectRejected (app, spec, status, category) {
  const before = await snapshot(app)
  const res = await putRaw(app, spec)
  assert.equal(res.statusCode, status)
  assert.deepEqual(res.json(), { error: category })
  if (spec.sentinel) assert.equal(res.body.includes(spec.sentinel), false)
  const after = await snapshot(app)
  assert.deepEqual(after, before)
  assert.equal(app.server.listening, false)
  return res
}

async function staleWriteSequence (app) {
  const first = await putRaw(app, { etag: '"v1"', payload: JSON.stringify({ text: 'changed' }) })
  assert.equal(first.statusCode, 200)
  assert.deepEqual(first.json(), { id: 'n1', text: 'changed', version: 2 })
  assert.equal(first.headers.etag, '"v2"')
  const stale = await putRaw(app, { etag: '"v1"', payload: JSON.stringify({ text: 'overwrite' }) })
  assert.equal(stale.statusCode, 412)
  assert.deepEqual(stale.json(), { error: 'precondition_failed' })
  const after = await snapshot(app)
  assert.deepEqual(after.body, { id: 'n1', text: 'changed', version: 2 })
  assert.equal(after.etag, '"v2"')
}

const cases = [
  ['missing If-Match', { payload: '{"text":"changed"}' }, 428, 'precondition_required'],
  ['weak tag', { etag: 'W/"v1"', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['wildcard tag', { etag: '*', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['etag list', { etag: '"v1", "v2"', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['compact etag list', { etag: '"v1","v2"', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['unquoted tag', { etag: 'v1', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['blank tag', { etag: '', payload: '{"text":"changed"}' }, 412, 'precondition_failed'],
  ['empty text', { etag: '"v1"', payload: '{"text":""}' }, 400, 'invalid_body'],
  ['non-string text', { etag: '"v1"', payload: '{"text":12}' }, 400, 'invalid_body'],
  ['unknown property', { etag: '"v1"', payload: '{"text":"ok","extra":1}' }, 400, 'invalid_body'],
  ['extra key plus numeric text', {
    etag: '"v1"',
    payload: '{"text":12,"extra":true,"marker":"SENTINEL_INPUT_9f3a"}',
    sentinel: 'SENTINEL_INPUT_9f3a'
  }, 400, 'invalid_body'],
  ['array body', { etag: '"v1"', payload: '["changed"]' }, 400, 'invalid_body'],
  ['null body', { etag: '"v1"', payload: 'null' }, 400, 'invalid_body'],
  ['number body', { etag: '"v1"', payload: '12' }, 400, 'invalid_body'],
  ['boolean body', { etag: '"v1"', payload: 'true' }, 400, 'invalid_body'],
  ['81 utf-16 units', { etag: '"v1"', payload: JSON.stringify({ text: 'a'.repeat(81) }) }, 400, 'invalid_body'],
  ['unknown id missing header', { url: '/notes/missing', payload: '{"text":"changed"}' }, 404, 'not_found'],
  ['unknown id invalid body', { url: '/notes/missing', etag: '"v1"', payload: '{"text":12}' }, 404, 'not_found'],
  ['missing header plus invalid body', { payload: '{"text":""}' }, 428, 'precondition_required'],
  ['matching tag plus invalid body', { etag: '"v1"', payload: '{"text":""}' }, 400, 'invalid_body'],
  ['malformed json', {
    etag: '"v1"',
    payload: '{"text":SENTINEL_INPUT_9f3a',
    sentinel: 'SENTINEL_INPUT_9f3a'
  }, 400, 'malformed_json'],
  ['malformed json beats missing header', { payload: '{"text":' }, 400, 'malformed_json'],
  ['malformed json on unknown id', { url: '/notes/missing', payload: '{"text":' }, 400, 'malformed_json'],
  ['unsupported media type', {
    etag: '"v1"',
    contentType: 'text/plain',
    payload: 'SENTINEL_INPUT_9f3a',
    sentinel: 'SENTINEL_INPUT_9f3a'
  }, 415, 'unsupported_media_type'],
  ['unsupported media type beats missing header', {
    contentType: 'text/plain',
    payload: 'changed'
  }, 415, 'unsupported_media_type'],
  ['empty json body', { etag: '"v1"', payload: '' }, 400, 'malformed_json']
]

for (const [name, spec, status, category] of cases) {
  test(name, async (t) => {
    const app = appFor(t)
    await expectRejected(app, spec, status, category)
  })
}

test('GET returns the single fixture and its quoted etag', async (t) => {
  const app = appFor(t)
  const res = await app.inject({ method: 'GET', url: '/notes/n1' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { id: 'n1', text: 'initial', version: 1 })
  assert.equal(res.headers.etag, '"v1"')
  assert.equal(app.server.listening, false)
})

test('unknown note GET is a redacted 404', async (t) => {
  const app = appFor(t)
  const before = await snapshot(app)
  const res = await app.inject({ method: 'GET', url: '/notes/missing' })
  assert.equal(res.statusCode, 404)
  assert.deepEqual(res.json(), { error: 'not_found' })
  assert.equal(res.body.includes('missing'), false)
  assert.deepEqual(await snapshot(app), before)
})

test('matching if-match updates once and a stale repeat does not', async (t) => {
  const app = appFor(t)
  await staleWriteSequence(app)
})

test('stale tag plus invalid body stays 412 and does not change state', async (t) => {
  const app = appFor(t)
  const updated = await putRaw(app, { etag: '"v1"', payload: JSON.stringify({ text: 'changed' }) })
  assert.equal(updated.statusCode, 200)
  await expectRejected(app, { etag: '"v1"', payload: '{"text":12}' }, 412, 'precondition_failed')
  const after = await snapshot(app)
  assert.deepEqual(after.body, { id: 'n1', text: 'changed', version: 2 })
})

test('80 utf-16 units are stored unchanged', async (t) => {
  const app = appFor(t)
  const text = 'a'.repeat(80)
  const res = await putRaw(app, { etag: '"v1"', payload: JSON.stringify({ text }) })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { id: 'n1', text, version: 2 })
  assert.equal(res.headers.etag, '"v2"')
  assert.equal(res.json().text.length, 80)
})

test('emoji length uses utf-16 code units', async (t) => {
  const emoji = '\u{1F600}'
  assert.equal(emoji.length, 2)
  const accepted = 'a'.repeat(78) + emoji
  const rejected = 'a'.repeat(79) + emoji
  assert.equal(accepted.length, 80)
  assert.equal(rejected.length, 81)
  const app = appFor(t)
  const good = await putRaw(app, { etag: '"v1"', payload: JSON.stringify({ text: accepted }) })
  assert.equal(good.statusCode, 200)
  assert.equal(good.json().text, accepted)
  const again = appFor(t)
  await expectRejected(again, {
    etag: '"v1"',
    payload: JSON.stringify({ text: rejected })
  }, 400, 'invalid_body')
})

test('charset json is accepted when the tag matches', async (t) => {
  const app = appFor(t)
  const res = await putRaw(app, {
    etag: '"v1"',
    contentType: 'application/json; charset=utf-8',
    payload: JSON.stringify({ text: 'changed' })
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { id: 'n1', text: 'changed', version: 2 })
  assert.equal(res.headers.etag, '"v2"')
})

test('body validation does not coerce, remove keys, or insert defaults', () => {
  const sample = { text: 12, extra: true }
  const before = structuredClone(sample)
  assert.equal(assessBody(sample), 'invalid_body')
  assert.deepEqual(sample, before)
  assert.equal(typeof sample.text, 'number')
  assert.equal(Object.hasOwn(sample, 'extra'), true)
  assert.equal(assessBody({ text: '' }), 'invalid_body')
  assert.equal(assessBody({ text: 'ok' }), 'ok')
  const withDefault = { text: 'ok' }
  assert.equal(Object.hasOwn(withDefault, 'note'), false)
  assert.equal(assessBody(withDefault), 'ok')
  assert.deepEqual(withDefault, { text: 'ok' })
})

test('fastify ajv options disable coercion, removal, and defaults', async (t) => {
  const app = appFor(t)
  assert.deepEqual(app[kOptions].ajv.customOptions, AJV_CUSTOM_OPTIONS)
  const AjvCompiler = require('@fastify/ajv-compiler')
  const validate = AjvCompiler()({}, { customOptions: app[kOptions].ajv.customOptions })({
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string' },
        note: { type: 'string', default: 'injected-default' }
      },
      required: ['text']
    }
  })
  const input = { text: 12, extra: true }
  const before = structuredClone(input)
  assert.equal(validate(input), false)
  assert.deepEqual(input, before)
  assert.equal(Object.hasOwn(input, 'note'), false)
  const missingDefault = {}
  assert.equal(validate(missingDefault), false)
  assert.deepEqual(missingDefault, {})
})

test('installed fastify package is the pinned release', () => {
  const pkg = require('fastify/package.json')
  const lock = require(path.join(root, 'package-lock.json'))
  assert.equal(pkg.version, '5.12.7')
  assert.equal(pkg.license, 'MIT')
  assert.match(pkg.repository.url, /github\.com\/fastify\/fastify/)
  const locked = lock.packages['node_modules/fastify']
  assert.equal(locked.version, '5.12.7')
  assert.match(locked.resolved, /^https:\/\/registry\.npmjs\.org\/fastify\/-\/fastify-5\.12\.7\.tgz/)
  assert.match(locked.integrity, /^sha512-/)
})

test('application source does not listen or import network clients', () => {
  const src = fs.readFileSync(path.join(root, 'notes-app.js'), 'utf8')
  assert.equal(src.includes('.listen('), false)
  for (const banned of ["'node:net'", "'node:http'", "'node:https'", "'node:dns'", "'node:fs'", 'server.listen']) {
    assert.equal(src.includes(banned), false)
  }
})

test('omitting version comparison fails the stale-write checks', async (t) => {
  const app = appFor(t, { comparePreconditions: false })
  await assert.rejects(() => staleWriteSequence(app), assert.AssertionError)
  const after = await snapshot(app)
  assert.deepEqual(after.body, { id: 'n1', text: 'overwrite', version: 3 })
  assert.equal(after.etag, '"v3"')
})
