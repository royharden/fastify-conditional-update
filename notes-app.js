'use strict'

const fastify = require('fastify')

const FIXTURE = Object.freeze({ id: 'n1', text: 'initial', version: 1 })
const MAX_TEXT_UNITS = 80

const AJV_CUSTOM_OPTIONS = Object.freeze({
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
  allErrors: false
})

function etagFor (version) {
  return `"v${version}"`
}

function fixedError (statusCode, category) {
  const error = new Error(category)
  error.statusCode = statusCode
  error.code = category
  return error
}

function assessBody (value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'invalid_body'
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return 'invalid_body'
  }
  const names = Object.getOwnPropertyNames(value)
  if (names.length !== 1 || names[0] !== 'text' || Object.getOwnPropertySymbols(value).length !== 0) {
    return 'invalid_body'
  }
  const text = value.text
  if (typeof text !== 'string' || text.length < 1 || text.length > MAX_TEXT_UNITS) {
    return 'invalid_body'
  }
  return 'ok'
}

function sendError (reply, statusCode, category) {
  return reply.code(statusCode).send({ error: category })
}

function build (opts = {}) {
  const comparePreconditions = opts.comparePreconditions !== false
  const note = { id: FIXTURE.id, text: FIXTURE.text, version: FIXTURE.version }
  const app = fastify({
    logger: false,
    exposeHeadRoutes: false,
    ajv: { customOptions: AJV_CUSTOM_OPTIONS }
  })

  app.removeAllContentTypeParsers()
  app.addContentTypeParser('application/json', { parseAs: 'string' }, function (request, body, done) {
    if (typeof body !== 'string' || body.length === 0) {
      done(fixedError(400, 'malformed_json'))
      return
    }
    try {
      done(null, JSON.parse(body))
    } catch {
      done(fixedError(400, 'malformed_json'))
    }
  })

  app.setErrorHandler(function (error, request, reply) {
    if (error && error.code === 'malformed_json') {
      sendError(reply, 400, 'malformed_json')
      return
    }
    if (error && error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      sendError(reply, 415, 'unsupported_media_type')
      return
    }
    const status = Number.isInteger(error && error.statusCode) ? error.statusCode : 500
    if (status >= 400 && status < 500) {
      sendError(reply, status, 'bad_request')
      return
    }
    sendError(reply, 500, 'internal_error')
  })

  app.setNotFoundHandler(function (request, reply) {
    sendError(reply, 404, 'not_found')
  })

  function sendNote (reply) {
    return reply.header('etag', etagFor(note.version)).code(200).send({
      id: note.id,
      text: note.text,
      version: note.version
    })
  }

  app.get('/notes/:id', function (request, reply) {
    if (request.params.id !== note.id) {
      return sendError(reply, 404, 'not_found')
    }
    return sendNote(reply)
  })

  app.put('/notes/:id', function (request, reply) {
    if (request.params.id !== note.id) {
      return sendError(reply, 404, 'not_found')
    }
    const provided = request.headers['if-match']
    if (provided === undefined) {
      return sendError(reply, 428, 'precondition_required')
    }
    // Test seam: false skips ETag comparison so a stale write is applied.
    if (comparePreconditions) {
      if (typeof provided !== 'string' || provided !== etagFor(note.version)) {
        return sendError(reply, 412, 'precondition_failed')
      }
    }
    if (assessBody(request.body) !== 'ok') {
      return sendError(reply, 400, 'invalid_body')
    }
    note.text = request.body.text
    note.version += 1
    return sendNote(reply)
  })

  return app
}

module.exports = { build, assessBody, AJV_CUSTOM_OPTIONS, etagFor }
