# Taar protocol (v1)

The wire format shared by the relay, the laptop page and the Android app. The reference
implementation is `relay/public/js/crypto.js`; the Android app must produce byte-identical
results. Overview, threat model and design choices: [`README.md`](README.md).

## Encoding

- Binary values are **base64url without padding**.
- IDs (household, device, pairing) are 16 random bytes → 22 chars.
- Access tokens are 32 random bytes → 43 chars. The relay stores only `sha256hex(utf8(token))`.

## Keys

Each device has two P-256 key pairs:

| Pair | Algorithm | Used for |
| --- | --- | --- |
| `enc` | ECDH P-256 | receiving envelopes |
| `sig` | ECDSA P-256 / SHA-256 | signing envelopes and roster entries |

Public keys are exported as the 65-byte uncompressed point (`04 || X || Y`) → 87 chars.
Signatures are IEEE P1363 (`r || s`, 64 bytes). **Android's `Signature("SHA256withECDSA")` emits
DER; convert to and from P1363.** ECDH output is the 32-byte X coordinate (same in WebCrypto and
Java `KeyAgreement("ECDH")`).

## Envelope

Encrypts a JSON payload to one recipient and signs it.

```
eph        = new ECDH P-256 key pair
shared     = ECDH(eph.private, recipient.enc.public)            // 32 bytes
key        = HKDF-SHA256(ikm = shared, salt = epk, info = INFO, L = 32)
iv         = 12 random bytes
ct         = AES-256-GCM(key, iv, aad = utf8(AAD), utf8(JSON(payload)))   // tag appended
sig        = ECDSA-SHA256(sender.sig.private, utf8(AAD) || epk || iv || ct)
envelope   = { "v": 1, "epk": b64u(epk), "iv": b64u(iv), "ct": b64u(ct), "sig": b64u(sig) }
```

Receivers verify `sig` with the sender's `sigPub` **before** trusting the content.

| Use | INFO | AAD |
| --- | --- | --- |
| Shared item | `taar/item/v1` | `taar/item/v1\|<hid>\|<fromDeviceId>\|<toDeviceId>` |
| Pairing reply | `taar/pair/v1` | `taar/pair/v1\|<pairingId>` |

**Confirmation code (SAS):** `HKDF-SHA256(ikm = shared, salt = empty, info = "taar/sas/v1", L = 4)`,
read as a big-endian uint32, `mod 1_000_000`, zero-padded to 6 digits, shown as `123 456`.

## Roster entries

```
body  = { "v": 1, "id", "name", "kind": "phone"|"laptop", "encPub", "sigPub", "addedBy", "addedAt" }
entry = { "body": b64u(utf8(JSON(body))), "sig": b64u(ECDSA(addedBy.sig.private, utf8("taar/entry/v1|") || bodyBytes)) }
```

The founder phone signs its own entry (`addedBy == id`). Every other entry is signed by the phone
that paired it. A device trusts an entry only if it chains back to `founderSigPub` through phones
(`verifyRoster`). The relay can't add devices that others will trust.

## Pairing

1. Joining device shows QR text `taar:1:<pairingId>:<encPub>:<sigPub>:<kind>` (valid 5 minutes).
2. A paired phone scans it, makes `deviceId`, `token` and a signed entry, and `PUT /api/pair/<pairingId>`
   with `{ "hid": <its household>, "env": envelope }` sealed to the QR's `encPub`, authenticated with its own
   token (only phones already in a household can write pairing slots). The payload (the "bundle"):
   `{ v, hid, deviceId, token, name, kind, founderSigPub, pairedBy, roster: [entries…, newEntry], householdKey }`.
3. Joining device polls `GET /api/pair/<pairingId>` (200 = bundle, 204 = not yet; one-time read),
   decrypts, verifies the roster and the pairer's signature, and shows the SAS.
4. The user compares the SAS on both screens and confirms **on the phone**, which then
   `POST /api/h/<hid>/devices` `{ entry, tokenHash }`.
5. Joining device polls `GET /api/h/<hid>/me` with its token until 200.

## Item payload (v1)

```json
{ "v": 1, "kind": "otp" | "delivery" | "ride", "code": "845210", "sender": "HDFCBK",
  "smsFrom": "VM-HDFCBK", "body": "<full SMS>", "receivedAt": 1795000000000,
  "sharedAt": 1795000000500, "how": "rule" | "manual" }
```

Receivers render `body` as plain text only (SMS content is attacker-controlled).
OTP detection rules: `relay/scripts/lib/otp.mjs`, test cases in `fixtures/otp-sms.json`.

## To-do list

The household shares one to-do list. Each device keeps the whole list and merges changes; the relay
only queues encrypted list items (class `list`, kept 30 days). Reference: `relay/public/js/list.js`,
merge cases in `fixtures/todo-merge.json` (both implementations must pass them).

**Record.** A stamp is `[value, clock, deviceId]`.

```json
{ "id": "<22-char id>", "created": 1795000000000,
  "text": ["Milk", 1795000000000, "<deviceId>"], "done": [false, 1795000000000, "<deviceId>"],
  "deleted": [true, 1795000009000, "<deviceId>"] }
```

`text` is 1 to 500 UTF-16 code units, plain text only. `done` is a boolean, and `deleted`, if present, is `true`.
Clocks are non-negative safe integers. At least one of the three fields must be present.

**Merge.** For each field, keep the stamp with the higher `clock`. If the clocks are equal, keep the one
with the greater `deviceId`, compared by code unit. `created` is the lowest value seen. **Delete wins:**
once a record has `deleted`, its `text` and `done` are dropped, and later edits are ignored. Merging
gives the same result in any order, and merging the same thing twice changes nothing.

**Clock.** Hybrid logical clock: `clock = max(nowMs, highestClockSeen + 1)`, where `highestClockSeen`
covers every stamp merged so far.

**Payloads**, sealed and signed like any item (`taar/item/v1`), posted with `"class": "list"`:

| Kind | Body | Receiver |
| --- | --- | --- |
| `todo-op` | `{ v: 1, kind, items: [record…] }`, up to 100 records | Merges them. Every stamp's device must be the sender, or the record is dropped. |
| `todo-snapshot` | `{ v: 1, kind, items: [record…] }`, at most about 40,000 characters of records | Merges them. Stamps may name any device. |
| `todo-sync` | `{ v: 1, kind }` | Replies to the sender with its whole list as one or more snapshots. |

A device sends `todo-sync` to all other devices when it has no list yet (just paired), or when its last
successful list fetch was more than 29 days ago. Devices forget tombstones 60 days after the delete,
and leave them out of snapshots.

Displayed: records with `text` and no `deleted`, open ones first, then done, each group newest
`created` first.

## Relay API

All household calls except `init` and `ws` need `Authorization: Bearer <token>`, and so does writing a
pairing slot. Founding a household needs the relay owner's `FOUNDING_SECRET` (a Worker secret) as
`foundingCode`; a relay without one creates no households. Only the joining device's `GET /api/pair/<pid>`
and the static page are open to anyone.

| Method and path | Who | Body / result |
| --- | --- | --- |
| `POST /api/h/<hid>/init` | founder phone | `{ entry, tokenHash, foundingCode }` → 201; 403 wrong/missing code; 409 if the household exists; 503 if the relay has no `FOUNDING_SECRET` |
| `GET /api/h/<hid>/me` | any device | `{ id, kind }` |
| `GET /api/h/<hid>/roster` | any device | `{ entries }` |
| `POST /api/h/<hid>/devices` | phones | `{ entry, tokenHash }` → 201 |
| `DELETE /api/h/<hid>/devices/<id>` | phones, or a device removing itself | 204 |
| `POST /api/h/<hid>/items` | any device | `{ to, env, class? }` → `{ id, storedAt }`; `class` is `code` (default) or `list` |
| `GET /api/h/<hid>/items?since=<ms>` | any device | `{ items: [{ id, from, storedAt, class, env }], ttlMs, now }`: own `code` items only |
| `GET /api/h/<hid>/items?class=list&after=<id>` | any device | `{ items, more, ttlMs, now }`: own `list` items with a higher id, oldest first, 500 a page |
| `POST /api/h/<hid>/ack` | any device | `{ upTo }` → 204; deletes the caller's `list` items up to that id |
| `GET /api/h/<hid>/ws` | any device | WebSocket, see below |
| `PUT /api/pair/<pid>` | scanning phone (Bearer) | `{ hid, env }` → 201; 401/403 unless a phone of `hid`; 409 if already used |
| `GET /api/pair/<pid>` | joining device | 200 bundle (one-time) or 204 |

**WebSocket:** first message `{"type":"auth","token":"…","since":0}`. Server replies
`{"type":"ready","deviceId","ttlMs","now","items":[…]}` (`code` items only), then pushes `{"type":"item","item"}` (either class) and
`{"type":"roster"}`. `{"type":"ping"}` → `{"type":"pong"}`. Close code **4001** = unauthorized or
the device was removed.

`code` items expire `ITEM_TTL_MS` after upload (15 minutes by default), `list` items `LIST_TTL_MS` after
upload (30 days) unless acked sooner. Limits per household: 20 devices; 1,000 live `code` items of up to 8 KB
each; 5,000 queued `list` items of up to 64 KB each. The routes that need no device token are rate-limited per IP:
`init` 10 per minute, `/api/pair/*` 100 per 10 seconds; over the limit they return **429**.
