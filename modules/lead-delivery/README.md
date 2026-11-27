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

## Offline qualifications (1.1.0)

`conversions.py` is the canonical durable queue for Python bots. Both messengers
share `metrika-conversions-v1.sqlite` in the project's persistent data directory.
Adapters persist `enqueue(source_key, goal, client_id, yclid)` before acknowledging
manager actions. A stable lead ID deduplicates the same goal across messengers;
legacy cards without an ID fall back to a channel/card key. No old verdicts are
invented or backfilled. A new goal for the same lead is a distinct funnel event.

**All bot-originated server events use offline upload, including delayed flushes.**
There is no fallback to MP when OAuth is missing. Browser events retain their normal
immediate collection. This avoids guessing visit age from the time a form was saved.
The existing goal identifiers are preserved; CSV contains `ClientId` (or `Yclid`),
`Target`, and the immutable Unix time of the manager decision. No revenue is invented.
Identifiers are attribution inputs; a successful upload alone does not prove linkage.

`METRIKA_COUNTER_ID` and **`METRIKA_OAUTH_TOKEN`** are required for enabled bots.
OAuth must grant access to the intended counter, read access for monitoring, and
`metrika:offline_data` or `metrika:write` for uploads. `METRIKA_MP_TOKEN` is a different
secret and cannot substitute for OAuth. Credentials are read by adapters at runtime,
never vendored or persisted in job payloads. Configure each business separately.

Authorization is observed **only during real upload/status/reconciliation operations**.
There are no idle OAuth probes or token TTL guesses. `oauth.mode=on_demand` and
`not_checked` means no real operation has run in this process. Old successful results
are diagnostic history, not a promise that the credential is still valid. With no
work, expiry cannot be detected in advance. With pending work, rejected/missing OAuth
makes health unhealthy and the external monitor alerts the owner. Errors survive in
job state; attempts preserve the original event time.

Job states: queued → uploading → accepted (upload receipt) → processed (provider
finished). Permanent rejection, absent identifiers and uncertain dispatch require
attention. A POST timeout is reconciled through its unique upload comment; it is not
blindly reuploaded. 429 and failures before connecting retry safely. The manager's
original timestamp never changes during retries. Accepted jobs are polled, never
re-POSTed. Provider linkage failures remain visible; `PROCESSED` is not a promise of
attribution or an actual sale. Poll age and original queue age are tracked separately.

`conversions.mjs` gives Node hosts the same CSV, receipt validation, retry/uncertain
classification and OAuth response observation. Hosts retain their durable qualification service;
`uploadId` means accepted, not attributed. `OfflineFailure` must be mapped to the
host's existing persistent state machine; do not turn uncertainty into an automatic retry.

Standalone install examples (repeat destination flags as needed):

```sh
python3 modules/lead-delivery/install.py --conversion-python-dir bots/telegram --conversion-python-dir bots/max
python3 modules/lead-delivery/install.py --conversion-node-dir src/lib/lead-delivery
```

Runtime integration: start `ConversionQueue.worker()` with the process; cancel on
shutdown; include `stats()` in monitoring health. A disabled messenger may use
`required=False`; an enabled messenger must not report healthy with missing OAuth.
The external monitor's interval remains a host decision (the current standard is 5 minutes).

Official contracts: [offline import](https://yandex.ru/dev/metrika/ru/management/offline-conv),
[OAuth permissions](https://yandex.ru/dev/metrika/ru/intro/authorization),
[processing status](https://yandex.ru/dev/metrika/ru/management/openapi/offline_conversions/findAll_1).
