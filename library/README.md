# Library

A private place for a family's or a club's photos, films, music and files,
worked from the card table. Phase 1 is one private Archon node with a door in
front of it. Nothing filed in the Library is broadcast.

```
 wallet at the table ──► door (server/) ──► private gatekeeper ──► private IPFS
        │                    │
        └── public node ◄────┘   identities and the Card Room live here
```

## Why a plain Archon node isn't private

- Every operation that isn't on the `local` registry is broadcast on hyperswarm.
  A different `ARCHON_PROTOCOL` makes a separate network, but anyone who learns
  the string can join it: there is no admission check.
- The node's IPFS is on the public swarm, so a stored file can be fetched by
  anyone who has its CID.
- Resolving a DID needs no login.

So the private node here runs no hyperswarm mediator, files everything on
`local`, gives IPFS a swarm key and no bootstrap peers, and is reachable only
through the door.

## The pieces

- `private-node/` — a compose recipe for the gatekeeper, Redis and private IPFS.
  **Not yet run under Docker**; the tests ran the same gatekeeper and a private
  IPFS directly on a development machine.
- `server/` — the door. See the header of `server/src/door.mjs`.

## How it works

**Login.** The table asks the door for a one-time number, the wallet signs
`{ library, did, nonce }` with `addProof`, and the door checks it with
`verifyProof`. A challenge and response would not work here: both sides would
have to resolve each other's DIDs, and they are on different networks.

**Levels.** The guest list is a Card Room on the public network. The door uses
`testGroup` on its groups: Members read, Moderators add, Admins take things off
the shelves. A session's level is looked at again every few minutes, so taking
someone's seat away shuts them out without waiting for them to sign out.

**Identities.** A private gatekeeper can only check signatures of identities it
holds. The door exports a member's identity from the public node (open to
anyone) and imports it into the private node (needs its admin key) at login and
whenever a session is re-checked. The private node verifies the history itself
and refuses a forged one. Until the next import it would still accept a key the
member has since replaced, or a revoked identity. That window is the re-check
interval.

**Items.** An item is an asset on the `local` registry of the private node,
created by the member's own wallet through the door, so it carries a signed
history of who filed and changed it:

```json
{ "library": { "v": 1, "room": "did:cid:…", "kind": "photo", "title": "Beach",
               "file": { "cid": "bafy…", "bytes": 3145851, "type": "image/jpeg" } } }
```

**Files.** Uploads stream through the door into the private node. Downloads
honour `Range`, so a film can be seeked. A player that can't send a session
header asks for a link good for that one file.

## Routes

| Route | Who | What |
|---|---|---|
| `GET /library/status` | anyone | name and room |
| `POST /library/login/start`, `/finish` | anyone | sign in with a wallet |
| `GET /library/me`, `POST /library/logout` | member | |
| `POST /library/room` | owner | move the library to another Card Room the owner also owns; everyone else is signed out |
| `GET /api/v1/…` | member | reads passed on to the private gatekeeper |
| `POST /api/v1/did` | moderator to create; the item's owner to change | one signed operation |
| `GET /library/items` | member | everything on the shelves |
| `DELETE /library/items/:did` | admin | take an item off the shelves |
| `GET /library/thumbs/:cid?type=` | member, or a file ticket | a small preview of a photo or of an early page of a PDF, drawn once by the door and kept in the private IPFS |
| `GET /library/index` | member | the catalogue entries a local model wrote for this room's files, and how many are still waiting |
| `POST /library/index/rebuild` | admin | write every entry again |
| `POST /library/ask` | member | `{ question }`: answered by the local model from the closest catalogue entries |
| `GET /library/tree` | member | the folders, and the CID of the whole library as one IPFS directory |
| `POST /library/folders`, `DELETE /library/folders?path=` | moderator | make a folder; remove an empty one |
| `POST /library/move` | moderator | `{ item, to }` moves an item into a folder; `{ folder, to, name? }` moves or renames a folder |
| `GET /library/collections`, `POST /library/collections` | member, moderator | names of collections, kept per room so an empty one still has a card |
| `POST /library/files` | moderator | upload, streamed |
| `GET /library/files/:cid` | member, or a link | download, with `Range` |
| `POST /library/files/:cid/ticket` | member | a link for one file |

The gatekeeper routes sit at `/api/v1` because Keymaster's gatekeeper client
keeps only the host of the address it is given.

## Running it

```bash
cd private-node && ./make-swarm-key.sh && cp sample.env .env   # set the admin key
docker compose up -d
cd ../server && npm install && cp sample.env .env              # set the room and the same key
npm start
```

Test against a running private node (creates throwaway identities on the
public node's `local` registry):

```bash
PUBLIC_NODE=… PRIVATE_NODE=… PRIVATE_ADMIN_KEY=… IPFS_API=… npm test
```

## Not done yet

- Thumbnails, reading dates and places from files, search.
- Encryption at rest: files are private because the node is, not because they
  are encrypted. Whoever holds the disk can read them.
- Sessions and links are kept in memory; restarting the door signs everyone out.
- The door must be served over HTTPS when it is reached from outside the house.
- A second node. Joining private nodes needs an admission check in Archon's
  hyperswarm mediator.

## Folders

The library's folders are real IPFS directories. The door keeps them in the
private node's IPFS file system (MFS) under `/library/<room>`, one root per
Card Room, so the whole library or any folder has one CID and can be read with
plain IPFS tools:

    ipfs --api /ip4/127.0.0.1/tcp/5311 files ls -l /library/<room>

A new item is put at the root (or in the folder it was added to); an item that
is removed or revoked leaves the tree. Each item's signed record still says who
filed it and when. The arrangement is the door's: it moves entries on behalf of
moderators and above, and remembers in its state file which entry belongs to
which item. Moves are not signed. Collections are separate: a name on the item
itself, so one item can be in many.

## The catalogue and the Ask box

With `LIBRARY_OLLAMA` set, the door has a local model (Ollama) read the opening
of each file and write a catalogue entry: title, author, year, one category
from a fixed list, a few topics and a two-sentence summary. PDFs and text files
are read for their text, photos are described by a small vision model first,
and anything else has only its name to go on. Entries are kept in
`LIBRARY_INDEX`, keyed by the file's CID, each with a search vector.

`POST /library/ask` embeds the question, takes the dozen closest entries and
has the model answer from those alone. It has the catalogue, not the full text
of the files. Only models that run on this machine are used: a model name with
"cloud" in it turns the feature off. Entries are a small model's reading of a
rough scan and can be wrong; the table says so on the back of each card.

`tools/ask.mjs` shows the catalogue's progress or asks a question from the
command line; `tools/add-folder.mjs` adds a folder of files.

## The catalogue: large collections read in place

A library can also index whole folders of books without copying them or
giving each one an Archon record. Design and measurements:
`design/scale.html`.

- A **source** is a folder on a drive, listed in `server/sources.json` (see
  `sources.sample.json`). It is only ever read; a read-only drive is fine.
  Two kinds: `calibre` (a Calibre library) and `folders` (PDFs in topic
  folders, with title and year read from the file name).
- The **workshop** (`cd server && npm run workshop`) reads each source into
  `catalogue.db`, a SQLite file on this machine: details from what the source
  already knows, then the words inside each book, then one meaning-vector per
  book from the local Ollama. It can be stopped and run again; unchanged
  books are skipped. `--only=details|text|vectors` runs one stage.
- The **words inside** go page by page into `catalogue-text.db`, a second,
  much larger SQLite file (full-text index) that can be rebuilt from the
  sources. An EPUB is read part by part; a PDF through poppler's `pdftotext`,
  which finds nothing on a scanned page. Those wait for text recognition;
  the catalogue records how many pages of each book have text.
- **Text recognition** reads the scanned pages: each is drawn by poppler,
  read by Tesseract, and read again by Apple's recogniser (macOS only) if it
  came out badly. It is the long stage (days for a big collection), so it
  runs only when asked: `npm run workshop -- --only=recognise`, or Start on
  the workshop card (admins and above), which also has Pause, "Nights only"
  and the order of topics. A stopped run carries on where it left off, page
  by page. Only one workshop at a time writes the text index.
- The **door** serves the catalogue to signed-in members: shelves by author,
  series, tag and topic, search in titles and details, inside the books
  (with the pages found), or by meaning, small
  covers (kept in `catalogue-covers/`), and the files themselves, streamed
  from the drive. Each source names the lowest Card Room level that may see
  it.
- A book in the catalogue has **no Archon record** until a member shelves it.
  Shelving is not built yet.
- A **video** source (`"kind": "video"`) is films and shows in folders. The
  top folder is the section. Details come from the `.nfo` files and posters
  that Kodi, Jellyfin and Emby leave beside a video, or from the file name
  where there are none. A show is one card with its episodes under it, even
  when its seasons sit in several folders. `"skip"` lists top folders to
  leave out. A video a browser plays as it is (MP4 with H.264 and AAC) comes
  straight from its file; any other is repacked or converted by ffmpeg while
  it plays, a few at a time (`LIBRARY_VIDEO_SEATS`). Safari, and every
  browser on an iPhone or iPad, gets it as HLS (short pieces written to a
  temporary folder), because they refuse one long stream; the player asks
  the browser which it can play. Subtitles are not read
  yet.
- A **music** source (`"kind": "music"`) is artist folders of albums. A
  folder with tracks in it is an album: one card, with its tracks under it.
  Titles, artists and track numbers come from the tags inside the tracks
  (read by `ffprobe`), covers from `folder.jpg`. A track picked on the table
  plays in the Now playing strip, with the rest of its album after it, and
  goes on playing while the shelves are walked. Tracks get no
  meaning-vectors: there is nothing written about them to compare.
- On the table, a library with sources opens on the catalogue; "Shelved"
  goes to the items filed the usual way.

Needs Node 22.13 or later (`node:sqlite`) poppler (`pdftotext`,
`pdftoppm`) for PDFs, `tesseract` for text recognition, and `ffmpeg` with `ffprobe` for video. `node test/catalogue-check.mjs`
exercises the routes against the local catalogue.
