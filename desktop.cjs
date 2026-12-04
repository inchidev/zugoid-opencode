const { Command, Ipc, Plugin, Slot } = require('@opencode/plugin/gui')
const { createComponent, createEffect, createSignal, onCleanup } = require('solid-js')
const { insert } = require('solid-js/web')
const { Schema } = require('effect')
const { WebContentsView, nativeImage } = require('electron')
const { Buffer } = require('node:buffer')
// The Desktop host loads this CommonJS file as a standalone bundle.
const string = { type: 'string', minLength: 1 }
const idInput = {
  type: 'object', required: ['sessionID'], additionalProperties: false,
  properties: { sessionID: string },
}
const stateOutput = {
  type: 'object', required: ['status'], additionalProperties: false,
  properties: { status: string, connector: string, origin: string, url: string },
}
const originInput = {
  type: 'object', required: ['origin'], additionalProperties: false,
  properties: { origin: string },
}
const selectionInput = {
  type: 'object', required: ['origin'], additionalProperties: false,
  properties: { sessionID: string, origin: string },
}
const routing = {
  id: 'zugoid-opencode-routing-v2',
  methods: {
    select: { input: selectionInput, output: stateOutput },
    authorize: { input: selectionInput, output: stateOutput },
    status: { input: idInput, output: stateOutput },
    connection: { input: originInput, output: stateOutput },
  },
  events: {},
}

const logo = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 128 128\"><rect width=\"128\" height=\"128\" rx=\"24\" fill=\"#000\"/><path transform=\"translate(24 24) scale(2.5)\" d=\"M2 6h10v10H2Zm3 3v4h4V9ZM20 6h10v10H20Zm3 3v4h4V9ZM2 22h28v4H2Z\" fill=\"#fff\"/></svg>"
const savedKey = 'zugoid-opencode.servers'
const selectedKey = 'zugoid-opencode.selected'
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const serverSchema = Schema.Struct({ id: Schema.String, name: Schema.String, origin: Schema.String })
const bridge = Ipc.define({
  id: 'zugoid-opencode.rail-v1',
  methods: {
    discover: { input: Schema.String, output: serverSchema },
    icon: { input: serverSchema, output: Schema.String },
    open: { input: serverSchema, output: Schema.String },
    authState: { input: Schema.String, output: Schema.String },
    beginAuth: { input: Schema.Struct({ origin: Schema.String, url: Schema.String }), output: Schema.String },
    cancelAuth: { input: Schema.String, output: Schema.String },
  },
})

function serverOrigin(address) {
  const value = address.trim()
  const url = new URL(value.includes('://') ? value : 'https://' + value)
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Enter an HTTPS address for a Zugoid Server')
  }
  return url.origin
}

async function discoverServer(address) {
  const origin = serverOrigin(address)
  const response = await fetch(origin + '/.well-known/zugoid', {
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  })
  if (!response.ok) throw new Error('Server discovery failed')
  const data = await response.json()
  const canonical = serverOrigin(data.origin ?? '')
  if (data.product !== 'zugoid' || data.kind !== 'server' || data.ready !== true
    || !uuid.test(data.id) || typeof data.name !== 'string'
    || (canonical !== origin && (!Array.isArray(data.aliases) || !data.aliases.includes(origin)))) {
    throw new Error('This is not a compatible Zugoid Server')
  }
  let iconUrl
  if (typeof data.iconUrl === 'string' && data.iconUrl) {
    try {
      const icon = new URL(data.iconUrl, canonical)
      if (icon.origin === canonical && !icon.username && !icon.password && icon.pathname === '/.well-known/zugoid/icon') {
        iconUrl = icon.href
      }
    } catch {
      // A missing or invalid icon leaves the initials visible.
    }
  }
  return { id: data.id, name: data.name.trim().slice(0, 80) || new URL(canonical).host, origin: canonical, iconUrl }
}

const cacheTime = 5 * 60_000
const maxIconBytes = 2 * 1024 * 1024
const iconTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

async function loadServerIcon(iconUrl) {
  if (!iconUrl) return ''
  const response = await fetch(iconUrl, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  })
  const type = response.headers.get('content-type')?.split(';')[0].toLowerCase()
  if (!response.ok || !iconTypes.has(type) || !response.body
    || Number(response.headers.get('content-length')) > maxIconBytes) {
    await response.body?.cancel()
    return ''
  }

  const parts = []
  let total = 0
  for await (const part of response.body) {
    total += part.byteLength
    if (total > maxIconBytes) return ''
    parts.push(part)
  }
  if (!total) return ''
  const bytes = Buffer.concat(parts, total)
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return 'data:' + type + ';base64,' + bytes.toString('base64')
  const { width, height } = image.getSize()
  if (Math.max(width, height) <= 96) return image.toDataURL()
  const dimensions = width >= height ? { width: 96 } : { height: 96 }
  return image.resize(dimensions).toDataURL()
}

function savedServers() {
  try {
    const saved = JSON.parse(localStorage.getItem(savedKey) || 'null')
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

function element(tag, content, style) {
  const node = document.createElement(tag)
  if (content) node.textContent = content
  if (style) Object.assign(node.style, style)
  return node
}

function railButton(label, text, onClick) {
  const node = element('button', text, {
    boxSizing: 'border-box', width: '36px', height: '36px', flexShrink: '0',
    border: '0', borderRadius: '50%', cursor: 'pointer', background: '#1a1a1a',
    color: '#f5f5f5', fontSize: '13px', fontWeight: '650', overflow: 'hidden',
    display: 'grid', placeItems: 'center', padding: '0',
  })
  node.type = 'button'
  node.setAttribute('aria-label', label)
  node.title = label
  node.addEventListener('click', onClick)
  return node
}

const dockKey = 'zugoid-opencode.dock'
const sizeKey = 'zugoid-opencode.size'
const margin = 10
const logoSize = 36
const gap = 8
const snapDistance = 28
const frameRadius = 10
const embedInset = 4
const embedRadius = frameRadius - embedInset - 1
const resizeMargin = 6
const defaultDock = { edge: 'bottom', offset: 0 }

function preference(key, fallback, valid) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    return saved && valid(saved) ? saved : fallback
  } catch {
    return fallback
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function renderWorkspace(ctx, register, notify) {
  const api = ctx.main(bridge)
  const mcp = () => ctx.client.rpc(routing)
  const [panelOpen, setPanelOpen] = createSignal(false)
  const [embedId, setEmbedId] = createSignal()
  const [visible, setVisible] = createSignal(false)
  let selected
  let opening = 0
  let routingRequest = 0
  let pendingSelection = Promise.resolve()
  let authTimer
  let mcpState
  const deferredMcp = new Set()
  let disposed = false
  let dock = preference(dockKey, defaultDock, value =>
    ['top', 'right', 'bottom', 'left'].includes(value.edge) && Number.isFinite(value.offset))
  let size = preference(sizeKey, { width: 704, height: 428 }, value =>
    Number.isFinite(value.width) && Number.isFinite(value.height))
  let frame
  let panelSpace
  const icons = new Map()

  const root = element('div')
  const launcher = element('button', '', {
    position: 'fixed', width: logoSize + 'px', height: logoSize + 'px', zIndex: '1251',
    border: '1px solid #454545', borderRadius: '10px', cursor: 'grab',
    background: '#0b0b0b', padding: '0', overflow: 'hidden', touchAction: 'none',
    boxShadow: '0 2px 10px #0005',
  })
  launcher.type = 'button'
  launcher.title = 'Zugoid · drag along the window edge'
  launcher.setAttribute('aria-label', 'Zugoid')
  launcher.setAttribute('aria-expanded', 'false')
  const mark = element('img', '', { width: '100%', height: '100%', display: 'block', pointerEvents: 'none' })
  mark.alt = ''
  mark.draggable = false
  mark.src = 'data:image/svg+xml,' + encodeURIComponent(logo)
  launcher.append(mark)

  const shell = element('section', '', {
    position: 'fixed', zIndex: '1250', background: '#000', overflow: 'hidden',
    color: '#f5f5f5', fontFamily: '-apple-system, system-ui, sans-serif',
    border: '1px solid #3e3e3e', borderRadius: frameRadius + 'px', boxShadow: '0 12px 36px #0008',
    boxSizing: 'border-box',
  })
  shell.setAttribute('aria-label', 'Zugoid panel')
  shell.hidden = true
  root.append(shell, launcher)
  const rail = element('nav', '', {
    position: 'absolute', inset: '0 auto 0 0', width: '52px',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px',
    padding: '9px 0 5px', boxSizing: 'border-box', background: '#000',
    borderRight: '1px solid #262626',
  })
  rail.setAttribute('aria-label', 'Zugoid servers')
  const list = element('div', '', {
    width: '51px', minHeight: '0', overflow: 'auto', scrollbarWidth: 'none',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '9px',
    padding: '3px 0', boxSizing: 'border-box',
  })
  const mcpStatus = element('button', 'MCP', {
    marginTop: 'auto', padding: '5px 2px', width: '45px',
    fontSize: '9px', lineHeight: '12px', fontWeight: '650', userSelect: 'none',
    border: '0', borderRadius: '5px', background: 'transparent',
  })
  mcpStatus.type = 'button'
  mcpStatus.disabled = true
  const stage = element('div', '', { position: 'absolute', inset: '0 0 0 52px', background: '#000' })
  // The native WebContentsView sits above the HTML border. Keep its rectangular
  // bounds inside the outer corner arc, including when Electron rounds a pixel.
  const web = element('div', '', { position: 'absolute', inset: embedInset + 'px ' + embedInset + 'px ' + embedInset + 'px 0' })
  insert(web, createComponent(ctx.embeds.View, {
    get id() { return embedId() },
    get visible() { return visible() },
    radius: embedRadius,
    background: '#000',
    class: 'h-full w-full',
  }))
  const mcpFooter = element('div', '', {
    position: 'absolute', inset: 'auto 0 0 0', height: '36px', boxSizing: 'border-box',
    display: 'none', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '0 10px',
    borderTop: '1px solid #262626', background: '#141414', color: '#ccc', fontSize: '11px',
  })
  const mcpMessage = element('span', '', { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })
  mcpMessage.setAttribute('role', 'status')
  const mcpAction = element('button', '', {
    flexShrink: '0', background: '#e9e9e9', color: '#181818', borderRadius: '6px', border: '0',
    padding: '4px 8px', fontSize: '11px', fontWeight: '650', cursor: 'pointer',
  })
  mcpAction.type = 'button'
  mcpFooter.append(mcpMessage, mcpAction)
  const resizeEdges = [
    ['', 'n', 'ns-resize'], ['e', '', 'ew-resize'], ['', 's', 'ns-resize'], ['w', '', 'ew-resize'],
    ['w', 'n', 'nwse-resize'], ['e', 'n', 'nesw-resize'], ['w', 's', 'nesw-resize'], ['e', 's', 'nwse-resize'],
  ].map(([x, y, cursor]) => {
    const keyboard = x === 'e' && y === 's'
    const target = element(keyboard ? 'button' : 'div', '', {
      position: 'fixed', zIndex: '1251', border: '0', padding: '0', background: 'transparent',
      cursor, touchAction: 'none',
    })
    target.hidden = true
    if (keyboard) {
      target.type = 'button'
      target.setAttribute('aria-label', 'Resize Zugoid panel')
    } else {
      target.setAttribute('aria-hidden', 'true')
    }
    root.append(target)
    return { x, y, target }
  })
  const status = element('div', '', {
    position: 'absolute', inset: '0', display: 'grid', placeContent: 'center', fontSize: '13px',
    color: '#aaa', pointerEvents: 'none',
  })
  status.setAttribute('role', 'status')

  const form = element('form', '', {
    position: 'absolute', top: '20px', left: '16px', width: '280px', maxWidth: 'calc(100% - 32px)',
    padding: '13px', boxSizing: 'border-box', border: '1px solid #3b3b3b', borderRadius: '10px',
    background: '#222', boxShadow: '0 10px 36px #0005', fontSize: '13px',
  })
  const input = element('input', '', {
    boxSizing: 'border-box', width: '100%', color: '#eee', background: '#161616',
    border: '1px solid #555', borderRadius: '6px', padding: '8px', margin: '8px 0',
  })
  input.required = true
  input.placeholder = 'Server address or link'
  input.setAttribute('aria-label', 'Server address')
  const add = element('button', 'Add server', {
    color: '#111', background: '#eee', padding: '6px 9px', borderRadius: '6px', cursor: 'pointer',
  })
  add.type = 'submit'
  const addStatus = element('p', '', { color: '#ccc', margin: '8px 0 0' })
  addStatus.setAttribute('role', 'status')
  form.append(element('strong', 'Add a Zugoid Server'), input, add, addStatus)
  form.hidden = true

  function hideForm() {
    form.hidden = true
    setVisible(!shell.hidden && Boolean(embedId()))
  }

  function redraw() {
    list.replaceChildren(...savedServers().map((server) => {
      const circle = railButton(server.name, server.name.slice(0, 1).toUpperCase(), () => chooseServer(server))
      const active = selected?.origin === server.origin
      circle.style.border = active ? '1px solid #d8d8d8' : '1px solid transparent'
      circle.style.padding = '2px'
      if (active) circle.setAttribute('aria-current', 'page')
      const displayIcon = (source) => {
        if (!source) return
        const image = element('img', '', {
          display: 'block', width: '100%', height: '100%', minWidth: '0', minHeight: '0',
          objectFit: 'cover', borderRadius: '50%',
        })
        image.alt = ''
        image.addEventListener('load', () => circle.replaceChildren(image), { once: true })
        image.src = source
      }
      let icon = icons.get(server.id)
      if (!icon || icon.expires <= Date.now()) {
        icon = { expires: Date.now() + cacheTime, pending: api.icon(server).catch(() => '') }
        icons.set(server.id, icon)
      }
      void icon.pending.then(displayIcon)
      return circle
    }))
  }

  function showMcpStatus(state) {
    mcpState = state
    const labels = {
      connected: currentSessionID() ? 'Connected for this chat' : 'Connected · choose this Server in a chat',
      needs_auth: 'Connect MCP to this Zugoid Server',
      needs_sign_in: 'Sign in to this Server here to connect MCP',
      awaiting_auth: 'Review MCP access in this panel',
      completing_auth: 'Connecting MCP',
      declined: 'MCP access was skipped. Click to connect.',
      starting_auth: 'Preparing MCP access',
      not_configured: 'Set up MCP for this Zugoid Server',
      discovery_failed: 'Could not discover this Server’s MCP. Click to retry.',
      auth_unavailable: 'Could not open MCP sign-in. Click to retry.',
      failed: 'MCP connection failed. Click to retry.',
      loading: 'Checking connection for this chat',
      pending: 'Waiting for this Server’s MCP connection',
      disabled: 'Enable this Server in /mcp',
      not_selected: 'Choose a Zugoid Server for this chat',
      unavailable: 'Could not check this chat’s MCP connection',
    }
    const actionable = ['needs_auth', 'declined', 'not_configured', 'discovery_failed', 'auth_unavailable'].includes(state)
    mcpStatus.textContent = actionable ? 'Link MCP' : 'MCP'
    mcpStatus.title = 'MCP · ' + (labels[state] ?? 'Check this Server in /mcp')
    mcpStatus.setAttribute('aria-label', mcpStatus.title)
    mcpStatus.disabled = !actionable
    mcpStatus.style.cursor = actionable ? 'pointer' : 'default'
    mcpStatus.style.background = actionable ? '#222' : 'transparent'
    mcpStatus.style.color = state === 'connected' ? '#81cda4' : actionable ? '#e2b661' : '#999'
    const offer = state === 'needs_auth'
    const choose = state === 'not_selected' && Boolean(selected)
    const review = state === 'awaiting_auth'
    const completing = state === 'completing_auth'
    const connectedOutsideChat = state === 'connected' && !currentSessionID()
    const showFooter = offer || choose || review || completing || connectedOutsideChat
    mcpFooter.style.display = showFooter ? 'flex' : 'none'
    web.style.bottom = (embedInset + (showFooter ? 36 : 0)) + 'px'
    mcpMessage.textContent = offer ? 'Let OpenCode use ' + (selected?.name ?? 'this Server') + ' via MCP'
      : choose ? 'Choose a Zugoid Server for this chat'
      : review ? 'Review MCP access for ' + (selected?.name ?? 'this Server')
      : connectedOutsideChat ? 'MCP connected. Choose this Server in an OpenCode chat.' : 'Connecting MCP…'
    mcpAction.textContent = offer ? 'Connect MCP' : choose ? 'Use ' + selected.name : 'Back to Zugoid'
    mcpAction.hidden = completing || connectedOutsideChat
  }

  function currentSessionID() {
    const session = ctx.sessions.current()
    return session?.server.id === 'sidecar' ? session.id : undefined
  }

  function isCurrentSelection(request, sessionID) {
    return !disposed && !shell.hidden && request === routingRequest && currentSessionID() === sessionID
  }

  function scheduleMcp(request, sessionID, origin, delay, connectionDeadline) {
    clearTimeout(authTimer)
    authTimer = setTimeout(async () => {
      if (!isCurrentSelection(request, sessionID)) return
      try {
        const state = sessionID ? await mcp().status({ sessionID }) : await mcp().connection({ origin })
        if (isCurrentSelection(request, sessionID) && state.origin === origin) {
          await updateMcp(request, sessionID, origin, state.status, connectionDeadline)
        }
      } catch {
        if (isCurrentSelection(request, sessionID)) showMcpStatus('unavailable')
      }
    }, delay)
  }

  async function updateMcp(request, sessionID, origin, state, connectionDeadline = Date.now() + 20_000) {
    if (state === 'pending') {
      if (Date.now() >= connectionDeadline) showMcpStatus('failed')
      else scheduleMcp(request, sessionID, origin, 800, connectionDeadline)
      return
    }
    if (state !== 'needs_auth') {
      showMcpStatus(state)
      return
    }

    const panel = await api.authState(origin)
    if (!isCurrentSelection(request, sessionID)) return
    if (panel === 'unavailable') {
      if (Date.now() < connectionDeadline) scheduleMcp(request, sessionID, origin, 600, connectionDeadline)
      else showMcpStatus('unavailable')
    } else if (panel === 'signed_out') {
      showMcpStatus('needs_sign_in')
      scheduleMcp(request, sessionID, origin, 1_600)
    } else if (panel === 'signed_in' || panel === 'declined') {
      showMcpStatus(deferredMcp.has(origin) || panel === 'declined' ? 'declined' : 'needs_auth')
    } else if (panel === 'authorizing' || panel === 'completing') {
      showMcpStatus(panel === 'authorizing' ? 'awaiting_auth' : 'completing_auth')
      scheduleMcp(request, sessionID, origin, 950)
    } else if (panel === 'returned' && Date.now() < connectionDeadline) {
      showMcpStatus('completing_auth')
      scheduleMcp(request, sessionID, origin, 700, connectionDeadline)
    } else {
      showMcpStatus('auth_unavailable')
    }
  }

  async function authorizeServer(sessionID, origin) {
    const request = ++routingRequest
    clearTimeout(authTimer)
    showMcpStatus('starting_auth')
    try {
      const input = sessionID ? { sessionID, origin } : { origin }
      const state = await mcp().authorize(input)
      if (!isCurrentSelection(request, sessionID)) return
      if (!state.url) {
        await updateMcp(request, sessionID, origin, state.status)
        return
      }
      deferredMcp.delete(origin)
      await api.beginAuth({ origin, url: state.url })
      if (!isCurrentSelection(request, sessionID)) return
      showMcpStatus('awaiting_auth')
      scheduleMcp(request, sessionID, origin, 800)
    } catch {
      if (isCurrentSelection(request, sessionID)) showMcpStatus('auth_unavailable')
    }
  }

  mcpAction.addEventListener('click', async () => {
    const sessionID = currentSessionID()
    const origin = selected?.origin
    if (!origin) return
    if (mcpState === 'needs_auth') {
      void authorizeServer(sessionID, origin)
    } else if (mcpState === 'not_selected') {
      chooseServer(selected)
    } else if (mcpState === 'awaiting_auth') {
      const request = ++routingRequest
      clearTimeout(authTimer)
      deferredMcp.add(origin)
      try {
        await api.cancelAuth(origin)
        if (isCurrentSelection(request, sessionID)) showMcpStatus('declined')
      } catch {
        if (isCurrentSelection(request, sessionID)) showMcpStatus('auth_unavailable')
      }
    }
  })

  function chooseServer(server) {
    const sessionID = currentSessionID()
    const request = ++routingRequest
    clearTimeout(authTimer)
    if (!embedId() || selected?.origin !== server.origin) void openServer(server)
    else if (!form.hidden) hideForm()
    showMcpStatus('loading')
    pendingSelection = pendingSelection.then(async () => {
      try {
        const { origin } = server
        const input = sessionID ? { sessionID, origin } : { origin }
        const state = await mcp().select(input)
        if (!isCurrentSelection(request, sessionID)) return
        await updateMcp(request, sessionID, server.origin, state.status)
      } catch {
        if (isCurrentSelection(request, sessionID)) showMcpStatus('unavailable')
      }
    })
  }

  mcpStatus.addEventListener('click', () => {
    const sessionID = currentSessionID()
    if (!selected) return
    if (['needs_auth', 'declined', 'auth_unavailable'].includes(mcpState)) {
      void authorizeServer(sessionID, selected.origin)
    } else {
      chooseServer(selected)
    }
  })

  async function showChatServer(sessionID) {
    clearTimeout(authTimer)
    const request = ++routingRequest
    const servers = savedServers()
    const last = localStorage.getItem(selectedKey)
    let server = servers.find(entry => entry.origin === last) ?? servers[0]
    if (!server) {
      showMcpStatus('not_selected')
      setVisible(false)
      form.hidden = false
      input.focus()
      return
    }
    let state
    showMcpStatus('loading')
    await pendingSelection
    if (!isCurrentSelection(request, sessionID)) return
    try {
      if (sessionID) {
        const connection = await mcp().status({ sessionID })
        server = servers.find(entry => entry.origin === connection.origin) ?? server
        state = !connection.origin ? connection.status
          : connection.origin === server.origin ? connection.status : 'unavailable'
      } else {
        const connection = await mcp().select({ origin: server.origin })
        state = connection.status
      }
    } catch {
      state = 'unavailable'
    }
    if (!isCurrentSelection(request, sessionID)) return
    if (!embedId() || selected?.origin !== server.origin) await openServer(server)
    else maybeShowClient()
    if (!isCurrentSelection(request, sessionID)) return
    try {
      await updateMcp(request, sessionID, server.origin, state)
    } catch {
      if (isCurrentSelection(request, sessionID)) showMcpStatus('unavailable')
    }
  }

  createEffect(() => {
    if (panelOpen()) void showChatServer(currentSessionID())
  })

  async function openServer(server) {
    const request = ++opening
    form.hidden = true
    setVisible(false)
    setEmbedId(undefined)
    status.textContent = 'Opening ' + server.name + '…'
    selected = server
    shell.setAttribute('aria-label', 'Zugoid panel · ' + server.name)
    redraw()
    try {
      const id = await api.open(server)
      if (request !== opening) return
      setEmbedId(id)
      localStorage.setItem(selectedKey, server.origin)
      status.textContent = ''
      setVisible(!shell.hidden && form.hidden)
    } catch {
      if (request === opening) status.textContent = 'Could not open ' + server.name + '.'
    }
  }

  function viewport() {
    return { left: margin, top: 38, right: window.innerWidth - margin, bottom: window.innerHeight - margin }
  }

  function launcherPoint(position = dock) {
    const bounds = viewport()
    const travelX = Math.max(1, bounds.right - bounds.left - logoSize)
    const travelY = Math.max(1, bounds.bottom - bounds.top - logoSize)
    const offset = clamp(position.offset, 0, 1)
    if (position.edge === 'top' || position.edge === 'bottom') {
      return { x: bounds.left + travelX * offset, y: bounds.top + (position.edge === 'top' ? 0 : travelY) }
    }
    return { x: bounds.left + (position.edge === 'left' ? 0 : travelX), y: bounds.top + travelY * offset }
  }

  function dockAtPointer(event, currentEdge) {
    const bounds = viewport()
    const right = bounds.right - logoSize
    const bottom = bounds.bottom - logoSize
    const x = clamp(event.clientX - logoSize / 2, bounds.left, right)
    const y = clamp(event.clientY - logoSize / 2, bounds.top, bottom)
    const distances = { left: x - bounds.left, right: right - x, top: y - bounds.top, bottom: bottom - y }
    const nearest = Object.keys(distances).reduce((a, b) => distances[a] <= distances[b] ? a : b)
    const edge = distances[nearest] <= snapDistance && distances[currentEdge] > snapDistance ? nearest : currentEdge
    const vertical = edge === 'left' || edge === 'right'
    const offset = vertical
      ? (y - bounds.top) / Math.max(1, bottom - bounds.top)
      : (x - bounds.left) / Math.max(1, right - bounds.left)
    return { edge, offset }
  }

  function availableSpace(point) {
    const bounds = viewport()
    const spaces = {
      left: { ...bounds, right: point.x - gap, west: true, north: false },
      right: { ...bounds, left: point.x + logoSize + gap, west: false, north: false },
      top: { ...bounds, bottom: point.y - gap, west: false, north: true },
      bottom: { ...bounds, top: point.y + logoSize + gap, west: false, north: false },
    }
    return spaces[{ left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[dock.edge]]
  }

  function constrain(width, height) {
    const maxWidth = Math.max(1, panelSpace.right - panelSpace.left)
    const maxHeight = Math.max(1, panelSpace.bottom - panelSpace.top)
    return {
      width: clamp(width, Math.min(352, maxWidth), maxWidth),
      height: clamp(height, Math.min(232, maxHeight), maxHeight),
    }
  }

  function layout() {
    const point = launcherPoint()
    launcher.style.left = point.x + 'px'
    launcher.style.top = point.y + 'px'
    panelSpace = availableSpace(point)
    const { width, height } = constrain(size.width, size.height)
    const nextX = panelSpace.west ? panelSpace.right - width : point.x
    const nextY = panelSpace.north ? panelSpace.bottom - height : point.y
    drawFrame({ x: nextX, y: nextY, width, height })
  }

  function drawFrame(next) {
    const { width, height } = constrain(next.width, next.height)
    frame = {
      x: clamp(next.x, panelSpace.left, panelSpace.right - width),
      y: clamp(next.y, panelSpace.top, panelSpace.bottom - height),
      width, height,
    }
    Object.assign(shell.style, {
      left: frame.x + 'px', top: frame.y + 'px', width: width + 'px', height: height + 'px',
    })
    for (const { x, y, target } of resizeEdges) {
      const corner = x && y
      const horizontal = !x
      const left = x === 'w' ? frame.x - resizeMargin : x === 'e' ? frame.x + width - 1 : frame.x + 11
      const top = y === 'n' ? frame.y - resizeMargin : y === 's' ? frame.y + height - 1 : frame.y + 11
      Object.assign(target.style, {
        left: (corner && x === 'e' ? left - 10 : left) + 'px',
        top: top + 'px',
        width: (corner ? 17 : horizontal ? Math.max(1, width - 22) : 7) + 'px',
        height: (y ? 7 : Math.max(1, height - 22)) + 'px',
      })
    }
  }

  function changeSize(start, edge, dx, dy) {
    const fromLeft = edge.x === 'w'
    const fromTop = edge.y === 'n'
    const maxWidth = fromLeft ? start.x + start.width - panelSpace.left : panelSpace.right - start.x
    const maxHeight = fromTop ? start.y + start.height - panelSpace.top : panelSpace.bottom - start.y
    const width = edge.x ? clamp(start.width + (fromLeft ? -dx : dx), Math.min(352, maxWidth), maxWidth) : start.width
    const height = edge.y ? clamp(start.height + (fromTop ? -dy : dy), Math.min(232, maxHeight), maxHeight) : start.height
    drawFrame({
      x: fromLeft ? start.x + start.width - width : start.x,
      y: fromTop ? start.y + start.height - height : start.y,
      width,
      height,
    })
    size = { width, height }
  }

  function resetPosition() {
    dock = defaultDock
    localStorage.setItem(dockKey, JSON.stringify(dock))
    layout()
    launcher.focus()
  }

  function maybeShowClient() {
    setVisible(!shell.hidden && form.hidden && Boolean(embedId()))
  }

  function toggle() {
    shell.hidden = !shell.hidden
    for (const { target } of resizeEdges) target.hidden = shell.hidden
    launcher.setAttribute('aria-expanded', String(!shell.hidden))
    notify(!shell.hidden)
    setPanelOpen(!shell.hidden)
    if (shell.hidden) {
      clearTimeout(authTimer)
      hideForm()
      return
    }
    layout()
    redraw()
  }

  let press
  let suppressClick = false
  launcher.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    press = { x: event.clientX, y: event.clientY, moved: false, edge: dock.edge }
    suppressClick = false
    launcher.setPointerCapture(event.pointerId)
  })
  launcher.addEventListener('pointermove', (event) => {
    if (!press) return
    if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return
    press.moved = true
    setVisible(false)
    const next = dockAtPointer(event, press.edge)
    press.edge = next.edge
    const point = launcherPoint(next)
    launcher.style.left = point.x + 'px'
    launcher.style.top = point.y + 'px'
  })
  const endLogoDrag = (event) => {
    if (!press) return
    const { moved, edge } = press
    press = undefined
    if (!moved) return
    suppressClick = true
    if (event.type === 'pointerup') {
      dock = dockAtPointer(event, edge)
      localStorage.setItem(dockKey, JSON.stringify(dock))
    }
    layout()
    maybeShowClient()
  }
  launcher.addEventListener('pointerup', endLogoDrag)
  launcher.addEventListener('pointercancel', endLogoDrag)
  launcher.addEventListener('lostpointercapture', endLogoDrag)
  launcher.addEventListener('click', (event) => {
    if (suppressClick && event.detail > 0) {
      suppressClick = false
      return
    }
    toggle()
  })

  for (const edge of resizeEdges) {
    const { target } = edge
    let start
    target.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      start = { frame: { ...frame }, x: event.clientX, y: event.clientY }
      target.setPointerCapture(event.pointerId)
    })
    target.addEventListener('pointermove', (event) => {
      if (start) changeSize(start.frame, edge, event.clientX - start.x, event.clientY - start.y)
    })
    const endResize = () => {
      if (!start) return
      start = undefined
      localStorage.setItem(sizeKey, JSON.stringify(size))
    }
    target.addEventListener('pointerup', endResize)
    target.addEventListener('pointercancel', endResize)
    target.addEventListener('lostpointercapture', endResize)
    if (target.tagName === 'BUTTON') {
      target.addEventListener('keydown', (event) => {
        const delta = { ArrowUp: [0, -12], ArrowDown: [0, 12], ArrowLeft: [-12, 0], ArrowRight: [12, 0] }[event.key]
        if (!delta) return
        event.preventDefault()
        event.stopPropagation()
        changeSize(frame, edge, ...delta)
        localStorage.setItem(sizeKey, JSON.stringify(size))
      })
    }
  }

  const addButton = railButton('Add a Server', '+', () => {
    if (!form.hidden) {
      hideForm()
      return
    }
    setVisible(false)
    form.hidden = false
    addStatus.textContent = ''
    input.focus()
  })
  addButton.style.fontSize = '21px'
  addButton.style.fontWeight = '400'
  rail.append(list, addButton, mcpStatus)
  stage.append(web, mcpFooter, status, form)
  shell.append(stage, rail)
  window.addEventListener('resize', layout)
  layout()

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    add.disabled = true
    addStatus.textContent = ''
    try {
      const server = await api.discover(input.value)
      const entries = savedServers()
      if (!entries.some(item => item.origin === server.origin || item.id === server.id)) {
        localStorage.setItem(savedKey, JSON.stringify([...entries, server]))
      }
      input.value = ''
      chooseServer(server)
    } catch {
      addStatus.textContent = 'Could not find a Zugoid Server at that HTTPS address.'
    } finally {
      add.disabled = false
    }
  })
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      hideForm()
      addButton.focus()
    }
  })
  onCleanup(() => {
    disposed = true
    clearTimeout(authTimer)
    window.removeEventListener('resize', layout)
    notify(false)
  })
  register(toggle, resetPosition)
  return root
}

module.exports.default = Plugin.define({
  icons: { logo },
  setup(ctx) {
    const [active, setActive] = createSignal(false)
    let toggle
    let resetPosition
    ctx.add(Slot, {
      at: 'window.bottom',
      render: () => renderWorkspace(ctx, (togglePanel, reset) => {
        toggle = togglePanel
        resetPosition = reset
      }, setActive),
    })
    ctx.add(Command, () => ({
      id: 'zugoid.reset-position',
      title: 'Reset Zugoid position',
      run: () => resetPosition?.(),
    }))
    ctx.add(Command, () => ({
      id: 'zugoid.rail',
      title: active() ? 'Back to OpenCode' : 'Open Zugoid',
      run: () => toggle?.(),
    }))
  },

  main(ctx) {
    const clients = new Map()
    const discoveries = new Map()
    function lookup(address) {
      const origin = serverOrigin(address)
      const cached = discoveries.get(origin)
      if (cached && cached.expires > Date.now()) return cached.pending
      const pending = discoverServer(origin).catch(error => {
        if (discoveries.get(origin)?.pending === pending) discoveries.delete(origin)
        throw error
      })
      discoveries.set(origin, { expires: Date.now() + cacheTime, pending })
      return pending
    }

    async function resolveBookmark(input) {
      const origin = serverOrigin(input.origin)
      const server = await lookup(origin)
      if (server.origin !== origin || server.id !== input.id) throw new Error('Saved Server address has changed')
      return server
    }

    function dispose(windowId) {
      const client = clients.get(windowId)
      if (!client) return
      clients.delete(windowId)
      client.window.removeListener('closed', client.close)
      client.embed.dispose()
      if (!client.view.webContents.isDestroyed()) client.view.webContents.close()
    }

    function currentClient(caller, origin) {
      const client = clients.get(caller.window)
      return client?.origin === origin ? client : undefined
    }

    async function panelAuthState(client) {
      if (client.authorization) return client.authorization.phase
      const contents = client.view.webContents
      const current = new URL(contents.getURL() || 'about:blank')
      if (current.origin !== client.origin || current.pathname === '/login') return 'signed_out'
      try {
        const response = await contents.session.fetch(client.origin + '/api/me', {
          credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(5_000),
          headers: { Accept: 'application/json' },
        })
        return response.ok && (await response.json()).user ? 'signed_in' : 'signed_out'
      } catch {
        return 'signed_out'
      }
    }

    function restorePage(client, authorization) {
      if (client.authorization !== authorization || client.view.webContents.isDestroyed()) return
      void client.view.webContents.loadURL(authorization.returnTo).catch(() => {})
    }

    async function relayCallback(client, authorization, url) {
      authorization.phase = 'completing'
      try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
        authorization.phase = url.searchParams.has('error') ? 'declined' : response.ok ? 'returned' : 'failed'
      } catch {
        authorization.phase = 'failed'
      }
      restorePage(client, authorization)
    }

    function restrictNavigation(client, event, destination) {
      const url = new URL(event.url ?? destination)
      if (url.origin === client.origin) return
      event.preventDefault()
      const authorization = client.authorization
      if (event.isMainFrame === false || authorization?.phase !== 'authorizing') return
      const callback = authorization.callback
      if (url.origin !== callback.origin || url.pathname !== callback.pathname
        || url.username || url.password || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== authorization.state
        || Number(url.searchParams.has('code')) + Number(url.searchParams.has('error')) !== 1) return
      void relayCallback(client, authorization, url)
    }

    ctx.provide(bridge, {
      async discover(address) {
        const { id, name, origin } = await lookup(address)
        return { id, name, origin }
      },
      async icon(input) {
        const { iconUrl } = await resolveBookmark(input)
        return loadServerIcon(iconUrl)
      },
      async authState(origin, caller) {
        const client = currentClient(caller, origin)
        return client ? panelAuthState(client) : 'unavailable'
      },
      async beginAuth(input, caller) {
        const client = currentClient(caller, input.origin)
        if (!client) throw new Error('Zugoid is not open in this window')
        if (client.authorization?.phase === 'authorizing' || client.authorization?.phase === 'completing') return client.authorization.phase
        const url = new URL(input.url)
        const state = url.searchParams.get('state')
        const callback = new URL(url.searchParams.get('redirect_uri') ?? '')
        if (url.origin !== input.origin || url.username || url.password || !state
          || url.searchParams.get('response_type') !== 'code'
          || url.searchParams.get('code_challenge_method') !== 'S256'
          || url.searchParams.get('resource') !== input.origin + '/mcp'
          || callback.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(callback.hostname)
          || !callback.port || callback.pathname !== '/callback' || callback.username || callback.password
          || callback.search || callback.hash) {
          throw new Error('Invalid authorization URL or local OpenCode callback')
        }
        const page = new URL(client.view.webContents.getURL())
        if (page.origin !== input.origin) throw new Error('Zugoid is not open on this Server')
        const authorization = { state, callback, returnTo: page.href, phase: 'authorizing' }
        client.authorization = authorization
        void client.view.webContents.loadURL(url.href).catch(() => {
          if (authorization.phase !== 'authorizing') return
          authorization.phase = 'failed'
          restorePage(client, authorization)
        })
        return 'authorizing'
      },
      async cancelAuth(origin, caller) {
        const client = currentClient(caller, origin)
        const authorization = client?.authorization
        if (authorization?.phase === 'authorizing') {
          authorization.phase = 'declined'
          restorePage(client, authorization)
        }
        return authorization?.phase ?? 'unavailable'
      },
      async open(input, caller) {
        const window = ctx.windows.list().find(candidate => candidate.id === caller.window)
        if (!window) throw new Error('OpenCode window is no longer available')
        const { origin } = await resolveBookmark(input)

        let client = clients.get(window.id)
        if (!client) {
          const view = new WebContentsView({
            webPreferences: {
              partition: 'persist:zugoid-opencode', sandbox: true, contextIsolation: true, nodeIntegration: false,
            },
          })
          view.setBorderRadius?.(embedRadius)
          const embed = ctx.embeds.create(view, window)
          client = { window, view, embed, origin: '', close: () => dispose(window.id) }
          clients.set(window.id, client)
          view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
          const restrict = (event, url) => restrictNavigation(client, event, url)
          view.webContents.on('will-navigate', restrict)
          view.webContents.on('will-redirect', restrict)
          window.once('closed', client.close)
          embed.show(true)
        }

        if (client.origin !== origin || !client.view.webContents.getURL()) {
          client.authorization = undefined
          client.origin = origin
          const loading = client.view.webContents.loadURL(origin + '/')
          client.loading = loading
          try {
            await loading
          } catch (error) {
            if (client.loading === loading) client.origin = ''
            throw error
          }
        } else if (client.loading) {
          await client.loading
        }
        ctx.log.write('info', 'Zugoid rail opened ' + new URL(origin).host + ' in OpenCode window ' + window.id)
        return client.embed.id
      },
    })
    ctx.log.write('info', 'Zugoid public discovery and icons ready')
    return () => { for (const windowId of [...clients.keys()]) dispose(windowId) }
  },
})
