/* LedgerLocal reconciliation engine: mathematically verifies a parsed statement.
 *   (1) Beginning + Sum(deposits) - Sum(withdrawals) == Ending      (tolerance 1 cent)
 *   (2) Row-by-row running balance, whenever the statement prints a Balance column
 * All amounts are integer cents; transaction amounts are signed (deposit +, withdrawal -). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LLReconcile = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TOL = 1; // $0.01

  function money(c) {
    var neg = c < 0; c = Math.abs(c);
    var s = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + ('0' + (c % 100)).slice(-2);
    return (neg ? '-$' : '$') + s;
  }

  /** @param {{beginningCents:number|null, endingCents:number|null, transactions:Array}} stmt
   *  @returns reconciliation result (see fields below) */
  function reconcile(stmt, options) {
    var tol = options && options.toleranceCents != null ? options.toleranceCents : TOL;
    var txs = stmt.transactions || [];
    var begin = stmt.beginningCents == null ? null : stmt.beginningCents;
    var end = stmt.endingCents == null ? null : stmt.endingCents;
    var dep = 0, wd = 0, hasBalanceCol = false;
    txs.forEach(function (t) { if (t.amountCents > 0) dep += t.amountCents; else wd += -t.amountCents; if (t.balanceCents != null) hasBalanceCol = true; });
    var net = dep - wd;

    // row-by-row running balance
    var rows = {}, bad = [], running = begin, checked = 0;
    txs.forEach(function (t) {
      if (running != null) running += t.amountCents;
      if (t.balanceCents != null) {
        if (running == null) running = t.balanceCents;
        else {
          var delta = t.balanceCents - running, ok = Math.abs(delta) <= tol;
          rows[t.id] = { ok: ok, expectedBalanceCents: running, deltaCents: delta };
          checked++;
          if (!ok) bad.push(t.id);
        }
        running = t.balanceCents; // resync so one bad row is flagged once
      }
    });

    var res = {
      beginningCents: begin, endingCents: end, totalDepositsCents: dep, totalWithdrawalsCents: wd, netCents: net,
      expectedEndingCents: begin == null ? null : begin + net,
      discrepancyCents: null, totalOk: null, hasBalanceColumn: hasBalanceCol, rowsChecked: checked, badRows: bad, rowChecks: rows,
      suspects: [], status: 'unverified', reconciled: false, message: ''
    };
    if (begin != null && end != null) {
      res.discrepancyCents = end - (begin + net);
      res.totalOk = Math.abs(res.discrepancyCents) <= tol;
    }
    bad.forEach(function (id) { // the running balance tells us what the amount of a broken row should have been
      var t = txs.filter(function (x) { return x.id === id; })[0], rc = rows[id];
      if (t && rc) res.suspects.push({ id: id, impliedAmountCents: t.amountCents + rc.deltaCents, reason: 'The running balance implies this row should be ' + money(t.amountCents + rc.deltaCents) + ' (it shows ' + money(t.amountCents) + ').' });
    });
    if (res.totalOk === false) {
      var d = res.discrepancyCents, seen = {};
      txs.forEach(function (t) {
        var a = t.amountCents;
        if (a === -d) res.suspects.push({ id: t.id, reason: 'Removing this row would balance the statement (extra or duplicated row, or a mis-read amount).' });
        else if (2 * a === -d) res.suspects.push({ id: t.id, reason: 'Flipping the sign of this row would balance the statement.' });
      });
      if (d > 0 && !res.suspects.length) res.suspects.push({ id: null, reason: 'A transaction of ' + money(Math.abs(d)) + ' (deposit) may be missing from the extraction.' });
      if (d < 0 && !res.suspects.length) res.suspects.push({ id: null, reason: 'A transaction of ' + money(Math.abs(d)) + ' (withdrawal) may be missing from the extraction.' });
    }
    if (res.totalOk === true && !bad.length) {
      res.status = 'reconciled'; res.reconciled = true;
      res.message = 'Reconciled: ' + money(begin) + ' + ' + money(dep) + ' deposits \u2212 ' + money(wd) + ' withdrawals = ' + money(end) + '. Difference $0.00' + (checked ? ' \u00b7 ' + checked + ' running-balance checks passed.' : '.');
    } else if (res.totalOk === false || bad.length) {
      res.status = 'mismatch';
      var parts = [];
      if (res.totalOk === false) parts.push('Totals are off by ' + money(Math.abs(res.discrepancyCents)) + ' (expected ending ' + money(res.expectedEndingCents) + ', statement says ' + money(end) + ')');
      if (bad.length) parts.push(bad.length + ' row(s) break the running balance');
      res.message = 'Does not reconcile: ' + parts.join('; ') + '. Edit the highlighted rows below.';
    } else {
      res.status = 'unverified';
      res.message = begin == null || end == null ? 'Cannot fully verify: ' + (begin == null ? 'beginning' : 'ending') + ' balance missing. Enter it above to run the check.' : 'Unverified.';
      if (bad.length === 0 && checked > 0 && (begin == null || end == null)) res.message += ' (' + checked + ' running-balance checks passed.)';
    }
    return res;
  }

  /** Per-month breakdown of deposits / withdrawals. */
  function monthly(txs) {
    var map = {}, order = [];
    txs.forEach(function (t) {
      var k = t.date.slice(0, 7);
      if (!map[k]) { map[k] = { month: k, depositsCents: 0, withdrawalsCents: 0, count: 0 }; order.push(k); }
      if (t.amountCents > 0) map[k].depositsCents += t.amountCents; else map[k].withdrawalsCents += -t.amountCents;
      map[k].count++;
    });
    return order.sort().map(function (k) { map[k].netCents = map[k].depositsCents - map[k].withdrawalsCents; return map[k]; });
  }

  return { reconcile: reconcile, monthly: monthly, money: money, TOLERANCE_CENTS: TOL };
});
