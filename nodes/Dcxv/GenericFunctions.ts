import type {
  IDataObject,
  IExecuteFunctions,
  IHttpRequestOptions,
  ILoadOptionsFunctions,
  INodePropertyOptions,
  IPollFunctions,
  JsonObject,
} from 'n8n-workflow'
import { NodeApiError, NodeOperationError } from 'n8n-workflow'

export type DcxvContext = IExecuteFunctions | IPollFunctions | ILoadOptionsFunctions

// Operations copied from dcxv-cli src/queries.js (checked against api-my SDL by
// test/schema-sync.test.ts). An unknown field nulls the whole answer, so never add one ad hoc.
// The credential fields (pass, ipmi, k8sKubeconfig) are left out unless asked for.

export const Q_ACCOUNT = `query {
  userMy { id fname lname email rest curr sign discount overdraft need_pay can_pay }
}`

export const Q_SERVERS = `query {
  productMy {
    id vid type hostname os
    ip ips { ip mac ptr } mac
    created installed active next_pay min_months price discount
    cpu cores ram hdd hdd2 hdd3 hdd4 bw ipcnt backup
    login autoprolong blocked blocked_reason intest
  }
}`

const SERVER_FIELDS = `id vid type created installed next_pay min_months active autoprolong
    blocked blocked_reason intest name cpu cores ram hdd hdd2 hdd3 hdd4 mobo
    bw ipcnt autoreboot ip ips { ip mac ptr } mac backup backup_freq snaps hostname os iso
    client_notes login price discount notify_emails notice_to_client k8s k8sStatus`

export const serverQuery = (withCredentials: boolean) => `query($id: Int!) {
  productId(id: $id) {
    ${SERVER_FIELDS}${withCredentials ? ' pass ipmi k8sKubeconfig' : ''}
  }
}`

export const M_PRODUCT_SET = `mutation($inp: inpProdSet!) {
  productSet(inp: $inp) { id err ret progress hostname blocked blocked_reason ips { ip mac ptr } os }
}`

export const M_PRODUCT_ORDER = `mutation($inp: inpProdOrder!) {
  productOrder(inp: $inp) {
    id err code ret type created installed next_pay min_months active
    hostname os cpu cores ram hdd bw ipcnt ip login price discount
  }
}`

export const Q_CALC_PRICE = `query($inp: inpProdOrder!) {
  productCalcPrice(inp: $inp) { price ok reason promo }
}`

export const M_PRODUCT_REM = `mutation($id: Int!) { productRem(id: $id) }`

export const Q_PRODUCT_OS = `query { productOS { id name } }`

export const Q_CALC_PRICE_TABLE = `query { calcPrice }`

export const DEFAULT_BASE_URL = 'https://dcxv.com'

export const baseUrlOf = (raw: unknown) => {
  const url = String(raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  // the key goes in a header: never over plain http
  if (!/^https:\/\/[^/\s]+$/i.test(url)) throw new Error(`Base URL must be https://<host>, got "${url}"`)
  return url
}

const SCOPE_HINT = 'The API key lacks a scope. Create a key with the scopes this operation needs (read, write, billing) at https://dcxv.com/my/api'

export async function dcxvRequest(this: DcxvContext, query: string, variables?: IDataObject): Promise<IDataObject> {
  const credentials = await this.getCredentials('dcxvApi')
  let url: string
  try {
    url = baseUrlOf(credentials.baseUrl)
  } catch (e) {
    throw new NodeOperationError(this.getNode(), (e as Error).message)
  }
  const options: IHttpRequestOptions = {
    method: 'POST',
    url: `${url}/api/graphql`,
    headers: { 'Content-Type': 'application/json' },
    body: variables ? { query, variables } : { query },
    json: true,
    // the key is in a header: never follow a redirect to another host
    disableFollowRedirect: true,
  }
  let res: unknown
  try {
    res = await this.helpers.httpRequestWithAuthentication.call(this, 'dcxvApi', options)
  } catch (error) {
    throw new NodeApiError(this.getNode(), error as JsonObject)
  }
  // api-my answers an empty 200 to some malformed requests (a variable of the wrong type)
  if (!res || typeof res !== 'object') {
    throw new NodeApiError(this.getNode(), {} as JsonObject, {
      message: 'Empty or non-JSON response from the DCXV API',
      description: 'Usually a variable of the wrong type (a number sent as a string or the other way round)',
    })
  }
  const body = res as { data?: IDataObject | null; errors?: Array<{ message?: string }> }
  if (Array.isArray(body.errors) && body.errors.length) {
    const message = body.errors.map((e) => e?.message || 'unknown error').join('; ')
    throw new NodeApiError(this.getNode(), body as unknown as JsonObject, {
      message,
      description: /API key scope:/.test(message) ? SCOPE_HINT : undefined,
    })
  }
  if (!body.data || typeof body.data !== 'object') {
    throw new NodeApiError(this.getNode(), body as unknown as JsonObject, { message: 'The DCXV API returned no data' })
  }
  return body.data
}

// Server status from the list fields: what the trigger compares between polls
export const serverStatus = (s: IDataObject) => {
  if (s.blocked) return 'blocked'
  if (!s.installed) return 'pending'
  if (!s.active) return 'inactive'
  return 'active'
}

export const SECRET_FIELDS = ['pass', 'ipmi', 'k8sKubeconfig']

// defence in depth: a credential field never reaches the output unless asked for
export const stripSecrets = (o: IDataObject) => {
  const out = { ...o }
  for (const k of SECRET_FIELDS) delete out[k]
  return out
}

export interface OrderParams {
  cluster: number
  osId: number
  osName: string
  cores: number
  ram: number
  disk: number
  ip: number
  backup: number
  hostname?: string
  sshkey?: string
  idem?: string
}

const posInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0

// inpProdOrder: ram and hdd are Strings in the schema, cores / ip / backup / vid / oid Ints
export const buildOrderInput = (p: OrderParams): IDataObject => {
  for (const [k, v] of Object.entries({ cluster: p.cluster, osId: p.osId, cores: p.cores, ram: p.ram, disk: p.disk, ip: p.ip })) {
    if (!posInt(v)) throw new Error(`${k} must be a positive whole number, got ${v}`)
  }
  if (!Number.isInteger(p.backup) || p.backup < 0 || p.backup > 7) throw new Error(`backup must be 0..7, got ${p.backup}`)
  const inp: IDataObject = {
    type: 'cloud',
    vid: p.cluster,
    oid: p.osId,
    os: p.osName,
    cores: p.cores,
    ram: String(p.ram),
    hdd: String(p.disk),
    ip: p.ip,
    backup: p.backup,
  }
  if (p.hostname) inp.hostname = p.hostname
  if (p.sshkey) inp.sshkey = p.sshkey
  if (p.idem) {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(p.idem)) throw new Error('Idempotency key must be 8-64 characters of A-Z a-z 0-9 _ -')
    inp.idem = p.idem
  }
  return inp
}

// api-my keys idem on client + key only: anything that may order again in the same execution
// (a second Order node, a loop, an AI tool call) needs its own key; 8-64 of [A-Za-z0-9_-]
export const defaultIdem = (executionId: string, nodeId: string, runIndex: number, item: number) => {
  const clean = (v: unknown) => String(v ?? '').replace(/[^A-Za-z0-9]/g, '')
  return `n8n-${clean(executionId).slice(0, 20)}-${clean(nodeId).slice(0, 12)}-${runIndex}-${item}`.slice(0, 64)
}

export const POWER_COMMANDS: Record<string, string> = {
  start: 'START',
  stop: 'STOP',
  reset: 'RESET',
  shutdown: 'SHUTDOWN',
}

// api-my's ret when the BMC / Proxmox confirmed the command; a failed one answers no ret and no err
export const POWER_DONE: Record<string, string> = {
  START: 'STARTED',
  STOP: 'STOPPED',
  RESET: 'RESTARTED',
  SHUTDOWN: 'SHUTTED',
}

export const checkPowerResult = (r: IDataObject, cmd: string) => {
  if (r.ret !== POWER_DONE[cmd]) throw new Error(`${cmd} of server ${r.id} was not confirmed${r.ret ? `: ${r.ret}` : ' (the server did not answer the command)'}`)
}

export const powerInput = (id: number, command: string): IDataObject => {
  const cmd = POWER_COMMANDS[command]
  if (!cmd) throw new Error(`Unknown power command "${command}"`)
  return { id, cmd }
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

export const ptrInput = (id: number, ip: string, ptr: string): IDataObject => {
  const addr = ip.trim()
  const name = ptr.trim()
  if (!IPV4.test(addr) && !addr.includes(':')) throw new Error(`"${ip}" is not an IP address`)
  // api-my ignores an empty IPv4 PTR (no change, no error): refuse it instead of reporting success
  if (IPV4.test(addr) && !name) throw new Error('PTR must not be empty for an IPv4 address')
  return { id, ip: addr, ptr: name }
}

// productSet answers null when it refused (locked server, not yours, bad input masked in production)
export const checkSetResult = (r: IDataObject | null | undefined, what: string): IDataObject => {
  if (!r) throw new Error(`${what} refused: the API returned no result (invalid argument, server locked, or not permitted)`)
  if (r.err) throw new Error(`${what} failed: ${r.err}`)
  return r
}

export const checkPtrResult = (r: IDataObject, ip: string, ptr: string) => {
  if (r.ret && r.ret !== 'OK') throw new Error(`PTR not set: ${r.ret}`)
  if (!IPV4.test(ip.trim())) {
    if (r.ret !== 'OK') throw new Error('PTR not set: the API did not confirm the change')
    return
  }
  const want = ptr.trim().replace(/\.$/, '')
  const row = ((r.ips as IDataObject[]) || []).find((x) => x?.ip === ip.trim())
  if (!row) throw new Error(`PTR not set: ${ip} is not an address of server ${r.id}`)
  if (row.ptr !== want) throw new Error(`PTR not set: ${ip} still has "${row.ptr ?? ''}"`)
}

export const osOptions = (list: IDataObject[] | null | undefined): INodePropertyOptions[] =>
  (list || [])
    .filter((o) => o && o.id != null && !/EOL/i.test(String(o.name)))
    .map((o) => ({ name: String(o.name), value: Number(o.id) }))

// calcPrice is a JSON string of the whole price table; only sellable cloud rows can be ordered
export const clusterOptions = (raw: unknown): INodePropertyOptions[] => {
  let table: unknown = raw
  if (typeof raw === 'string') {
    try {
      table = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(table)) return []
  return table
    .filter((r) => r && r.type === 'cloud' && r.sell)
    .map((r) => ({ name: String(r.cpu), value: Number(r.vid) }))
}

export interface Change {
  server: IDataObject
  status: string
  previousStatus: string | null
}

// Servers whose status differs from the last poll; a server gone from the list is reported as 'deleted'
// once and kept as a 'deleted' tombstone, so an id that comes back is never "new" (no false Ready)
export const diffServers = (prev: Record<string, string>, servers: IDataObject[]) => {
  const next: Record<string, string> = {}
  const changes: Change[] = []
  for (const s of servers) {
    if (!s || s.id == null) continue
    const id = String(s.id)
    const status = serverStatus(s)
    next[id] = status
    if (prev[id] !== status) changes.push({ server: s, status, previousStatus: prev[id] ?? null })
  }
  for (const id of Object.keys(prev)) {
    if (id in next) continue
    next[id] = 'deleted'
    if (prev[id] !== 'deleted') changes.push({ server: { id: Number(id) }, status: 'deleted', previousStatus: prev[id] })
  }
  return { next, changes }
}

// ready = became active from a new order (pending or unseen), not an unblock or a renewal
export const isReady = (c: Change) => c.status === 'active' && (c.previousStatus === null || c.previousStatus === 'pending')
