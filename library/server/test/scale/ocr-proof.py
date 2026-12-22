"""Proof: how fast and how good is text recognition on the scanned manuals?

    python3 ocr-proof.py <library folder> <work folder> [manuals=50] [pages each=3]

Picks manuals with no text layer, spread across the library, renders a few
pages from the middle of each, and runs Tesseract and Apple's Vision recogniser
over the same images. Quality has no answer key here, so it is estimated as the
share of recognised words found in an English word list.
"""
import os, re, subprocess, sys, time, statistics
lib, work = sys.argv[1], sys.argv[2]
want, each = int(sys.argv[3]) if len(sys.argv) > 3 else 50, int(sys.argv[4]) if len(sys.argv) > 4 else 3
here = os.path.dirname(os.path.abspath(__file__))
os.makedirs(f'{work}/img', exist_ok=True); os.makedirs(f'{work}/tess', exist_ok=True); os.makedirs(f'{work}/vision', exist_ok=True)
run = lambda *a, **k: subprocess.run(a, capture_output=True, text=True, errors='replace', **k)

pdfs = sorted(os.path.join(d, f) for d, _, fs in os.walk(lib) for f in fs if f.lower().endswith('.pdf') and 'Scientific-American' not in d)
print(f'{len(pdfs)} manuals outside the Scientific American folders')
picked, pages_seen, layer = [], [], 0
stride = max(1, len(pdfs) // (want * 3))
for path in pdfs[7::stride]:
    if len(picked) >= want: break
    info = run('pdfinfo', path).stdout
    m = re.search(r'^Pages:\s+(\d+)', info, re.M)
    if not m: continue
    n = int(m.group(1))
    if len(run('pdftotext', '-f', str(max(1, n // 2)), '-l', str(max(1, n // 2) + 2), path, '-').stdout.strip()) > 400:
        layer += 1; continue
    if n < 8: continue
    picked.append((path, n)); pages_seen.append(n)
print(f'picked {len(picked)} with no text layer ({layer} skipped because they already have one); pages per manual: median {statistics.median(pages_seen):.0f}, mean {statistics.mean(pages_seen):.0f}')

images, render = [], 0.0
for i, (path, n) in enumerate(picked):
    for k in range(each):
        page = max(1, int(n * (k + 1) / (each + 1)))
        stem = f'{work}/img/m{i:02d}p{page:04d}'
        t = time.time()
        run('pdftoppm', '-r', '250', '-gray', '-png', '-f', str(page), '-l', str(page), '-singlefile', path, stem)
        render += time.time() - t
        if os.path.exists(stem + '.png'): images.append(stem + '.png')
print(f'rendered {len(images)} pages at 250 dpi in {render:.0f} s ({render / len(images):.2f} s a page)')

words = set(w.strip().lower() for w in open('/usr/share/dict/words'))
def quality(text):
    found = [w.lower() for w in re.findall(r"[A-Za-z]{3,}", text)]
    return len(found), (sum(w in words or w.rstrip('s') in words or w[:-2] in words for w in found) / len(found) if found else 0)

t = time.time()
for image in images:
    # Run from the image folder with a bare file name: this Tesseract build misreads some absolute paths.
    run('tesseract', os.path.basename(image), '../tess/' + os.path.basename(image)[:-4], '-l', 'eng', '--psm', '3', cwd=f'{work}/img', env={**os.environ, 'OMP_THREAD_LIMIT': '1'})
tess = time.time() - t

binary = f'{work}/vision-ocr'
if not os.path.exists(binary): print(run('swiftc', '-O', f'{here}/vision-ocr.swift', '-o', binary).stderr[:400])
t = time.time()
for i in range(0, len(images), 40): run(binary, f'{work}/vision', *images[i:i + 40])
vision = time.time() - t

print(f'\n{"":10}{"s / page":>10}{"words / page":>14}{"in word list":>14}')
for name, took in (('tess', tess), ('vision', vision)):
    counts, shares = zip(*(quality(open(f'{work}/{name}/' + os.path.basename(image)[:-4] + '.txt', errors='ignore').read()) if os.path.exists(f'{work}/{name}/' + os.path.basename(image)[:-4] + '.txt') else (0, 0) for image in images))
    good = [s for c, s in zip(counts, shares) if c >= 30]
    print(f'{"Tesseract" if name == "tess" else "Vision":10}{took / len(images):>10.2f}{statistics.mean(counts):>14.0f}{statistics.mean(good) if good else 0:>13.1%}   (pages with under 30 words: {sum(c < 30 for c in counts)})')
