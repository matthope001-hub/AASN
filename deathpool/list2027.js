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
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40, maxW = W - M * 2;
    let y = M;
    const need = h => { if (y + h > H - M) { doc.addPage(); y = M; } };

    doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text('Death Pool 2027 - The Pool List', M, y + 6); y += 26;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(90);
    doc.splitTextToSize(clean(`Picks lock Jan 14, 2027 at 11:59 pm Eastern. Pick one in every category and 2 on Death Row. Ages are as of Jan 1, 2027 (scoring uses exact age on the day of death). Sign up at aasn.theaahl.ca/deathpool/signup.html. List as of ${fmtD(new Date().toISOString().slice(0, 10))}.`), maxW)
      .forEach(l => { doc.text(l, M, y); y += 12; });
    doc.setTextColor(0); y += 6;

    const key = (row, o) => (row ? o.date : o.dob) || '9999';
    r.boxes.forEach((b, i) => {
      const row = b.slug === 'death_row';
      const opts = [...b.options].sort((x, z) => key(row, x).localeCompare(key(row, z)));
      need(40);
      doc.setDrawColor(200); doc.line(M, y, W - M, y); y += 14;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.text(clean(`${i + 1}. ${b.name}`), M, y); y += 4;
      if (b.descr) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); y += 10; doc.splitTextToSize(clean(b.descr), maxW).forEach(l => { need(12); doc.text(l, M, y); y += 11; }); y -= 11; }
      y += 14;
      opts.forEach(o => {
        const head = clean(o.name) + (o.died ? '  (DIED - not available)' : '');
        const meta = row ? clean(`${o.state || ''} execution ${fmtD(o.date)} · born ${fmtD(o.dob)}`) : clean(`age ${o.age ?? '?'} · born ${fmtD(o.dob)}`);
        const notes = doc.splitTextToSize(clean(o.notes || ''), maxW - 14);
        need(14 + notes.length * 11);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(head, M + 6, y);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
        doc.text(meta, W - M, y, { align: 'right' }); doc.setTextColor(0); y += 11;
        if (o.notes) { doc.setFontSize(8.5); doc.setTextColor(70); notes.forEach(l => { doc.text(l, M + 14, y); y += 10.5; }); doc.setTextColor(0); }
        y += 4;
      });
      y += 6;
    });
    const n = doc.getNumberOfPages();
    for (let p = 1; p <= n; p++) { doc.setPage(p); doc.setFontSize(8); doc.setTextColor(120); doc.text(`Death Pool 2027 · page ${p} of ${n}`, W / 2, H - 20, { align: 'center' }); }
    doc.save('Death-Pool-2027-List.pdf');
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
    try { await build(); } catch (e) { alert(e.message || 'Could not make the PDF.'); }
    b.disabled = false; b.textContent = txt;
  });
})();
