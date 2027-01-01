/* Wikipedia search for Death Pool write-ins (runs in the browser, free, no key).
 * dpWiki.find(name, max) -> living people only: [{ title, desc, url, photo, qid }]
 * dpWiki.born(qid)       -> 'YYYY-MM-DD', or '' if Wikidata has no exact birth date
 */
window.dpWiki = (() => {
  const get = async (host, q) => {
    const r = await fetch('https://' + host + '/w/api.php?' + new URLSearchParams({ format: 'json', formatversion: '2', origin: '*', ...q }));
    if (!r.ok) throw new Error('Wikipedia ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.code);
    return j;
  };
  const page = { action: 'query', redirects: '1', prop: 'categories|description|pageimages|pageprops|info', inprop: 'url', cllimit: 'max',
    clcategories: 'Category:Living people|Category:Possibly living people', piprop: 'thumbnail', pithumbsize: '160', pilimit: 'max', ppprop: 'wikibase_item' };
  const pages = j => ((j.query && j.query.pages) || []).sort((a, b) => a.index - b.index);
  const cache = new Map();

  async function find(name, max = 5) {
    const q = String(name || '').trim().replace(/\s+/g, ' ');
    if (q.length < 3) return [];
    const key = q.toLowerCase();
    if (!cache.has(key)) {
      // Title match (forgives small typos) first, then a normal search for anything it missed.
      const res = await Promise.allSettled([
        get('en.wikipedia.org', { ...page, generator: 'prefixsearch', gpssearch: q, gpslimit: '10' }),
        get('en.wikipedia.org', { ...page, generator: 'search', gsrsearch: q, gsrlimit: '10' })
      ]);
      if (res.every(r => r.status === 'rejected')) throw res[0].reason;
      const seen = new Set(), out = [];
      for (const r of res) if (r.status === 'fulfilled') for (const p of pages(r.value)) {
        if (!p.categories || !p.categories.length || seen.has(p.pageid)) continue;
        seen.add(p.pageid);
        out.push({ title: p.title, desc: p.description || '', url: p.canonicalurl || p.fullurl, photo: p.thumbnail ? p.thumbnail.source : '', qid: p.pageprops ? p.pageprops.wikibase_item : '' });
      }
      if (res.some(r => r.status === 'rejected')) return out.slice(0, max); // partial answer: try again next time
      cache.set(key, out);
    }
    return cache.get(key).slice(0, max);
  }

  async function born(qid) {
    if (!qid) return '';
    const j = await get('www.wikidata.org', { action: 'wbgetclaims', entity: qid, property: 'P569' });
    const ok = ((j.claims && j.claims.P569) || []).filter(c => c.rank !== 'deprecated' && c.mainsnak.datavalue && c.mainsnak.datavalue.value.precision === 11);
    const c = ok.find(x => x.rank === 'preferred') || ok[0];
    return c ? c.mainsnak.datavalue.value.time.slice(1, 11) : '';
  }
  return { find, born };
})();
