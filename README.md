# Keymaster Card Table

An [Archon](https://github.com/archetech/archon) Keymaster wallet you play like a card game.
Identities, credentials, files, mail, votes and payments are cards, envelopes and chips on a
casino-felt table. It runs in the browser on a computer or a tablet.

![The sign-in page: a felt table with an ace of each suit in the corners](docs/sign-in.png)

The wallet lives in the browser. The table talks to an Archon node (Drawbridge or
Gatekeeper) for DID operations, and never uses the node's own Keymaster to sign.

## What's on the table

| Zone | What it does | Keymaster features |
|---|---|---|
| Your seat, Identities | Your identities as cards; take a seat, rename, set an avatar, reprint keys | `createId`, `setCurrentId`, `rotateKeys` |
| Your hand | Credentials you hold; pin one to your identity face down or face up | `acceptCredential`, `publishCredential` |
| Dealer's chair | Print card stock, deal cards to players, amend or tear up dealt cards | `createSchema`, `bindCredential`, `issueCredential`, `updateCredential`, `revokeCredential` |
| Showdown | Read anything handed to you by DID: requests, permission slips, cards, letters, strongboxes | `createResponse`, `verifyResponse`, grants |
| Books | Calling cards for people you know, bundles of people, and the album | aliases, groups |
| Album | Pictures, files and notes as cards, on pages | assets |
| Mail slot | Letters with attachments, and wires through a mailbox | Dmail, DIDComm |
| Vault | The safe (recovery phrase, backup, wallet check) and strongboxes, opened on the felt | wallet backup and recovery, vaults |
| Strongbox logins | Password cards: masked, with copy and a generator | vault items (a table convention: an item named `site.login`) |
| Votes | Call a vote, add voters, cast ballots, post results | polls |
| Chips | A Lightning rack per identity at the node you're seated at: add, pay, tip | `addLightning`, invoices, `zapLightning` |

You can also move the table to another node, recover a wallet from its recovery phrase at
sign-in, and keep album cards on the `local` registry of a node that offers one.

## Run it

```bash
npm install
cp .env.example .env.local   # optional: point VITE_GATEKEEPER_URL at your own node
npm run dev                  # http://localhost:4250
```

`npm run build` type-checks and builds to `dist/`.

### Start by itself on a Mac

`service/mac/install.sh install` adds three login services (launchd agents):
the Library's private node, the Library door and the Table. They start when
you log in and the door and the Table are brought back if they stop.
The Table is served built and compressed (`service/serve.mjs`), which opens
far faster on a tablet or phone than the development server: run
`npm run build` after changing its code and the next visit gets the new one.
`service/mac/install.sh status` shows them; `remove` takes them out. Logs are
in `~/Library/Logs/card-table`.

macOS asks once whether `node` may read each protected place a service
touches: the project folder if it is in Documents, and any external drive the
Library reads. Until you answer, the service waits. If no question appears,
allow it under System Settings → Privacy & Security → Files and Folders.

### https on a tailnet

`service/mac/https.sh on` gives the Table and the Library door https
addresses on this Mac's Tailscale name, for devices on your tailnet only.
Browsers keep some things for https pages: their built-in passphrase hashing,
which the Table uses to open the wallet (a device that runs JavaScript slowly,
such as an iPad in Lockdown Mode, takes half a minute without it), and the
Install button on a desktop. An https Table reaches a plain-http node through
its own server at `/node`, and finds the door on port 8443. Add the https
address to `LIBRARY_ORIGINS` in `library/server/.env`. A browser treats the
https address as a different site, so its wallet starts empty there: bring
yours in with the recovery phrase.

## Things to know

- **Chips are real bitcoin** where the node's Lightning runs on mainnet, and the node holds
  them, not the wallet.
- **Album cards aren't sealed.** Anyone with a card's DID can read it. Strongboxes are sealed
  to their key holders.
- **Pinning a card, taking tips and putting up a mailbox are public.** Each writes to your
  identity's public record; the table warns before each.
- The wallet is stored in the browser's local storage, encrypted with your passphrase. Back
  it up from the safe.

## How the wallet is wired

See `src/wallet.ts`: `DrawbridgeClient` for the node, `WalletWeb` for storage, `CipherWeb`
for crypto, and `new Keymaster({ gatekeeper, wallet, cipher, passphrase })`. A `Buffer`
polyfill is loaded first (`src/polyfills.ts`), which Keymaster needs in the browser.

## Games on the table

The table hosts more than one game. A switch on the rail moves between them; they share the wallet, the seated identity and the calling cards. A game is one entry in `GAMES` (`src/game.tsx`) and a table component.

- **Wallet**: everything above.
- **Memeplex**: a reader and writing desk for [Memeplex](https://memeplex.io), the open publishing graph built on Archon. Publications are cards on the spread; lift one for its replies and turn it over for its signed history. Reading comes from the node's Memeplex index (`<node>/memeplex/api/v1`). Writing needs no app, grant or service: the wallet is in the browser, so a post is an asset `{ memeplex: { v: 1, kind, author, text } }` the author creates under their own key on a chain registry (`src/memeplexIndex.ts`, `src/MemeplexTable.tsx`). Follows are kept in the browser. Text is shown plain for now.
- **Card Rooms**: a club or guild roster with levels, kept in the members' own wallets. A room is three Archon groups its owner holds, nested so a higher level passes every lower check with `testGroup`: Members contains Moderators, which contains Admins. The owner delegates by placing another member's own group in a level; that member then seats people without the owner, and the owner revokes them all by taking the one group out. Players, role cards and skill cards are dragged onto the level boxes and onto members. A role or skill is written on the room's public roster and also dealt to the member as a credential. The history log is not stored: it is read from the signed versions of the room's groups (`src/CardRoom.tsx`). The roster is public to anyone who has the room's DID.
- **Library**: a private shelf of photos, films, music and files for one Card Room, kept off the public network. Files and their signed records live on a private Archon node (a Gatekeeper with only the `local` registry, and a private IPFS); a small door server (`library/server`) lets in only people seated in the room, at the level the room gives them. Folders are real IPFS directories, collections cut across them, photos and PDFs get previews, and a local model (Ollama) can catalogue every file and answer questions from that index. A card can be copied to the Wallet's album. See `library/README.md` for the design, how to run it and what is not done (`src/Library.tsx`).
