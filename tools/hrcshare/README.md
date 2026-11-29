# File transfer (HRCshare)

Sends one file directly from one browser to another over WebRTC. The two people swap an invite code and a reply code by hand, so there is no signaling server, no relay and no account. The whole tool is `index.html`, with no dependencies beyond `../shared/toolkit.css`.

## What it contacts

- **Same network only** (the default): nothing outside the page. The browsers offer only their local addresses, so both devices must share a network or a VPN.
- **Across networks** (under More options): Google's public STUN server, `stun.l.google.com:19302`, which sees both IP addresses but never the file. The "Test this network" button contacts the same server.

The sender's choice of network mode and verification travels inside the invite code, so the receiver follows it automatically. The invite code also carries the file's name and size, so the receiver can check them before accepting.

## Threat model in brief

- File contents are encrypted in transit by WebRTC (DTLS) and are never stored on a server.
- The codes are the trust anchor. Someone who can alter both codes can sit in the middle. The "compare a verification code" option shows both people a six-digit code derived from both codes; it only helps if they compare it over a channel the attacker cannot edit.
- It is private, not anonymous: each side learns the other's IP address. Point people who must hide their location to OnionShare.
- The received file is an ordinary, unencrypted file.

## Limits

- One file, one recipient, no resume, no TURN relay, so some strict networks cannot connect.
- Chrome and Edge write the incoming file straight to disk (File System Access API). Firefox and Safari hold the whole file in memory, and files over about 500 MB can crash the tab there; the page warns before accepting.

## Deploy

Any static host works. WebRTC and the save picker need HTTPS or `localhost`. No COOP/COEP headers are needed.
