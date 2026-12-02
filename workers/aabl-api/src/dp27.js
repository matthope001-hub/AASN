// Death Pool 2027 — sign-ups, picks, write-in approval and "your pick died before the start" emails.
// Uses its own D1 database (binding DB27, "deathpool-2027"); the 2026 database (binding DB) is never touched here.
//
// Routes (all JSON):
//   GET  /dp27/boxes                                  -> boxes, options (age on Jan 1 2027, notes, died-before-start flag), settings
//   POST /dp27/me     { accessToken }                 -> the signed-in person's 2027 cemeteries and picks
//   POST /dp27/save   { accessToken, id?, cemetery, name, phone, picks, writeIn, email? }  -> create / update a cemetery
//   POST /dp27/admin  { password, action, ... }       -> commissioner tools (state, open, paid, writein, prelock, dismiss, watch)
//
// deps (passed in from index.js so nothing is duplicated): json, verifyUser, gmailSend, isAdminEmail, safeEqual, watch

const SITE = env => env.SITE_URL || 'https://aasn.theaahl.ca';
const SIGNUP = env => SITE(env) + '/deathpool/signup.html';
const ADMIN = env => SITE(env) + '/deathpool/admin2027.html';
const from = env => 'Death Pool <' + (String(env.GMAIL_FROM || '').match(/<([^>]+)>/) || [null, env.GMAIL_FROM])[1] + '>';
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROW = ['death_row', 'death_row_2'];
const SKIP = ['write_in', ...ROW];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function cfg(DB) {
  const rows = (await DB.prepare('SELECT key, value FROM config').all()).results;
  const c = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return { ...c, open: c.REGISTRATION_OPEN === 'TRUE', lock: c.PICK_LOCK || '2027-01-15T04:59:00Z', locked: Date.now() >= Date.parse(c.PICK_LOCK || '2027-01-15T04:59:00Z') };
}

// Extra columns / table this season needs (safe to run every time).
let ready = false;
async function ensure(DB) {
  if (ready) return;
  const cols = (await DB.prepare('PRAGMA table_info(players)').all()).results.map(c => c.name);
  const add = [['write_in', 'TEXT'], ['write_in_status', 'TEXT'], ['updated', 'TEXT']].filter(([n]) => !cols.includes(n));
  const stmts = add.map(([n, t]) => DB.prepare(`ALTER TABLE players ADD COLUMN ${n} ${t}`));
  stmts.push(DB.prepare('CREATE TABLE IF NOT EXISTS prelock_deaths(celeb TEXT PRIMARY KEY, dod TEXT, recorded_at TEXT)'));
  // Optional photo link per celeb (used when the Wikipedia page has no picture).
  const ccols = (await DB.prepare('PRAGMA table_info(celebs)').all()).results.map(c => c.name);
  if (!ccols.includes('photo')) stmts.push(DB.prepare('ALTER TABLE celebs ADD COLUMN photo TEXT'));
  await DB.batch(stmts);
  ready = true;
}

function ageOn(dob, onIso) {
  if (!dob) return null;
  const b = new Date(dob + 'T00:00:00Z'), o = new Date(onIso + 'T00:00:00Z');
  let a = o.getUTCFullYear() - b.getUTCFullYear();
  if (o < new Date(Date.UTC(o.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()))) a--;
  return a;
}

async function boxes(DB) {
  const [cats, opts, dead, rowInfo] = await Promise.all([
    DB.prepare('SELECT slug, name, descr, sort FROM categories ORDER BY sort').all(),
    DB.prepare('SELECT o.slug, c.name, c.dob, c.details, c.wiki, c.photo FROM category_options o JOIN celebs c ON c.name = o.celeb ORDER BY o.rowid').all(),
    DB.prepare('SELECT celeb, dod FROM prelock_deaths').all(),
    DB.prepare('SELECT name, expected, state FROM death_row').all()
  ]);
  const deadMap = new Map(dead.results.map(d => [d.celeb, d.dod]));
  const rowMap = new Map(rowInfo.results.map(r => [r.name, r]));
  const by = {};
  for (const o of opts.results) (by[o.slug] ||= []).push({
    name: o.name, dob: o.dob || null, age: ageOn(o.dob, '2027-01-01'), notes: o.details || '', wiki: o.wiki || '', photo: o.photo || '',
    died: deadMap.get(o.name) || null, ...(rowMap.has(o.name) ? { date: rowMap.get(o.name).expected, state: rowMap.get(o.name).state } : {})
  });
  return cats.results.filter(c => !['write_in', 'death_row_2'].includes(c.slug))
    .map(c => ({ slug: c.slug, name: c.slug === 'death_row' ? 'Death Row (pick 2)' : c.name, descr: c.descr || '', options: by[c.slug] || [] }));
}

// After the lock, every approved write-in (with a birth date on file) becomes a real 'write_in' pick,
// so the death watch checks it and it scores like any other pick. Safe to run any time.
async function syncWriteIns(DB) {
  const c = await cfg(DB);
  if (!c.locked) return 0;
  const ps = (await DB.prepare("SELECT p.id, p.write_in FROM players p JOIN celebs c ON c.name = p.write_in WHERE p.write_in_status = 'approved' AND c.dob IS NOT NULL").all()).results;
  const stmts = [DB.prepare("DELETE FROM picks WHERE category = 'write_in' AND player_id NOT IN (SELECT id FROM players WHERE write_in_status = 'approved')")];
  for (const p of ps) stmts.push(
    DB.prepare("DELETE FROM picks WHERE player_id = ? AND category = 'write_in' AND celeb <> ?").bind(p.id, p.write_in),
    DB.prepare("INSERT INTO picks (player_id, category, celeb) SELECT ?, 'write_in', ? WHERE NOT EXISTS (SELECT 1 FROM picks WHERE player_id = ? AND category = 'write_in')").bind(p.id, p.write_in, p.id));
  await DB.batch(stmts);
  return ps.length;
}

// Testers (config TESTERS, comma-separated emails) can sign up and save while sign-ups are closed.
const isTester = (c, emails) => String(c.TESTERS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean).some(t => emails.includes(t));

async function entriesFor(DB, emails) {
  if (!emails.length) return [];
  const ph = emails.map(() => '?').join(',');
  const players = (await DB.prepare(`SELECT p.*, c.wiki AS write_in_wiki FROM players p LEFT JOIN celebs c ON c.name = p.write_in WHERE lower(p.email) IN (${ph}) ORDER BY p.id`).bind(...emails).all()).results;
  if (!players.length) return [];
  const ids = players.map(p => p.id);
  const picks = (await DB.prepare(`SELECT player_id, category, celeb FROM picks WHERE player_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results;
  const dead = new Set((await DB.prepare('SELECT celeb FROM prelock_deaths').all()).results.map(r => r.celeb));
  return players.map(p => {
    const mine = picks.filter(k => k.player_id === p.id);
    return {
      id: p.id, cemetery: p.cemetery, name: p.name, phone: p.phone, email: p.email, paid: !!p.paid,
      writeIn: p.write_in || '', writeInStatus: p.write_in_status || '', writeInWiki: p.write_in_wiki || '',
      picks: Object.fromEntries(mine.map(k => [k.category, k.celeb])),
      needsRepick: mine.filter(k => dead.has(k.celeb)).map(k => k.category)
    };
  });
}

async function save(env, deps, body) {
  const DB = env.DB27;
  const user = await deps.verifyUser(env, String(body.accessToken || ''));
  if (!user || !user.emails.size) return { success: false, error: 'Please sign in first.' };
  const emails = [...user.emails];
  const admin = await deps.isAdminEmail(emails);
  const c = await cfg(DB);
  if (!admin && c.locked) return { success: false, error: 'Picks are locked. The 2027 pool has started.' };
  if (!admin && !c.open && !isTester(c, emails)) return { success: false, error: 'Sign-ups are not open yet.' };

  const cemetery = String(body.cemetery || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const name = String(body.name || '').trim().slice(0, 80);
  // Phone: keep digits only, drop a leading 1, must be exactly 10 digits, stored as ###-###-####.
  let pd = String(body.phone || '').replace(/\D/g, '');
  if (pd.length === 11 && pd[0] === '1') pd = pd.slice(1);
  const phone = pd.length === 10 ? `${pd.slice(0, 3)}-${pd.slice(3, 6)}-${pd.slice(6)}` : '';
  if (!cemetery) return { success: false, error: 'Enter a cemetery name.' };
  if (!name) return { success: false, error: 'Enter your name.' };
  if (!phone) return { success: false, error: 'Enter a valid phone number (###-###-####).' };

  const id = body.id ? Number(body.id) : null;
  let existing = null;
  if (id) {
    existing = await DB.prepare('SELECT * FROM players WHERE id = ?').bind(id).first();
    if (!existing) return { success: false, error: 'That cemetery was not found.' };
    if (!admin && !emails.includes(String(existing.email).toLowerCase())) return { success: false, error: 'That cemetery belongs to a different email.' };
  }
  let email = existing ? existing.email : emails[0];
  if (admin && body.email) {
    const e = String(body.email).trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return { success: false, error: 'That email does not look right.' };
    email = e;
  }
  const clash = await DB.prepare('SELECT id FROM players WHERE lower(cemetery) = lower(?) AND id <> ?').bind(cemetery, id || 0).first();
  if (clash) return { success: false, error: 'That cemetery name is taken. Pick another one.' };

  // Picks: one valid, still-alive option in every box; 2 different Death Row inmates.
  const all = await boxes(DB);
  const picks = body.picks && typeof body.picks === 'object' ? body.picks : {};
  const out = [];
  for (const b of all) {
    const ok = n => b.options.some(o => o.name === n && !o.died);
    if (b.slug === 'death_row') {
      const a = String(picks.death_row || ''), z = String(picks.death_row_2 || '');
      if (!ok(a) || !ok(z)) return { success: false, error: 'Pick 2 Death Row inmates.' };
      if (a === z) return { success: false, error: 'Your 2 Death Row picks must be different.' };
      out.push(['death_row', a], ['death_row_2', z]);
      continue;
    }
    const v = String(picks[b.slug] || '');
    if (!v) return { success: false, error: 'Make a pick in "' + b.name + '".' };
    if (!ok(v)) return { success: false, error: `"${v}" can't be picked in "${b.name}". Choose someone else.` };
    out.push([b.slug, v]);
  }

  // Optional write-in: not already in the pool; pending until the commissioner approves it.
  const writeIn = String(body.writeIn || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (writeIn) {
    const inPool = await DB.prepare('SELECT name FROM celebs WHERE lower(name) = lower(?)').bind(writeIn).first();
    if (inPool) return { success: false, error: `${inPool.name} is already in a box, so they can't be your write-in.` };
  }
  let wStatus = '';
  if (writeIn) wStatus = existing && (existing.write_in || '').toLowerCase() === writeIn.toLowerCase() && existing.write_in_status !== 'rejected' ? existing.write_in_status || 'pending' : 'pending';

  // Old picks, so an edit email can list exactly what changed.
  const before = existing ? Object.fromEntries((await DB.prepare('SELECT category, celeb FROM picks WHERE player_id = ?').bind(id).all()).results.map(r => [r.category, r.celeb])) : null;

  const now = new Date().toISOString();
  let pid = id;
  if (existing) {
    await DB.prepare('UPDATE players SET cemetery = ?, name = ?, phone = ?, email = ?, write_in = ?, write_in_status = ?, updated = ? WHERE id = ?')
      .bind(cemetery, name, phone, email, writeIn || null, wStatus || null, now, id).run();
  } else {
    const r = await DB.prepare('INSERT INTO players (ts, email, name, paid, phone, cemetery, write_in, write_in_status, updated) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)')
      .bind(now, email, name, phone, cemetery, writeIn || null, wStatus || null, now).run();
    pid = r.meta.last_row_id;
  }
  await DB.batch([
    DB.prepare('DELETE FROM picks WHERE player_id = ?').bind(pid),
    ...out.map(([cat, celeb]) => DB.prepare('INSERT INTO picks (player_id, category, celeb) VALUES (?, ?, ?)').bind(pid, cat, celeb))
  ]);
  await syncWriteIns(DB); // admin edits after the lock keep the write-in pick

  // Email a copy of the picks.
  if (env.GMAIL_FROM) {
    const names = Object.fromEntries(all.map(b => [b.slug, b.name]));
    const rows = out.map(([cat, celeb]) => [cat === 'death_row_2' ? 'Death Row (2nd pick)' : cat === 'death_row' ? 'Death Row (1st pick)' : names[cat], celeb]);
    if (writeIn) rows.push(['Celebrity Write-In', writeIn + (wStatus === 'approved' ? '' : ' (pending approval)')]);
    // On an edit: list each box whose pick changed (old -> new), plus a changed write-in.
    const changes = [];
    if (before) {
      out.forEach(([cat, celeb], i) => { if ((before[cat] || '') !== celeb) changes.push([rows[i][0], before[cat] || '(none)', celeb]); });
      if ((existing.write_in || '') !== (writeIn || '')) changes.push(['Celebrity Write-In', existing.write_in || '(none)', writeIn || '(none)']);
    }
    const chText = !before ? '' : changes.length
      ? `You changed ${changes.length} pick${changes.length === 1 ? '' : 's'}:\n` + changes.map(c => `${c[0]}: ${c[1]} -> ${c[2]}`).join('\n') + '\n\n'
      : 'No picks changed (details only).\n\n';
    const chHtml = !before ? '' : changes.length
      ? `<p><b>You changed ${changes.length} pick${changes.length === 1 ? '' : 's'}:</b></p><table cellpadding="4" style="border-collapse:collapse">` +
        changes.map(c => `<tr><td style="color:#666">${h(c[0])}</td><td><s style="color:#999">${h(c[1])}</s> &rarr; <b>${h(c[2])}</b></td></tr>`).join('') + '</table>'
      : '<p>No picks changed (details only).</p>';
    const text = chText + `Your ${before ? 'updated ' : ''}Death Pool 2027 picks for "${cemetery}":\n\n` + rows.map(r => `${r[0]}: ${r[1]}`).join('\n') +
      `\n\nYou can change them until Jan 14, 2027 at 11:59 pm Eastern: ${SIGNUP(env)}\nEntry: $20 by e-transfer to matt.hope@rocketmail.com (security answer DEATHPOOL) by Jan 14.`;
    const html = chHtml + `<p>Your ${before ? 'updated ' : ''}Death Pool 2027 picks for <b>${h(cemetery)}</b>:</p><table cellpadding="4" style="border-collapse:collapse">` +
      rows.map(r => `<tr><td style="color:#666">${h(r[0])}</td><td><b>${h(r[1])}</b></td></tr>`).join('') +
      `</table><p>You can change them until <b>Jan 14, 2027 at 11:59 pm Eastern</b> on the <a href="${SIGNUP(env)}">sign-up page</a>.</p>` +
      `<p>Entry: $20 by e-transfer to matt.hope@rocketmail.com (security answer DEATHPOOL) by Jan 14.</p>`;
    await deps.gmailSend(env, email, `Death Pool 2027: ${before ? 'updated picks' : 'your picks'} for ${cemetery}`, text, html, { from: from(env) }).catch(e => console.log('DP27 picks email: ' + e));
  }
  return { success: true, id: pid, created: !existing };
}

// Email everyone who picked a celeb that died before the start, so they re-pick in that box.
async function notifyRepick(env, deps, celebs, reminder) {
  const DB = env.DB27;
  if (!env.GMAIL_FROM || !celebs.length) return 0;
  const ph = celebs.map(() => '?').join(',');
  const rows = (await DB.prepare(`SELECT p.id, p.email, p.name, p.cemetery, k.category, k.celeb, c.name AS box, d.dod
      FROM picks k JOIN players p ON p.id = k.player_id LEFT JOIN categories c ON c.slug = k.category JOIN prelock_deaths d ON d.celeb = k.celeb
      WHERE k.celeb IN (${ph})`).bind(...celebs).all()).results;
  const byEmail = new Map();
  for (const r of rows) (byEmail.get(r.email) || byEmail.set(r.email, []).get(r.email)).push(r);
  let sent = 0;
  for (const [email, list] of byEmail) {
    const lines = list.map(r => `${r.celeb} (died ${r.dod}) — ${r.cemetery}: ${String(r.category).startsWith('death_row') ? 'Death Row' : r.box}`);
    const subject = reminder ? 'Death Pool 2027 reminder: you still need a new pick' : `Death Pool 2027: ${list[0].celeb} died — pick a replacement`;
    const intro = reminder ? 'Picks lock Jan 14 at 11:59 pm Eastern and you still have a pick who died before the pool started:'
      : 'One of your picks died before the pool started, so they no longer count:';
    const text = `${intro}\n\n${lines.join('\n')}\n\nChoose someone else in the same box before Jan 14, 2027 at 11:59 pm Eastern: ${SIGNUP(env)}`;
    const html = `<p>${h(intro)}</p><ul>${list.map(r => `<li><b>${h(r.celeb)}</b> (died ${h(r.dod)}) — ${h(r.cemetery)}: ${h(String(r.category).startsWith('death_row') ? 'Death Row' : r.box)}</li>`).join('')}</ul>` +
      `<p><a href="${SIGNUP(env)}">Pick a replacement</a> from the same box before <b>Jan 14, 2027 at 11:59 pm Eastern</b>.</p>`;
    await deps.gmailSend(env, email, subject, text, html, { from: from(env) }).then(() => sent++).catch(e => console.log('DP27 repick email: ' + e));
  }
  return sent;
}

async function admin(env, ctx, deps, body) {
  if (!env.ADMIN_PASSWORD) return { success: false, error: 'ADMIN_PASSWORD secret missing.' };
  if (!deps.safeEqual(body.password, env.ADMIN_PASSWORD)) { await new Promise(r => setTimeout(r, 800)); return { success: false, error: 'Wrong admin password.' }; }
  const DB = env.DB27;
  const all = async (sql, ...a) => (await DB.prepare(sql).bind(...a).all()).results;

  if (body.action === 'state') {
    const [c, players, alerts, prelock, celebs, log] = await Promise.all([
      cfg(DB),
      all(`SELECT p.*, (SELECT COUNT(*) FROM picks k WHERE k.player_id = p.id) AS n,
             (SELECT COUNT(*) FROM picks k JOIN prelock_deaths d ON d.celeb = k.celeb WHERE k.player_id = p.id) AS dead
           FROM players p ORDER BY lower(cemetery)`),
      all("SELECT * FROM death_alerts WHERE status = 'new' ORDER BY dod"),
      all('SELECT d.*, (SELECT COUNT(*) FROM picks k WHERE k.celeb = d.celeb) AS picked FROM prelock_deaths d ORDER BY dod'),
      all('SELECT name FROM celebs ORDER BY name'),
      DB.prepare('SELECT * FROM watch_log ORDER BY ts DESC LIMIT 1').first()
    ]);
    return { success: true, config: { open: c.open, lock: c.lock, locked: c.locked }, players, alerts, prelock, celebs: celebs.map(r => r.name), lastCheck: log };
  }
  if (body.action === 'open') {
    await DB.prepare("INSERT OR REPLACE INTO config VALUES ('REGISTRATION_OPEN', ?)").bind(body.value ? 'TRUE' : 'FALSE').run();
    return { success: true };
  }
  if (body.action === 'paid') {
    await DB.prepare('UPDATE players SET paid = ? WHERE id = ?').bind(body.paid ? 1 : 0, Number(body.id)).run();
    return { success: true };
  }
  if (body.action === 'writein') {
    const status = body.status === 'approved' ? 'approved' : 'rejected';
    const p = await DB.prepare('SELECT * FROM players WHERE id = ?').bind(Number(body.id)).first();
    if (!p || !p.write_in) return { success: false, error: 'No write-in on that cemetery.' };
    if (status === 'approved') {
      // Approving adds the write-in to the pool data (not to any box) so it can be watched and scored.
      const dob = String(body.dob || '').trim(), wiki = String(body.wiki || '').trim();
      const have = await DB.prepare('SELECT dob FROM celebs WHERE name = ?').bind(p.write_in).first();
      if (!dob && !(have && have.dob)) return { success: false, error: 'Enter the birth date (YYYY-MM-DD) to approve.' };
      if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return { success: false, error: 'Birth date must be YYYY-MM-DD.' };
      if (wiki && !/^https?:\/\//.test(wiki)) return { success: false, error: 'Wikipedia link must start with https://' };
      if (ageOn(dob || have.dob, '2027-01-01') >= 100) return { success: false, error: 'Write-ins must be under 100 on Jan 1, 2027.' };
      await DB.prepare("INSERT INTO celebs (name, dob, black, category, wiki, details) VALUES (?, ?, ?, 'Celebrity Write In', ?, 'Write-in') ON CONFLICT(name) DO UPDATE SET dob = COALESCE(excluded.dob, celebs.dob), wiki = COALESCE(excluded.wiki, celebs.wiki), black = excluded.black")
        .bind(p.write_in, dob || null, body.black ? 1 : 0, wiki || null).run();
    }
    await DB.prepare('UPDATE players SET write_in_status = ? WHERE id = ?').bind(status, p.id).run();
    await syncWriteIns(DB);
    if (env.GMAIL_FROM) {
      const ok = status === 'approved';
      const text = ok ? `Your Death Pool 2027 write-in "${p.write_in}" for ${p.cemetery} has been approved.`
        : `Your Death Pool 2027 write-in "${p.write_in}" for ${p.cemetery} was not approved` + (body.note ? ` (${body.note})` : '') + `.\nPick someone else before Jan 14, 2027 at 11:59 pm Eastern: ${SIGNUP(env)}`;
      const html = ok ? `<p>Your Death Pool 2027 write-in <b>${h(p.write_in)}</b> for ${h(p.cemetery)} has been approved.</p>`
        : `<p>Your Death Pool 2027 write-in <b>${h(p.write_in)}</b> for ${h(p.cemetery)} was not approved${body.note ? ' (' + h(body.note) + ')' : ''}.</p><p><a href="${SIGNUP(env)}">Pick someone else</a> before <b>Jan 14, 2027 at 11:59 pm Eastern</b>.</p>`;
      ctx.waitUntil(deps.gmailSend(env, p.email, `Death Pool 2027: write-in ${ok ? 'approved' : 'not approved'}`, text, html, { from: from(env) }).catch(e => console.log('DP27 write-in email: ' + e)));
    }
    return { success: true };
  }
  if (body.action === 'prelock') {
    const celeb = String(body.celeb || '').trim(), dod = String(body.dod || '').trim();
    if (!celeb || !/^\d{4}-\d{2}-\d{2}$/.test(dod)) return { success: false, error: 'Pick a celeb and a date of death.' };
    if (!(await DB.prepare('SELECT 1 FROM celebs WHERE name = ?').bind(celeb).first())) return { success: false, error: 'That name is not in the 2027 boxes.' };
    if ((await cfg(DB)).locked) return { success: false, error: 'The pool has started. Deaths now score points (season tools come later).' };
    await DB.batch([
      DB.prepare("INSERT OR REPLACE INTO prelock_deaths VALUES (?, ?, datetime('now'))").bind(celeb, dod),
      DB.prepare("UPDATE death_alerts SET status = 'recorded' WHERE celeb = ?").bind(celeb)
    ]);
    const sent = await notifyRepick(env, deps, [celeb], false);
    return { success: true, emailed: sent };
  }
  if (body.action === 'unprelock') {
    await DB.prepare('DELETE FROM prelock_deaths WHERE celeb = ?').bind(String(body.celeb || '')).run();
    return { success: true };
  }
  if (body.action === 'dismiss') {
    await DB.prepare("UPDATE death_alerts SET status = 'dismissed' WHERE celeb = ?").bind(String(body.celeb || '')).run();
    return { success: true };
  }
  // Box editor: only while registration is closed, so boxes never change once people can sign up.
  if (['boxes', 'swap', 'editceleb'].includes(body.action)) {
    const c = await cfg(DB);
    if (body.action !== 'boxes' && c.open) return { success: false, error: 'Close registration first. Boxes can only change while sign-ups are closed.' };
    if (body.action === 'boxes') {
      const cats = await all('SELECT slug, name FROM categories ORDER BY sort');
      const rows = await all('SELECT o.slug, c.name, c.dob, c.details, c.wiki, c.black, c.photo FROM category_options o JOIN celebs c ON c.name = o.celeb ORDER BY o.rowid');
      await DB.prepare('CREATE TABLE IF NOT EXISTS standby(slug TEXT, name TEXT PRIMARY KEY, dob TEXT, wiki TEXT, details TEXT, black INTEGER DEFAULT 0)').run();
      const standby = await all('SELECT * FROM standby ORDER BY slug, name');
      return { success: true, open: c.open, standby, boxes: cats.filter(x => !['write_in', 'death_row_2'].includes(x.slug)).map(x => ({ slug: x.slug, name: x.name, options: rows.filter(r => r.slug === x.slug) })) };
    }
    const clean = v => String(v ?? '').trim();
    const dob = clean(body.dob), notes = clean(body.notes).slice(0, 400), wiki = clean(body.wiki), black = body.black ? 1 : 0, photo = clean(body.photo).slice(0, 500);
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return { success: false, error: 'Birth date must be YYYY-MM-DD.' };
    if (wiki && !/^https?:\/\//.test(wiki)) return { success: false, error: 'Wikipedia link must start with https://' };
    if (photo && !/^https:\/\//.test(photo)) return { success: false, error: 'Photo link must start with https://' };
    if (body.action === 'editceleb') {
      const name = clean(body.name);
      if (!(await DB.prepare('SELECT 1 FROM celebs WHERE name = ?').bind(name).first())) return { success: false, error: 'Not found.' };
      await DB.prepare('UPDATE celebs SET dob = ?, details = ?, wiki = ?, black = ?, photo = ? WHERE name = ?').bind(dob || null, notes, wiki || null, black, photo || null, name).run();
      if (body.slug === 'death_row') await DB.prepare('UPDATE death_row SET dob = ? WHERE name = ?').bind(dob || null, name).run();
      return { success: true };
    }
    // swap: replace one option in a box with a new celeb (box stays at the same size)
    const slug = clean(body.slug), out = clean(body.out), name = clean(body.name).replace(/\s+/g, ' ');
    if (!name || !dob) return { success: false, error: 'New celeb needs a name and birth date.' };
    if (!(await DB.prepare('SELECT 1 FROM category_options WHERE slug = ? AND celeb = ?').bind(slug, out).first())) return { success: false, error: out + ' is not in that box.' };
    const dupe = await DB.prepare('SELECT o.slug FROM category_options o WHERE lower(o.celeb) = lower(?) AND o.celeb <> ?').bind(name, out).first();
    if (dupe) return { success: false, error: name + ' is already in another box.' };
    const cat = await DB.prepare('SELECT name FROM categories WHERE slug = ?').bind(slug).first();
    const stmts = [
      DB.prepare('DELETE FROM category_options WHERE slug = ? AND celeb = ?').bind(slug, out),
      DB.prepare('DELETE FROM celebs WHERE name = ?').bind(out),
      DB.prepare('INSERT OR REPLACE INTO celebs (name, dob, black, category, wiki, details, photo) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(name, dob, black, slug === 'death_row' ? 'Death Row' : cat.name, wiki || null, notes, photo || null),
      DB.prepare('INSERT INTO category_options (slug, celeb) VALUES (?, ?)').bind(slug, name)
    ];
    if (slug === 'death_row') {
      const date = clean(body.date), state = clean(body.state).toUpperCase().slice(0, 2);
      if (!/^2027-\d{2}-\d{2}$/.test(date)) return { success: false, error: 'Death Row needs a 2027 execution date.' };
      stmts.push(DB.prepare('DELETE FROM death_row WHERE name = ?').bind(out),
        DB.prepare('INSERT OR REPLACE INTO death_row (name, dob, dod, expected, new_date, state, ref, notes) VALUES (?, ?, NULL, ?, NULL, ?, ?, NULL)').bind(name, dob, date, state, wiki || null));
    }
    stmts.push(DB.prepare('DELETE FROM standby WHERE lower(name) = lower(?)').bind(name));
    await DB.batch(stmts);
    return { success: true };
  }
  if (body.action === 'picks') {
    const id = Number(body.id);
    const rows = await all(`SELECT k.category, k.celeb, c.name AS box, (SELECT dod FROM prelock_deaths d WHERE d.celeb = k.celeb) AS died
      FROM picks k LEFT JOIN categories c ON c.slug = k.category WHERE k.player_id = ? ORDER BY c.sort, k.category`, id);
    return { success: true, picks: rows.map(r => ({ box: r.category === 'death_row_2' ? 'Death Row (2nd)' : r.category === 'death_row' ? 'Death Row (1st)' : r.box, celeb: r.celeb, died: r.died })) };
  }
  if (body.action === 'delete') {
    // The admin page asks "are you sure?" first; a copy is kept in removed_players.
    const id = Number(body.id);
    const p = await DB.prepare('SELECT * FROM players WHERE id = ?').bind(id).first();
    if (!p) return { success: false, error: 'Not found.' };
    const picks = await all('SELECT category, celeb FROM picks WHERE player_id = ?', id);
    await DB.batch([
      DB.prepare('CREATE TABLE IF NOT EXISTS removed_players(removed_at TEXT, player TEXT, picks TEXT)'),
      DB.prepare("INSERT INTO removed_players VALUES (datetime('now'), ?, ?)").bind(JSON.stringify(p), JSON.stringify(picks)),
      DB.prepare('DELETE FROM picks WHERE player_id = ?').bind(id),
      DB.prepare('DELETE FROM players WHERE id = ?').bind(id)
    ]);
    return { success: true, removed: p.cemetery };
  }
  if (body.action === 'watch') {
    const r = await deps.watch();
    return { success: true, checked: r.checked, matched: r.matched, found: (r.found || []).length };
  }
  return { success: false, error: 'Unknown action.' };
}

export async function dp27Route(request, env, ctx, url, deps) {
  if (!env.DB27) return deps.json(request, env, { success: false, error: 'The 2027 database is not connected (DB27 binding missing).' }, 503);
  await ensure(env.DB27);
  let body = {};
  if (request.method === 'POST') { try { body = JSON.parse(await request.text()); } catch (e) { /* ignore */ } }
  try {
    if (url.pathname === '/dp27/boxes') {
      const c = await cfg(env.DB27);
      return deps.json(request, env, { success: true, open: c.open, lock: c.lock, locked: c.locked, fee: Number(c.ENTRY_FEE || 20), boxes: await boxes(env.DB27) });
    }
    if (url.pathname === '/dp27/me' && request.method === 'POST') {
      const user = await deps.verifyUser(env, String(body.accessToken || ''));
      if (!user) return deps.json(request, env, { success: false, error: 'Please sign in again.' });
      const emails = [...user.emails];
      const isAdmin = await deps.isAdminEmail(emails);
      if (isAdmin && body.id) {
        const p = await env.DB27.prepare('SELECT email FROM players WHERE id = ?').bind(Number(body.id)).first();
        const list = p ? (await entriesFor(env.DB27, [String(p.email).toLowerCase()])).filter(e => e.id === Number(body.id)) : [];
        return deps.json(request, env, { success: true, emails, admin: true, asAdmin: true, entries: list });
      }
      const tester = isTester(await cfg(env.DB27), emails.map(e => String(e).toLowerCase()));
      return deps.json(request, env, { success: true, emails, admin: isAdmin, tester, entries: await entriesFor(env.DB27, emails) });
    }
    if (url.pathname === '/dp27/save' && request.method === 'POST') return deps.json(request, env, await save(env, deps, body));
    if (url.pathname === '/dp27/admin' && request.method === 'POST') return deps.json(request, env, await admin(env, ctx, deps, body));
  } catch (err) {
    console.log('DP27 failed: ' + (err && err.stack || err));
    return deps.json(request, env, { success: false, error: 'Something went wrong. Please try again.' }, 500);
  }
  return new Response('Not found', { status: 404 });
}

// Cron: reminder email once, 2 days before the lock, to anyone who still has a pick that died before the start.
export async function dp27Reminder(env, deps, tick) {
  if (!env.DB27) return;
  await ensure(env.DB27);
  await syncWriteIns(env.DB27); // after the lock: approved write-ins become real picks
  const c = await cfg(env.DB27);
  const lock = Date.parse(c.lock), t = tick.getTime();
  if (c.REMINDER_SENT === 'TRUE' || t < lock - 2 * 864e5 || t >= lock) return;
  const dead = (await env.DB27.prepare('SELECT celeb FROM prelock_deaths').all()).results.map(r => r.celeb);
  await notifyRepick(env, deps, dead, true);
  await env.DB27.prepare("INSERT OR REPLACE INTO config VALUES ('REMINDER_SENT', 'TRUE')").run();
}

// True while the 2027 pre-start death watch should run (until the lock).
export async function dp27BeforeLock(env) {
  if (!env.DB27) return false;
  const r = await env.DB27.prepare("SELECT value FROM config WHERE key = 'PICK_LOCK'").first();
  return Date.now() < Date.parse((r && r.value) || '2027-01-15T04:59:00Z');
}
