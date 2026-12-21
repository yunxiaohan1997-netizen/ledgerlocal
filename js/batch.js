/* LedgerLocal batch merge (Pro): combine several monthly statements into one chronological ledger.
 * Overlapping statements are de-duplicated (same date + amount + description, counted per occurrence so genuine repeats survive). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(typeof require === 'function' ? require('./reconcile.js') : root.LLReconcile);
  else root.LLBatch = factory(root.LLReconcile);
})(typeof self !== 'undefined' ? self : this, function (Reconcile) {
  'use strict';

  function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function pIso(p) { return p ? p.y + '-' + pad(p.m) + '-' + pad(p.d) : null; }

  /** @param {Array<{name:string, result:object}>} stmts  parsed statements (result = parser result, possibly user-edited transactions)
   *  @returns merged statement { transactions, beginningCents, endingCents, statements[], duplicatesRemoved, gaps[], reconcile } */
  function mergeStatements(stmts) {
    var list = stmts.map(function (s, i) {
      var r = s.result, txs = r.transactions || [];
      var first = txs.length ? txs.map(function (t) { return t.date; }).sort()[0] : '9999';
      return { name: s.name || ('statement-' + (i + 1)), r: r, idx: i, start: pIso(r.period && r.period.start) || first, end: pIso(r.period && r.period.end) };
    }).sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : a.idx - b.idx; });

    var seen = {}, merged = [], dup = 0, infos = [];
    list.forEach(function (s, order) {
      var ord = {}, removed = 0, kept = 0;
      (s.r.transactions || []).forEach(function (t) {
        var key = t.date + '|' + t.amountCents + '|' + norm(t.description);
        var n = (ord[key] = (ord[key] || 0) + 1), full = key + '#' + n;
        var prior = seen[full];
        // duplicate only if an EARLIER statement already holds it and this date falls inside that statement's period
        if (prior && prior.order < order && (!prior.end || t.date <= prior.end)) { removed++; dup++; return; }
        if (!prior) seen[full] = { order: order, end: s.end };
        merged.push({ id: 0, date: t.date, description: t.description, amountCents: t.amountCents, balanceCents: t.balanceCents == null ? null : t.balanceCents, check: t.check || null, source: s.name, _o: order, _s: t.seq == null ? t.id : t.seq });
        kept++;
      });
      infos.push({ name: s.name, period: s.r.period, beginningCents: s.r.beginningCents, endingCents: s.r.endingCents, bank: s.r.bank && s.r.bank.name, rows: kept, duplicatesRemoved: removed,
        reconcile: Reconcile.reconcile({ beginningCents: s.r.beginningCents, endingCents: s.r.endingCents, transactions: s.r.transactions || [] }) });
    });
    merged.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a._o - b._o || a._s - b._s; });
    merged.forEach(function (t, i) { t.id = i + 1; t.seq = i; delete t._o; delete t._s; });

    var gaps = [];
    for (var i = 1; i < list.length; i++) {
      var a = list[i - 1].r, b = list[i].r;
      if (a.endingCents != null && b.beginningCents != null && a.endingCents !== b.beginningCents)
        gaps.push({ from: list[i - 1].name, to: list[i].name, endingCents: a.endingCents, nextBeginningCents: b.beginningCents, differenceCents: b.beginningCents - a.endingCents });
    }
    var begin = list.length ? list[0].r.beginningCents : null, end = list.length ? list[list.length - 1].r.endingCents : null;
    var out = {
      transactions: merged, beginningCents: begin, endingCents: end, statements: infos, duplicatesRemoved: dup, gaps: gaps,
      period: { start: list.length ? list[0].r.period && list[0].r.period.start : null, end: list.length ? list[list.length - 1].r.period && list[list.length - 1].r.period.end : null },
      bank: list.length ? list[0].r.bank : null, isCard: list.length ? !!list[0].r.isCard : false, accountLast4: list.length ? list[0].r.accountLast4 : null
    };
    out.reconcile = Reconcile.reconcile(out);
    return out;
  }

  return { mergeStatements: mergeStatements };
});
