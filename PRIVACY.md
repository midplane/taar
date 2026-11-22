# Privacy Policy

Last updated: 22 November 2026

Taar moves one-time codes (OTPs) from your Android phone to other devices in your own household, and keeps
a to-do list the household shares. It is
open source, it has no accounts, ads, analytics or trackers, and it doesn't sell or share data with anyone.

## Who runs what

- **The Taar app** runs on your phone. It's published by Nikhil Bafna.
- **The relay** passes encrypted messages between your devices. It's a Cloudflare Worker that **you deploy
  and run yourself** (see the [README](README.md#run-your-own)). Whoever runs a relay controls the
  little data it holds. The app connects only to the relay you enter during setup.

## SMS access

Taar asks for permission to receive and read SMS so it can find one-time codes.

- Every message is checked **on your phone**. Messages that aren't codes never leave it.
- When a code is found, the app encrypts it on the phone, separately for each device you chose, and
  sends it through your relay. Only those devices can decrypt it.
- You can also share a code from the last two days by hand. The app reads your SMS inbox only for that
  list, and only on the phone.

## What stays on your phone

- Your device's private keys, its relay token, the household's device list, codes from the last two
  days, and the to-do list. These are encrypted with a key held in the Android Keystore and are excluded from backups.
- Uninstalling the app, or clearing its data, deletes all of it.

## The to-do list

Each device keeps its own copy of the list. Every change is encrypted on the device, separately for each
other device in the household, and sent through your relay. Deleted items are forgotten 60 days after
they were deleted.

## What the relay can see

The relay never sees codes, SMS text or to-do items; it only stores encrypted items. It can see:

- household and device IDs, and the device names you choose;
- when items were sent, how big they are, which device sent to which, and whether an item is a code or a
  to-do list change;
- IP addresses, and request logs kept by Cloudflare as the hosting provider.

Encrypted codes are deleted from the relay 15 minutes after they're sent. Encrypted to-do changes are
deleted once the receiving device has fetched them, or after 30 days. Pairing requests expire after
5 minutes. A device's records are deleted when it's removed from the household.

## The laptop page

The relay's web page keeps its keys and device details in your browser's storage (IndexedDB). It uses
no cookies and loads nothing from other sites. Unpairing, or clearing the site's data, removes them.

## Children

Taar isn't directed at children.

## A note on sharing OTPs

Banks ask you not to share OTPs. Use Taar only between your own devices and people you trust, and
check your bank's terms.

## Changes

Changes to this policy are published in this file, with the date above updated. The full history is in
the repository's commit log.

## Contact

Questions or requests: **zodvik@gmail.com**. Security problems: see [`SECURITY.md`](SECURITY.md).
