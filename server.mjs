import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { act, createState, gather, nextCheck } from './engine.mjs'

const content = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/lookout.svg', ['lookout.svg', 'image/svg+xml']]
])
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))

// Calls are synchronous so a poll and a decision never write on top of each other.
export function openDesk({ input, stateFile, clock = () => new Date().toISOString() }) {
  const source = input ? resolve(input) : 'sample'
  const file = resolve(stateFile ?? (input ? '.state/local.json' : '.state/demo.json'))
  if (file.toLowerCase() === source.toLowerCase()) {
    throw new Error('Input and review state need separate paths')
  }
  let record = existsSync(file) ? read(file) : { source, anchor: clock(), state: createState() }
  if (record.source !== source) throw new Error('Use a separate --state for each input file')
  const sample = input ? null : read(new URL('./sample.json', import.meta.url))
  const reports = () => input ? read(source) : sample.map(({ageMinutes, ...item}) => ({
    ...item, at: new Date(Date.parse(record.anchor) - ageMinutes * 60000).toISOString()
  }))
  function commit(state) {
    if (existsSync(file) && JSON.stringify(state) === JSON.stringify(record.state)) return
    const next = { ...record, state }
    mkdirSync(dirname(file), {recursive: true})
    const temp = file + '.' + randomUUID() + '.tmp'
    writeFileSync(temp, JSON.stringify(next), {flag: 'wx', mode: 0o600})
    renameSync(temp, file)
    record = next
  }
  let warning = null
  function view() {
    return { ...record.state, sample: !input, next: nextCheck(clock()), warning }
  }
  function check(manual = false) {
    try {
      commit(gather(record.state, reports(), clock(), manual))
      warning = null
    } catch {
      warning = 'Check failed. Verify the input format and state file permissions. Showing the last saved review.'
    }
    return view()
  }
  function review(id, action) {
    commit(act(record.state, id, action, clock()))
    return view()
  }
  check()
  return { check, view, review }
}

export function serve(desk) {
  return createServer(async (req, res) => {
    const reply = (code, value, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
      })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    const origin = 'http://127.0.0.1:' + req.socket.localPort
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      return reply(403, {error: 'Open the local address printed at startup.'})
    }
    try {
      if (req.method === 'GET') {
        if (req.url === '/desk') return reply(200, desk.view())
        const entry = content.get(req.url)
        if (entry) return reply(200, readFileSync(new URL(entry[0], import.meta.url)), entry[1])
      }
      if (req.method === 'POST' && req.url === '/review') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
          return reply(403, { error: 'Use the local review page.' })
        }
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 4096) return reply(413, {error: 'Request too large.'})
          chunks.push(chunk)
        }
        const {id, action} = JSON.parse(Buffer.concat(chunks).toString())
        return reply(200, action === 'check' ? desk.check(true) : desk.review(id, action))
      }
      reply(404, {error: 'Unknown route.'})
    } catch {
      reply(400, {error: 'Could not record this decision. Refresh and check the saved state.'})
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({options:{
    input:{type:'string'}, state:{type:'string'}, port:{type:'string',default:'8918'}
  }})
  const desk = openDesk({input: values.input, stateFile: values.state})
  if (desk.view().warning) console.error(desk.view().warning)
  const server = serve(desk)
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log('Open http://127.0.0.1:' + server.address().port + '/')
    setInterval(() => desk.check(), 10000).unref()
  })
}
