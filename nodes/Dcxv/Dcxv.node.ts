import type {
  IDataObject,
  IExecuteFunctions,
  ILoadOptionsFunctions,
  INodeExecutionData,
  INodePropertyOptions,
  INodeType,
  INodeTypeDescription,
  JsonObject,
} from 'n8n-workflow'
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow'
import {
  buildOrderInput,
  checkPowerResult,
  checkPtrResult,
  checkSetResult,
  clusterOptions,
  defaultIdem,
  dcxvRequest,
  M_PRODUCT_ORDER,
  M_PRODUCT_REM,
  M_PRODUCT_SET,
  osOptions,
  powerInput,
  ptrInput,
  Q_ACCOUNT,
  Q_CALC_PRICE,
  Q_CALC_PRICE_TABLE,
  Q_PRODUCT_OS,
  Q_SERVERS,
  serverQuery,
  stripSecrets,
} from './GenericFunctions'

const server = (operation: string[]) => ({ show: { resource: ['server'], operation } })

const serverId = (operation: string[]) => ({
  displayName: 'Server ID',
  name: 'serverId',
  type: 'number' as const,
  required: true,
  default: 0,
  typeOptions: { minValue: 1 },
  displayOptions: server(operation),
  description: 'The server (order) ID, as in the DCXV panel',
})

export class Dcxv implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'DCXV',
    name: 'dcxv',
    icon: { light: 'file:../../icons/dcxv.svg', dark: 'file:../../icons/dcxv.dark.svg' },
    group: ['output'],
    version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description: 'Manage DCXV cloud and dedicated servers and read the account balance',
    defaults: { name: 'DCXV' },
    usableAsTool: true,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'dcxvApi', required: true }],
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        options: [
          { name: 'Account', value: 'account' },
          { name: 'Server', value: 'server' },
        ],
        default: 'server',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['account'] } },
        options: [
          { name: 'Get Balance', value: 'getBalance', description: 'Get the balance (field rest) and currency', action: 'Get the account balance' },
        ],
        default: 'getBalance',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['server'] } },
        options: [
          { name: 'Delete', value: 'delete', description: 'Delete a server. Irreversible: the server and its data are gone.', action: 'Delete a server' },
          { name: 'Get', value: 'get', description: 'Get one server', action: 'Get a server' },
          { name: 'Get Many', value: 'getAll', description: 'List the servers of the account', action: 'Get many servers' },
          { name: 'Order', value: 'order', description: 'Order a cloud server. Spends money: needs a key with write + billing scope.', action: 'Order a cloud server' },
          { name: 'Power', value: 'power', description: 'Start, stop, reset or shut down a server', action: 'Power a server' },
          { name: 'Reinstall', value: 'reinstall', description: 'Reinstall the OS of a cloud server. Wipes its disk.', action: 'Reinstall a server' },
          { name: 'Set rDNS', value: 'setPtr', description: 'Set the PTR (reverse DNS) record of one of its IPs', action: 'Set the r DNS of a server IP' },
        ],
        default: 'getAll',
      },

      // getAll
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: true,
        displayOptions: server(['getAll']),
        description: 'Whether to return all results or only up to a given limit',
      },
      {
        displayName: 'Limit',
        name: 'limit',
        type: 'number',
        default: 50,
        typeOptions: { minValue: 1 },
        displayOptions: { show: { resource: ['server'], operation: ['getAll'], returnAll: [false] } },
        description: 'Max number of results to return',
      },

      serverId(['get', 'delete', 'power', 'reinstall', 'setPtr']),

      // get
      {
        displayName: 'Include Credentials',
        name: 'includeCredentials',
        type: 'boolean',
        default: false,
        displayOptions: server(['get']),
        description: 'Whether to include the root password, IPMI logins and kubeconfig in the output. They need a key with write scope (a read-only key gets null), and they stay in the execution log.',
      },

      // delete
      {
        displayName: 'Deleting a server is irreversible: the server and its data cannot be restored',
        name: 'deleteNotice',
        type: 'notice',
        default: '',
        displayOptions: server(['delete']),
      },

      // power
      {
        displayName: 'Command',
        name: 'command',
        type: 'options',
        required: true,
        options: [
          { name: 'Reset', value: 'reset', description: 'Hard reset' },
          { name: 'Shutdown', value: 'shutdown', description: 'Graceful OS shutdown' },
          { name: 'Start', value: 'start' },
          { name: 'Stop', value: 'stop', description: 'Hard power off' },
        ],
        default: 'start',
        displayOptions: server(['power']),
      },

      // reinstall
      {
        displayName: 'Reinstalling wipes the server disk: every file on it is lost, and a Kubernetes install is removed',
        name: 'reinstallNotice',
        type: 'notice',
        default: '',
        displayOptions: server(['reinstall']),
      },

      // order
      {
        displayName: 'Ordering charges the account balance: the key needs write + billing scope',
        name: 'orderNotice',
        type: 'notice',
        default: '',
        displayOptions: server(['order']),
      },
      {
        displayName: 'Cluster Name or ID',
        name: 'cluster',
        type: 'options',
        typeOptions: { loadOptionsMethod: 'getClusters' },
        required: true,
        default: '',
        displayOptions: server(['order']),
        description: 'The cloud cluster (location and CPU). Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
      },
      {
        displayName: 'OS Name or ID',
        name: 'osId',
        type: 'options',
        typeOptions: { loadOptionsMethod: 'getOperatingSystems' },
        required: true,
        default: '',
        displayOptions: server(['order', 'reinstall']),
        description: 'The OS image. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
      },
      {
        displayName: 'vCPU',
        name: 'cores',
        type: 'number',
        required: true,
        default: 2,
        typeOptions: { minValue: 1 },
        displayOptions: server(['order']),
      },
      {
        displayName: 'RAM (GB)',
        name: 'ram',
        type: 'number',
        required: true,
        default: 4,
        typeOptions: { minValue: 1 },
        displayOptions: server(['order']),
      },
      {
        displayName: 'Disk (GB)',
        name: 'disk',
        type: 'number',
        required: true,
        default: 40,
        typeOptions: { minValue: 1 },
        displayOptions: server(['order']),
      },
      {
        displayName: 'Additional Fields',
        name: 'additionalFields',
        type: 'collection',
        placeholder: 'Add Field',
        default: {},
        displayOptions: server(['order']),
        options: [
          {
            displayName: 'Backups',
            name: 'backup',
            type: 'number',
            default: 0,
            typeOptions: { minValue: 0, maxValue: 7 },
            description: 'Backup copies kept (0-7), billed monthly',
          },
          {
            displayName: 'Hostname',
            name: 'hostname',
            type: 'string',
            default: '',
            description: 'Generated when empty',
          },
          {
            displayName: 'Idempotency Key',
            name: 'idem',
            type: 'string',
            default: '',
            description: '8-64 characters of A-Z a-z 0-9 _ -. A retry with the same key returns the first order instead of buying a second server.',
          },
          {
            displayName: 'IPv4 Addresses',
            name: 'ip',
            type: 'number',
            default: 1,
            typeOptions: { minValue: 1 },
          },
          {
            displayName: 'SSH Public Key',
            name: 'sshkey',
            type: 'string',
            default: '',
          },
        ],
      },

      // setPtr
      {
        displayName: 'IP Address',
        name: 'ip',
        type: 'string',
        required: true,
        default: '',
        placeholder: '203.0.113.10',
        displayOptions: server(['setPtr']),
        description: 'An IPv4 or IPv6 address of this server',
      },
      {
        displayName: 'PTR',
        name: 'ptr',
        type: 'string',
        required: true,
        default: '',
        placeholder: 'mail.example.com',
        displayOptions: server(['setPtr']),
        description: 'The host name the address resolves back to',
      },
    ],
  }

  methods = {
    loadOptions: {
      async getOperatingSystems(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
        const data = await dcxvRequest.call(this, Q_PRODUCT_OS)
        return osOptions(data.productOS as IDataObject[])
      },
      async getClusters(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
        const data = await dcxvRequest.call(this, Q_CALC_PRICE_TABLE)
        return clusterOptions(data.calcPrice)
      },
    },
  }

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData()
    const out: INodeExecutionData[] = []
    const fail = (message: string, itemIndex: number) => new NodeOperationError(this.getNode(), message, { itemIndex })
    // a validation message of GenericFunctions becomes a NodeOperationError of this item
    const check = <T>(fn: () => T, i: number): T => {
      try {
        return fn()
      } catch (e) {
        throw fail((e as Error).message, i)
      }
    }

    // idempotency keys sent in this run: one key on two items would buy one server and report two
    const idems = new Set<string>()

    for (let i = 0; i < items.length; i++) {
      try {
        const resource = this.getNodeParameter('resource', i) as string
        const operation = this.getNodeParameter('operation', i) as string
        const push = (json: IDataObject) => out.push({ json, pairedItem: { item: i } })

        if (resource === 'account' && operation === 'getBalance') {
          const data = await dcxvRequest.call(this, Q_ACCOUNT)
          if (!data.userMy) throw fail('Not authenticated: the key is invalid or has no read scope', i)
          push(data.userMy as IDataObject)
          continue
        }
        if (resource !== 'server') throw fail(`Unknown resource "${resource}"`, i)

        if (operation === 'getAll') {
          const data = await dcxvRequest.call(this, Q_SERVERS)
          if (!Array.isArray(data.productMy)) throw fail('Not authenticated: the key is invalid or has no read scope', i)
          let list = (data.productMy as IDataObject[]).filter(Boolean)
          if (!this.getNodeParameter('returnAll', i)) list = list.slice(0, this.getNodeParameter('limit', i) as number)
          for (const s of list) push(stripSecrets(s))
          continue
        }

        if (operation === 'order') {
          const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject
          const osId = Number(this.getNodeParameter('osId', i))
          const osData = await dcxvRequest.call(this, Q_PRODUCT_OS)
          const os = ((osData.productOS as IDataObject[]) || []).find((o) => o && Number(o.id) === osId)
          if (!os) throw fail(`Unknown OS id ${osId}`, i)
          const inp = check(() => buildOrderInput({
            cluster: Number(this.getNodeParameter('cluster', i)),
            osId,
            osName: String(os.name),
            cores: Number(this.getNodeParameter('cores', i)),
            ram: Number(this.getNodeParameter('ram', i)),
            disk: Number(this.getNodeParameter('disk', i)),
            ip: Number(extra.ip ?? 1),
            backup: Number(extra.backup ?? 0),
            hostname: extra.hostname as string,
            sshkey: extra.sshkey as string,
            // default: one key per execution, node, run (a loop, another tool call) and item; Retry On Fail
            // repeats the same run, so a retry gets the first order back instead of a second server
            idem: (extra.idem as string) || defaultIdem(this.getExecutionId(), this.getNode().id, Number(this.getWorkflowDataProxy(i).$runIndex ?? 0), i),
          }), i)
          if (idems.has(inp.idem as string)) throw fail(`Idempotency key "${inp.idem}" is already used by another item of this run: give each item its own key`, i)
          idems.add(inp.idem as string)
          // productOrder needs the price; api-my recomputes and refuses a lower one
          const calc = (await dcxvRequest.call(this, Q_CALC_PRICE, { inp })).productCalcPrice as IDataObject
          if (!calc || !calc.ok) throw fail(`Price check failed: ${calc?.reason || 'no answer'}`, i)
          const data = await dcxvRequest.call(this, M_PRODUCT_ORDER, { inp: { ...inp, price: calc.price } })
          const r = data.productOrder as IDataObject
          if (!r || r.err || !r.id) {
            throw new NodeApiError(this.getNode(), (r || {}) as JsonObject, {
              message: `Order failed: ${r?.err || 'the API returned no result'}`,
              description: r?.code ? `code ${r.code}` : undefined,
              itemIndex: i,
            })
          }
          push(stripSecrets(r))
          continue
        }

        const id = Number(this.getNodeParameter('serverId', i))
        if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw fail(`Server ID must be a positive whole number, got ${id}`, i)

        if (operation === 'get') {
          const withCredentials = this.getNodeParameter('includeCredentials', i, false) as boolean
          const data = await dcxvRequest.call(this, serverQuery(withCredentials), { id })
          if (!data.productId) throw fail(`Server ${id} not found in this account`, i)
          const s = data.productId as IDataObject
          push(withCredentials ? s : stripSecrets(s))
        } else if (operation === 'delete') {
          const data = await dcxvRequest.call(this, M_PRODUCT_REM, { id })
          if (data.productRem !== true) throw fail(`Server ${id} was not deleted (not found, locked, or not permitted)`, i)
          push({ id, deleted: true })
        } else if (operation === 'power') {
          const command = this.getNodeParameter('command', i) as string
          const inp = check(() => powerInput(id, command), i)
          const data = await dcxvRequest.call(this, M_PRODUCT_SET, { inp })
          const r = check(() => checkSetResult(data.productSet as IDataObject, `${inp.cmd} of server ${id}`), i)
          check(() => checkPowerResult(r, inp.cmd as string), i)
          push(r)
        } else if (operation === 'reinstall') {
          const oid = Number(this.getNodeParameter('osId', i))
          if (!Number.isInteger(oid) || oid < 1) throw fail('Choose an OS to reinstall', i)
          const data = await dcxvRequest.call(this, M_PRODUCT_SET, { inp: { id, cmd: 'REINSTALL', oid, k8s: 'NONE' } })
          const r = check(() => checkSetResult(data.productSet as IDataObject, `Reinstall of server ${id}`), i)
          // only cloud servers reinstall through the API (ret OK); any other answers no ret and nothing happens
          if (r.ret !== 'OK') throw fail(`Reinstall of server ${id} was not started: the API did not confirm it (only cloud servers can be reinstalled this way)`, i)
          push(r)
        } else if (operation === 'setPtr') {
          const ip = this.getNodeParameter('ip', i) as string
          const ptr = this.getNodeParameter('ptr', i) as string
          const inp = check(() => ptrInput(id, ip, ptr), i)
          const data = await dcxvRequest.call(this, M_PRODUCT_SET, { inp })
          const r = check(() => checkSetResult(data.productSet as IDataObject, `PTR of ${ip}`), i)
          check(() => checkPtrResult(r, ip, ptr), i)
          push(r)
        } else {
          throw fail(`Unknown operation "${operation}"`, i)
        }
      } catch (error) {
        if (this.continueOnFail()) {
          out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } })
          continue
        }
        throw error instanceof NodeApiError || error instanceof NodeOperationError
          ? error
          : new NodeOperationError(this.getNode(), error as Error, { itemIndex: i })
      }
    }
    return [out]
  }
}
