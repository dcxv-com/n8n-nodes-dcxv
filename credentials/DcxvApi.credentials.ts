import type {
  IAuthenticateGeneric,
  Icon,
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from 'n8n-workflow'

export class DcxvApi implements ICredentialType {
  name = 'dcxvApi'

  displayName = 'DCXV API'

  icon: Icon = { light: 'file:../icons/dcxv.svg', dark: 'file:../icons/dcxv.dark.svg' }

  documentationUrl = 'https://github.com/dcxv-com/n8n-nodes-dcxv#credentials'

  properties: INodeProperties[] = [
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: { password: true },
      required: true,
      default: '',
      description: 'An API key from https://dcxv.com/my/api. Give it only the scopes your workflows need: read, write, billing.',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://dcxv.com',
      description: 'The DCXV site; the node calls <Base URL>/api/graphql. HTTPS only.',
    },
  ]

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiKey}}',
      },
    },
  }

  // a bad key gets 200 {data:{userMy:null}}, a failed query {data:null, errors}
  test: ICredentialTestRequest = {
    request: {
      // the same https-only check as the node: any other value tests against an unresolvable host, the key is not sent
      baseURL: '={{ /^https:\\/\\/[^\\/\\s]+\\/*$/i.test(String($credentials.baseUrl || "https://dcxv.com").trim()) ? String($credentials.baseUrl || "https://dcxv.com").trim().replace(/\\/+$/, "") : "https://base-url-must-be-https.invalid" }}',
      url: '/api/graphql',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { query: 'query { userMy { id email } }' },
      json: true,
    },
    rules: [
      {
        type: 'responseSuccessBody',
        properties: { key: 'data.userMy', value: null, message: 'Invalid API key, or it has no read scope' },
      },
      {
        type: 'responseSuccessBody',
        properties: { key: 'data', value: null, message: 'The DCXV API refused the query' },
      },
    ],
  }
}
