/* ============================================================
   Data from the server -> the shapes the rest of the page uses.

   The server (Edge Function prompt-assistant, action "load") returns Airtable's Prompt Manager
   rows as they are (linked fields are record ids) plus the reference tables and the select
   options. This turns them into rows with names, a list of scopes, the live versions, and the
   lookups needed to read a single record again later (refresh, push read-back).
   ============================================================ */

// how a marketplace is written in prose ("a The Home Depot…" is not what a person writes)
const DISPLAY_NAMES = { 'Home Depot': 'The Home Depot' };
const RETIRE_SCOPE = 'REMOVE — retire this prompt (no new version)';

// "Call 1 · SELECT: v33 …" header of Airtable's Live Info (the server sends just the header)
function liveFromSummary(summary, status) {
  if (status && status !== 'Active') return null;
  const s = String(summary || '');
  const pair = s.match(/Call 1 v(\d+) \/ Call 2 v(\d+)/);
  if (pair) return { c1: +pair[1], c2: +pair[2] };
  const single = s.match(/single call[^\n]*?\sv(\d+)\b/i);
  if (single) return { c1: null, c2: +single[1] };
  const c1 = s.match(/Call 1 · SELECT: v(\d+)/), c2 = s.match(/Call 2 · WRITE: v(\d+)/);
  if (c1 && c2) return { c1: +c1[1], c2: +c2[1] };
  return null;
}

// one Airtable record -> a row (null when it is not a real prompt: no Marketplace or no name)
function rowFromRecord(rec, lk) {
  const f = rec.fields || {};
  if (!f.Marketplace || !f['Prompt Name']) return null;
  const scopeNames = (f.Scope || []).map(id => (lk.X[id] ? lk.X[id].scope : id));
  const retired = scopeNames.includes(RETIRE_SCOPE);
  const g = k => (typeof f[k] === 'string' ? f[k] : '');
  return {
    id: rec.id,
    code: f['Prompt Code'],
    name: f['Prompt Name'],
    marketplace: f.Marketplace,
    retired,
    scope: retired ? [] : scopeNames,
    syncedAt: f['Synced At'] || null,
    rowUpdatedAt: f['Row Updated At'] || null,
    liveStatus: f['Live Status'] || '',
    liveSummary: f['Live Summary'] || '',
    publishTicked: f.Publish === true,
    live: liveFromSummary(f['Live Summary'], f['Live Status']),
    f: {
      'Call 1 System Prompt': g('Call 1 System Prompt'),
      'Call 1 Optimization Preferences': g('Call 1 Optimization Preferences'),
      'Call 1 User Template': g('Call 1 User Template'),
      'Call 1 Fact for AI': (f['Call 1 Fact for AI'] || []).map(i => lk.F[i]).filter(Boolean),
      'Call 1 Attributes for AI': (f['Call 1 Attributes for AI'] || []).map(i => lk.A[i]).filter(Boolean),
      'Call 1 Required Any Of': (f['Call 1 Required Any Of'] || []).map(i => lk.F[i]).filter(Boolean),
      'Call 1 Output Schema': g('Call 1 Output Schema'),
      'Call 1 Photo': g('Call 1 Photo'),
      'Call 1 Model': g('Call 1 Model'),
      'Call 2 System Prompt': g('Call 2 System Prompt'),
      'Call 2 User Template': g('Call 2 User Template'),
      'Call 2 Output Schema': g('Call 2 Output Schema'),
      'Call 2 Validation Rules': g('Call 2 Validation Rules'),
      'Call 2 Model': g('Call 2 Model'),
    },
  };
}

function buildData(boot) {
  const a = boot.airtable;
  const F = {}, A = {}, X = {};
  a.facts.forEach(r => { F[r.id] = r.name; });
  a.attrs.forEach(r => { A[r.id] = r.name; });
  a.taxonomy.forEach(r => { X[r.id] = r; });
  const lk = { F, A, X };
  const rows = [];
  let skipped = 0;
  for (const rec of a.prompts) {
    const row = rowFromRecord(rec, lk);
    if (row) rows.push(row); else skipped++;
  }
  rows.sort((p, q) => (p.code || 0) - (q.code || 0));
  const rank = { All: 0, Category: 1, 'Item Type': 2 };
  const taxonomy = a.taxonomy.filter(r => r.level)
    .map(r => ({ scope: r.scope, level: r.level, category: r.category, itemType: r.itemType, products: r.products }))
    .sort((x, y) => (rank[x.level] - rank[y.level]) || x.scope.localeCompare(y.scope));
  return {
    rows, skipped, lk,
    facts: a.facts.map(r => r.name), attrs: a.attrs.map(r => r.name),
    taxonomy, options: a.options,
    prodMarketplaces: boot.marketplaces,
    display: DISPLAY_NAMES,
  };
}
