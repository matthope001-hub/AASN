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
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 36, CW = W - M * 2, BOT = H - 44;
    const INK = [24, 24, 24], RED = [178, 34, 34], GREY = [110, 110, 110], ZEBRA = [244, 244, 244];
    const font = (st, sz, col = INK) => { doc.setFont('helvetica', st); doc.setFontSize(sz); doc.setTextColor(...col); };
    const today = fmtD(new Date().toISOString().slice(0, 10));
    let y = M;

    // Title band
    doc.setFillColor(...INK); doc.rect(0, 0, W, 78, 'F');
    doc.setFillColor(...RED); doc.rect(0, 78, W, 4, 'F');
    font('bold', 24, [255, 255, 255]); doc.text('DEATH POOL 2027', M, 42);
    font('normal', 11, [200, 200, 200]); doc.text('The Pool List  -  every name you can pick', M, 62);
    font('normal', 9, [200, 200, 200]); doc.text('List as of ' + today, W - M, 62, { align: 'right' });
    y = 104;
    font('normal', 9, GREY);
    doc.splitTextToSize(clean('Pick one name in every category and 2 on Death Row. Picks lock Jan 14, 2027 at 11:59 pm Eastern. Ages shown are as of Jan 1, 2027; scoring uses exact age on the day of death. Sign-ups open soon at aasn.theaahl.ca.'), CW)
      .forEach(l => { doc.text(l, M, y); y += 12; });
    y += 8;

    const cols = row => row
      ? [['NAME', 150], ['EXECUTION', 78], ['BORN', 72], ['NOTES', CW - 300]]
      : [['NAME', 150], ['AGE', 34], ['BORN', 72], ['NOTES', CW - 256]];
    const PAD = 5, LH = 10;
    const boxBar = (title, right) => {
      doc.setFillColor(...INK); doc.rect(M, y, CW, 20, 'F');
      doc.setFillColor(...RED); doc.rect(M, y, 4, 20, 'F');
      font('bold', 10.5, [255, 255, 255]); doc.text(title, M + 12, y + 13.5);
      font('normal', 8.5, [190, 190, 190]); doc.text(right, W - M - 8, y + 13.5, { align: 'right' });
      y += 20;
    };
    const colHead = cs => {
      let x = M; font('bold', 7, GREY);
      cs.forEach(([t, w]) => { doc.text(t, x + PAD, y + 11); x += w; });
      y += 15; doc.setDrawColor(200); doc.setLineWidth(0.5); doc.line(M, y, W - M, y);
    };
    const newPage = () => { doc.addPage(); y = M; };

    r.boxes.forEach((b, i) => {
      const row = b.slug === 'death_row', cs = cols(row);
      const key = o => (row ? o.date : o.dob) || '9999';
      const opts = [...b.options].sort((x, z) => key(x).localeCompare(key(z)));
      const title = clean(`${i + 1}.  ${b.name}`), count = `${opts.length} names` + (row ? '  -  pick 2' : '');
      const descr = b.descr ? doc.splitTextToSize(clean(b.descr), CW - 12) : [];
      const cells = opts.map(o => {
        font('bold', 9); const name = doc.splitTextToSize(clean(o.name), cs[0][1] - PAD * 2);
        font('normal', 8); const notes = doc.splitTextToSize(clean(o.notes || ''), cs[3][1] - PAD * 2);
        const mid = row ? `${o.state || ''} ${fmtD(o.date)}`.trim() : String(o.age ?? '?');
        return { o, name, mid, born: fmtD(o.dob), notes, h: Math.max(name.length + (o.died ? 1 : 0), notes.length, 1) * LH + 8 };
      });
      const headH = 20 + (descr.length ? descr.length * 11 + 6 : 0) + 15;
      if (y + headH + (cells[0] ? cells[0].h : 0) > BOT) newPage();
      else if (i) y += 14;
      boxBar(title, count);
      if (descr.length) { y += 12; font('italic', 8.5, GREY); descr.forEach(l => { doc.text(l, M + 6, y); y += 11; }); y -= 5; }
      colHead(cs);
      cells.forEach((c, k) => {
        if (y + c.h > BOT) { newPage(); boxBar(title + '  (cont.)', count); colHead(cs); }
        if (k % 2) { doc.setFillColor(...ZEBRA); doc.rect(M, y, CW, c.h, 'F'); }
        const ty = y + 4 + 8; let x = M;
        font('bold', 9, c.o.died ? GREY : INK); doc.text(c.name, x + PAD, ty, { lineHeightFactor: LH / 9 });
        if (c.o.died) { font('bold', 7, RED); doc.text('DIED - not available', x + PAD, ty + c.name.length * LH); }
        x += cs[0][1];
        font('normal', 8.5); doc.text(c.mid, x + PAD, ty); x += cs[1][1];
        doc.text(c.born, x + PAD, ty); x += cs[2][1];
        font('normal', 8, [70, 70, 70]); doc.text(c.notes, x + PAD, ty, { lineHeightFactor: LH / 8 });
        y += c.h;
      });
      doc.setDrawColor(200); doc.line(M, y, W - M, y);
    });

    const n = doc.getNumberOfPages();
    for (let p = 1; p <= n; p++) {
      doc.setPage(p); doc.setDrawColor(210); doc.setLineWidth(0.5); doc.line(M, H - 30, W - M, H - 30);
      font('normal', 7.5, GREY);
      doc.text('Death Pool 2027  -  The Pool List  -  aasn.theaahl.ca', M, H - 18);
      doc.text(`Page ${p} of ${n}`, W - M, H - 18, { align: 'right' });
    }
    return doc;
  }

  // [data-dp27-gate] elements (2027 sign-up links) stay hidden until sign-ups open,
  // except for the commissioner and testers when signed in.
  async function gate() {
    const els = document.querySelectorAll('[data-dp27-gate]');
    if (!els.length) return;
    let show = false;
    try { const r = await fetch(AASN_API_URL + '/dp27/boxes').then(x => x.json()); show = !!(r && r.open); } catch (e) {}
    if (!show && window.aasnAuth) {
      const t = await aasnAuth.accessToken().catch(() => null);
      if (t) {
        const m = await fetch(AASN_API_URL + '/dp27/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: t }) }).then(x => x.json()).catch(() => null);
        show = !!(m && (m.admin || m.tester));
      }
    }
    els.forEach(e => { e.style.display = show ? (e.dataset.show || '') : 'none'; });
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
