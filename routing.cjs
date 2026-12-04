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

module.exports = routing
