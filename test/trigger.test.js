import { describe, expect, test } from 'bun:test'
import { DcxvTrigger } from '../nodes/DcxvTrigger/DcxvTrigger.node.ts'
import { fakeContext, gql } from './fake.js'

const trigger = new DcxvTrigger()
const poll = (ctx) => trigger.poll.call(ctx)

const pending = (id) => ({ id, installed: null, active: false, blocked: false, pass: 'secret' })
const active = (id) => ({ id, installed: 1764000000, active: true, blocked: false, pass: 'secret' })
const blocked = (id) => ({ ...active(id), blocked: true, blocked_reason: 'unpaid' })

// one trigger node: the static data survives between polls
const series = (event, extra = {}) => {
  const staticData = {}
  return (answer, mode = 'trigger') => poll(fakeContext({ params: [{ event, ...extra }], answers: [answer], staticData, mode }))
}

describe('server ready', () => {
  test('first poll records and fires nothing; a deployed order fires once', async () => {
    const p = series('serverReady')
    expect(await p(gql({ productMy: [active(1), pending(2)] }))).toBeNull()
    expect(await p(gql({ productMy: [active(1), pending(2)] }))).toBeNull()
    const out = await p(gql({ productMy: [active(1), active(2)] }))
    expect(out[0].map((o) => o.json.id)).toEqual([2])
    expect(out[0][0].json.status).toBe('active')
    expect(out[0][0].json.previousStatus).toBe('pending')
    expect(out[0][0].json.pass).toBeUndefined()
    expect(await p(gql({ productMy: [active(1), active(2)] }))).toBeNull()
  })

  test('a new server already active at its first sight fires', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [active(1)] }))
    const out = await p(gql({ productMy: [active(1), active(7)] }))
    expect(out[0].map((o) => o.json.id)).toEqual([7])
  })

  test('an unblock is not "ready"', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [blocked(1)] }))
    expect(await p(gql({ productMy: [active(1)] }))).toBeNull()
  })

  test('a failed read keeps the state: the change still fires on the next good poll', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [pending(2)] }))
    await expect(p(gql(null, [{ message: 'API key scope: read required' }]))).rejects.toThrow('API key scope: read required')
    await expect(p(gql({ productMy: null }))).rejects.toThrow('Not authenticated')
    const out = await p(gql({ productMy: [active(2)] }))
    expect(out[0][0].json.id).toBe(2)
  })
})

describe('an empty list after servers (api-my answers [] on a failed DB read)', () => {
  test('one empty poll fires nothing and keeps the state', async () => {
    const p = series('serverStatusChanged')
    await p(gql({ productMy: [active(1), pending(2)] }))
    expect(await p(gql({ productMy: [] }))).toBeNull()
    expect(await p(gql({ productMy: [active(1), pending(2)] }))).toBeNull()
  })

  test('ready does not refire for every server after a blip', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [active(1)] }))
    await p(gql({ productMy: [] }))
    expect(await p(gql({ productMy: [active(1)] }))).toBeNull()
  })

  test('two empty polls in a row: the servers are deleted', async () => {
    const p = series('serverStatusChanged')
    await p(gql({ productMy: [active(1)] }))
    expect(await p(gql({ productMy: [] }))).toBeNull()
    const out = await p(gql({ productMy: [] }))
    expect(out[0].map((o) => [o.json.id, o.json.status])).toEqual([[1, 'deleted']])
    expect(await p(gql({ productMy: [] }))).toBeNull()
  })

  test('after a longer outage the servers coming back are not "ready"', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [active(1)] }))
    await p(gql({ productMy: [] }))
    await p(gql({ productMy: [] }))
    expect(await p(gql({ productMy: [active(1)] }))).toBeNull()
    // a really new server still fires
    expect((await p(gql({ productMy: [active(1), active(2)] })))[0].map((o) => o.json.id)).toEqual([2])
  })

  test('only deleted servers left: an empty list is normal, a new server fires at once', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [active(1)] }))
    await p(gql({ productMy: [] }))
    await p(gql({ productMy: [] }))
    // state = tombstones only: the next empty poll needs no confirmation
    await p(gql({ productMy: [] }))
    expect((await p(gql({ productMy: [active(5)] })))[0][0].json.id).toBe(5)
  })

  test('an empty first poll is not a baseline: the next list is recorded silently', async () => {
    const p = series('serverReady')
    expect(await p(gql({ productMy: [] }))).toBeNull()
    expect(await p(gql({ productMy: [active(1)] }))).toBeNull()
  })

  test('an account with no servers: two empty polls make the baseline, its first server fires', async () => {
    const p = series('serverReady')
    await p(gql({ productMy: [] }))
    await p(gql({ productMy: [] }))
    expect((await p(gql({ productMy: [active(9)] })))[0][0].json.id).toBe(9)
  })
})

describe('server status changed', () => {
  test('reports every change with the previous status, deletions included', async () => {
    const p = series('serverStatusChanged')
    await p(gql({ productMy: [active(1), active(2)] }))
    const out = await p(gql({ productMy: [blocked(1)] }))
    expect(out[0].map((o) => [o.json.id, o.json.previousStatus, o.json.status])).toEqual([
      [1, 'active', 'blocked'],
      [2, 'active', 'deleted'],
    ])
  })

  test('manual run returns a sample and leaves the saved state alone', async () => {
    const p = series('serverStatusChanged')
    await p(gql({ productMy: [pending(1)] }))
    const sample = await p(gql({ productMy: [active(1)] }), 'manual')
    expect(sample[0][0].json.id).toBe(1)
    // the real poll still sees pending -> active
    const out = await p(gql({ productMy: [active(1)] }))
    expect(out[0][0].json.previousStatus).toBe('pending')
  })

  test('manual run with no servers returns null', async () => {
    const p = series('serverStatusChanged')
    expect(await p(gql({ productMy: [] }), 'manual')).toBeNull()
  })
})

describe('balance below threshold', () => {
  const u = (rest) => gql({ userMy: { id: 9, rest, curr: 'EUR' } })

  test('fires once per drop, re-arms after a top-up', async () => {
    const p = series('balanceBelow', { threshold: 10 })
    expect(await p(u(50))).toBeNull()
    const out = await p(u(9.99))
    expect(out[0][0].json).toEqual({ id: 9, rest: 9.99, curr: 'EUR', threshold: 10 })
    expect(await p(u(5))).toBeNull()
    expect(await p(u(10))).toBeNull() // exactly the threshold is not below
    expect(await p(u(3))).not.toBeNull()
  })

  test('already below at the first poll fires', async () => {
    const p = series('balanceBelow', { threshold: 10 })
    expect(await p(u(-2))).not.toBeNull()
  })

  test('a bad key throws instead of reading 0 as low', async () => {
    const p = series('balanceBelow', { threshold: 10 })
    await expect(p(gql({ userMy: null }))).rejects.toThrow('Not authenticated')
    await expect(p(gql({ userMy: { id: 9, rest: null } }))).rejects.toThrow('Not authenticated')
  })
})
