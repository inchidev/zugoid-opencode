import { createHash } from 'node:crypto'
import routing from './routing.cjs'

const prefix = 'zugoid-server-'
const managedTool = /^(zugoid-server-[0-9a-f]{20})_/
const discoveryKey = 'mcp-server/'
const keyFor = sessionID => 'server-for-session/' + sessionID
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const accessScopes = ['tasks:read', 'data:read']

function connectorFor(origin, id) {
  const digest = createHash('sha256').update(id + '/' + origin).digest('hex').slice(0, 20)
  return prefix + digest
}

function connectorForTool(name) {
  if (typeof name !== 'string') return
  const dynamic = managedTool.exec(name)
  if (dynamic) return dynamic[1]
}

async function publicMetadata(origin, path) {
  const response = await fetch(origin + path, {
    redirect: 'error',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(7000),
  })
  if (!response.ok) throw new Error('Server discovery failed')
  return response.json()
}

async function discoverMcp(origin) {
  const endpoint = origin + '/mcp'
  const [server, resource] = await Promise.all([
    publicMetadata(origin, '/.well-known/zugoid'),
    publicMetadata(origin, '/.well-known/oauth-protected-resource/mcp'),
  ])
  if (server.product !== 'zugoid' || server.kind !== 'server' || server.ready !== true
    || server.origin !== origin || !uuid.test(server.id) || resource.resource !== endpoint
    || !Array.isArray(resource.authorization_servers)
    || resource.authorization_servers.length === 0
    || !resource.authorization_servers.every(issuer => {
      const url = new URL(issuer)
      return url.origin === origin && !url.username && !url.password
    })) {
    throw new Error('This Server does not advertise Zugoid MCP on its own origin')
  }
  const scopes = Array.isArray(resource.scopes_supported)
    ? accessScopes.filter(scope => resource.scopes_supported.includes(scope))
    : accessScopes
  if (!scopes.length) throw new Error('This Server does not advertise MCP read access')
  return {
    name: connectorFor(origin, server.id),
    config: {
      type: 'remote', url: endpoint, protocol: 'legacy', codemode: false,
      oauth: { scope: scopes.join(' ') },
    },
  }
}

export default {
  id: 'zugoid-opencode',
  async setup(ctx) {
    const registered = new Map()
    const pending = new Map()
    let cursor
    do {
      const page = await ctx.storage.scan({ prefix: discoveryKey, after: cursor, limit: 100 })
      for (const { key, value } of page.entries) registered.set(key.slice(discoveryKey.length), value)
      cursor = page.next
    } while (cursor)

    await ctx.mcp.transform(editor => {
      for (const { name, config } of registered.values()) editor.set(name, config)
    })
    const configured = origin => registered.get(origin)?.name

    function ensureConnector(origin) {
      if (pending.has(origin)) return pending.get(origin)
      if (configured(origin)) return Promise.resolve()
      const setup = registerServer(origin).finally(() => pending.delete(origin))
      pending.set(origin, setup)
      return setup
    }

    async function registerServer(origin) {
      const server = await discoverMcp(origin)
      await ctx.storage.set(discoveryKey + origin, server)
      registered.set(origin, server)
      try {
        await ctx.mcp.reload()
      } catch (error) {
        registered.delete(origin)
        await ctx.storage.remove(discoveryKey + origin)
        throw error
      }
    }

    async function bindingFor(sessionID) {
      const stored = await ctx.storage.get(keyFor(sessionID))
      if (typeof stored === 'string') return stored
      for (let parent = (await ctx.session.get({ sessionID })).parentID; parent;) {
        const inherited = await ctx.storage.get(keyFor(parent))
        if (typeof inherited === 'string') return inherited
        parent = (await ctx.session.get({ sessionID: parent })).parentID
      }
    }

    async function statusFor(origin) {
      if (!origin) return { status: 'not_selected' }
      const connector = configured(origin)
      if (!connector) return { origin, status: 'not_configured' }
      const { data: servers } = await ctx.mcp.list()
      const server = servers.find(entry => entry.name === connector)
      return { origin, connector, status: server?.status?.status ?? 'not_configured' }
    }

    await ctx.session.hook('context', async (event) => {
      const origin = await bindingFor(event.sessionID)
      const connector = configured(origin)
      for (const tool of Object.keys(event.tools)) {
        const owner = connectorForTool(tool)
        if (owner && connector !== owner) delete event.tools[tool]
      }
      if (!origin) return
      event.system.push({
        type: 'text',
        text: connector
          ? 'Zugoid Server for this chat: ' + origin + '. Use only the ' + connector + ' MCP connection for Zugoid work.'
          : 'Zugoid Server for this chat: ' + origin + '. This Server has no configured MCP connection. Tell the user before attempting Zugoid work.',
      })
    })

    await ctx.permission.hook('evaluate', async (event) => {
      const attempted = connectorForTool(event.action)
      if (attempted && attempted !== configured(await bindingFor(event.sessionID))) {
        event.effect = 'deny'
        event.message = 'This Zugoid MCP tool belongs to a different Server than the Server selected for this chat.'
      }
    })

    await ctx.rpc.register(routing, {
      async select({ sessionID, origin }) {
        const url = new URL(origin)
        if (url.protocol !== 'https:' || url.origin !== origin) throw new Error('Expected HTTPS Server origin')
        if (sessionID) {
          await ctx.session.get({ sessionID })
          await ctx.storage.set(keyFor(sessionID), origin)
        }
        try {
          await ensureConnector(origin)
        } catch {
          return { origin, status: 'discovery_failed' }
        }
        return statusFor(origin)
      },
      async status({ sessionID }) {
        return statusFor(await bindingFor(sessionID))
      },
      async connection({ origin }) {
        return statusFor(origin)
      },
      async authorize({ sessionID, origin }) {
        if (sessionID && await bindingFor(sessionID) !== origin) return { origin, status: 'selection_changed' }
        const state = await statusFor(origin)
        if (state.status !== 'needs_auth') return state
        const { data: integrations } = await ctx.integration.list()
        const integration = integrations.find(entry => entry.name === state.connector)
        const oauth = integration?.methods.find(method => method.type === 'oauth')
        if (!oauth) return { ...state, status: 'auth_unavailable' }
        const { data } = await ctx.integration.oauth.connect({ integrationID: integration.id, methodID: oauth.id })
        const url = new URL(data.url)
        if (url.origin !== origin || url.username || url.password) return { ...state, status: 'auth_unavailable' }
        return { ...state, url: url.href }
      },
    })
  },
}
