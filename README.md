# n8n-nodes-dcxv

n8n community nodes for [DCXV](https://dcxv.com): manage cloud and dedicated servers, read the account balance, and start workflows on server and balance events.

- **DCXV** (action node): servers (get many, get, order, delete, power, reinstall, set rDNS) and the account balance.
- **DCXV Trigger** (polling): a server became ready, a server changed status, the balance dropped below a threshold.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Trigger](#trigger) · [Examples](#example-workflows) · [Compatibility](#compatibility)

## Installation

In n8n: **Settings > Community Nodes > Install**, enter `n8n-nodes-dcxv`, confirm. See the [n8n community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/).

Self-hosted from the command line:

```sh
cd ~/.n8n/nodes && npm install n8n-nodes-dcxv
```

then restart n8n.

## Credentials

1. Sign in at [dcxv.com/my/api](https://dcxv.com/my/api) and create an API key.
2. Give the key only the scopes your workflows need (table below). A key without a scope gets the error `API key scope: <scope> required`.
3. In n8n create a **DCXV API** credential: paste the key. **Base URL** stays `https://dcxv.com` (HTTPS only; the node calls `<Base URL>/api/graphql`).

The credential test reads your account (`userMy`), so the key needs the `read` scope.

| Scope | Allows |
|---|---|
| `read` | every read: servers, balance, OS and cluster lists, the trigger |
| `write` | changes that cost nothing: power, reinstall, rDNS, delete; also unlocks credential fields in reads |
| `billing` | anything that moves money; together with `write` it allows ordering |

## Operations

| Resource | Operation | What it does | Scopes |
|---|---|---|---|
| Account | Get Balance | `id`, `email`, `rest` (the balance), `curr`, `sign`, `overdraft`, `need_pay`, `can_pay` | read |
| Server | Get Many | one item per server; Return All or Limit | read |
| Server | Get | one server by ID | read |
| Server | Get + Include Credentials | adds the root password, IPMI logins and kubeconfig | read + write |
| Server | Order | orders a cloud server: cluster, OS, vCPU, RAM, disk, IPv4, backups, hostname, SSH key, idempotency key. **Spends money.** | read + write + billing |
| Server | Delete | deletes a server. **Irreversible.** | write |
| Server | Power | start, stop (hard off), reset (hard reset), shutdown (graceful) | write |
| Server | Reinstall | reinstalls the OS of a cloud server. **Wipes the disk** (and removes a Kubernetes install). | write (read for the OS list) |
| Server | Set rDNS | sets the PTR of one IPv4 / IPv6 address of the server | write |

Notes:

- **Credentials are never in the output by default.** Get Many, Get, Order and the trigger leave out `pass`, `ipmi` and `k8sKubeconfig`. Only Get with **Include Credentials** returns them, and then they are stored in the n8n execution log.
- **Order** first asks the API for the price of the configuration, then orders at that price. It is paid from the balance when the balance covers it; otherwise the order is placed unpaid and waits for payment (`active` false, no `next_pay`). Each order gets an idempotency key (default: execution, node, run and item), so Retry On Fail inside one execution gets the first order back instead of buying a second server; a new execution (a manual re-run, or retrying a failed execution from the executions list) is a new order, also for the items that were already ordered before the failure. A custom **Idempotency Key** must be 8-64 characters and different for every order (for example `={{ 'order-' + $json.ref }}`): a repeated key returns the first order instead of a new server. The API accepts 5 orders a minute per account; a bigger batch fails part-way (`rate limit`).
- **AI agents:** the node can be used as an AI tool. Give an agent a key with only the scopes it should have: a `read` key cannot order, delete or change anything.
- Power actions have a cooldown: the same action on the same server again within a short time answers `rate limit <seconds>`.
- A refused change is an error, never a silent success: a locked server, a server of another account, an address that is not on the server, or a power command the server did not confirm.

## Trigger

**DCXV Trigger** polls on the schedule you set in the node (Poll Times).

| Event | Fires when | Output |
|---|---|---|
| Server Ready | a new server finished deploying and is active (it was pending, or appeared already active, e.g. a restore copy) | the server + `status`, `previousStatus` |
| Server Status Changed | a server's status changed: `pending`, `active`, `inactive`, `blocked`, or `deleted` | the server + `status`, `previousStatus` |
| Balance Below Threshold | the balance (`rest`) dropped below **Threshold**; fires once per drop and again only after the balance was back at or above it | the account + `threshold` |

The first poll after activation only records the servers that exist, so activating a workflow fires nothing for them. An empty server list is believed only at the second poll in a row (a failed read on the API side answers an empty list), and a deleted server that shows up again is not reported as ready. Balance Below Threshold does fire at the first poll when the balance is already below. Status: `blocked` (suspended), `pending` (ordered, not deployed yet), `inactive` (expired), `active`. All events need the `read` scope.

## Example workflows

### 1. Tell the team when a new server is ready

1. **DCXV Trigger**: Event = Server Ready, Poll Times = every minute.
2. **Slack** (or Telegram, e-mail): message
   `Server {{ $json.hostname }} ({{ $json.id }}) is ready: {{ $json.ip }}, {{ $json.os }}`.

Key: `read`.

### 2. Top up before the servers are suspended

1. **DCXV Trigger**: Event = Balance Below Threshold, Threshold = 20, Poll Times = every hour.
2. **Send Email** to accounting: `DCXV balance is {{ $json.rest }} {{ $json.curr }}, below {{ $json.threshold }}. Top up at https://dcxv.com/my`.

Key: `read`.

Another pattern: **Schedule Trigger** (nightly) > **DCXV** Server / Get Many > **Filter** (`blocked` is true) > a message with the list of suspended servers.

## Compatibility

Built with `@n8n/node-cli` 1.4 (n8n nodes API version 1). Tested with unit tests against mocked HTTP; no runtime dependencies.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [DCXV API keys](https://dcxv.com/my/api)
- [DCXV CLI](https://dcxv.com/cli), the same API from a terminal

## License

MIT
