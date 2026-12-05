import { describe, expect, test } from 'bun:test'
import { NodeApiError, NodeOperationError } from 'n8n-workflow'
import { Dcxv } from '../nodes/Dcxv/Dcxv.node.ts'
import { body, fakeContext, gql } from './fake.js'

const node = new Dcxv()
const run = (ctx) => node.execute.call(ctx)

const SERVER = {
  id: 501, type: 'cloud', hostname: 'web1', installed: 1764000000, active: true, blocked: false,
  login: 'root', pass: 'S3cret!pass', ipmi: ['bmc', 'pw'], k8sKubeconfig: 'apiVersion: v1',
  ips: [{ ip: '203.0.113.10', mac: 'aa:bb', ptr: '' }],
}

describe('account', () => {
  test('get balance returns userMy', async () => {
    const u = { id: 9, email: 'a@b.c', rest: 12.5, curr: 'EUR', sign: '€' }
    const ctx = fakeContext({ params: [{ resource: 'account', operation: 'getBalance' }], answers: [gql({ userMy: u })] })
    const [out] = await run(ctx)
    expect(out).toEqual([{ json: u, pairedItem: { item: 0 } }])
    expect(body(ctx.calls[0]).query).toContain('userMy')
  })

  test('a bad key (userMy null) is an error', async () => {
    const ctx = fakeContext({ params: [{ resource: 'account', operation: 'getBalance' }], answers: [gql({ userMy: null })] })
    await expect(run(ctx)).rejects.toThrow('Not authenticated')
  })
})

describe('server read', () => {
  test('get many: one item per server, no credentials, limit', async () => {
    const list = [SERVER, { ...SERVER, id: 502 }, { ...SERVER, id: 503 }]
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'getAll', returnAll: false, limit: 2 }], answers: [gql({ productMy: list })] })
    const [out] = await run(ctx)
    expect(out.map((o) => o.json.id)).toEqual([501, 502])
    for (const o of out) {
      expect(o.json.pass).toBeUndefined()
      expect(o.json.ipmi).toBeUndefined()
    }
    expect(body(ctx.calls[0]).query).not.toMatch(/\bpass\b|\bipmi\b|k8sKubeconfig/)
  })

  test('get many: an empty account gives no items', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'getAll', returnAll: true }], answers: [gql({ productMy: [] })] })
    expect((await run(ctx))[0]).toEqual([])
  })

  test('get: credentials are neither asked for nor returned by default', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'get', serverId: 501 }], answers: [gql({ productId: SERVER })] })
    const [out] = await run(ctx)
    expect(body(ctx.calls[0]).query).not.toMatch(/\bpass\b|\bipmi\b|k8sKubeconfig/)
    expect(body(ctx.calls[0]).variables).toEqual({ id: 501 })
    expect(out[0].json.pass).toBeUndefined()
    expect(out[0].json.ipmi).toBeUndefined()
    expect(out[0].json.k8sKubeconfig).toBeUndefined()
    expect(out[0].json.hostname).toBe('web1')
  })

  test('get with Include Credentials asks for and returns them', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'get', serverId: 501, includeCredentials: true }], answers: [gql({ productId: SERVER })] })
    const [out] = await run(ctx)
    expect(body(ctx.calls[0]).query).toMatch(/pass ipmi k8sKubeconfig/)
    expect(out[0].json.pass).toBe('S3cret!pass')
  })

  test('get: not found', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'get', serverId: 999 }], answers: [gql({ productId: null })] })
    await expect(run(ctx)).rejects.toThrow('Server 999 not found')
  })

  test('a number from an expression may arrive as a string', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'get', serverId: '501' }], answers: [gql({ productId: { id: 501 } })] })
    await run(ctx)
    expect(body(ctx.calls[0]).variables).toEqual({ id: 501 })
  })

  test('server id must be a positive int: no request is sent', async () => {
    for (const serverId of [0, -1, 1.5, 2147483648, '', 'abc', null]) {
      const ctx = fakeContext({ params: [{ resource: 'server', operation: 'get', serverId }] })
      await expect(run(ctx)).rejects.toThrow('Server ID')
      expect(ctx.calls.length).toBe(0)
    }
  })
})

describe('server write', () => {
  test('power stop sends productSet cmd STOP', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'stop' }], answers: [gql({ productSet: { id: 501, ret: 'STOPPED' } })] })
    const [out] = await run(ctx)
    expect(body(ctx.calls[0]).variables).toEqual({ inp: { id: 501, cmd: 'STOP' } })
    expect(body(ctx.calls[0]).query).toContain('productSet(inp: $inp)')
    expect(out[0].json).toEqual({ id: 501, ret: 'STOPPED' })
  })

  test('power: success only with the ret api-my gives a confirmed command', async () => {
    for (const [command, ret] of [['start', 'STARTED'], ['reset', 'RESTARTED'], ['shutdown', 'SHUTTED']]) {
      const ctx = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command }], answers: [gql({ productSet: { id: 501, ret } })] })
      expect((await run(ctx))[0][0].json.ret).toBe(ret)
    }
    // a BMC timeout / Proxmox refusal: no ret, no err
    for (const ret of [null, undefined, 'OK', 'STARTED']) {
      const ctx = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'stop' }], answers: [gql({ productSet: { id: 501, ret } })] })
      await expect(run(ctx)).rejects.toThrow('STOP of server 501 was not confirmed')
    }
  })

  test('power: null answer (locked / not yours) and err are failures', async () => {
    const nul = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'start' }], answers: [gql({ productSet: null })] })
    await expect(run(nul)).rejects.toThrow('refused')
    const err = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'reset' }], answers: [gql({ productSet: { id: 501, err: 'rate limit 30' } })] })
    await expect(run(err)).rejects.toThrow('RESET of server 501 failed: rate limit 30')
  })

  test('power: a write-scope refusal surfaces as NodeApiError', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'start' }], answers: [gql({ productSet: null }, [{ message: 'API key scope: write required' }])] })
    const e = await run(ctx).catch((x) => x)
    expect(e).toBeInstanceOf(NodeApiError)
    expect(e.message).toBe('API key scope: write required')
  })

  test('power: unknown command sends nothing', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'power', serverId: 501, command: 'pass' }] })
    const e = await run(ctx).catch((x) => x)
    expect(e).toBeInstanceOf(NodeOperationError)
    expect(ctx.calls.length).toBe(0)
  })

  test('delete: true -> deleted, anything else is an error', async () => {
    const ok = fakeContext({ params: [{ resource: 'server', operation: 'delete', serverId: 501 }], answers: [gql({ productRem: true })] })
    expect((await run(ok))[0][0].json).toEqual({ id: 501, deleted: true })
    expect(body(ok.calls[0]).variables).toEqual({ id: 501 })
    for (const productRem of [false, null]) {
      const ctx = fakeContext({ params: [{ resource: 'server', operation: 'delete', serverId: 501 }], answers: [gql({ productRem })] })
      await expect(run(ctx)).rejects.toThrow('was not deleted')
    }
  })

  test('reinstall sends REINSTALL with the OS id and k8s NONE', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'reinstall', serverId: 501, osId: 101 }], answers: [gql({ productSet: { id: 501, ret: 'OK', progress: '1%|queued' } })] })
    const [out] = await run(ctx)
    expect(body(ctx.calls[0]).variables).toEqual({ inp: { id: 501, cmd: 'REINSTALL', oid: 101, k8s: 'NONE' } })
    expect(out[0].json.ret).toBe('OK')
  })

  test('reinstall without ret OK (not a cloud server) is not reported as started', async () => {
    for (const ret of [null, 'STARTED']) {
      const ctx = fakeContext({ params: [{ resource: 'server', operation: 'reinstall', serverId: 501, osId: 101 }], answers: [gql({ productSet: { id: 501, ret } })] })
      await expect(run(ctx)).rejects.toThrow('was not started')
    }
  })

  test('reinstall without an OS sends nothing', async () => {
    const ctx = fakeContext({ params: [{ resource: 'server', operation: 'reinstall', serverId: 501, osId: '' }] })
    await expect(run(ctx)).rejects.toThrow('Choose an OS')
    expect(ctx.calls.length).toBe(0)
  })

  test('set rDNS: confirmed from the ips read back', async () => {
    const ctx = fakeContext({
      params: [{ resource: 'server', operation: 'setPtr', serverId: 501, ip: '203.0.113.10', ptr: 'mail.example.com' }],
      answers: [gql({ productSet: { id: 501, ret: null, ips: [{ ip: '203.0.113.10', mac: 'aa', ptr: 'mail.example.com' }] } })],
    })
    await run(ctx)
    expect(body(ctx.calls[0]).variables).toEqual({ inp: { id: 501, ip: '203.0.113.10', ptr: 'mail.example.com' } })
  })

  test('set rDNS: an address of another server is an error, not success', async () => {
    const ctx = fakeContext({
      params: [{ resource: 'server', operation: 'setPtr', serverId: 501, ip: '198.51.100.1', ptr: 'mail.example.com' }],
      answers: [gql({ productSet: { id: 501, ret: null, ips: [{ ip: '203.0.113.10', ptr: '' }] } })],
    })
    await expect(run(ctx)).rejects.toThrow('not an address of server 501')
  })
})

describe('order', () => {
  const params = { resource: 'server', operation: 'order', serverId: 0, cluster: 16, osId: 101, cores: 2, ram: 4, disk: 40, additionalFields: { idem: 'wf-run-0001' } }
  const OS = gql({ productOS: [{ id: 101, name: 'Ubuntu 24.04' }] })

  test('resolves the OS, takes the price from productCalcPrice, then orders', async () => {
    const ctx = fakeContext({
      params: [params],
      answers: [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: 777, type: 'cloud', price: 9.6, login: 'root', pass: 'leak' } })],
    })
    const [out] = await run(ctx)
    const inp = { type: 'cloud', vid: 16, oid: 101, os: 'Ubuntu 24.04', cores: 2, ram: '4', hdd: '40', ip: 1, backup: 0, idem: 'wf-run-0001' }
    expect(body(ctx.calls[1]).variables).toEqual({ inp })
    expect(body(ctx.calls[2]).variables).toEqual({ inp: { ...inp, price: 9.6 } })
    expect(body(ctx.calls[2]).query).not.toMatch(/\bpass\b/)
    expect(out[0].json).toEqual({ id: 777, type: 'cloud', price: 9.6, login: 'root' })
  })

  test('a failed price check orders nothing', async () => {
    const ctx = fakeContext({ params: [params], answers: [OS, gql({ productCalcPrice: { ok: false, reason: 'out_of_range:cores' } })] })
    await expect(run(ctx)).rejects.toThrow('Price check failed: out_of_range:cores')
    expect(ctx.calls.length).toBe(2)
    expect(ctx.calls.every((c) => !body(c).query.includes('productOrder'))).toBe(true)
  })

  test('an unknown OS orders nothing', async () => {
    const ctx = fakeContext({ params: [{ ...params, osId: 5 }], answers: [OS] })
    await expect(run(ctx)).rejects.toThrow('Unknown OS id 5')
  })

  test('an order refusal carries err and code', async () => {
    const ctx = fakeContext({
      params: [params],
      answers: [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: null, err: 'rate limit', code: 'RATE_LIMIT' } })],
    })
    const e = await run(ctx).catch((x) => x)
    expect(e).toBeInstanceOf(NodeApiError)
    expect(e.message).toBe('Order failed: rate limit')
    expect(e.description).toBe('code RATE_LIMIT')
  })

  test('a key without billing: the scope error, no server', async () => {
    const ctx = fakeContext({
      params: [params],
      answers: [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: null }, [{ message: 'API key scope: write + billing required' }])],
    })
    await expect(run(ctx)).rejects.toThrow('API key scope: write + billing required')
  })

  const answers = () => [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: 777 } })]
  const idemOf = async (opts) => {
    const ctx = fakeContext({ params: [{ ...params, additionalFields: {} }], answers: answers(), ...opts })
    await run(ctx)
    return body(ctx.calls[2]).variables.inp.idem
  }

  test('no key given: the default is execution + node + run + item, and the same on Retry On Fail', async () => {
    const k = await idemOf({})
    expect(k).toBe('n8n-4242-8c3e1f2a0b4d-0-0')
    expect(k).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    // Retry On Fail repeats the same execution, node and run
    expect(await idemOf({})).toBe(k)
  })

  test('another Order node or another run (a loop, a second tool call) of one execution gets its own key', async () => {
    const k = await idemOf({})
    expect(await idemOf({ nodeId: '11111111-2222-3333-4444-555555555555' })).not.toBe(k)
    expect(await idemOf({ runIndex: 1 })).toBe('n8n-4242-8c3e1f2a0b4d-1-0')
  })

  test('two items get two default keys', async () => {
    const p = { ...params, additionalFields: {} }
    const ctx = fakeContext({
      params: [p, p],
      answers: [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: 1 } }), OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: 2 } })],
    })
    const [out] = await run(ctx)
    expect(out.map((o) => o.json.id)).toEqual([1, 2])
    expect(body(ctx.calls[2]).variables.inp.idem).toBe('n8n-4242-8c3e1f2a0b4d-0-0')
    expect(body(ctx.calls[5]).variables.inp.idem).toBe('n8n-4242-8c3e1f2a0b4d-0-1')
  })

  test('one literal key on two items: the second item orders nothing', async () => {
    const ctx = fakeContext({
      params: [params, params],
      answers: [OS, gql({ productCalcPrice: { ok: true, price: 9.6 } }), gql({ productOrder: { id: 1 } }), OS],
    })
    await expect(run(ctx)).rejects.toThrow('already used by another item')
    expect(ctx.calls.filter((c) => body(c).query.includes('productOrder')).length).toBe(1)
  })

  test('a bad idempotency key fails before the price check', async () => {
    const ctx = fakeContext({ params: [{ ...params, additionalFields: { idem: 'bad key' } }], answers: [OS] })
    await expect(run(ctx)).rejects.toThrow('Idempotency')
  })
})

describe('items and continueOnFail', () => {
  test('one failing item does not stop the others when Continue On Fail is on', async () => {
    const ctx = fakeContext({
      continueOnFail: true,
      params: [
        { resource: 'server', operation: 'get', serverId: 1 },
        { resource: 'server', operation: 'get', serverId: 2 },
      ],
      answers: [gql({ productId: null }), gql({ productId: { id: 2 } })],
    })
    const [out] = await run(ctx)
    expect(out).toEqual([
      { json: { error: 'Server 1 not found in this account' }, pairedItem: { item: 0 } },
      { json: { id: 2 }, pairedItem: { item: 1 } },
    ])
  })
})
