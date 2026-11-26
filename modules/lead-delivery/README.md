# Lead delivery module 1.0.0

Opt-in, framework-independent transport. Requires Node 22+, Python 3.10+, POSIX
filesystem and persistent local disk. Python uses only the standard library.
Existing starter form routes stay dormant; installing this module does not activate them.

## Contract

1. Adapter creates an immutable payload with a unique `lead_id`.
2. `client.enqueue(payload)` fsyncs a local handoff before form success. Disk errors
   must fail acceptance. Network delivery runs in the background.
3. Receiver authenticates the POST and calls `Queue.enqueue(lead_id, payload)`.
   Only after commit respond `{ok:true,durable:true,state}`. A legacy `{ok:true}`
   is insufficient. Accepted means queued, not delivered.
4. One `Queue.worker(send, heartbeat)` per directory dispatches. `send(payload)`
   returns the provider receipt, e.g. `{chat_id,message_id}`. Adapter owns formatting,
   routing, buttons and provider-specific exceptions. Core owns durability and retries.
5. Provider-confirmed transient rejection (429) and connection failure before dispatch:
   raise `Retryable(delay)`. Permanent rejection: `Permanent`. All unknown results,
   timeouts or interrupted dispatch become `uncertain`; never blindly resend them.

No exactly-once promise is possible for a provider without idempotency keys. The
module retains unknown outcomes for human verification, rather than risking duplicates.
Deduplication is by immutable delivery ID. An update/detail needs its own event ID;
reusing an ID with a different body is a conflict. Two receiver workers cannot run
against the same directory (process lock). Local HTTP retries remain idempotent.

## Installation and adapter boundary

From the starter root:

```sh
python3 modules/lead-delivery/install.py --python-dir path/to/bot --node-dir path/to/server/lead-delivery
```

The installer vendors pinned files and a version/SHA256 manifest. Keep adapters
outside these files. Review the diff on updates; never copy credentials or project
content. No new database service, queue server or package registry is required.

Site adapter: configure `getClient({directory,url,secret})`, call `start()` once at
process startup and use the same singleton from the form notifier and health route.
Do not rely on incoming visitors to start the worker. A Node startup import works
for SSR; static projects need a separate persistent receiver process.

If the application first appends a complete Lead to `leads.jsonl`, optionally use
`createReconciler({directory,client,payloadFor})` from `source.mjs`: invoke at startup
and every 10 seconds. It recovers a crash between source save and handoff save.
`payloadFor` must match the notifier exactly. Source requires valid `createdAt` ISO
dates. First activation durably creates a cutoff, excluding historical submissions;
restarts preserve it. Never delete the activation marker to perform an upgrade.
Malformed source degrades health and must be repaired; it is not an empty queue.

Receiver: construct `Queue(directory)` once; await `enqueue`'s synchronous commit
before ACK; start the worker; close on shutdown. Keep data outside release directories
and back up the entire directory, including SQLite WAL, consistently (SQLite backup
API or stop the worker first). Payloads contain personal data; restrict directory
permissions to the service account. Retain receipt/dedup history for at least the
source/replay retention window. Do not delete sent records while source reconciliation
can replay their IDs. Retention policy is chosen by the host project.

## Monitoring

Expose HTTP 503 if either queue stats is unhealthy, storage fails, worker tick is
older than 120 seconds, an unknown/permanent failure exists, or oldest pending age
reaches 300 seconds. Age is first acceptance, never reset on retry. HTTP 200 requires
healthy delivery and recipient access. Startup may temporarily return 503.

A provider adapter should periodically read-check token and recipient membership;
process liveness or getMe alone cannot establish write access. Receipt of an actual
send is the delivery evidence. Silent periods do not prove a failure. Read checks
also cannot prove that a human read the message. Do not generate production test leads
as a health check.

Use an external HTTP monitor every **5 minutes** with an independent owner alert
channel. Deploy liveness should use a separate path so backlog cannot block a repair.
An optional deadman URL is pinged from the completed worker cycle, never a separate
timer. Each worker needs its own secret URL. A heartbeat proves loop activity;
HTTP health establishes queue/provider status. Neither creates manager reminders.

## Manual resolution

First inspect the incident and the real recipient chat. Stop the receiver before
using `manage_delivery.py` in the installed bot directory (lock enforces this).
List unknown/failed IDs without payloads:

```sh
python3 manage_delivery.py --directory /persistent/data
```

If the message exists, save verified `{ "chat_id": -123, "message_id": 42 }` to a
private receipt file and resolve with `--id ID --receipt-file /private/receipt.json`.
Only if verified absent, fix the transport problem and use
`--id ID --retry-confirmed-absent`. Restart the worker and verify health recovery.
This never sends qualifications/conversions automatically.

## Verification

```sh
npm run test:delivery
```

Tests use temporary storage, fake clocks and fake transports. Host integration must
also test actual HTTP authentication, durable ACK, outage/restart and health status.
For a real Telegram smoke test use a separate authorized test chat, with cleanup;
no production messages are sent by this suite.
