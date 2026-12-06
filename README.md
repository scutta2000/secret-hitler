# Secret Hitler — Pass & Play & QR Party Room

**Play Live:** [https://sh.scutta.eu/](https://sh.scutta.eu/) *(Mirrors: [secret-hitler-4lb.pages.dev](https://secret-hitler-4lb.pages.dev/) · [scutta2000.github.io/secret-hitler](https://scutta2000.github.io/secret-hitler/))*

A free, mobile-first **Secret Hitler** tabletop companion & digital board replacement built as a 100% static web app (zero build step, zero backend costs — play around a table using one shared phone or scan a QR code so everyone plays on their own phone).

## Two Ways to Play

1. **QR Party Room (Multi-Phone P2P)**
   - One player creates a room and displays an offline-generated QR code + 4-letter Room Code.
   - Everyone scans the QR code on their own phone to receive their secret role, cast simultaneous `JA!` / `NEIN!` ballots, and enact or veto policies privately via WebRTC (PeerJS).
   - Supports automatic mobile sleep/wake reconnection, a Tabletop Display-Only host option, and Host proxy tools in case a player's battery dies mid-game.

2. **Pass & Play (1 Phone · Offline Ready)**
   - Play around a single shared phone with named players, sealed handoff screens, full Policy Deck tracking, and guided Executive Actions.

## Complete Official Rules Implemented

- **5–10 Player Boards & Role Knowledge** (5–6 player mutual Fascist/Hitler reveal; 7–10 player blind Hitler rule).
- **17-Card Policy Deck** (6 Liberal, 11 Fascist) with automatic reshuffling whenever fewer than 3 tiles remain at the end of a session.
- **Term Limits** including the official **5-Alive Exception** (when only 5 players remain alive, the previous President is eligible to be nominated Chancellor).
- **Election Tracker & Chaos** (3 consecutive failed elections enact the top policy, ignore executive powers, and clear all term limits).
- **All Executive Powers**: Policy Peek, Investigate Loyalty (Party Membership only, max once per player), Special Election (returning to normal rotation order afterward), Execution, and **Veto Power** unlocked at 5 Fascist policies.
- **Victory Conditions & Declassified Archive**: 5 Liberal policies, 6 Fascist policies, Hitler elected Chancellor at 3+ Fascist policies, or Hitler executed — followed by a full identity reveal and round-by-round Legislative Truth Archive.

## Local Preview & Deployment

Run locally with Python:

```bash
python -m http.server 8080
```

Deploy by pushing the repository root directly to **Cloudflare Pages** (Build command: *None*, Build output directory: `/`) or **GitHub Pages**.

## License

Adapted from [SecretHitler.com](https://www.secrethitler.com/) under the [Creative Commons BY-NC-SA 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/).
