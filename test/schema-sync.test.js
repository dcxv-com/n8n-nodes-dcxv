// Every operation the nodes send, and the variables they build, checked against api-my's SDL
// (the way dcxv-cli test/schema-sync.test.js does it): an unknown field nulls the whole answer
// and a wrong variable type gets an empty 200, so neither would show up as an error at run time.
// Skips when api-my is not checked out beside this package (a standalone clone).
import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as G from '../nodes/Dcxv/GenericFunctions.ts'

const API = new URL('../../api-my/', import.meta.url).pathname
const HAVE_API = existsSync(API + 'schema.js') && existsSync(API + 'SDL') && existsSync(API + 'node_modules/graphql')

const OPERATIONS = [
  ['Q_ACCOUNT', G.Q_ACCOUNT],
  ['Q_SERVERS', G.Q_SERVERS],
  ['serverQuery(false)', G.serverQuery(false)],
  ['serverQuery(true)', G.serverQuery(true)],
  ['M_PRODUCT_SET', G.M_PRODUCT_SET],
  ['M_PRODUCT_ORDER', G.M_PRODUCT_ORDER],
  ['Q_CALC_PRICE', G.Q_CALC_PRICE],
  ['M_PRODUCT_REM', G.M_PRODUCT_REM],
  ['Q_PRODUCT_OS', G.Q_PRODUCT_OS],
  ['Q_CALC_PRICE_TABLE', G.Q_CALC_PRICE_TABLE],
  ['credential test', 'query { userMy { id email } }'],
]

const ORDER = G.buildOrderInput({ cluster: 16, osId: 101, osName: 'Ubuntu 24.04', cores: 2, ram: 4, disk: 40, ip: 1, backup: 1, hostname: 'web1', sshkey: 'ssh-ed25519 AAA', idem: 'wf-run-0001' })

// [operation, variables the node builds]
const VARIABLES = [
  ['get', G.serverQuery(false), { id: 501 }],
  ['delete', G.M_PRODUCT_REM, { id: 501 }],
  ['power', G.M_PRODUCT_SET, { inp: G.powerInput(501, 'shutdown') }],
  ['reinstall', G.M_PRODUCT_SET, { inp: { id: 501, cmd: 'REINSTALL', oid: 101, k8s: 'NONE' } }],
  ['setPtr', G.M_PRODUCT_SET, { inp: G.ptrInput(501, '203.0.113.10', 'mail.example.com') }],
  ['price', G.Q_CALC_PRICE, { inp: ORDER }],
  ['order', G.M_PRODUCT_ORDER, { inp: { ...ORDER, price: 9.6 } }],
]

describe('schema sync with api-my SDL', () => {
  if (!HAVE_API) {
    test.skip(`api-my not found at ${API}`, () => {})
    return
  }
  const req = createRequire(API + 'package.json')
  const { buildSchema, parse, validate, specifiedRules } = req('graphql')
  const { getVariableValues } = req('graphql/execution/values')
  const defType = readFileSync(API + 'schema.js', 'utf8').match(/const defType = `([\s\S]*?)`/)?.[1]
  const sdl = readdirSync(API + 'SDL').filter((f) => f.endsWith('.gql'))
  const schema = buildSchema([defType, ...sdl.map((f) => readFileSync(API + 'SDL/' + f, 'utf8'))].join('\n'))

  for (const [name, op] of OPERATIONS) {
    test(`${name} is valid`, () => {
      expect(validate(schema, parse(op), specifiedRules).map((e) => e.message)).toEqual([])
    })
  }

  for (const [name, op, vars] of VARIABLES) {
    test(`${name} variables coerce to the declared types`, () => {
      const def = parse(op).definitions[0]
      const { errors } = getVariableValues(schema, def.variableDefinitions, vars)
      expect((errors || []).map((e) => e.message)).toEqual([])
    })
  }

  // negative controls: the checks above must be able to fail
  test('an unknown field and a number for ram are refused', () => {
    expect(validate(schema, parse('query { productMy { id nosuch } }'), specifiedRules).length).toBeGreaterThan(0)
    const def = parse(G.Q_CALC_PRICE).definitions[0]
    expect(getVariableValues(schema, def.variableDefinitions, { inp: { ...ORDER, ram: 4 } }).errors?.length).toBeGreaterThan(0)
    expect(getVariableValues(schema, def.variableDefinitions, { inp: { ...ORDER, cmd: 'STOP' } }).errors?.length).toBeGreaterThan(0)
  })

  test('the secret fields of the default queries are only in the opt-in one', () => {
    for (const op of [G.Q_SERVERS, G.serverQuery(false), G.M_PRODUCT_SET, G.M_PRODUCT_ORDER]) {
      expect(op).not.toMatch(/\b(pass|ipmi|k8sKubeconfig|secret|ciruncmd)\b/)
    }
  })
})
