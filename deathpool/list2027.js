// Death Pool 2027 — downloadable PDF of every name in the pool, built live from the 2027 box list.
// Usage: <button data-dp27-pdf>…</button> + this script (needs ../shared/config.js for AASN_API_URL).
(() => {
  const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtD = iso => { if (!iso) return '?'; const [y, m, d] = iso.split('-').map(Number); return `${MON[m - 1]} ${d}, ${y}`; };
  // The built-in PDF fonts only cover Latin-1: plain quotes/dashes, and strip accents the font can't show.
  const clean = s => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—−]/g, '-').replace(/…/g, '...')
    .replace(/[^\x00-\xFF]/g, ch => ch.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x00-\xFF]/g, ''));

  const loadLib = () => window.jspdf ? Promise.resolve() : new Promise((ok, bad) => {
    const s = document.createElement('script'); s.src = JSPDF; s.onload = ok; s.onerror = () => bad(new Error('Could not load the PDF maker.'));
    document.head.appendChild(s);
  });

  async function build() {
    const [, r] = await Promise.all([loadLib(), fetch(AASN_API_URL + '/dp27/boxes').then(x => x.json())]);
    if (!r || !r.success) throw new Error('Could not load the pool list.');
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 30, CW = W - M * 2, BOT = H - 36;
    const INK = [24, 24, 24], RED = [178, 34, 34], GREY = [110, 110, 110], ZEBRA = [243, 243, 243], LINK = [22, 72, 160];
    const font = (st, sz, col = INK) => { doc.setFont('helvetica', st); doc.setFontSize(sz); doc.setTextColor(...col); };
    const today = fmtD(new Date().toISOString().slice(0, 10));
    const PAD = 4, GAP = 12, PER_PAGE = 3;

    const cols = row => row
      ? [['NAME', 140], ['EXECUTION', 74], ['BORN', 64], ['NOTES', CW - 278]]
      : [['NAME', 140], ['AGE', 30], ['BORN', 64], ['NOTES', CW - 234]];

    // Lay out one box at a given text size; returns its rows and total height.
    const layout = (b, i, fs) => {
      const row = b.slug === 'death_row', cs = cols(row), lh = fs * 1.18;
      const key = o => (row ? o.date : o.dob) || '9999';
      const opts = [...b.options].sort((x, z) => key(x).localeCompare(key(z)));
      const cells = opts.map(o => {
        font('bold', fs + 0.5); const name = doc.splitTextToSize(clean(o.name), cs[0][1] - PAD * 2);
        font('normal', fs - 0.5); let notes = doc.splitTextToSize(clean(o.notes || ''), cs[3][1] - PAD * 2);
        if (notes.length > 3) { notes = notes.slice(0, 3); notes[2] = notes[2].replace(/\s*\S*$/, '') + '...'; }
        const lines = Math.max(name.length + (o.died ? 1 : 0), notes.length, 1);
        return { o, name, notes, mid: row ? `${o.state || ''} ${fmtD(o.date)}`.trim() : String(o.age ?? '?'), born: fmtD(o.dob), h: lines * lh + 5 };
      });
      font('italic', 7.5); const descr = b.descr ? doc.splitTextToSize(clean(b.descr), CW - 12) : [];
      const head = 18 + (descr.length ? descr.length * 9 + 4 : 0) + 13;
      return { b, i, row, cs, fs, lh, cells, descr, h: head + cells.reduce((t, c) => t + c.h, 0) };
    };

    const draw = (L, y) => {
      const title = clean(`${L.i + 1}.  ${L.b.name}`), count = `${L.cells.length} names` + (L.row ? '  -  pick 2' : '');
      doc.setFillColor(...INK); doc.rect(M, y, CW, 18, 'F');
      doc.setFillColor(...RED); doc.rect(M, y, 4, 18, 'F');
      font('bold', 10, [255, 255, 255]); doc.text(title, M + 11, y + 12.3);
      font('normal', 8, [190, 190, 190]); doc.text(count, W - M - 8, y + 12.3, { align: 'right' });
      y += 18;
      if (L.descr.length) { font('italic', 7.5, GREY); y += 9; L.descr.forEach(l => { doc.text(l, M + 6, y); y += 9; }); y -= 5; }
      let x = M; font('bold', 6.5, GREY);
      L.cs.forEach(([t, w]) => { doc.text(t, x + PAD, y + 9.5); x += w; });
      y += 13; doc.setDrawColor(205); doc.setLineWidth(0.5); doc.line(M, y, W - M, y);
      L.cells.forEach((c, k) => {
        if (k % 2) { doc.setFillColor(...ZEBRA); doc.rect(M, y, CW, c.h, 'F'); }
        const ty = y + 2.5 + L.fs; let x = M;
        const url = /^https?:\/\//.test(c.o.wiki || '') ? c.o.wiki : '';
        font('bold', L.fs + 0.5, c.o.died ? GREY : url ? LINK : INK); doc.text(c.name, x + PAD, ty, { lineHeightFactor: L.lh / (L.fs + 0.5) });
        if (url) doc.link(x + PAD, y + 1, Math.max(...c.name.map(l => doc.getTextWidth(l))), c.name.length * L.lh + 2, { url });
        if (c.o.died) { font('bold', 6.5, RED); doc.text('DIED - not available', x + PAD, ty + c.name.length * L.lh); }
        x += L.cs[0][1];
        font('normal', L.fs); doc.text(c.mid, x + PAD, ty); x += L.cs[1][1];
        doc.text(c.born, x + PAD, ty); x += L.cs[2][1];
        font('normal', L.fs - 0.5, [70, 70, 70]); doc.text(c.notes, x + PAD, ty, { lineHeightFactor: L.lh / (L.fs - 0.5) });
        y += c.h;
      });
      doc.setDrawColor(205); doc.line(M, y, W - M, y);
    };

    // Title band (page 1 only, kept short so page 1 still holds 3 boxes).
    doc.setFillColor(...INK); doc.rect(0, 0, W, 54, 'F');
    doc.setFillColor(...RED); doc.rect(0, 54, W, 3, 'F');
    font('bold', 19, [255, 255, 255]); doc.text('DEATH POOL 2027', M, 26);
    font('normal', 9, [200, 200, 200]); doc.text(clean('The Pool List - pick one in every category and 2 on Death Row. Picks lock Jan 14, 2027, 11:59 pm Eastern. Click a name to open their page.'), M, 42);
    font('normal', 8, [200, 200, 200]); doc.text('As of ' + today + '  -  ages as of Jan 1, 2027', W - M, 26, { align: 'right' });

    // Three whole boxes per page. One text size for the whole PDF: the largest that lets every page fit.
    const boxes = r.boxes, pages = [];
    for (let p = 0; p < boxes.length; p += PER_PAGE) pages.push({ p, top: p ? M : 70, group: boxes.slice(p, p + PER_PAGE) });
    const fits = fs => pages.every(pg => pg.group.reduce((t, b, k) => t + layout(b, pg.p + k, fs).h, 0) + GAP * (pg.group.length - 1) <= BOT - pg.top);
    let fs = 8.5; while (fs > 5.5 && !fits(fs)) fs -= 0.25;
    pages.forEach((pg, n) => {
      if (n) doc.addPage();
      let y = pg.top;
      pg.group.forEach((b, k) => { const L = layout(b, pg.p + k, fs); draw(L, y); y += L.h + GAP; });
    });

    const n = doc.getNumberOfPages();
    for (let p = 1; p <= n; p++) {
      doc.setPage(p); doc.setDrawColor(210); doc.setLineWidth(0.5); doc.line(M, H - 24, W - M, H - 24);
      font('normal', 7, GREY);
      doc.text('Death Pool 2027  -  The Pool List  -  aasn.theaahl.ca', M, H - 13);
      doc.text(`Page ${p} of ${n}`, W - M, H - 13, { align: 'right' });
    }
    return doc;
  }

  // [data-dp27-gate] elements (2027 sign-up links) stay hidden until sign-ups open,
  // [data-dp27-preview] elements show until sign-ups open,
  // except for the commissioner and testers when signed in.
  async function gate() {
    const els = document.querySelectorAll('[data-dp27-gate]'), prev = document.querySelectorAll('[data-dp27-preview]');
    if (!els.length && !prev.length) return;
    let open = false, show = false;
    try { const r = await fetch(AASN_API_URL + '/dp27/boxes').then(x => x.json()); open = !!(r && r.open); } catch (e) {}
    show = open;
    if (!show && window.aasnAuth) {
      const t = await aasnAuth.accessToken().catch(() => null);
      if (t) {
        const m = await fetch(AASN_API_URL + '/dp27/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: t }) }).then(x => x.json()).catch(() => null);
        show = !!(m && (m.admin || m.tester));
      }
    }
    els.forEach(e => { e.style.display = show ? (e.dataset.show || '') : 'none'; });
    // Public preview link: everyone sees it until sign-ups open, then the Sign up link replaces it.
    prev.forEach(e => { e.style.display = open ? 'none' : (e.dataset.show || ''); });
  }
  gate();
  if (window.aasnAuth && aasnAuth.onChange) aasnAuth.onChange(gate);

  document.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-dp27-pdf]');
    if (!b || b.disabled) return;
    const txt = b.textContent; b.disabled = true; b.textContent = 'Making the PDF…';
    try { (await build()).save('Death-Pool-2027-List.pdf'); } catch (e) { alert(e.message || 'Could not make the PDF.'); }
    b.disabled = false; b.textContent = txt;
  });
})();
