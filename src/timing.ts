// Where the time goes when the Table opens, for finding out why a device is
// slow. Off unless the address ends in ?timing. Then a small panel lists how
// long the wallet took to unlock, how long the table took to set, and what
// was asked of each server; the same lines go to the log of the server that
// serves the Table. Nothing from the wallet is in them: only labels, server
// names, paths cut short, and times.
const on = new URLSearchParams(location.search).has('timing');
const steps: { label: string; ms: number; at: number }[] = [];

export async function timed<T>(label: string, job: () => Promise<T>): Promise<T> {
    if (!on) return job();
    const began = performance.now();
    try { return await job(); } finally { steps.push({ label, ms: Math.round(performance.now() - began), at: Math.round(began) }); }
}

if (on) {
    const panel = document.createElement('pre');
    panel.style.cssText = 'position:fixed;left:6px;right:6px;bottom:6px;max-height:55vh;overflow:auto;z-index:99999;margin:0;padding:8px;border-radius:8px;background:rgba(0,0,0,.86);color:#e8ffe8;font:11px/1.35 ui-monospace,Menlo,monospace;white-space:pre-wrap';
    const report = () => {
        const asked = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(entry => !/\/assets\/|\/icons\/|_timing/.test(entry.name));
        const hosts = new Map<string, { n: number; total: number; worst: number; first: number }>();
        for (const entry of asked) {
            const host = new URL(entry.name).host, seen = hosts.get(host) || { n: 0, total: 0, worst: 0, first: entry.startTime };
            hosts.set(host, { n: seen.n + 1, total: seen.total + entry.duration, worst: Math.max(seen.worst, entry.duration), first: Math.min(seen.first, entry.startTime) });
        }
        const slow = [...asked].sort((a, b) => b.duration - a.duration).slice(0, 8);
        return [
            `Table timing · ${navigator.userAgent.replace(/^.*?\((.*?)\).*$/, '$1').slice(0, 60)} · page ready at ${Math.round(performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart)} ms`,
            device,
            ...steps.map(step => `step  ${step.label}: ${step.ms} ms (began at ${step.at})`),
            ...[...hosts].map(([host, seen]) => `host  ${host}: ${seen.n} requests, ${Math.round(seen.total)} ms in all, slowest ${Math.round(seen.worst)} ms, first at ${Math.round(seen.first)}`),
            ...slow.map(entry => `slow  ${Math.round(entry.duration)} ms at ${Math.round(entry.startTime)}  ${new URL(entry.name).host}${new URL(entry.name).pathname.slice(0, 44)}`),
        ].join('\n');
    };
    // What this browser has to work with, measured once: how fast it runs plain
    // JavaScript, how long it takes to hand control back, and which built-in
    // helpers it offers.
    let device = 'device  measuring…';
    (async () => {
        const began = performance.now();
        let x = 0;
        for (let i = 0; i < 3_000_000; i++) x = (Math.imul(x, 31) + i) | 0;
        const loop = Math.round(performance.now() - began);
        const waited = performance.now();
        for (let i = 0; i < 20; i++) await new Promise(done => setTimeout(done, 0));
        const pause = ((performance.now() - waited) / 20).toFixed(1);
        device = `device  3 million sums: ${loop} ms · one pause: ${pause} ms · compiler for WebAssembly: ${typeof WebAssembly === 'object' ? 'yes' : 'NO'} · built-in crypto: ${globalThis.crypto?.subtle ? 'yes' : 'NO (page is not https)'} · scheduler.yield: ${typeof (globalThis as any).scheduler?.yield === 'function' ? 'yes' : 'no'}`;
    })();
    let sent = 0;
    const show = () => {
        panel.textContent = report() + '\n(tap to hide)';
        if (sent++ < 8) fetch('/_timing', { method: 'POST', body: report(), keepalive: true }).catch(() => {});
    };
    panel.onclick = () => panel.remove();
    addEventListener('DOMContentLoaded', () => document.body.append(panel));
    setInterval(show, 5000);
}
