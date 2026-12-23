// The workshop: reads the library's sources into the catalogue.
//
//   node src/workshop.mjs                    every source, every stage
//   node src/workshop.mjs manuals            one source
//   node src/workshop.mjs --only=details     one stage: details, text or vectors
//   node src/workshop.mjs --limit=200        stop the text stage after this many books
//
// It runs beside the door, not inside it, and can be stopped (Ctrl-C) and
// started again at any point: a book already done is skipped unless it
// changed. Sources are only ever read. Stages:
//   1. details          from what the source already knows: a Calibre
//                       catalogue, or folder and file names
//   2. text             the words inside each book, page by page, where the
//                       file already has them (EPUB, or a PDF with a text
//                       layer). Scanned pages are left for text recognition.
//   3. meaning-vectors  one per book, from a local Ollama
//   4. recognise        reads the scanned pages: each is drawn by poppler and
//                       read by Tesseract, with a second look by Apple's
//                       recogniser (macOS) at pages that came out badly. This
//                       is the long one (days for a big collection), so it
//                       only runs when asked: --only=recognise, or Start on
//                       the workshop card. It takes its orders from notes the
//                       door leaves: stop, nights only, which topics first.
//
// Needs poppler (pdftotext, pdftoppm) for PDFs and tesseract to recognise.
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { getNote, openCatalogue, openText, readSources, textBusy, WAITING, workshopState } from './catalogue.mjs';

try { process.loadEnvFile?.('.env'); } catch { /* no .env file */ }
const env = process.env;
const flags = Object.fromEntries(process.argv.slice(2).filter(arg => arg.startsWith('--')).map(arg => arg.slice(2).split('=')).map(([name, value]) => [name, value ?? true]));
const wanted = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const stage = name => flags.only ? flags.only === name : name !== 'recognise';
const OLLAMA = (env.LIBRARY_OLLAMA || '').replace(/\/+$/, ''), EMBED = env.LIBRARY_EMBED_MODEL || 'nomic-embed-text';
const WORKERS = Math.max(1, Number(flags.workers) || Math.min(6, cpus().length - 2));

const sources = readSources(env.LIBRARY_SOURCES || './sources.json').filter(source => !wanted.length || wanted.includes(source.id));
if (!sources.length) {
    console.log('No sources to read. List them in sources.json (see sources.sample.json).');
    process.exit(1);
}
const TEXT = env.LIBRARY_TEXT || './catalogue-text.db';
if (stage('text') || stage('recognise')) {
    const other = textBusy(TEXT);
    if (other) { console.log(`Another workshop (process ${other}) is writing the words inside the books. Wait for it, or stop it first.`); process.exit(1); }
    writeFileSync(`${TEXT}.lock`, String(process.pid));
    process.on('exit', () => { try { if (Number(readFileSync(`${TEXT}.lock`, 'utf8')) === process.pid) rmSync(`${TEXT}.lock`); } catch { /* already gone */ } });
}
const db = openCatalogue(env.LIBRARY_CATALOGUE || './catalogue.db');
const text = openText(TEXT);
const SEP = '\u001f';
const plain = html => String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, '\'').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const setNote = (key, value) => db.prepare('insert into note (key, value) values (?, ?) on conflict (key) do update set value = excluded.value').run(key, String(value));
db.exec('pragma busy_timeout = 30000');
text.exec('pragma busy_timeout = 30000');
const seconds = since => ((Date.now() - since) / 1000).toFixed(1);
let stopping = false;
process.on('SIGINT', () => { if (stopping) process.exit(1); stopping = true; console.log('\nStopping after the books in hand. Run again to carry on.'); });

const forget = { author: db.prepare('delete from author where book = ?'), tag: db.prepare('delete from tag where book = ?'), file: db.prepare('delete from file where book = ?') };
function forgetText(id) {
    const span = text.prepare('select first, last from span where book = ?').get(id);
    if (!span) return;
    text.prepare('delete from inside where rowid between ? and ?').run(span.first, span.last);
    text.prepare('delete from span where book = ?').run(id);
}
// What the source no longer has leaves the catalogue, unless it was shelved.
function sweep(source, run) {
    const gone = db.prepare('select id from book where source = ? and (seen is null or seen <> ?) and did is null').all(source.id, run);
    for (const { id } of gone) { for (const table of Object.values(forget)) table.run(id); db.prepare('delete from book where id = ?').run(id); forgetText(id); }
    return gone.length;
}
function finish(source, counts) {
    if (counts.added || counts.changed || counts.gone) db.exec(`insert into find (find) values ('rebuild')`);
    setNote(`read:${source.id}`, new Date().toISOString());
    setNote('vectors', Date.now());
    return counts;
}

// ---- Stage 1: details from a Calibre library ----
async function readCalibre(source) {
    const original = path.join(source.root, 'metadata.db');
    if (!existsSync(original)) throw new Error(`no Calibre catalogue at ${original}. Is the drive connected?`);
    // Work from a copy: the source may be read-only, and Calibre may have it open.
    const dir = await mkdtemp(path.join(tmpdir(), 'workshop-'));
    const copy = path.join(dir, 'metadata.db');
    await copyFile(original, copy);
    const calibre = new DatabaseSync(copy, { readOnly: true });
    try {
        const books = calibre.prepare(`
            select b.id, b.title, b.sort, b.author_sort, b.path, b.series_index, b.pubdate, b.has_cover, b.last_modified,
              (select s.name from books_series_link l join series s on s.id = l.series where l.book = b.id) series,
              (select text from comments c where c.book = b.id) description
            from books b`).all();
        const listOf = sql => { const map = new Map(); for (const row of calibre.prepare(sql).all()) (map.get(row.book) || map.set(row.book, []).get(row.book)).push(row); return map; };
        const authors = listOf('select l.book, a.name, a.sort from books_authors_link l join authors a on a.id = l.author order by l.id');
        const tags = listOf('select l.book, t.name from books_tags_link l join tags t on t.id = l.tag order by t.name');
        const files = listOf('select book, format, name, uncompressed_size bytes from data');

        const known = new Map(db.prepare('select key, id, changed from book where source = ?').all(source.id).map(row => [row.key, row]));
        const run = Date.now();
        const add = db.prepare(`insert into book (source, key, title, sort, authors, author_sort, series, series_index, year, tags, description, folder, cover, changed, seen)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        const change = db.prepare(`update book set title = ?, sort = ?, authors = ?, author_sort = ?, series = ?, series_index = ?, year = ?, tags = ?, description = ?, folder = ?, cover = ?, changed = ?, seen = ?, vec = null, text_at = null where id = ?`);
        const seen = db.prepare('update book set seen = ? where id = ?');
        const put = { author: db.prepare('insert or ignore into author values (?, ?, ?)'), tag: db.prepare('insert or ignore into tag values (?, ?)'), file: db.prepare('insert or replace into file values (?, ?, ?, ?)') };
        let added = 0, changed = 0;

        db.exec('begin');
        for (const b of books) {
            const key = String(b.id), was = known.get(key);
            if (was && was.changed === b.last_modified) { seen.run(run, was.id); continue; }
            const names = (authors.get(b.id) || []).map(a => a.name.replace(/\|/g, ','));
            const year = Number(String(b.pubdate || '').slice(0, 4));
            const fields = [b.title || 'Untitled', (b.sort || b.title || '').toLowerCase(), names.join(' & '), (b.author_sort || names[0] || '').toLowerCase(), b.series || null, b.series ? b.series_index : null,
                year > 1000 && year < 2200 ? year : null, (tags.get(b.id) || []).map(t => t.name).join(SEP), plain(b.description), b.path, b.has_cover ? 1 : 0, b.last_modified, run];
            let id = was?.id;
            if (was) { change.run(...fields, id); changed++; } else { id = Number(add.run(source.id, key, ...fields).lastInsertRowid); added++; }
            for (const table of Object.values(forget)) table.run(id);
            (authors.get(b.id) || []).forEach(a => put.author.run(id, a.name.replace(/\|/g, ','), (a.sort || a.name).toLowerCase()));
            (tags.get(b.id) || []).forEach(t => put.tag.run(id, t.name));
            (files.get(b.id) || []).forEach(f => put.file.run(id, f.format.toUpperCase(), `${f.name}.${f.format.toLowerCase()}`, f.bytes));
        }
        const gone = sweep(source, run);
        db.exec('commit');
        return finish(source, { books: books.length, added, changed, gone });
    } finally {
        calibre.close();
        await rm(dir, { recursive: true, force: true });
    }
}

// ---- Stage 1: details from folders of PDFs ----
// The top folder is the topic. The file name carries the title and often the
// year: the_art_of_bookbinding-a_practical_treatise_1880.pdf
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
const OPENERS = 'a|an|the|being|with|or|containing|including|how|its|their|for|comprising|embracing|designed|giving|explaining|together|also|illustrated|in|on|from|by|to|what|notes|practical|complete|treatise';
const titled = words => words.split(' ').filter(Boolean).map((word, at) => at > 0 && SMALL.has(word) ? word : word[0].toUpperCase() + word.slice(1)).join(' ');
function named(file) {
    let stem = file.replace(/\.pdf$/i, ''), year = null;
    // A year at the end, or the date of a periodical: scientific-american-1858-06-12-v13-n40
    const dated = /^(.*?)[-_ ]((?:1[5-9]|20)\d\d)-(\d\d)-(\d\d)(?:[-_ ](.*))?$/.exec(stem);
    const ended = /^(.*?)[-_ ]\(?((?:1[5-9]|20)\d\d)\)?$/.exec(stem);
    if (dated) { year = Number(dated[2]); stem = `${dated[1].replace(/-/g, '_')}-${dated[2]}.${dated[3]}.${dated[4]}`; }
    else if (ended) { year = Number(ended[2]); stem = ended[1]; }
    // Underscores are spaces. A dash starts a subtitle when the next word reads
    // like the start of one (…-a_handbook_for…); otherwise it is a hyphen (text-book).
    if (!stem.includes('_') && !dated) stem = stem.replace(/-/g, '_');
    const parts = stem.split(dated ? /-/ : new RegExp(`-(?=(?:${OPENERS})_)`));
    return { title: parts.map(part => titled(part.replace(/_/g, ' ').trim()).replace(/-(\p{Ll})/gu, (_, letter) => `-${letter.toUpperCase()}`)).filter(Boolean).join(': ') || file, year };
}
const topicOf = folder => folder.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
async function readFolders(source) {
    if (!existsSync(source.root)) throw new Error(`nothing at ${source.root}. Is the drive connected?`);
    const found = [];
    async function walk(dir, rel) {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            if (entry.name.startsWith('.')) continue;
            if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
            else if (/\.pdf$/i.test(entry.name)) found.push({ folder: rel, name: entry.name });
        }
    }
    await walk(source.root, '');
    const known = new Map(db.prepare('select key, id, changed, title from book where source = ?').all(source.id).map(row => [row.key, row]));
    const run = Date.now();
    const retitle = db.prepare('update book set title = ?, sort = ?, year = ?, topic = ?, seen = ?, vec = null where id = ?');
    const add = db.prepare(`insert into book (source, key, title, sort, year, topic, folder, cover, changed, seen) values (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);
    const change = db.prepare('update book set title = ?, sort = ?, year = ?, topic = ?, folder = ?, changed = ?, seen = ?, vec = null, text_at = null where id = ?');
    const seen = db.prepare('update book set seen = ? where id = ?');
    const putFile = db.prepare('insert or replace into file values (?, ?, ?, ?)');
    let added = 0, changed = 0;
    // Sizes and dates are read first: the catalogue is not held open while the drive is walked.
    const facts = [];
    for (const one of found) facts.push(await stat(path.join(source.root, one.folder, one.name)).catch(() => null));
    db.exec('begin');
    found.forEach((one, at) => {
        const info = facts[at];
        if (!info) return;
        const key = one.folder ? `${one.folder}/${one.name}` : one.name, was = known.get(key), mark = `${info.size}:${Math.round(info.mtimeMs)}`;
        const { title, year } = named(one.name), topic = topicOf(one.folder.split('/')[0] || source.name);
        if (was && was.changed === mark) {
            // The same file. Only the way names are read may have changed since.
            if (was.title === title) seen.run(run, was.id); else { retitle.run(title, title.toLowerCase(), year, topic, run, was.id); changed++; }
            return;
        }
        let id = was?.id;
        if (was) { change.run(title, title.toLowerCase(), year, topic, one.folder, mark, run, id); changed++; }
        else { id = Number(add.run(source.id, key, title, title.toLowerCase(), year, topic, one.folder, mark, run).lastInsertRowid); added++; }
        putFile.run(id, 'PDF', one.name, info.size);
    });
    const gone = sweep(source, run);
    db.exec('commit');
    return finish(source, { books: found.length, added, changed, gone });
}

// What the video and music readers share: the drive is read first, and what
// was found is written to the catalogue in one go afterwards. A row whose mark
// is unchanged is only noted as seen.
function writer(source) {
    const known = new Map(db.prepare('select key, id, changed from book where source = ?').all(source.id).map(row => [row.key, row]));
    const run = Date.now();
    const FIELDS = ['title', 'sort', 'authors', 'author_sort', 'series', 'series_index', 'year', 'tags', 'topic', 'description', 'folder', 'cover', 'part', 'art', 'minutes', 'seconds', 'changed', 'seen'];
    const add = db.prepare(`insert into book (source, key, ${FIELDS.join(', ')}) values (?, ?, ${FIELDS.map(() => '?').join(', ')})`);
    const change = db.prepare(`update book set ${FIELDS.map(name => `${name} = ?`).join(', ')}, vec = null where id = ?`);
    const seen = db.prepare('update book set seen = ? where id = ?');
    const put = { author: db.prepare('insert or ignore into author values (?, ?, ?)'), tag: db.prepare('insert or ignore into tag values (?, ?)'), file: db.prepare('insert or replace into file values (?, ?, ?, ?)') };
    let added = 0, changed = 0;
    const writes = [];
    const keep = (key, mark, fields, people = [], kinds = [], file) => writes.push(() => {
        const was = known.get(key);
        if (was && was.changed === mark) { seen.run(run, was.id); return; }
        // A series given as an object is named late: a show's name is settled only once every folder was read.
        const values = FIELDS.map(name => name === 'changed' ? mark : name === 'seen' ? run : name === 'series' && fields.series?.name ? fields.series.name : fields[name] ?? null);
        let id = was?.id;
        if (was) { change.run(...values, id); changed++; } else { id = Number(add.run(source.id, key, ...values).lastInsertRowid); added++; }
        for (const table of Object.values(forget)) table.run(id);
        people.forEach(name => put.author.run(id, name, name.toLowerCase()));
        kinds.forEach(name => put.tag.run(id, name));
        if (file) put.file.run(id, file.format, file.name, file.bytes);
    });
    const commit = () => {
        db.exec('begin');
        for (const write of writes) write();
        const gone = sweep(source, run);
        db.exec('commit');
        return finish(source, { books: writes.length, added, changed, gone });
    };
    return { known, keep, commit };
}

// ---- Stage 1: details from folders of video ----
// The top folder is the section (Movies, TV shows…). Beside a video there is
// often a description file (.nfo, as Kodi, Jellyfin and Emby write them) and
// a poster; where there is none, the name of the file or folder has to do.
// A show is one card with its episodes under it, even when its seasons sit in
// several differently named folders.
const VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|mpg|mpeg|ts|webm)$/i;
const ASIDE = /^(subs?|subtitles|extras?|samples?|featurettes|trailers?|behind the scenes)$/i;
const EPISODE = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?![0-9])|(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?![0-9])/i;
const RELEASE = /[ ([]*\b(?:s\d{1,2}(?:e\d{1,3})?|season[ .]?\d+|complete|\d{3,4}p|blu-?ray|b[rd]rip|web(?:-?dl|rip)?|hdtv|dvdrip|x26[45]|h\.?26[45]|xvid|divx|hevc|remastered|repack|extended|unrated|yify)\b.*$/i;
const unxml = text => text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const tagOf = (xml, name) => { const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(xml); return found ? found[1] : ''; };
const tagsOf = (xml, name) => [...new Set([...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'gi'))].map(found => unxml(found[1])).filter(Boolean))];
// A title and a year out of a file or folder name: Alien.Covenant.2017.1080p.BluRay → Alien Covenant, 2017
function tidy(name) {
    let stem = name.replace(VIDEO, '');
    if (!/ /.test(stem)) stem = stem.replace(/[._]+/g, ' ');
    stem = stem.replace(/_/g, ' ').replace(RELEASE, '');
    let year = null;
    const dated = /^(.+?)[ ([]+((?:19|20)\d\d)\b[)\]]?(.*)$/.exec(stem);
    if (dated) { year = Number(dated[2]); stem = dated[1]; }
    return { title: stem.replace(/\s+/g, ' ').replace(/[ \-([]+$/, '').trim() || name, year };
}
const sortOf = title => title.toLowerCase().replace(/^(the|a|an) /, '');
async function readVideo(source) {
    if (!existsSync(source.root)) throw new Error(`nothing at ${source.root}. Is the drive connected?`);
    // Every video under one entry of a section, with the names beside it.
    async function gather(dir, rel, into) {
        const entries = (await readdir(dir, { withFileTypes: true })).filter(entry => !entry.name.startsWith('.'));
        const beside = new Map(entries.filter(entry => !entry.isDirectory()).map(entry => [entry.name.toLowerCase(), entry.name]));
        const videos = entries.filter(entry => !entry.isDirectory() && VIDEO.test(entry.name) && !/^(sample|rarbg)\b|[ ._-]sample\.[a-z0-9]+$/i.test(entry.name));
        for (const entry of videos) into.push({ folder: rel, name: entry.name, beside, alone: videos.length === 1 });
        for (const entry of entries) if (entry.isDirectory() && !ASIDE.test(entry.name)) await gather(path.join(dir, entry.name), `${rel}/${entry.name}`, into);
        return into;
    }
    const items = [];
    for (const section of await readdir(source.root, { withFileTypes: true })) {
        if (section.name.startsWith('.') || source.skip.includes(section.name)) continue;
        if (!section.isDirectory()) { if (VIDEO.test(section.name)) items.push({ topic: source.name, name: section.name, videos: [{ folder: '', name: section.name, beside: new Map(), alone: false }] }); continue; }
        for (const entry of await readdir(path.join(source.root, section.name), { withFileTypes: true })) {
            if (entry.name.startsWith('.')) continue;
            const topic = topicOf(section.name);
            if (entry.isDirectory()) items.push({ topic, name: entry.name, folder: `${section.name}/${entry.name}`, videos: await gather(path.join(source.root, section.name, entry.name), `${section.name}/${entry.name}`, []) });
            else if (VIDEO.test(entry.name)) items.push({ topic, name: entry.name, videos: [{ folder: section.name, name: entry.name, beside: new Map(), alone: false }] });
        }
    }
    const read = async (folder, name) => name ? (await readFile(path.join(source.root, folder, name), 'utf8').catch(() => '')).slice(0, 200_000) : '';
    const posterOf = (one, stem) => one.beside.get(`${stem.toLowerCase()}-poster.jpg`) || one.beside.get(`${stem.toLowerCase()}-thumb.jpg`) || (one.alone ? one.beside.get('poster.jpg') || one.beside.get('folder.jpg') || one.beside.get('cover.jpg') : null) || null;

    const RULE = 'v2';
    const { known, keep, commit } = writer(source);

    // The drive is read first; the catalogue is written in one go afterwards.
    const shows = new Map();
    for (const item of items) {
        // A show: it says so itself (tvshow.nfo), or its files are numbered like episodes.
        const numbered = item.videos.filter(one => EPISODE.test(one.name)).length;
        const showFile = item.folder && existsSync(path.join(source.root, item.folder, 'tvshow.nfo')) ? 'tvshow.nfo' : null;
        const isShow = !!showFile || numbered >= 2;
        let show = null;
        if (isShow) {
            const named = tidy(item.name), name = named.year ? `${named.title} (${named.year})` : named.title, norm = name.toLowerCase().replace(/[^a-z0-9]/g, '');
            show = shows.get(norm) || shows.set(norm, { name, topic: item.topic, episodes: 0 }).get(norm);
            if (showFile || !show.folder) {
                const xml = await read(item.folder, showFile);
                const art = ['poster.jpg', 'folder.jpg', 'cover.jpg'].find(name => existsSync(path.join(source.root, item.folder, name))) || null;
                if (showFile || !show.art) Object.assign(show, { folder: item.folder, art: art || show.art, plot: unxml(tagOf(xml, 'plot')) || show.plot, genres: tagsOf(xml, 'genre'), year: Number(tagOf(xml, 'year')) || named.year || show.year });
                if (showFile) show.name = show.named ? show.name : name, show.named = true;
            }
        }
        let extra = 0;
        for (const one of item.videos) {
            const info = await stat(path.join(source.root, one.folder, one.name)).catch(() => null);
            if (!info) continue;
            const stem = one.name.replace(VIDEO, ''), key = one.folder ? `${one.folder}/${one.name}` : one.name;
            const nfoName = one.beside.get(`${stem.toLowerCase()}.nfo`) || (one.alone ? one.beside.get('movie.nfo') || [...one.beside.values()].filter(name => /\.nfo$/i.test(name)).find((name, at, all) => all.length === 1) : null);
            const mark = `${RULE}:${info.size}:${Math.round(info.mtimeMs)}:${nfoName ? 1 : 0}${show ? `:${show.name}` : ''}`;
            const file = { format: one.name.split('.').pop().toUpperCase(), name: one.name, bytes: info.size };
            if (known.get(key)?.changed === mark) { if (show) show.episodes++; keep(key, mark); continue; }
            const xml = await read(one.folder, nfoName), art = posterOf(one, stem);
            const directors = tagsOf(xml, 'director').slice(0, 3), minutes = Number(tagOf(xml, 'runtime')) || null, plot = unxml(tagOf(xml, 'plot') || tagOf(xml, 'outline'));
            if (show) {
                const numbers = EPISODE.exec(one.name);
                const season = numbers ? Number(numbers[1] ?? numbers[3]) : Number(tagOf(xml, 'season')) || 0, episode = numbers ? Number(numbers[2] ?? numbers[4]) : Number(tagOf(xml, 'episode')) || ++extra;
                show.episodes++;
                keep(key, mark, { title: unxml(tagOf(xml, 'title')) || (numbers ? `Episode ${episode}` : tidy(one.name).title), series: show, series_index: season * 1000 + episode, year: Number(tagOf(xml, 'year')) || null,
                    authors: directors.join(' & '), topic: item.topic, description: plot, folder: one.folder, cover: 1, part: 1, art, minutes }, directors, [], file);
                continue;
            }
            // A film. Several in one folder (a box of films) are kept together as a set.
            const named = tidy(one.alone && item.folder === one.folder && !xml ? item.name : one.name), title = unxml(tagOf(xml, 'title')) || named.title;
            const boxed = tagOf(xml, 'set'), set = unxml(/<name>/i.test(boxed) ? tagOf(boxed, 'name') : boxed) || (item.videos.length > 1 ? tidy(item.name).title : null);
            const year = Number(tagOf(xml, 'year')) || named.year, genres = tagsOf(xml, 'genre');
            keep(key, mark, { title, sort: sortOf(title), author_sort: sortOf(title), series: set, series_index: set ? year : null, year, authors: directors.join(' & '), tags: genres.join(SEP), topic: item.topic,
                description: plot, folder: one.folder, cover: 1, art, minutes }, directors, genres, file);
        }
    }
    for (const show of shows.values()) {
        if (!show.episodes) continue;
        keep(`show:${show.name}`, `${RULE}:${show.episodes}:${show.folder}:${show.art}:${(show.plot || '').length}`, { title: show.name, sort: sortOf(show.name), author_sort: sortOf(show.name), series: show.name, year: show.year || null, tags: (show.genres || []).join(SEP), topic: show.topic,
            description: show.plot || '', folder: show.folder || '', cover: show.art ? 1 : 0, part: 2, art: show.art || null }, [], show.genres || []);
    }
    return commit();
}

// ---- Stage 1: details from folders of music ----
// The top folder is the artist and a folder with tracks in it is an album,
// which becomes one card with its tracks under it. What a track is called
// comes from the tags inside it (read by ffprobe), then from its file name.
// Tracks lying loose in an artist's folder are kept together as one stack.
const AUDIO = /\.(mp3|flac|m4a|ogg|oga|opus|wav|aac|wma)$/i;
const most = values => { const count = new Map(); for (const value of values.filter(Boolean)) count.set(value, (count.get(value) || 0) + 1); return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || null; };
async function readMusic(source) {
    if (!existsSync(source.root)) throw new Error(`nothing at ${source.root}. Is the drive connected?`);
    const albums = [];
    async function walk(dir, rel) {
        const entries = (await readdir(dir, { withFileTypes: true })).filter(entry => !entry.name.startsWith('.'));
        const tracks = entries.filter(entry => !entry.isDirectory() && AUDIO.test(entry.name)).map(entry => entry.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        if (tracks.length) albums.push({ folder: rel, tracks, beside: new Map(entries.filter(entry => !entry.isDirectory()).map(entry => [entry.name.toLowerCase(), entry.name])) });
        for (const entry of entries) if (entry.isDirectory() && !(rel === '' && source.skip.includes(entry.name))) await walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
    }
    await walk(source.root, '');
    const RULE = 'm1';
    const { known, keep, commit } = writer(source);
    const tagsIn = file => new Promise(done => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', file], { timeout: 60_000 }, (error, out) => {
        try { const { format } = JSON.parse(out); done({ seconds: Math.round(Number(format.duration) || 0) || null, ...Object.fromEntries(Object.entries(format.tags || {}).map(([name, value]) => [name.toLowerCase(), String(value).trim()])) }); } catch { done({}); }
    }));
    const artOf = (album, parts) => {
        const own = ['folder.jpg', 'cover.jpg', 'front.jpg', 'albumart.jpg', 'folder.png', 'cover.png'].map(name => album.beside.get(name)).find(Boolean);
        if (own) return own;
        // No picture of its own: the artist's, one folder up.
        return parts.length > 1 && existsSync(path.join(source.root, parts[0], 'folder.jpg')) ? `${'../'.repeat(parts.length - 1)}folder.jpg` : null;
    };
    let taken = 0, read = 0;
    async function worker() {
        while (!stopping && taken < albums.length) {
            const album = albums[taken++], parts = album.folder ? album.folder.split('/') : [], artist = parts[0] || source.name, loose = parts.length <= 1;
            const facts = await Promise.all(album.tracks.map(name => stat(path.join(source.root, album.folder, name)).catch(() => null)));
            const art = artOf(album, parts), series = `${artist} · ${loose ? 'loose tracks' : parts.slice(1).join(' · ')}`, albumKey = `album:${album.folder}`;
            const marks = album.tracks.map((name, at) => facts[at] ? `${RULE}:${facts[at].size}:${Math.round(facts[at].mtimeMs)}` : null);
            const albumMark = `${RULE}:${album.tracks.length}:${art}:${facts.reduce((sum, info) => sum + (info?.size || 0), 0)}`;
            const key = name => album.folder ? `${album.folder}/${name}` : name;
            // Nothing in this folder changed: the tags inside need not be read again.
            if (known.get(albumKey)?.changed === albumMark && album.tracks.every((name, at) => known.get(key(name))?.changed === marks[at])) {
                keep(albumKey, albumMark);
                album.tracks.forEach((name, at) => { if (marks[at]) keep(key(name), marks[at]); });
                continue;
            }
            const tags = [];
            for (const name of album.tracks) tags.push(await tagsIn(path.join(source.root, album.folder, name)));
            const nfo = album.beside.get('album.nfo') ? (await readFile(path.join(source.root, album.folder, album.beside.get('album.nfo')), 'utf8').catch(() => '')).slice(0, 100_000) : '';
            const yearOf = text => { const year = Number((/\b(1[5-9]|20)\d\d\b/.exec(text || '') || [])[0]); return year || null; };
            const year = (!loose && Number(tagOf(nfo, 'year'))) || most(tags.map(tag => yearOf(tag.date || tag.year || tag.originaldate)));
            const genres = (!loose && tagsOf(nfo, 'genre').length ? tagsOf(nfo, 'genre') : [most(tags.map(tag => tag.genre))].filter(Boolean)).flatMap(genre => genre.split(/\s*[;/]\s*/)).filter(genre => genre && !/^\(?\d+\)?$/.test(genre)).slice(0, 4);
            const title = loose ? 'Loose tracks' : most(tags.map(tag => tag.album)) || parts.at(-1);
            keep(albumKey, albumMark, { title, sort: sortOf(title), author_sort: sortOf(artist), authors: artist, series, year, tags: genres.join(SEP), folder: album.folder, cover: art ? 1 : 0, part: 2, art,
                seconds: tags.reduce((sum, tag) => sum + (tag.seconds || 0), 0) || null }, [artist], genres);
            album.tracks.forEach((name, at) => {
                if (!marks[at]) return;
                const tag = tags[at], numbered = /^(\d{1,3})[ ._-]/.exec(name), number = Number((tag.track || '').split('/')[0]) || (numbered ? Number(numbered[1]) : at + 1), disc = Number((tag.disc || '').split('/')[0]) || 0;
                const named = tag.title || name.replace(AUDIO, '').replace(/^\d{1,3}[ ._-]+/, '').replace(/_/g, ' ').trim() || name;
                keep(key(name), marks[at], { title: named, sort: sortOf(named), authors: tag.artist || artist, series, series_index: (disc > 1 ? disc * 1000 : 0) + number, year: yearOf(tag.date || tag.year) || year,
                    tags: genres.join(SEP), folder: album.folder, cover: art ? 1 : 0, part: 1, art, seconds: tag.seconds || null }, [], [], { format: name.split('.').pop().toUpperCase(), name, bytes: facts[at].size });
            });
            if (++read % 100 === 0) console.log(`  ${source.name}: ${read} folders of tracks read`);
        }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    if (stopping) throw new Error('stopped before the catalogue was written. Run again.');
    return commit();
}

// ---- Stage 2: the words inside ----
// A book's pages are kept next to each other in the text index, numbered on
// from the last page there. The number is read inside the write itself, so
// two workshops can't hand out the same one.
const putPage = text.prepare('insert into inside (rowid, text, book, n) values (?, ?, ?, ?)');
const putSpan = text.prepare('insert or replace into span values (?, ?, ?)');
function writePages(id, pages) {
    text.exec('begin immediate');
    try {
        forgetText(id);
        if (pages.length) {
            const first = (text.prepare('select max(id) m from inside_content').get().m || 0) + 1;
            pages.forEach((page, at) => putPage.run(first + at, page.text, id, page.n));
            putSpan.run(id, first, first + pages.length - 1);
        }
        text.exec('commit');
    } catch (error) { text.exec('rollback'); throw error; }
}
const run = (command, args, options = {}) => new Promise((done, failed) => execFile(command, args, { maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60_000, ...options }, (error, out) => error ? failed(error) : done(out)));

// A PDF: one text per page, as poppler finds it. A scanned page comes back empty.
async function pdfPages(file) {
    const out = await run('pdftotext', ['-enc', 'UTF-8', file, '-']);
    const pages = out.split('\f');
    if (pages.length > 1 && !pages.at(-1).trim()) pages.pop();
    return pages.map(page => page.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim());
}

// An EPUB is a zip of web pages, read in the order its own list gives.
function unzip(buffer) {
    let end = buffer.length - 22;
    while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('not a zip');
    const files = new Map();
    for (let at = buffer.readUInt32LE(end + 16), left = buffer.readUInt16LE(end + 10); left > 0 && buffer.readUInt32LE(at) === 0x02014b50; left--) {
        const method = buffer.readUInt16LE(at + 10), packed = buffer.readUInt32LE(at + 20), nameLength = buffer.readUInt16LE(at + 28), local = buffer.readUInt32LE(at + 42);
        const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
        files.set(name, () => {
            const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28), data = buffer.subarray(start, start + packed);
            return method === 0 ? data : inflateRawSync(data);
        });
        at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    }
    return files;
}
async function epubPages(file) {
    const files = unzip(await readFile(file));
    const read = name => files.get(name)?.().toString('utf8') ?? '';
    const opfName = /full-path="([^"]+)"/.exec(read('META-INF/container.xml'))?.[1];
    const opf = opfName ? read(opfName) : '';
    const base = opfName?.includes('/') ? opfName.slice(0, opfName.lastIndexOf('/') + 1) : '';
    const items = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map(tag => [/\bid="([^"]+)"/.exec(tag[0])?.[1], /\bhref="([^"]+)"/.exec(tag[0])?.[1]]));
    let order = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]+)"/g)].map(ref => items.get(ref[1])).filter(Boolean).map(href => path.posix.normalize(base + decodeURIComponent(href.split('#')[0])));
    if (!order.length) order = [...files.keys()].filter(name => /\.x?html?$/i.test(name)).sort();
    return order.map(name => plain(read(name)));
}

// How readable the text is: the share of its words that are English words.
// Only a rough guide, used later to pick books worth recognising again.
const WORDS = existsSync('/usr/share/dict/words') ? new Set(readFileSync('/usr/share/dict/words', 'utf8').toLowerCase().split('\n')) : null;
function quality(pages) {
    if (!WORDS) return null;
    const sample = pages.filter(Boolean), step = Math.max(1, Math.floor(sample.length / 12));
    let all = 0, good = 0;
    for (let at = Math.floor(step / 2); at < sample.length; at += step) {
        for (const word of (sample[at].toLowerCase().match(/[a-z]{3,}/g) || []).slice(0, 400)) { all++; if (WORDS.has(word) || WORDS.has(word.replace(/(s|ed|ing|es)$/, ''))) good++; }
    }
    return all >= 50 ? Math.round(good / all * 1000) / 1000 : null;
}

const MIN = 40; // fewer letters than this on a page is a blank, a plate or a scan
async function readText(source) {
    const waiting = db.prepare(`select b.id, b.title, b.folder, (select name from file f where f.book = b.id and f.format = ?) name from book b
        where b.source = ? and b.text_at is null order by b.id`).all(source.kind === 'calibre' ? 'EPUB' : 'PDF', source.id).filter(book => book.name);
    const todo = flags.limit ? waiting.slice(0, Number(flags.limit)) : waiting;
    if (!todo.length) return { books: 0, pages: 0, withText: 0 };
    const keep = db.prepare('update book set pages = ?, text_pages = ?, text_quality = ?, text_at = ?, vec = case when ? then null else vec end where id = ?');
    const began = Date.now(), counts = { books: 0, pages: 0, withText: 0, failed: 0 };
    let taken = 0;
    async function worker() {
        while (!stopping && taken < todo.length) {
            const book = todo[taken++], file = path.join(source.root, book.folder, book.name);
            let pages = null;
            try { pages = source.kind === 'calibre' ? await epubPages(file) : await pdfPages(file); }
            catch (error) { counts.failed++; if (env.LIBRARY_DEBUG) console.log(`  not read: ${book.title}: ${String(error?.message || error).slice(0, 120)}`); }
            const found = (pages || []).map((page, at) => ({ n: at + 1, page })).filter(one => one.page.replace(/\s/g, '').length >= MIN);
            // One book at a time is written; reading is what runs side by side.
            writePages(book.id, found.map(one => ({ n: one.n, text: one.page })));
            // A manual's meaning-vector is written again once its opening text is known.
            keep.run(pages ? pages.length : null, found.length, pages ? quality(found.map(one => one.page)) : null, new Date().toISOString(), source.kind === 'folders' && found.length ? 1 : 0, book.id);
            counts.books++; counts.pages += found.length; if (found.length) counts.withText++;
            if (counts.books % 250 === 0) {
                const rate = counts.books / ((Date.now() - began) / 1000);
                console.log(`  ${source.name}: ${counts.books} of ${todo.length} books looked into, ${counts.pages.toLocaleString()} pages of text, about ${Math.ceil((todo.length - counts.books) / rate / 60)} min left`);
            }
        }
    }
    await Promise.all(Array.from({ length: WORKERS }, worker));
    return counts;
}

// ---- Stage 3: meaning-vectors ----
async function embed(texts) {
    const answer = await fetch(`${OLLAMA}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: EMBED, input: texts }) });
    if (!answer.ok) throw new Error(`Ollama answered ${answer.status}: ${(await answer.text()).slice(0, 200)}`);
    return (await answer.json()).embeddings;
}
// A manual has no description: use what it says a few pages in, past the title leaves.
const opening = id => {
    const span = text.prepare('select first, last from span where book = ?').get(id);
    if (!span) return '';
    const from = Math.min(span.first + 4, Math.max(span.first, span.last - 2));
    return text.prepare('select text from inside where rowid between ? and ?').all(from, Math.min(from + 2, span.last)).map(row => row.text).join(' ').replace(/\s+/g, ' ').slice(0, 1400);
};
const about = b => `search_document: ${b.title}${b.authors ? ` by ${b.authors}` : ''}${b.year ? ` (${b.year})` : ''}. ${b.series ? `Series: ${b.series}. ` : ''}${b.topic ? `Topic: ${b.topic}. ` : ''}${(b.tags || '').split(SEP).filter(Boolean).join(', ')} ${(b.description || opening(b.id)).slice(0, 1400)}`;
async function writeVectors(source) {
    // Episodes are found through their show, and get no vector of their own.
    const next = db.prepare('select id, title, authors, series, tags, topic, year, description from book where source = ? and vec is null and coalesce(part, 0) <> 1 limit 32');
    const keep = db.prepare('update book set vec = ? where id = ?');
    let done = 0;
    for (let batch = next.all(source.id); batch.length && !stopping; batch = next.all(source.id)) {
        const made = await embed(batch.map(about));
        db.exec('begin');
        batch.forEach((b, n) => {
            // Kept at length one, so the door compares with a plain dot product.
            const v = Float32Array.from(made[n]), length = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0)) || 1;
            keep.run(Buffer.from(v.map(x => x / length).buffer), b.id);
        });
        db.exec('commit');
        setNote('vectors', Date.now());
        done += batch.length;
        if (done % 1920 === 0) console.log(`  ${source.name}: ${done} meaning-vectors`);
    }
    return done;
}

// ---- Stage 4: text recognition ----
const wordsIn = page => (page.toLowerCase().match(/[a-z]{3,}/g) || []);
const goodWords = page => WORDS ? wordsIn(page).filter(word => WORDS.has(word) || WORDS.has(word.replace(/(s|ed|ing|es)$/, ''))).length : wordsIn(page).length;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const say = state => setNote('workshop:state', JSON.stringify({ pid: process.pid, at: Date.now(), ...state }));
const atNight = () => { const hour = new Date().getHours(); return hour >= 22 || hour < 7; };

// Apple's recogniser, built once from vision-ocr.swift. Absent off macOS.
let vision;
async function visionTool() {
    if (vision !== undefined) return vision;
    vision = null;
    if (process.platform !== 'darwin' || flags['no-vision']) return vision;
    const built = path.resolve('.workshop/vision-ocr'), from = new URL('./vision-ocr.swift', import.meta.url).pathname;
    try {
        if (!existsSync(built)) { await mkdir(path.dirname(built), { recursive: true }); await run('swiftc', ['-O', from, '-o', built], { timeout: 5 * 60_000 }); }
        vision = built;
    } catch { console.log('  Apple\'s recogniser could not be built; carrying on with Tesseract alone.'); }
    return vision;
}

// One page: drawn, read, and read again by the second recogniser if it came out badly.
async function recognisePage(file, n, dir) {
    const name = `p${process.pid}-${n}`, image = path.join(dir, `${name}.png`);
    try {
        await run('pdftoppm', ['-r', '220', '-gray', '-png', '-f', String(n), '-l', String(n), '-singlefile', file, path.join(dir, name)], { timeout: 3 * 60_000 });
        // Run from the image's folder with a bare name: some Tesseract builds misread a full path.
        let found = (await run('tesseract', [`${name}.png`, 'stdout', '-l', env.LIBRARY_OCR_LANGUAGE || 'eng', '--psm', '3'], { cwd: dir, timeout: 3 * 60_000, env: { ...env, OMP_THREAD_LIMIT: '1' } }).catch(() => '')).trim(), by = 'tesseract';
        const words = wordsIn(found).length, good = goodWords(found);
        const weak = words >= 25 ? good / words < 0.6 : (await stat(image)).size > 150_000;
        if (weak && await visionTool()) {
            const again = (await run(vision, [image], { timeout: 2 * 60_000 }).catch(() => '')).trim();
            if (goodWords(again) > good) { found = again; by = 'vision'; }
        }
        return { text: found.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n'), by };
    } finally {
        await rm(image, { force: true });
    }
}

async function recognise(list) {
    if (workshopState(db).running) { console.log('A workshop is already recognising. Stop it first.'); return; }
    setNote('workshop:stop', '0');
    const byId = Object.fromEntries(list.map(source => [source.id, source]));
    const dir = await mkdtemp(path.join(tmpdir(), 'workshop-pages-'));
    const workers = Math.max(1, Number(flags.workers) || cpus().length - 2);
    const done = { books: 0, read: 0, second: 0 }, began = Date.now();
    const recent = []; // when the last pages finished, for the pace
    const stopAsked = () => stopping || getNote(db, 'workshop:stop') === '1';
    const staged = text.prepare('select n from recog where book = ?'), stageIt = text.prepare('insert or replace into recog values (?, ?, ?, ?)');
    const pace = () => { const cut = Date.now() - 120_000; while (recent.length && recent[0] < cut) recent.shift(); return Math.round(recent.length / 2); };
    try {
        while (!stopAsked()) {
            if (getNote(db, 'workshop:nights') === '1' && !atNight() && !flags.now) { say({ stage: 'recognise', waiting: 'night', ...done }); await sleep(20_000); continue; }
            // The next book: topics the owner put first, in that order, then the rest by topic.
            const order = JSON.parse(getNote(db, 'workshop:order') || '[]');
            const rank = topic => { const at = order.indexOf(topic); return at < 0 ? order.length : at; };
            const waiting = db.prepare(`select b.id, b.source, b.title, b.topic, b.folder, b.pages, (select name from file f where f.book = b.id and f.format = 'PDF') name
                from book b where b.source in (${list.map(() => '?').join(',')}) and ${WAITING}`).all(...list.map(source => source.id))
                .filter(book => book.name && existsSync(byId[book.source].root) && (!flags.topic || book.topic === flags.topic));
            if (!waiting.length || (flags.limit && done.books >= Number(flags.limit))) break;
            waiting.sort((a, b) => rank(a.topic) - rank(b.topic) || String(a.topic).localeCompare(String(b.topic)) || a.title.localeCompare(b.title));
            const book = waiting[0], file = path.join(byId[book.source].root, book.folder, book.name);

            // Pages that already have text keep it; pages read on an earlier run are not read again.
            const span = text.prepare('select first, last from span where book = ?').get(book.id);
            const have = new Map(span ? text.prepare('select n, text from inside where rowid between ? and ?').all(span.first, span.last).map(row => [Number(row.n), row.text]) : []);
            const read = new Set(staged.all(book.id).map(row => row.n));
            const todo = [];
            for (let n = 1; n <= book.pages; n++) if (!have.has(n) && !read.has(n)) todo.push(n);
            let taken = 0, failed = 0;
            const tell = () => say({ stage: 'recognise', book: book.title, topic: book.topic, page: book.pages - (todo.length - taken), pages: book.pages, pace: pace(), left: waiting.length, ...done });
            tell();
            const ticker = setInterval(tell, 5000);
            await Promise.all(Array.from({ length: workers }, async () => {
                while (taken < todo.length && !stopAsked()) {
                    const n = todo[taken++];
                    try {
                        const page = await recognisePage(file, n, dir);
                        stageIt.run(book.id, n, page.text, page.by);
                        done.read++; if (page.by === 'vision') done.second++;
                    } catch (error) { failed++; if (env.LIBRARY_DEBUG) console.log(`  page ${n} of ${book.title}: ${String(error?.message || error).slice(0, 100)}`); }
                    recent.push(Date.now());
                }
            }));
            clearInterval(ticker);
            if (taken < todo.length) break; // stopped part-way: what was read is kept for next time
            if (failed > todo.length / 2 && todo.length) { console.log(`  ${book.title}: most pages could not be drawn; left as it is.`); db.prepare('update book set recog_at = ?, recog_pages = 0 where id = ?').run(new Date().toISOString(), book.id); text.prepare('delete from recog where book = ?').run(book.id); continue; }

            // Put the book back together, page by page, and file it.
            const fresh = text.prepare('select n, text from recog where book = ?').all(book.id).filter(row => row.text.replace(/\s/g, '').length >= MIN);
            for (const row of fresh) have.set(row.n, row.text);
            const pages = [...have.entries()].sort((a, b) => a[0] - b[0]).map(([n, words]) => ({ n, text: words }));
            writePages(book.id, pages);
            text.prepare('delete from recog where book = ?').run(book.id);
            db.prepare('update book set text_pages = ?, text_quality = ?, recog_at = ?, recog_pages = ?, vec = null where id = ?').run(pages.length, quality(pages.map(page => page.text)), new Date().toISOString(), fresh.length, book.id);
            setNote('vectors', Date.now());
            done.books++;
            console.log(`  ${book.topic} · ${book.title}: ${fresh.length} of ${todo.length + read.size} scanned pages now have text (${waiting.length - 1} books left)`);
            if (OLLAMA && done.books % 20 === 0) for (const source of list) await writeVectors(source);
        }
        if (OLLAMA) for (const source of list) await writeVectors(source);
    } finally {
        await rm(dir, { recursive: true, force: true });
        say({ stage: 'recognise', ended: true, ...done });
    }
    console.log(`Recognition: ${done.books} books, ${done.read.toLocaleString()} pages read in ${((Date.now() - began) / 60000).toFixed(1)} min (${done.second} by the second recogniser).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
    for (const source of sources) {
        if (stopping) break;
        try {
            if (stage('details')) {
                const at = Date.now(), read = await (source.kind === 'calibre' ? readCalibre(source) : source.kind === 'video' ? readVideo(source) : source.kind === 'music' ? readMusic(source) : readFolders(source));
                console.log(`${source.name}: ${read.books} ${source.kind === 'video' ? 'videos and shows' : source.kind === 'music' ? 'tracks and albums' : 'books'} read (${read.added} new, ${read.changed} changed, ${read.gone} gone) in ${seconds(at)} s`);
            }
            if (stage('text') && !['video', 'music'].includes(source.kind) && !stopping) {
                const at = Date.now(), read = await readText(source);
                if (read.books) console.log(`${source.name}: ${read.books} books looked into in ${seconds(at)} s: ${read.withText} have text (${read.pages.toLocaleString()} pages)${read.failed ? `, ${read.failed} could not be read` : ''}`);
            }
            if (stage('vectors') && OLLAMA && source.kind !== 'music' && !stopping) {
                const at = Date.now(), made = await writeVectors(source);
                if (made) console.log(`${source.name}: ${made} meaning-vectors written in ${seconds(at)} s`);
            }
        } catch (error) {
            console.log(`${source.name}: stopped. ${error?.message || error}`);
            process.exitCode = 1;
        }
    }
    if (flags.only === 'recognise' && !stopping) await recognise(sources.filter(source => source.kind === 'folders'));
    db.close();
    text.close();
}
