import { describe, expect, test } from 'bun:test'
import { NodeApiError } from 'n8n-workflow'
import {
  baseUrlOf,
  buildOrderInput,
  checkPtrResult,
  checkSetResult,
  clusterOptions,
  dcxvRequest,
  defaultIdem,
  diffServers,
  isReady,
  osOptions,
  powerInput,
  ptrInput,
  Q_ACCOUNT,
  serverStatus,
  stripSecrets,
} from '../nodes/Dcxv/GenericFunctions.ts'
import { DcxvApi } from '../credentials/DcxvApi.credentials.ts'
import { body, fakeContext, gql } from './fake.js'

const order = { cluster: 16, osId: 101, osName: 'Ubuntu 24.04', cores: 2, ram: 4, disk: 40, ip: 1, backup: 0 }

describe('baseUrlOf', () => {
  test('default, trailing slashes, https only', () => {
    expect(baseUrlOf(undefined)).toBe('https://dcxv.com')
    expect(baseUrlOf('')).toBe('https://dcxv.com')
    expect(baseUrlOf(' https://dcxv.com/// ')).toBe('https://dcxv.com')
    expect(() => baseUrlOf('http://dcxv.com')).toThrow('https')
    expect(() => baseUrlOf('https://dcxv.com/api')).toThrow()
    expect(() => baseUrlOf('dcxv.com')).toThrow()
  })
})

describe('dcxvRequest', () => {
  test('POSTs the query to <base>/api/graphql with the dcxvApi credential', async () => {
    const ctx = fakeContext({ answers: [gql({ userMy: { id: 1 } })], credentials: { apiKey: 'x', baseUrl: 'https://dcxv.com/' } })
    const data = await dcxvRequest.call(ctx, Q_ACCOUNT)
    expect(data).toEqual({ userMy: { id: 1 } })
    expect(ctx.calls[0].credential).toBe('dcxvApi')
    expect(ctx.calls[0].options.method).toBe('POST')
    expect(ctx.calls[0].options.url).toBe('https://dcxv.com/api/graphql')
    expect(ctx.calls[0].options.json).toBe(true)
    expect(ctx.calls[0].options.disableFollowRedirect).toBe(true)
    expect(body(ctx.calls[0])).toEqual({ query: Q_ACCOUNT })
  })

  test('sends variables when given', async () => {
    const ctx = fakeContext({ answers: [gql({ productId: null })] })
    await dcxvRequest.call(ctx, 'query($id: Int!) { productId(id: $id) { id } }', { id: 7 })
    expect(body(ctx.calls[0]).variables).toEqual({ id: 7 })
  })

  test('GraphQL errors become a NodeApiError with every message', async () => {
    const ctx = fakeContext({ answers: [gql(null, [{ message: 'no server by ID: 5' }, { message: 'second' }])] })
    const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
    expect(e).toBeInstanceOf(NodeApiError)
    expect(e.message).toBe('no server by ID: 5; second')
  })

  test('a scope refusal names the scope and tells how to fix it', async () => {
    const ctx = fakeContext({ answers: [gql({ productOrder: null }, [{ message: 'API key scope: write + billing required' }])] })
    const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
    expect(e).toBeInstanceOf(NodeApiError)
    expect(e.message).toBe('API key scope: write + billing required')
    expect(e.description).toContain('dcxv.com/my/api')
  })

  test('an empty 200 body (wrong variable type) is an error, not success', async () => {
    for (const answer of ['', null, 'OK']) {
      const ctx = fakeContext({ answers: [answer] })
      const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
      expect(e).toBeInstanceOf(NodeApiError)
      expect(e.message).toContain('Empty or non-JSON')
    }
  })

  test('data null without errors is an error', async () => {
    const ctx = fakeContext({ answers: [{ data: null }] })
    const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
    expect(e.message).toBe('The DCXV API returned no data')
  })

  test('an HTTP failure is wrapped in NodeApiError', async () => {
    const ctx = fakeContext({ answers: [Object.assign(new Error('Request failed with status code 502'), { httpCode: '502' })] })
    const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
    expect(e).toBeInstanceOf(NodeApiError)
  })

  test('a plain-http base URL never sends the key', async () => {
    const ctx = fakeContext({ credentials: { apiKey: 'x', baseUrl: 'http://dcxv.com' } })
    const e = await dcxvRequest.call(ctx, Q_ACCOUNT).catch((x) => x)
    expect(e.message).toContain('https')
    expect(ctx.calls.length).toBe(0)
  })
})

describe('credential test request', () => {
  // the n8n expression body, run as plain JS
  const expr = new DcxvApi().test.request.baseURL.replace(/^=\{\{([\s\S]*)\}\}$/, '$1')
  const baseURL = (baseUrl) => new Function('$credentials', `return (${expr})`)({ baseUrl })

  test('https base URL is used, trailing slashes dropped', () => {
    expect(baseURL('https://dcxv.com')).toBe('https://dcxv.com')
    expect(baseURL(' https://dcxv.com// ')).toBe('https://dcxv.com')
    expect(baseURL('HTTPS://dcxv.com')).toBe('HTTPS://dcxv.com')
    expect(baseUrlOf('HTTPS://dcxv.com')).toBe('HTTPS://dcxv.com')
    // empty = the default, as the node does
    expect(baseURL('')).toBe('https://dcxv.com')
    expect(baseURL(undefined)).toBe('https://dcxv.com')
  })

  test('anything else never reaches a real host with the key', () => {
    for (const bad of ['http://dcxv.com', 'dcxv.com', 'https://dcxv.com/api', 'ftp://x', 'https://evil.example/x']) {
      expect(baseURL(bad)).toBe('https://base-url-must-be-https.invalid')
    }
  })

  test('the rules reject a bad key (userMy null) and a failed query (data null)', () => {
    const rules = new DcxvApi().test.rules
    expect(rules.map((r) => [r.properties.key, r.properties.value])).toEqual([['data.userMy', null], ['data', null]])
  })
})

describe('buildOrderInput', () => {
  test('cloud order: ram and hdd as strings, the rest as ints', () => {
    expect(buildOrderInput(order)).toEqual({
      type: 'cloud', vid: 16, oid: 101, os: 'Ubuntu 24.04', cores: 2, ram: '4', hdd: '40', ip: 1, backup: 0,
    })
  })

  test('optional fields only when set', () => {
    const inp = buildOrderInput({ ...order, hostname: 'web1', sshkey: 'ssh-ed25519 AAA', idem: 'n8n-run-42' })
    expect(inp.hostname).toBe('web1')
    expect(inp.sshkey).toBe('ssh-ed25519 AAA')
    expect(inp.idem).toBe('n8n-run-42')
    expect('hostname' in buildOrderInput({ ...order, hostname: '' })).toBe(false)
  })

  test('refuses zero, negative, fractional and NaN sizes', () => {
    for (const bad of [{ cores: 0 }, { ram: -1 }, { disk: 1.5 }, { cluster: NaN }, { osId: 0 }, { ip: 0 }]) {
      expect(() => buildOrderInput({ ...order, ...bad })).toThrow('positive whole number')
    }
  })

  test('backup 0..7', () => {
    expect(buildOrderInput({ ...order, backup: 7 }).backup).toBe(7)
    expect(() => buildOrderInput({ ...order, backup: 8 })).toThrow('0..7')
    expect(() => buildOrderInput({ ...order, backup: -1 })).toThrow('0..7')
  })

  test('idempotency key format as api-my checks it', () => {
    expect(buildOrderInput({ ...order, idem: 'a'.repeat(8) }).idem).toBe('aaaaaaaa')
    expect(buildOrderInput({ ...order, idem: 'a'.repeat(64) }).idem).toBe('a'.repeat(64))
    for (const idem of ['short', 'a'.repeat(65), 'has space1', 'ünicode-key']) {
      expect(() => buildOrderInput({ ...order, idem })).toThrow('Idempotency')
    }
  })
})

describe('power / ptr / set results', () => {
  test('power commands map to ProductCMD', () => {
    expect(powerInput(5, 'start')).toEqual({ id: 5, cmd: 'START' })
    expect(powerInput(5, 'stop')).toEqual({ id: 5, cmd: 'STOP' })
    expect(powerInput(5, 'reset')).toEqual({ id: 5, cmd: 'RESET' })
    expect(powerInput(5, 'shutdown')).toEqual({ id: 5, cmd: 'SHUTDOWN' })
    // PASS / REINSTALL / KVM are not power commands
    for (const c of ['pass', 'reinstall', 'kvm', 'START', '']) expect(() => powerInput(5, c)).toThrow('Unknown power')
  })

  test('ptrInput trims, refuses a non-IP and an empty IPv4 PTR', () => {
    expect(ptrInput(5, ' 203.0.113.10 ', ' mail.example.com ')).toEqual({ id: 5, ip: '203.0.113.10', ptr: 'mail.example.com' })
    expect(ptrInput(5, '2001:db8::5', '')).toEqual({ id: 5, ip: '2001:db8::5', ptr: '' })
    expect(() => ptrInput(5, 'mail.example.com', 'x.example.com')).toThrow('not an IP')
    expect(() => ptrInput(5, '203.0.113.10', '  ')).toThrow('must not be empty')
  })

  test('checkSetResult: null and err are failures', () => {
    expect(() => checkSetResult(null, 'STOP')).toThrow('refused')
    expect(() => checkSetResult(undefined, 'STOP')).toThrow('refused')
    expect(() => checkSetResult({ id: 5, err: 'rate limit 30' }, 'STOP')).toThrow('STOP failed: rate limit 30')
    expect(checkSetResult({ id: 5, ret: 'OK' }, 'STOP')).toEqual({ id: 5, ret: 'OK' })
  })

  test('checkPtrResult: IPv4 is confirmed from the ips read back', () => {
    const r = { id: 5, ret: null, ips: [{ ip: '203.0.113.10', mac: 'aa', ptr: 'mail.example.com' }] }
    expect(() => checkPtrResult(r, '203.0.113.10', 'mail.example.com.')).not.toThrow()
    expect(() => checkPtrResult(r, '203.0.113.11', 'mail.example.com')).toThrow('not an address of server 5')
    expect(() => checkPtrResult(r, '203.0.113.10', 'other.example.com')).toThrow('still has "mail.example.com"')
    expect(() => checkPtrResult({ ...r, ret: 'ptr invalid' }, '203.0.113.10', 'bad_name')).toThrow('ptr invalid')
    expect(() => checkPtrResult({ id: 5, ips: null }, '203.0.113.10', 'a.b')).toThrow('not an address')
  })

  test('checkPtrResult: IPv6 needs ret OK', () => {
    expect(() => checkPtrResult({ id: 5, ret: 'OK' }, '2001:db8::5', 'a.example.com')).not.toThrow()
    expect(() => checkPtrResult({ id: 5, ret: 'ip6 not found' }, '2001:db8::5', 'a.example.com')).toThrow('ip6 not found')
    expect(() => checkPtrResult({ id: 5, ret: null }, '2001:db8::5', 'a.example.com')).toThrow('did not confirm')
  })
})

describe('option lists', () => {
  test('osOptions drops EOL images and empty rows', () => {
    expect(osOptions([{ id: 1, name: 'Ubuntu 24.04' }, { id: 2, name: 'CentOS 7 EOL' }, null, { id: null, name: 'x' }])).toEqual([
      { name: 'Ubuntu 24.04', value: 1 },
    ])
    expect(osOptions(null)).toEqual([])
  })

  test('clusterOptions parses the calcPrice JSON string, sellable cloud rows only', () => {
    const raw = JSON.stringify([
      { type: 'cloud', vid: 16, cpu: 'EPYC CZ', sell: 1 },
      { type: 'cloud', vid: 35, cpu: 'CF', sell: 0 },
      { type: 'storage', vid: 3, cpu: 'S3', sell: 1 },
    ])
    expect(clusterOptions(raw)).toEqual([{ name: 'EPYC CZ', value: 16 }])
    expect(clusterOptions([{ type: 'cloud', vid: 1, cpu: 'A', sell: true }])).toEqual([{ name: 'A', value: 1 }])
    expect(clusterOptions('not json')).toEqual([])
    expect(clusterOptions(null)).toEqual([])
    expect(clusterOptions('{}')).toEqual([])
  })
})

describe('server status and diff', () => {
  test('serverStatus', () => {
    expect(serverStatus({ blocked: true, installed: 1, active: true })).toBe('blocked')
    expect(serverStatus({ installed: null, active: false })).toBe('pending')
    expect(serverStatus({ installed: 0, active: true })).toBe('pending')
    expect(serverStatus({ installed: 1700000000, active: false })).toBe('inactive')
    expect(serverStatus({ installed: 1700000000, active: true, blocked: false })).toBe('active')
  })

  test('stripSecrets removes pass, ipmi and kubeconfig only, without touching the input', () => {
    const s = { id: 1, login: 'root', pass: 'p', ipmi: ['a'], k8sKubeconfig: 'k', hostname: 'h' }
    expect(stripSecrets(s)).toEqual({ id: 1, login: 'root', hostname: 'h' })
    expect(s.pass).toBe('p')
  })

  test('diffServers: new, changed, unchanged, deleted', () => {
    const prev = { '1': 'pending', '2': 'active', '3': 'active' }
    const servers = [
      { id: 1, installed: 1, active: true },
      { id: 2, installed: 1, active: true },
      { id: 4, installed: null, active: false },
    ]
    const { next, changes } = diffServers(prev, servers)
    expect(next).toEqual({ '1': 'active', '2': 'active', '4': 'pending', '3': 'deleted' })
    expect(changes.map((c) => [c.server.id, c.previousStatus, c.status])).toEqual([
      [1, 'pending', 'active'],
      [4, null, 'pending'],
      [3, 'active', 'deleted'],
    ])
  })

  test('diffServers: a deleted server is reported once, and is not new when it comes back', () => {
    const { next } = diffServers({ '3': 'active' }, [])
    expect(next).toEqual({ '3': 'deleted' })
    expect(diffServers(next, []).changes).toEqual([])
    const back = diffServers(next, [{ id: 3, installed: 1, active: true }]).changes
    expect(back.map((c) => [c.previousStatus, c.status])).toEqual([['deleted', 'active']])
    expect(isReady(back[0])).toBe(false)
  })

  test('defaultIdem: allowed characters, bounded length', () => {
    expect(defaultIdem('4242', '8c3e1f2a-0b4d-4e5f', 0, 3)).toBe('n8n-4242-8c3e1f2a0b4d-0-3')
    const long = defaultIdem('9'.repeat(40), 'x'.repeat(40), 123456, 999999)
    expect(long).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(defaultIdem('', '', 0, 0)).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(defaultIdem('a/b c', 'é!', 0, 0)).toBe('n8n-abc--0-0')
  })

  test('diffServers: same list twice = no changes (idempotent)', () => {
    const servers = [{ id: 1, installed: 1, active: true }]
    const { next } = diffServers({}, servers)
    expect(diffServers(next, servers).changes).toEqual([])
  })

  test('isReady: pending or unseen -> active only', () => {
    const c = (previousStatus, status) => ({ server: {}, status, previousStatus })
    expect(isReady(c('pending', 'active'))).toBe(true)
    expect(isReady(c(null, 'active'))).toBe(true)
    expect(isReady(c('blocked', 'active'))).toBe(false)
    expect(isReady(c('inactive', 'active'))).toBe(false)
    expect(isReady(c('pending', 'blocked'))).toBe(false)
  })
})
