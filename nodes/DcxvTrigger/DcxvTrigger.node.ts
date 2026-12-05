import type {
  IDataObject,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
  IPollFunctions,
} from 'n8n-workflow'
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow'
import { dcxvRequest, diffServers, isReady, Q_ACCOUNT, Q_SERVERS, stripSecrets } from '../Dcxv/GenericFunctions'

interface State {
  statuses?: Record<string, string>
  below?: boolean
  emptyOnce?: boolean
}

export class DcxvTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'DCXV Trigger',
    name: 'dcxvTrigger',
    icon: { light: 'file:../../icons/dcxv.svg', dark: 'file:../../icons/dcxv.dark.svg' },
    group: ['trigger'],
    version: 1,
    subtitle: '={{$parameter["event"]}}',
    description: 'Starts the workflow when a DCXV server becomes ready, changes status, or the balance drops below a threshold',
    defaults: { name: 'DCXV Trigger' },
    polling: true,
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'dcxvApi', required: true }],
    properties: [
      {
        displayName: 'Event',
        name: 'event',
        type: 'options',
        noDataExpression: true,
        required: true,
        options: [
          { name: 'Balance Below Threshold', value: 'balanceBelow', description: 'The balance dropped below the threshold (fires once per drop)' },
          { name: 'Server Ready', value: 'serverReady', description: 'A new server finished deploying and is active' },
          { name: 'Server Status Changed', value: 'serverStatusChanged', description: 'A server became pending, active, inactive, blocked, or was deleted' },
        ],
        default: 'serverReady',
      },
      {
        displayName: 'Threshold',
        name: 'threshold',
        type: 'number',
        required: true,
        default: 10,
        typeOptions: { numberPrecision: 2 },
        displayOptions: { show: { event: ['balanceBelow'] } },
        description: 'Fire when the balance (in the account currency) is below this amount',
      },
    ],
  }

  async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
    const event = this.getNodeParameter('event') as string
    const state = this.getWorkflowStaticData('node') as State
    const manual = this.getMode() === 'manual'

    if (event === 'balanceBelow') {
      const threshold = this.getNodeParameter('threshold') as number
      const data = await dcxvRequest.call(this, Q_ACCOUNT)
      const u = data.userMy as IDataObject | null
      if (!u || typeof u.rest !== 'number') throw new NodeOperationError(this.getNode(), 'Not authenticated: the key is invalid or has no read scope')
      const below = u.rest < threshold
      const item = [{ json: { ...u, threshold } }]
      if (manual) return [item]
      // fire once per drop; a top-up above the threshold re-arms it
      const fire = below && !state.below
      state.below = below
      return fire ? [item] : null
    }

    if (event !== 'serverReady' && event !== 'serverStatusChanged') {
      throw new NodeOperationError(this.getNode(), `Unknown event "${event}"`)
    }
    const data = await dcxvRequest.call(this, Q_SERVERS)
    if (!Array.isArray(data.productMy)) throw new NodeOperationError(this.getNode(), 'Not authenticated: the key is invalid or has no read scope')
    const servers = (data.productMy as IDataObject[]).filter(Boolean)
    const first = state.statuses === undefined
    // api-my answers [] when its DB read fails: an empty list is believed only at the second poll in a row,
    // also as the first baseline (an empty baseline would make every server "new" at the next poll)
    const live = Object.values(state.statuses || {}).some((v) => v !== 'deleted')
    if (!manual && !servers.length && (first || live) && !state.emptyOnce) {
      state.emptyOnce = true
      return null
    }
    if (!manual) state.emptyOnce = false
    const { next, changes } = diffServers(state.statuses || {}, servers)
    const picked = event === 'serverReady' ? changes.filter(isReady) : changes
    const items = picked.map((c) => ({ json: { ...stripSecrets(c.server), status: c.status, previousStatus: c.previousStatus } }))

    if (manual) {
      // a sample for the editor; the saved state stays as the active workflow left it
      return items.length ? [items.slice(0, 1)] : servers.length ? [[{ json: { ...stripSecrets(servers[0]), status: next[String(servers[0].id)], previousStatus: null } }]] : null
    }
    state.statuses = next
    // the first poll only records what exists, so activating the workflow fires nothing
    if (first || !items.length) return null
    return [items]
  }
}
