// Proof: index fiction straight from a Calibre catalogue, with no model in the
// way of getting a book into the index.
//
//   node fiction-index.mjs <copy of Calibre's metadata.db> <index.db> [how many]
//
// Builds a SQLite index (full-text over title, author, series, tags and
// description, plus one meaning-vector per book from a local Ollama) and runs
// a few searches. Reads the Calibre copy only; nothing is written to the
// library itself.
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';

const [calibrePath, indexPath, howMany = '1000'] = process.argv.slice(2);
const OLLAMA = process.env.LIBRARY_OLLAMA || 'http://127.0.0.1:11434';
const EMBED = process.env.LIBRARY_EMBED_MODEL || 'nomic-embed-text';
const clock = () => Number(process.hrtime.bigint() / 1_000_000n);
const plain = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

const calibre = new DatabaseSync(calibrePath, { readOnly: true });
let at = clock();
// Spread the sample across the whole catalogue instead of taking the first N.
const total = calibre.prepare('select count(*) n from books').get().n;
const step = Math.max(1, Math.floor(total / Number(howMany)));
const books = calibre.prepare(`
    select b.id, b.title, b.path, b.series_index, substr(b.pubdate, 1, 4) year, b.has_cover,
      (select group_concat(a.name, ' & ') from books_authors_link l join authors a on a.id = l.author where l.book = b.id) authors,
      (select s.name from books_series_link l join series s on s.id = l.series where l.book = b.id) series,
      (select group_concat(t.name, ', ') from books_tags_link l join tags t on t.id = l.tag where l.book = b.id) tags,
      (select text from comments c where c.book = b.id) description,
      (select group_concat(d.format || ':' || d.name || ':' || d.uncompressed_size, '|') from data d where d.book = b.id) files
    from books b where b.id % ? = 0 limit ?`).all(step, Number(howMany));
console.log(`read ${books.length} of ${total} books from Calibre in ${clock() - at} ms`);

rmSync(indexPath, { force: true });
const index = new DatabaseSync(indexPath);
index.exec(`
    pragma journal_mode = wal;
    create table book (id integer primary key, title text, authors text, series text, series_index real, year text, tags text, description text, path text, files text, cover integer, vec blob);
    create virtual table find using fts5 (title, authors, series, tags, description, content = 'book', content_rowid = 'id', tokenize = 'porter unicode61 remove_diacritics 2');
`);
at = clock();
const put = index.prepare('insert into book values (?,?,?,?,?,?,?,?,?,?,?,null)');
const word = index.prepare('insert into find (rowid, title, authors, series, tags, description) values (?,?,?,?,?,?)');
index.exec('begin');
for (const b of books) {
    const description = plain(b.description);
    put.run(b.id, b.title, b.authors, b.series, b.series_index, b.year, b.tags, description, b.path, b.files, b.has_cover);
    word.run(b.id, b.title, b.authors || '', b.series || '', b.tags || '', description);
}
index.exec('commit');
console.log(`indexed for word search in ${clock() - at} ms`);

// ---- Meaning-vectors ----
const embed = async texts => {
    const answer = await fetch(`${OLLAMA}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: EMBED, input: texts }) });
    if (!answer.ok) throw new Error(`Ollama answered ${answer.status}: ${await answer.text()}`);
    return (await answer.json()).embeddings;
};
const about = b => `${b.title} by ${b.authors || 'unknown'}. ${b.series ? `Series: ${b.series}. ` : ''}${b.tags || ''}. ${plain(b.description).slice(0, 1200)}`;
at = clock();
const keep = index.prepare('update book set vec = ? where id = ?');
for (let i = 0; i < books.length; i += 32) {
    const batch = books.slice(i, i + 32);
    const vectors = await embed(batch.map(b => `search_document: ${about(b)}`));
    index.exec('begin');
    batch.forEach((b, n) => keep.run(Buffer.from(new Float32Array(vectors[n]).buffer), b.id));
    index.exec('commit');
}
const embedMs = clock() - at;
console.log(`meaning-vectors for ${books.length} books in ${(embedMs / 1000).toFixed(1)} s (${(embedMs / books.length).toFixed(0)} ms a book)`);

// ---- Searching ----
const show = rows => rows.forEach(r => console.log(`     ${r.title} · ${r.authors}${r.series ? ` · ${r.series}` : ''}`));
for (const query of ['dragon', 'heinlein', 'time travel', 'detective AND london']) {
    at = clock();
    const rows = index.prepare(`select b.title, b.authors, b.series from find join book b on b.id = find.rowid where find match ? order by bm25(find, 10, 8, 6, 3, 1) limit 4`).all(query);
    console.log(`  words "${query}": ${index.prepare('select count(*) n from find where find match ?').get(query).n} hits, ${clock() - at} ms`);
    show(rows);
}
at = clock();
const all = index.prepare('select id, title, authors, series, vec from book where vec is not null').all().map(r => ({ ...r, v: new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength / 4) }));
const loadMs = clock() - at;
const norm = v => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
all.forEach(r => { r.n = norm(r.v); });
for (const query of ['a lonely robot learning what it means to be human', 'court intrigue and poisonings in a fantasy kingdom', 'funny story about a wizard who is bad at magic']) {
    const [q] = await embed([`search_query: ${query}`]);
    at = clock();
    const qn = norm(q);
    const top = all.map(r => { let dot = 0; for (let i = 0; i < q.length; i++) dot += q[i] * r.v[i]; return { ...r, score: dot / (qn * r.n) }; }).sort((a, b) => b.score - a.score).slice(0, 4);
    console.log(`  meaning "${query}": ranked ${all.length} books in ${clock() - at} ms`);
    show(top);
}
console.log(`vectors loaded from disk in ${loadMs} ms; index file ${(index.prepare('select page_count * page_size s from pragma_page_count(), pragma_page_size()').get().s / 1048576).toFixed(1)} MB`);
