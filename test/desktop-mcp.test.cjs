const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const server = { id: '48d215af-c6dd-495e-85d1-e04f49a95057', name: 'Test', origin: 'https://zugoid.test' }

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.style = {}
    this.attributes = {}
    this.events = {}
  }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  setAttribute(name, value) { this.attributes[name] = value }
  addEventListener(name, callback) { this.events[name] = callback }
  focus() {}
  find(predicate) {
    if (this.hidden || this.style.display === 'none') return
    if (predicate(this)) return this
    for (const child of this.children) {
      const match = child.find(predicate)
      if (match) return match
    }
  }
}

function fixture(session, savedServers = [server]) {
  const storage = new Map([['zugoid-opencode.servers', JSON.stringify(savedServers)]])
  const timers = new Set()
  const module = { exports: {} }
  let effect, toggle
  let signedIn = false
  const selections = []
  const authRequests = []
  const embedded = []
  const authURL = server.origin + '/api/auth/oauth2/authorize?fixture=1'
  let prepared = false
  const connection = () => ({ origin: server.origin, status: prepared ? 'needs_auth' : 'not_configured' })
  const rpc = {
    select(input) {
      selections.push(JSON.parse(JSON.stringify(input)))
      prepared = true
      return connection()
    },
    connection,
    status({ sessionID }) {
      return selections.some(selection => selection.sessionID === sessionID) ? connection() : { status: 'not_selected' }
    },
    authorize(input) {
      authRequests.push(JSON.parse(JSON.stringify(input)))
      return { ...connection(), url: authURL }
    },
  }
  const native = {
    discover: () => server,
    open: () => 'test-view',
    icon: () => Promise.resolve(''),
    authState: () => signedIn ? 'signed_in' : 'signed_out',
    beginAuth: ({ url }) => { embedded.push(url) },
  }
  const dependencies = {
    '@opencode/plugin/gui': { Ipc: { define: value => value }, Plugin: { define: value => value } },
    electron: {},
    effect: { Schema: { Struct: value => value, String: 'string' } },
    'solid-js/web': { insert() {} },
    'solid-js': {
      createComponent() {},
      createEffect(callback) { effect = callback; callback() },
      createSignal(initial) {
        let value = initial
        return [() => value, next => { value = next }]
      },
      onCleanup() {},
    },
  }
  const ctx = {
    main: () => native,
    client: { rpc: () => rpc },
    embeds: { View() {} },
    sessions: { current: () => session },
  }
  const source = readFileSync(join(__dirname, '..', 'desktop.cjs'), 'utf8')
  const draw = vm.runInNewContext(source + '\nrenderWorkspace', {
    module,
    require: name => dependencies[name] ?? require(name),
    window: { innerWidth: 1100, innerHeight: 800, addEventListener() {} },
    document: { createElement: tag => new Element(tag) },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  })
  const dom = draw(ctx, callback => { toggle = callback }, () => {})
  const flush = () => new Promise(setImmediate)
  return {
    selections, authRequests, embedded, authURL,
    button: label => dom.find(node => node.tagName === 'BUTTON' && !node.disabled && (node.textContent === label || node.attributes['aria-label'] === label)),
    async open() { toggle(); effect(); await flush() },
    async addServer() {
      const form = dom.find(node => node.tagName === 'FORM')
      assert.ok(form)
      await form.events.submit({ preventDefault() {} })
      await flush()
    },
    async signIn() {
      signedIn = true
      const scheduled = [...timers]
      timers.clear()
      await Promise.all(scheduled.map(callback => callback()))
      await flush()
    },
    flush,
  }
}

test('offers embedded MCP as soon as the Server login completes on an OpenCode draft', async () => {
  const panel = fixture()
  await panel.open()
  assert.equal(panel.button('Connect MCP'), undefined)
  await panel.signIn()
  const connect = panel.button('Connect MCP')
  assert.ok(connect, 'the signed-in Server shows Connect MCP without a chat ID')
  connect.events.click()
  await panel.flush()
  assert.deepEqual(panel.selections, [{ origin: server.origin }])
  assert.deepEqual(panel.authRequests, [{ origin: server.origin }])
  assert.deepEqual(panel.embedded, [panel.authURL])
})

test('still binds a Server to the current chat only after an explicit choice', async () => {
  const panel = fixture({ id: 'ses_chat', server: { id: 'sidecar' } })
  await panel.open()
  assert.deepEqual(panel.selections, [])
  const use = panel.button('Use Test')
  assert.ok(use)
  use.events.click()
  await panel.flush()
  await panel.signIn()
  assert.deepEqual(panel.selections, [{ sessionID: 'ses_chat', origin: server.origin }])
  assert.ok(panel.button('Connect MCP'))
})

test('offers MCP when adding the first Server before starting a chat', async () => {
  const panel = fixture(undefined, [])
  await panel.open()
  await panel.addServer()
  assert.deepEqual(panel.selections, [{ origin: server.origin }])
  assert.equal(panel.button('Connect MCP'), undefined)
  await panel.signIn()
  assert.ok(panel.button('Connect MCP'))
})
