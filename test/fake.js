// A minimal stand-in for n8n's IExecuteFunctions / IPollFunctions: parameters from a map,
// HTTP answers from a queue (a function gets the request, an Error is thrown), every request recorded
export const fakeContext = ({
  params = [{}],
  answers = [],
  credentials = { apiKey: 'k-test', baseUrl: 'https://dcxv.com' },
  continueOnFail = false,
  mode = 'trigger',
  staticData = {},
  nodeId = '8c3e1f2a-0b4d-4e5f-9a6b-7c8d9e0f1a2b',
  runIndex = 0,
} = {}) => {
  const calls = []
  const queue = [...answers]
  return {
    calls,
    staticData,
    getInputData: () => params.map(() => ({ json: {} })),
    getNodeParameter: (name, i, fallback) => {
      const p = params[typeof i === 'number' ? i : 0] || {}
      if (name in p) return p[name]
      if (fallback !== undefined) return fallback
      throw new Error(`no parameter ${name}`)
    },
    getCredentials: async () => credentials,
    getNode: () => ({ id: nodeId, name: 'DCXV', type: 'n8n-nodes-dcxv.dcxv', typeVersion: 1, position: [0, 0], parameters: {} }),
    continueOnFail: () => continueOnFail,
    getMode: () => mode,
    getExecutionId: () => '4242',
    getWorkflowDataProxy: () => ({ $runIndex: runIndex }),
    getWorkflowStaticData: () => staticData,
    helpers: {
      httpRequestWithAuthentication: async (credential, options) => {
        calls.push({ credential, options })
        if (!queue.length) throw new Error('unexpected request: ' + JSON.stringify(options.body))
        const a = queue.shift()
        const v = typeof a === 'function' ? a(options) : a
        if (v instanceof Error) throw v
        return v
      },
    },
  }
}

export const gql = (data, errors) => (errors ? { data, errors } : { data })

export const body = (c) => c.options.body
