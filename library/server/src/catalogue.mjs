// The catalogue: every book in the library's sources, searchable, without
// copying a file or creating an Archon record for it.
//
// A source is a folder on a drive that is read as it is and never written to.
// The catalogue is one SQLite file on this machine. The workshop
// (workshop.mjs) fills it; the door reads it and serves covers and files
// straight from the source. A book gets an Archon identity only when a member
// shelves it, which is a later step and not done here.
//
// Needs Node 22.13 or later for node:sqlite.
import { DatabaseSync } from 'node:sqlite';
import { createReadStream, existsSync, openSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const LEVELS = ['member', 'moderator', 'admin', 'owner'];
const atLeast = (level, wanted) => LEVELS.indexOf(level) >= LEVELS.indexOf(wanted);
const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', ts: 'video/mp2t' };
const AUDIO_TYPES = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', wma: 'audio/x-ms-wma' };
const TYPES = { ...VIDEO_TYPES, ...AUDIO_TYPES, epub: 'application/epub+zip', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8', mobi: 'application/x-mobipocket-ebook', azw: 'application/vnd.amazon.ebook' };

export function readSources(file) {
    if (!file || !existsSync(file)) return [];
    const listed = JSON.parse(readFileSync(file, 'utf8'));
    return listed.map(source => {
        if (!/^[a-z0-9-]{1,40}$/.test(source.id || '')) throw new Error(`A source needs an id of small letters, digits and dashes: ${JSON.stringify(source.id)}`);
        if (!['calibre', 'folders', 'video', 'music'].includes(source.kind)) throw new Error(`Source ${source.id}: kind must be "calibre" (a Calibre library), "folders" (PDFs in topic folders), "video" (films and shows in folders) or "music" (artist folders of albums)`);
        if (!source.root || !path.isAbsolute(source.root)) throw new Error(`Source ${source.id}: root must be a full path`);
        return {
            id: source.id, name: String(source.name || source.id), kind: source.kind, root: path.resolve(source.root),
            see: LEVELS.includes(source.see) ? source.see : 'member', publish: source.publish === true,
            // Top folders of the source that are left out of the catalogue.
            skip: Array.isArray(source.skip) ? source.skip.map(String) : [],
        };
    });
}

export function openCatalogue(file) {
    const db = new DatabaseSync(file);
    db.exec(`
        pragma journal_mode = wal;
        pragma busy_timeout = 5000;
        create table if not exists book (
            id integer primary key, source text not null, key text not null,
            title text not null, sort text, authors text, author_sort text, series text, series_index real, year integer,
            tags text, topic text, description text, folder text, cover integer default 0,
            cid text, did text, vec blob, changed text, seen integer, unique (source, key));
        create index if not exists book_shelf on book (source, author_sort, series, series_index, sort);
        create index if not exists book_series on book (source, series);
        create table if not exists file (book integer not null, format text not null, name text not null, bytes integer, primary key (book, format));
        create table if not exists author (book integer not null, name text not null, sort text, primary key (book, name));
        create index if not exists author_name on author (name);
        create table if not exists tag (book integer not null, name text not null, primary key (book, name));
        create index if not exists tag_name on tag (name);
        create table if not exists note (key text primary key, value text);
    `);
    // Added after the first version: how much of a book's text is in the text index.
    const has = new Set(db.prepare('pragma table_info(book)').all().map(column => column.name));
    for (const [name, type] of [['pages', 'integer'], ['text_pages', 'integer'], ['text_quality', 'real'], ['text_at', 'text'], ['recog_at', 'text'], ['recog_pages', 'integer'],
        // For video and music: part is 1 for an episode or track and 2 for the show or album it belongs to;
        // art is the poster's or cover's file; minutes and seconds are the running time.
        ['part', 'integer'], ['art', 'text'], ['minutes', 'integer'], ['seconds', 'integer']]) if (!has.has(name)) db.exec(`alter table book add column ${name} ${type}`);
    db.exec('create index if not exists book_topic on book (source, topic)');
    const find = db.prepare(`select sql from sqlite_master where name = 'find'`).get()?.sql || '';
    if (!/\btopic\b/.test(find)) {
        db.exec(`drop table if exists find;
            create virtual table find using fts5 (title, authors, series, tags, topic, description, content = 'book', content_rowid = 'id', tokenize = 'porter unicode61 remove_diacritics 2');
            insert into find (find) values ('rebuild');`);
    }
    return db;
}

// The words inside the books, page by page, in a file of their own: it is
// large, and can be built again from the sources. A "page" of an EPUB is one
// of its parts (usually a chapter).
export function openText(file) {
    const db = new DatabaseSync(file);
    db.exec(`
        pragma journal_mode = wal;
        pragma busy_timeout = 5000;
        create virtual table if not exists inside using fts5 (text, book unindexed, n unindexed, tokenize = 'porter unicode61 remove_diacritics 2');
        create table if not exists span (book integer primary key, first integer not null, last integer not null);
        create table if not exists recog (book integer not null, n integer not null, text text not null, by text, primary key (book, n));
    `);
    return db;
}

// A book waits for text recognition when it is a PDF that was looked into and
// most of its pages came back without text.
export const WAITING = `b.text_at is not null and b.recog_at is null and b.pages > 0 and coalesce(b.text_pages, 0) < b.pages * 0.6`;
export const getNote = (db, key) => db.prepare('select value from note where key = ?').get(key)?.value;
export const setNote = (db, key, value) => db.prepare('insert into note (key, value) values (?, ?) on conflict (key) do update set value = excluded.value').run(key, String(value));
// What the workshop last said about itself, and whether it is still saying it.
export function workshopState(db) {
    let state = null;
    try { state = JSON.parse(getNote(db, 'workshop:state') || 'null'); } catch { /* nothing yet */ }
    return state && Date.now() - state.at < 45_000 && !state.ended ? { ...state, running: true } : { ...(state || {}), running: false };
}

// Only one workshop at a time may write the words inside the books. It leaves
// its process number in a file beside the text index while it does.
export function textBusy(textPath) {
    try {
        const pid = Number(readFileSync(`${textPath}.lock`, 'utf8').trim().split(/\s+/)[0]);
        if (pid && pid !== process.pid) { process.kill(pid, 0); return pid; }
    } catch { /* no lock, or its workshop is gone */ }
    return 0;
}

// Turn what someone typed into a word search: every word must be there, and
// the last one may be the start of a word.
export const wordsOf = text => {
    const words = (String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).slice(0, 12);
    return words.map((word, at) => `"${word}"${at === words.length - 1 ? '*' : ''}`).join(' ');
};

export function mountCatalogue(app, { config, needs, json, tickets, fail, ticketLife }) {
    const sources = readSources(config.sourcesPath);
    if (!sources.length) {
        app.get('/library/catalogue', needs('member'), (req, res) => res.json({ sources: [] }));
        return;
    }
    const db = openCatalogue(config.cataloguePath);
    openText(config.textPath).close();
    db.prepare('attach database ? as txt').run(config.textPath);
    const coverDir = config.coverDir;
    const byId = Object.fromEntries(sources.map(source => [source.id, source]));
    const open = level => sources.filter(source => atLeast(level, source.see));
    const online = source => existsSync(source.root);
    const note = key => db.prepare('select value from note where key = ?').get(key)?.value;

    // A cover or a file is asked for by a picture or a link, which can't send
    // a session header: one key, for this member's level, good for a while.
    const keyFor = level => {
        const key = randomBytes(24).toString('hex');
        tickets.set(key, { catalogue: level, until: Date.now() + ticketLife });
        return key;
    };
    const levelOfKey = req => {
        const ticket = tickets.get(String(req.query.k || ''));
        return ticket?.catalogue && ticket.until > Date.now() ? ticket.catalogue : null;
    };

    const card = row => ({
        id: row.id, source: row.source, title: row.title, authors: row.authors || '', series: row.series || '', seriesIndex: row.series_index,
        year: row.year, topic: row.topic || '', cover: !!row.cover, shelved: !!row.did, part: row.part || 0, seconds: row.seconds || null,
        // A show's card says how many episodes are stacked under it.
        ...(row.part === 2 ? { episodes: db.prepare('select count(*) n from book where source = ? and series = ? and part = 1').get(row.source, row.series || row.title).n } : {}),
    });
    const CARD = 'b.id, b.source, b.title, b.authors, b.series, b.series_index, b.year, b.topic, b.cover, b.did, b.part, b.seconds';
    const WHOLE = 'coalesce(part, 0) <> 1'; // not an episode: episodes are counted and shown under their show

    app.get('/library/catalogue', needs('member'), (req, res) => {
        try {
            res.json({
                key: keyFor(req.who.level),
                meaning: !!config.ollama,
                sources: open(req.who.level).map(source => {
                    const n = db.prepare(`select sum(${WHOLE}) books, sum(part = 1) episodes, count(vec) vectors, count(distinct series) series, count(distinct topic) topics, count(distinct year) years,
                        count(text_at) looked, sum(text_pages > 0) withText, sum(text_pages) textPages,
                        (select count(distinct a.name) from author a join book x on x.id = a.book where x.source = ?) authors,
                        (select count(distinct t.name) from tag t join book x on x.id = t.book where x.source = ?) tags from book where source = ?`).get(source.id, source.id, source.id);
                    return { id: source.id, name: source.name, kind: source.kind, publish: source.publish, online: online(source), read: note(`read:${source.id}`) || null, ...n };
                }),
            });
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // Where a request may look: one source or all, limited to what this member's level may see.
    const scope = (req, level) => {
        const allowed = open(level).map(source => source.id);
        const wanted = String(req.query.source || '');
        return wanted ? allowed.filter(id => id === wanted) : allowed;
    };
    const marks = list => list.map(() => '?').join(',');
    const paging = req => ({ offset: Math.max(0, Number(req.query.offset) || 0), limit: Math.min(120, Math.max(1, Number(req.query.limit) || 48)) });

    // The names on a shelf label: authors, series or tags, with how many books each has.
    app.get('/library/catalogue/shelves', needs('member'), (req, res) => {
        try {
            const within = scope(req, req.who.level), { offset, limit } = paging(req);
            if (!within.length) return res.json({ total: 0, shelves: [] });
            const by = String(req.query.by || 'author'), like = `%${String(req.query.q || '').trim().replace(/[%_]/g, ' ')}%`;
            const from = by === 'topic' ? `(select topic name, lower(topic) sort, id from book where topic is not null and source in (${marks(within)}))`
                : by === 'series' ? `(select series name, lower(series) sort, id from book where series is not null and coalesce(part, 0) <> 2 and source in (${marks(within)}))`
                : by === 'year' ? `(select cast(year as text) name, cast(year as text) sort, id from book where year is not null and coalesce(part, 0) <> 1 and source in (${marks(within)}))`
                : by === 'tag' ? `(select t.name, lower(t.name) sort, b.id from tag t join book b on b.id = t.book where b.source in (${marks(within)}))`
                : `(select a.name, a.sort, b.id from author a join book b on b.id = a.book where b.source in (${marks(within)}))`;
            const total = db.prepare(`select count(distinct name) n from ${from} where name like ?`).get(...within, like).n;
            const shelves = db.prepare(`select name, count(*) books from ${from} where name like ? group by name order by min(sort) limit ? offset ?`).all(...within, like, limit, offset);
            res.json({ total, shelves });
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // ---- Meaning-vectors ----
    // Kept in memory as one block; read again when the workshop says it wrote more.
    let held = { stamp: null, ids: new Int32Array(0), at: new Map(), block: new Float32Array(0), width: 0 };
    function vectors() {
        const stamp = note('vectors') || '';
        if (held.stamp === stamp) return held;
        const rows = db.prepare('select id, vec from book where vec is not null').all();
        const width = rows.length ? rows[0].vec.byteLength / 4 : 0;
        const ids = new Int32Array(rows.length), block = new Float32Array(rows.length * width), at = new Map();
        rows.forEach((row, n) => {
            ids[n] = row.id;
            at.set(row.id, n);
            if (row.vec.byteLength === width * 4) block.set(new Float32Array(row.vec.buffer.slice(row.vec.byteOffset, row.vec.byteOffset + row.vec.byteLength)), n * width);
        });
        held = { stamp, ids, at, block, width };
        return held;
    }
    const embedQuery = async text => {
        const answer = await fetch(`${config.ollama}/api/embed`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({ model: config.embedModel, input: `search_query: ${text.slice(0, 2000)}` }),
        });
        if (!answer.ok) throw new Error('The meaning search is not answering.');
        const vector = (await answer.json()).embeddings[0];
        const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
        return vector.map(x => x / length);
    };
    const DEEP = 3000;
    const CLOSEST = 240; // a meaning search has no natural end: show the closest few hundred

    app.get('/library/catalogue/books', needs('member'), async (req, res) => {
        try {
            const within = scope(req, req.who.level), { offset, limit } = paging(req);
            if (!within.length) return res.json({ total: 0, books: [] });
            const q = String(req.query.q || '').trim().slice(0, 300), mode = ['meaning', 'inside'].includes(req.query.mode) ? req.query.mode : 'words';
            const where = [`b.source in (${marks(within)})`], args = [...within];
            for (const [name, sql] of [['author', 'b.id in (select book from author where name = ?)'], ['series', 'b.series = ?'], ['topic', 'b.topic = ?'], ['year', 'b.year = ?'], ['tag', 'b.id in (select book from tag where name = ?)']]) {
                if (req.query[name]) { where.push(sql); args.push(String(req.query[name])); }
            }

            if (q && mode === 'meaning') {
                if (!config.ollama) return fail(res, 409, 'This library has no meaning search.');
                const asked = await embedQuery(q), { ids, block, width } = vectors();
                if (!width || asked.length !== width) return res.json({ total: 0, books: [], note: 'No meaning-vectors yet. The workshop writes them.' });
                const allowed = new Set(db.prepare(`select b.id from book b where ${where.join(' and ')}`).all(...args).map(row => row.id));
                const scored = [];
                for (let n = 0; n < ids.length; n++) {
                    if (!allowed.has(ids[n])) continue;
                    let dot = 0;
                    for (let i = 0, base = n * width; i < width; i++) dot += asked[i] * block[base + i];
                    scored.push([dot, ids[n]]);
                }
                scored.sort((a, b) => b[0] - a[0]);
                const page = scored.slice(0, CLOSEST).slice(offset, offset + limit).map(([, id]) => id);
                const rows = page.length ? db.prepare(`select ${CARD} from book b where b.id in (${marks(page)})`).all(...page) : [];
                const found = new Map(rows.map(row => [row.id, row]));
                return res.json({ total: Math.min(scored.length, CLOSEST), closest: true, books: page.map(id => card(found.get(id))) });
            }

            const match = wordsOf(q);
            if (match && mode === 'inside') {
                // The best pages decide the order of the books. A common word is on
                // far more pages than anyone will read: stop at the best few thousand.
                const filtered = where.length > 1 || within.length < sources.length;
                const pages = db.prepare(`select i.book, i.n, i.rowid id from txt.inside i where i.inside match ?${filtered ? ` and i.book in (select b.id from book b where ${where.join(' and ')})` : ''} order by i.rank limit ${DEEP}`).all(match, ...(filtered ? args : []));
                const groups = new Map();
                for (const page of pages) (groups.get(page.book) || groups.set(page.book, []).get(page.book)).push(page);
                const chosen = [...groups.entries()].slice(offset, offset + limit);
                const rows = chosen.length ? db.prepare(`select ${CARD} from book b where b.id in (${marks(chosen)})`).all(...chosen.map(([id]) => id)) : [];
                const found = new Map(rows.map(row => [row.id, row]));
                return res.json({
                    total: groups.size, deep: pages.length === DEEP,
                    books: chosen.filter(([id]) => found.has(id) && within.includes(found.get(id).source)).map(([id, hits]) => ({ ...card(found.get(id)), pages: hits.length, first: hits[0].n })),
                });
            }
            if (match) {
                const total = db.prepare(`select count(*) n from find join book b on b.id = find.rowid where find match ? and ${where.join(' and ')}`).get(match, ...args).n;
                const rows = db.prepare(`select ${CARD} from find join book b on b.id = find.rowid where find match ? and ${where.join(' and ')} order by bm25(find, 10, 8, 6, 3, 4, 1) limit ? offset ?`).all(match, ...args, limit, offset);
                return res.json({ total, books: rows.map(card) });
            }
            // Walking the shelves, a show is one card; its episodes come out when it is picked.
            where.push(req.query.series ? `coalesce(b.part, 0) <> 2` : `coalesce(b.part, 0) <> 1`);
            const total = db.prepare(`select count(*) n from book b where ${where.join(' and ')}`).get(...args).n;
            const order = req.query.series ? 'b.series_index, b.sort' : 'b.author_sort, b.series, b.series_index, b.sort';
            const rows = db.prepare(`select ${CARD} from book b where ${where.join(' and ')} order by ${order} limit ? offset ?`).all(...args, limit, offset);
            res.json({ total, books: rows.map(card) });
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    const bookFor = (id, level) => {
        const row = db.prepare('select * from book where id = ?').get(Number(id) || 0);
        return row && byId[row.source] && atLeast(level, byId[row.source].see) ? row : null;
    };
    app.get('/library/catalogue/books/:id', needs('member'), (req, res) => {
        try {
            const row = bookFor(req.params.id, req.who.level);
            if (!row) return fail(res, 404, 'No such book here.');
            const source = byId[row.source];
            // With a search, the pages of this book that have the words, best first.
            const match = wordsOf(String(req.query.q || '').slice(0, 300)), span = match && db.prepare('select first, last from txt.span where book = ?').get(row.id);
            const inside = span ? {
                pages: db.prepare('select count(*) n from txt.inside i where i.inside match ? and i.rowid between ? and ?').get(match, span.first, span.last).n,
                hits: db.prepare(`select i.n, snippet(inside, 0, '\u0001', '\u0002', '…', 28) text from txt.inside i where i.inside match ? and i.rowid between ? and ? order by i.rank limit 8`).all(match, span.first, span.last),
            } : null;
            res.json({
                ...card(row), description: row.description || '', tags: row.tags ? row.tags.split('\u001f') : [],
                sourceName: source.name, kind: source.kind, publish: source.publish, online: online(source),
                minutes: row.minutes, seconds: row.seconds, pages: row.pages, textPages: row.text_pages, looked: !!row.text_at, recognised: !!row.recog_at, inside,
                files: db.prepare('select format, bytes from file where book = ? order by format').all(row.id),
            });
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // ---- The workshop card ----
    // Where each source stands, and the few things an admin can tell the
    // workshop: start, pause, work at night only, and which topics come first.
    // The workshop is its own program; the door starts it and leaves notes for it.
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const standing = () => ({
        state: workshopState(db),
        busy: !!textBusy(config.textPath) && !workshopState(db).running,
        nights: getNote(db, 'workshop:nights') === '1',
        order: JSON.parse(getNote(db, 'workshop:order') || '[]'),
        sources: sources.map(source => {
            const n = db.prepare(`select count(*) books, sum(${WHOLE}) whole, count(text_at) looked, count(vec) vectors, sum(text_pages > 0 and recog_at is null) withText, count(recog_at) recognised,
                coalesce(sum(recog_pages), 0) recognisedPages, sum(${WAITING.replaceAll('b.', '')}) waiting, coalesce(sum(case when ${WAITING.replaceAll('b.', '')} then pages - coalesce(text_pages, 0) end), 0) waitingPages
                from book where source = ?`).get(source.id);
            const topics = source.kind === 'folders' ? db.prepare(`select b.topic name, count(*) books, sum(b.pages - coalesce(b.text_pages, 0)) pages from book b where b.source = ? and ${WAITING} group by b.topic order by b.topic`).all(source.id) : [];
            return { id: source.id, name: source.name, kind: source.kind, online: online(source), ...n, topics };
        }),
    });
    app.get('/library/catalogue/workshop', needs('admin'), (req, res) => {
        try { res.json(standing()); } catch (error) { fail(res, 500, String(error?.message || error)); }
    });
    app.post('/library/catalogue/workshop', json, needs('admin'), (req, res) => {
        try {
            const { action } = req.body || {};
            if (action === 'nights') setNote(db, 'workshop:nights', req.body.on ? '1' : '0');
            else if (action === 'order') setNote(db, 'workshop:order', JSON.stringify((Array.isArray(req.body.topics) ? req.body.topics : []).map(String).slice(0, 400)));
            else if (action === 'pause') setNote(db, 'workshop:stop', '1');
            else if (action === 'start') {
                if (workshopState(db).running) return fail(res, 409, 'The workshop is already running.');
                if (textBusy(config.textPath)) return fail(res, 409, 'A workshop is still looking inside the books. Start recognition when it has finished.');
                setNote(db, 'workshop:stop', '0');
                const log = openSync(path.join(serverDir, 'workshop.log'), 'a');
                spawn(process.execPath, ['src/workshop.mjs', '--only=recognise'], { cwd: serverDir, detached: true, stdio: ['ignore', log, log], env: { ...process.env, LIBRARY_SOURCES: path.resolve(config.sourcesPath), LIBRARY_CATALOGUE: path.resolve(config.cataloguePath), LIBRARY_TEXT: path.resolve(config.textPath) } }).unref();
            } else return fail(res, 400, 'Not something the workshop does.');
            res.json(standing());
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // A path inside a source, and nowhere else.
    const inside = (source, ...parts) => {
        const full = path.resolve(source.root, ...parts);
        return full.startsWith(source.root + path.sep) ? full : null;
    };

    // ---- Covers ----
    // Made small once and kept beside the catalogue, so the shelf still shows
    // its covers when the drive is away.
    let easel = Promise.resolve();
    async function coverOf(row) {
        const kept = path.join(coverDir, `${row.id}.jpg`);
        if (existsSync(kept)) return kept;
        const source = byId[row.source];
        const from = source.kind === 'folders'
            ? inside(source, row.folder, db.prepare(`select name from file where book = ? and format = 'PDF'`).get(row.id)?.name || '-')
            : source.kind === 'music' ? inside(source, row.folder, row.art || '-')
            : source.kind === 'video' ? inside(source, row.folder, row.art || db.prepare('select name from file where book = ?').get(row.id)?.name || '-')
            : inside(source, row.folder, 'cover.jpg');
        if (!from || !existsSync(from)) return null;
        const job = easel.then(async () => {
            if (existsSync(kept)) return kept;
            await mkdir(coverDir, { recursive: true });
            if (source.kind === 'folders') {
                // An early page of the PDF, drawn by poppler. A scan often opens on a
                // scanner's notice, a blank leaf or a dark cloth cover: take the first
                // of the early pages that has a fair amount to look at.
                const { createCanvas, loadImage } = await import('@napi-rs/canvas');
                const trial = path.join(coverDir, `${row.id}.try`);
                let first = null;
                for (let n = 1; n <= 5; n++) {
                    const drawn = await new Promise(done => execFile('pdftoppm', ['-f', String(n), '-l', String(n), '-scale-to-x', '300', '-scale-to-y', '-1', '-jpeg', '-singlefile', from, trial], { timeout: 60_000 }, error => done(!error)));
                    if (!drawn || !existsSync(`${trial}.jpg`)) break;
                    const jpeg = await readFile(`${trial}.jpg`), picture = await loadImage(jpeg);
                    const canvas = createCanvas(60, Math.max(1, Math.round(60 * picture.height / picture.width)));
                    canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
                    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                    let ink = 0;
                    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] < 560) ink++;
                    const share = ink / (pixels.length / 4);
                    first ||= jpeg;
                    if (share > 0.05 && share < 0.8) { first = jpeg; break; }
                }
                await rm(`${trial}.jpg`, { force: true });
                if (!first) return null;
                await writeFile(kept, first);
                return kept;
            }
            const { createCanvas, loadImage } = await import('@napi-rs/canvas');
            if (source.kind === 'video' && !row.art) {
                // No poster beside the video: a frame from a few minutes in. A dark
                // scene makes a poor card, so a few places are tried and the one
                // with the most in it is kept.
                const trial = path.join(coverDir, `${row.id}.try.jpg`);
                let best = 0;
                for (const at of ['240', '600', '90', '5']) {
                    const drawn = await new Promise(done => execFile('ffmpeg', ['-v', 'error', '-y', '-ss', at, '-i', from, '-frames:v', '1', '-vf', 'scale=300:-2', '-q:v', '4', trial], { timeout: 60_000 }, error => done(!error)));
                    const bytes = drawn && existsSync(trial) ? (await stat(trial)).size : 0;
                    if (bytes > best) { best = bytes; await writeFile(kept, await readFile(trial)); }
                    if (best > 9000) break;
                }
                await rm(trial, { force: true });
                return best ? kept : null;
            }
            const picture = await loadImage(await readFile(from));
            const scale = Math.min(1, 300 / picture.width);
            const canvas = createCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
            canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
            await mkdir(coverDir, { recursive: true });
            await writeFile(kept, await canvas.encode('jpeg', 82));
            return kept;
        }).catch(() => null);
        easel = job;
        return job;
    }
    app.get('/library/catalogue/covers/:id', async (req, res) => {
        try {
            const level = levelOfKey(req);
            if (!level) return fail(res, 401, 'Sign in first.');
            const row = bookFor(req.params.id, level);
            const file = row?.cover ? await coverOf(row) : null;
            if (!file) return fail(res, 404, 'No cover.');
            res.set('content-type', 'image/jpeg').set('cache-control', 'private, max-age=86400');
            createReadStream(file).on('error', () => res.destroy()).pipe(res);
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // ---- Files ----
    // Read straight from the source. Nothing is copied.
    app.get('/library/catalogue/files/:id/:format', async (req, res) => {
        try {
            const level = levelOfKey(req);
            if (!level) return fail(res, 401, 'Sign in first.');
            const row = bookFor(req.params.id, level);
            // "any" is the one file of a thing that has only one: a track, a film.
            const wanted = String(req.params.format).toUpperCase();
            const kept = row && (wanted === 'ANY' ? db.prepare('select name, format from file where book = ? limit 1').get(row.id) : db.prepare('select name, format from file where book = ? and format = ?').get(row.id, wanted));
            if (!kept) return fail(res, 404, 'No such file here.');
            const source = byId[row.source], full = inside(source, row.folder, kept.name);
            if (!online(source)) return fail(res, 503, `${source.name} is away: its drive is not connected.`);
            const info = full && await stat(full).catch(() => null);
            if (!info?.isFile()) return fail(res, 404, 'The file is not where the catalogue says. Run the workshop again.');
            const size = info.size, ext = kept.format.toLowerCase();
            res.set('accept-ranges', 'bytes').set('content-type', TYPES[ext] || 'application/octet-stream').set('cache-control', 'private, max-age=3600');
            res.set('content-disposition', `${ext === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(kept.name))}`);
            let start = 0, end = size - 1;
            const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
            if (range && (range[1] || range[2])) {
                if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), size - 1); }
                else start = Math.max(size - Number(range[2]), 0);
                if (start > end || start >= size) return res.status(416).set('content-range', `bytes */${size}`).end();
                res.status(206).set('content-range', `bytes ${start}-${end}/${size}`);
            }
            res.set('content-length', String(end - start + 1));
            if (size === 0) return res.end();
            createReadStream(full, { start, end }).on('error', () => res.destroy()).pipe(res);
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // ---- Playing a video ----
    // A browser plays MP4 with H.264 picture and AAC sound as it is, from the
    // files route above. Anything else goes through ffmpeg while it plays:
    // repacked when only the wrapping is wrong (cheap), converted when the
    // picture or sound is in a form browsers refuse (a few cores per viewer).
    const SOUND = new Set(['aac', 'mp3']);
    const probe = file => new Promise(done => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,height,pix_fmt', '-of', 'json', file], { timeout: 30_000 }, (error, out) => {
        try {
            const seen = JSON.parse(out), picture = seen.streams.find(s => s.codec_type === 'video' && !['mjpeg', 'png'].includes(s.codec_name)), sound = seen.streams.find(s => s.codec_type === 'audio');
            done(error || !picture ? null : { duration: Math.round(Number(seen.format.duration) || 0), picture: picture.codec_name, eight: !/10|12/.test(picture.pix_fmt || ''), height: picture.height, sound: sound?.codec_name || '' });
        } catch { done(null); }
    }));
    const planFor = (seen, ext) => {
        const pictureOk = seen.picture === 'h264' && seen.eight, soundOk = !seen.sound || SOUND.has(seen.sound);
        return { ...seen, soundOk, how: pictureOk && soundOk && ['mp4', 'm4v', 'mov'].includes(ext) ? 'direct' : pictureOk || seen.picture === 'hevc' ? 'repack' : 'convert' };
    };
    const videoOf = async (id, level) => {
        const row = bookFor(id, level), source = row && byId[row.source];
        if (!row || source.kind !== 'video') return { status: 404, message: 'No such video here.' };
        const kept = db.prepare('select name, format from file where book = ?').get(row.id);
        if (!kept) return { status: 404, message: 'Nothing to play: pick an episode.' };
        if (!online(source)) return { status: 503, message: `${source.name} is away: its drive is not connected.` };
        const full = inside(source, row.folder, kept.name);
        if (!full || !existsSync(full)) return { status: 404, message: 'The file is not where the catalogue says. Run the workshop again.' };
        return { row, full, ext: kept.format.toLowerCase() };
    };
    app.get('/library/catalogue/watch/:id', needs('member'), async (req, res) => {
        try {
            const video = await videoOf(req.params.id, req.who.level);
            if (video.status) return fail(res, video.status, video.message);
            const seen = await probe(video.full);
            if (!seen) return fail(res, 502, 'This file could not be read as a video.');
            const plan = planFor(seen, video.ext), { how, duration, picture, sound, height } = plan;
            const answer = { how, duration, picture, sound, height, format: video.ext.toUpperCase() };
            // A browser that plays HLS itself (Safari, and every browser on an iPhone or iPad) asks for that instead of one long stream.
            if (req.query.hls && how !== 'direct') {
                const made = await startHls(video, seen, plan, Number(req.query.t) || 0, req.query.v === 'h264', `${req.get('authorization') || ''} ${video.row.id}`);
                if (made.status) return fail(res, made.status, made.message);
                answer.hls = `/library/catalogue/hls/${made.token}/index.m3u8`;
            }
            res.json(answer);
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });
    // Which H.264 encoder this machine has: the Mac's own chip where there is one.
    let encoder;
    const encoderArgs = () => encoder ||= new Promise(done => execFile('ffmpeg', ['-hide_banner', '-encoders'], (error, out) => done(/h264_videotoolbox/.test(out || '')
        ? ['-c:v', 'h264_videotoolbox', '-b:v', '5M', '-pix_fmt', 'yuv420p'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'])));
    let playing = 0;
    const SEATS = Math.max(1, Number(config.videoSeats) || 3);
    app.get('/library/catalogue/stream/:id', async (req, res) => {
        try {
            const level = levelOfKey(req);
            if (!level) return fail(res, 401, 'Sign in first.');
            const video = await videoOf(req.params.id, level);
            if (video.status) return fail(res, video.status, video.message);
            const seen = await probe(video.full);
            if (!seen) return fail(res, 502, 'This file could not be read as a video.');
            if (playing >= SEATS) return fail(res, 503, 'Too many videos are being prepared at once. Try again in a moment.');
            const plan = planFor(seen, video.ext), from = Math.max(0, Math.min(Number(req.query.t) || 0, Math.max(0, seen.duration - 5)));
            // A browser that can't show HEVC asks for H.264 instead.
            const copy = plan.how !== 'convert' && !(seen.picture === 'hevc' && req.query.v === 'h264');
            const args = ['-v', 'error', '-nostdin', '-ss', String(from), '-i', video.full, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
                ...(copy ? ['-c:v', 'copy', ...(seen.picture === 'hevc' ? ['-tag:v', 'hvc1'] : [])] : [...await encoderArgs(), '-vf', 'scale=-2:min(1080\\,ih)']),
                ...(plan.soundOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']),
                '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'];
            const maker = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'] });
            playing++;
            let over = false;
            const done = () => { if (!over) { over = true; playing--; } maker.kill('SIGKILL'); };
            maker.on('error', () => { done(); if (!res.headersSent) fail(res, 502, 'ffmpeg is needed to play this video, and it did not start.'); else res.destroy(); });
            maker.on('close', done);
            res.on('close', done);
            res.set('content-type', 'video/mp4').set('cache-control', 'no-store');
            maker.stdout.pipe(res);
        } catch (error) {
            fail(res, 500, String(error?.message || error));
        }
    });

    // ---- HLS: the same repacking or converting, in pieces ----
    // Safari, and every browser on an iPhone or iPad, will not play one long
    // stream with no end in sight; it plays HLS, a list of short pieces. ffmpeg
    // writes the pieces to a temporary folder a little ahead of the viewer, and
    // they are thrown away when the viewer moves elsewhere or goes quiet.
    const hls = new Map(); // token -> { dir, maker, owner, touched }
    const HLS_IDLE = 10 * 60_000;
    const endHls = token => {
        const session = hls.get(token);
        if (!session) return;
        hls.delete(token);
        if (!session.over) { session.over = true; playing--; }
        session.maker.kill('SIGKILL');
        rm(session.dir, { recursive: true, force: true }).catch(() => {});
    };
    // Folders left by a door that was stopped while someone was watching.
    readdir(tmpdir()).then(names => names.filter(name => name.startsWith('library-hls-')).forEach(name => rm(path.join(tmpdir(), name), { recursive: true, force: true }).catch(() => {}))).catch(() => {});
    setInterval(() => { for (const [token, session] of hls) if (Date.now() - session.touched > HLS_IDLE) endHls(token); }, 30_000).unref();
    async function startHls(video, seen, plan, t, wantH264, owner) {
        // Moving to another place in the video starts again from there: the earlier pieces are no longer wanted.
        for (const [token, session] of hls) if (session.owner === owner) endHls(token);
        if (playing >= SEATS) return { status: 503, message: 'Too many videos are being prepared at once. Try again in a moment.' };
        const from = Math.max(0, Math.min(t, Math.max(0, seen.duration - 5)));
        const copy = plan.how !== 'convert' && !(seen.picture === 'hevc' && wantH264);
        const dir = await mkdtemp(path.join(tmpdir(), 'library-hls-')), token = randomBytes(24).toString('hex');
        // Read at twice the speed of watching after a first burst, so the folder holds little more than what was watched.
        const args = ['-v', 'error', '-nostdin', '-readrate', '2', '-readrate_initial_burst', '30', '-ss', String(from), '-i', video.full, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
            ...(copy ? ['-c:v', 'copy', ...(seen.picture === 'hevc' ? ['-tag:v', 'hvc1'] : [])] : [...await encoderArgs(), '-vf', 'scale=-2:min(1080\\,ih)', '-force_key_frames', 'expr:gte(t,n_forced*4)']),
            ...(plan.soundOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']),
            '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'event', '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments', '-hls_fmp4_init_filename', 'init.mp4',
            '-hls_segment_filename', path.join(dir, 's%05d.m4s'), path.join(dir, 'index.m3u8')];
        const maker = spawn('ffmpeg', args, { stdio: 'ignore' });
        const session = { dir, maker, owner, touched: Date.now(), over: false, ended: false };
        playing++;
        hls.set(token, session);
        maker.on('error', () => endHls(token));
        // When ffmpeg has written the last piece its seat is free; the pieces stay until the viewer is done.
        maker.on('close', () => { session.ended = true; if (!session.over) { session.over = true; playing--; } });
        for (let waited = 0; waited < 20_000 && hls.has(token); waited += 200) {
            if (existsSync(path.join(dir, 'index.m3u8'))) return { token };
            if (session.ended) break;
            await new Promise(done => setTimeout(done, 200));
        }
        endHls(token);
        return { status: 502, message: 'This video could not be prepared for playing.' };
    }
    const HLS_TYPES = { m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', m4s: 'video/iso.segment' };
    // The address of a list is long, random and short-lived: knowing it is the permission to watch.
    app.get('/library/catalogue/hls/:token/:file', (req, res) => {
        const session = hls.get(req.params.token), name = String(req.params.file);
        if (!session || !/^(index\.m3u8|init\.mp4|s\d{5}\.m4s)$/.test(name)) return fail(res, 404, 'This video is no longer being prepared. Play it again.');
        session.touched = Date.now();
        res.sendFile(path.join(session.dir, name), { headers: { 'content-type': HLS_TYPES[name.split('.').pop()], 'cache-control': 'no-store' } }, error => { if (error && !res.headersSent) fail(res, 404, 'Not ready yet.'); });
    });
}
