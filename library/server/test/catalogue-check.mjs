import express from 'express';
import { mountCatalogue } from '../src/catalogue.mjs';
const app = express(), tickets = new Map();
const needs = () => (req, res, next) => { req.who = { level: req.get('x-level') || 'member' }; next(); };
mountCatalogue(app, { config: { sourcesPath: './sources.json', cataloguePath: './catalogue.db', textPath: './catalogue-text.db', coverDir: './catalogue-covers', ollama: 'http://127.0.0.1:11434', embedModel: 'nomic-embed-text' }, needs, json: express.json(), tickets, fail: (res, s, m) => res.status(s).json({ error: m }), ticketLife: 60000 });
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}/library/catalogue`;
const get = async p => { const t = performance.now(); const a = await fetch(base + p); const b = a.headers.get('content-type')?.includes('json') ? await a.json() : await a.arrayBuffer(); return { s: a.status, b, ms: Math.round(performance.now() - t), h: a.headers }; };
const top = await get(''); console.log('status', top.ms, 'ms', JSON.stringify(top.b.sources));
const k = top.b.key;
for (const by of ['author', 'series', 'tag']) { const r = await get(`/shelves?by=${by}&limit=3`); console.log(by, r.ms, 'ms', r.b.total, r.b.shelves.map(s => `${s.name}(${s.books})`).join(', ')); }
const f = await get('/shelves?by=author&q=heinl'); console.log('filter', f.b.shelves);
const show = r => r.b.books.slice(0, 4).map(b => `${b.title} · ${b.authors}${b.series ? ` [${b.series} ${b.seriesIndex}]` : ''}`).join(' | ');
for (const p of ['/books?limit=4', '/books?q=dragon', '/books?q=time+trav', '/books?author=Robert+A.+Heinlein', '/books?series=Discworld', '/books?q=o%27brian+%22(', '/books?q=a+lonely+robot+learning+what+it+means+to+be+human&mode=meaning', '/books?q=naval+battles+in+the+age+of+sail&mode=meaning', '/books?q=dragons&mode=meaning&author=Anne+Mccaffrey', '/books?source=nope']) { const r = await get(p); console.log(p.slice(0, 60), '→', r.s, r.ms, 'ms total', r.b.total, '\n   ', show(r)); }
const id = (await get('/books?q=dune')).b.books[0].id; const one = await get(`/books/${id}`); console.log('book', JSON.stringify(one.b).slice(0, 420));
const c = await get(`/covers/${id}?k=${k}`); console.log('cover', c.s, c.ms, 'ms', c.b.byteLength, 'bytes'); const c2 = await get(`/covers/${id}?k=${k}`); console.log('cover again', c2.ms, 'ms');
console.log('cover no key', (await get(`/covers/${id}`)).s, '| bad key', (await get(`/covers/${id}?k=zz`)).s);
const fmt = one.b.files[0].format; const fl = await get(`/files/${id}/${fmt}?k=${k}`); console.log('file', fl.s, fl.b.byteLength, 'bytes vs', one.b.files[0].bytes, fl.h.get('content-type'), fl.h.get('content-disposition'));
const rg = await fetch(`${base}/files/${id}/${fmt}?k=${k}`, { headers: { range: 'bytes=0-3' } }); console.log('range', rg.status, rg.headers.get('content-range'), Buffer.from(await rg.arrayBuffer()).toString('latin1'));
console.log('file no key', (await get(`/files/${id}/${fmt}`)).s, '| missing book', (await get(`/books/99999999`)).s, '| odd format', (await get(`/files/${id}/..%2F..?k=${k}`)).s);
// Phase 2: topics, manuals, and searching inside books.
const t = await get('/shelves?by=topic&source=manuals&limit=4'); console.log('topics', t.ms, 'ms', t.b.total, t.b.shelves.map(x => `${x.name}(${x.books})`).join(', '));
for (const p of ['/books?topic=Bookbinding&limit=4', '/books?q=bookbinding', '/books?q=marbled+paper+edges&mode=inside', '/books?q=marbled+paper+edges&mode=inside&source=manuals', '/books?q=the&mode=inside', '/books?q=whale&mode=inside&source=fiction', '/books?q=how+to+keep+bees+through+the+winter&mode=meaning&source=manuals']) { const r = await get(p); console.log(p.slice(0, 64), '→', r.s, r.ms, 'ms total', r.b.total, r.b.deep ? '(deep)' : '', '\n   ', r.b.books?.slice(0, 4).map(b => `${b.title}${b.pages ? ` {${b.pages}p from ${b.first}}` : ''}${b.year ? ` (${b.year})` : ''}`).join(' | ') || JSON.stringify(r.b)); }
const hit = (await get('/books?q=marbled+paper+edges&mode=inside')).b.books[0];
if (hit) { const d = await get(`/books/${hit.id}?q=marbled+paper+edges`); console.log('inside one book', d.ms, 'ms', d.b.title, '| pages', d.b.pages, 'text', d.b.textPages, '| found on', d.b.inside?.pages, '\n   ', d.b.inside?.hits.slice(0, 2).map(h => `p.${h.n}: ${h.text.replace(/\u0001/g, '[').replace(/\u0002/g, ']').replace(/\s+/g, ' ').slice(0, 150)}`).join('\n    '));
  const cv = await get(`/covers/${hit.id}?k=${k}`); console.log('manual cover', cv.s, cv.ms, 'ms', cv.b.byteLength, 'bytes'); const pf = await fetch(`${base}/files/${hit.id}/PDF?k=${k}`, { headers: { range: 'bytes=0-4' } }); console.log('manual file', pf.status, Buffer.from(await pf.arrayBuffer()).toString('latin1'), pf.headers.get('content-disposition')?.slice(0, 60)); }
server.close();
