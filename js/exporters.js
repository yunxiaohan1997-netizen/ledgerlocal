/* LedgerLocal exporters: CSV (UTF-8 BOM), styled .xlsx, QuickBooks .qbo and standard .ofx. Everything is generated in memory in the browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./xlsx.js'), require('./reconcile.js'));
  else root.LLExporters = factory(root.LLXlsx, root.LLReconcile);
})(typeof self !== 'undefined' ? self : this, function (Xlsx, Rec) {
  'use strict';

  /** INTU.BID presets (QuickBooks Web Connect bank id). The field stays editable in the UI. */
  var BID_PRESETS = {
    chase: ['02430'], bofa: ['03000'], wells: ['03000', '00003'], citi: ['02430'], amex: ['03000'], generic: ['03000']
  };
  var ROUTING = { chase: '021000021', bofa: '026009593', wells: '121000248', citi: '021000089', amex: '000000000', generic: '000000000' };
  var ORG = { chase: 'Chase', bofa: 'Bank of America', wells: 'Wells Fargo', citi: 'Citibank', amex: 'American Express', generic: 'LedgerLocal Import' };

  function dollars(c) { var neg = c < 0; c = Math.abs(c); return (neg ? '-' : '') + Math.floor(c / 100) + '.' + ('0' + (c % 100)).slice(-2); }
  function sorted(txs) { return txs.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.seq || 0) - (b.seq || 0) || (a.id || 0) - (b.id || 0); }); }
  function limitRows(stmt, opts) { var t = stmt.transactions; return opts && opts.maxRows && t.length > opts.maxRows ? t.slice(0, opts.maxRows) : t; }
  function baseName(stmt) { return stmt.fileBase || 'statement'; }

  /* ----------------------------------------------------------------- CSV */
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    if (/^[=@\t\r]/.test(s) || /^[+-](?![\d.]+$)/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /** opts: { layout: 'signed'|'split', maxRows, includeSource }  -> string starting with a UTF-8 BOM */
  function toCSV(stmt, opts) {
    opts = opts || {};
    var layout = opts.layout || 'signed', txs = sorted(limitRows(stmt, opts));
    var multi = txs.some(function (t) { return t.source; }) && opts.includeSource !== false;
    var head = layout === 'split' ? ['Date', 'Description', 'Withdrawals', 'Deposits', 'Balance'] : ['Date', 'Description', 'Amount', 'Balance'];
    if (txs.some(function (t) { return t.check; })) head.splice(2, 0, 'Check #');
    if (multi) head.push('Statement');
    var rows = [head.map(csvCell).join(',')];
    txs.forEach(function (t) {
      var r = [t.date, t.description];
      if (head.indexOf('Check #') >= 0) r.push(t.check || '');
      if (layout === 'split') { r.push(t.amountCents < 0 ? dollars(-t.amountCents) : ''); r.push(t.amountCents > 0 ? dollars(t.amountCents) : ''); }
      else r.push(dollars(t.amountCents));
      r.push(t.balanceCents == null ? '' : dollars(t.balanceCents));
      if (multi) r.push(t.source || '');
      rows.push(r.map(csvCell).join(','));
    });
    if (opts.watermark) rows.push(csvCell(opts.watermark));
    return '\uFEFF' + rows.join('\r\n') + '\r\n';
  }

  /* ----------------------------------------------------------------- XLSX */
  var MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function serial(iso) { var p = iso.split('-'); return Xlsx.excelDate(+p[0], +p[1], +p[2]); }
  function mLabel(k) { var p = k.split('-'); return MONTH_NAMES[+p[1] - 1] + ' ' + p[0]; }
  function periodText(p) { return p && p.start && p.end ? p.start.y + '-' + ('0' + p.start.m).slice(-2) + '-' + ('0' + p.start.d).slice(-2) + ' to ' + p.end.y + '-' + ('0' + p.end.m).slice(-2) + '-' + ('0' + p.end.d).slice(-2) : ''; }

  /** opts: { maxRows, watermark } -> Promise<Uint8Array> */
  async function toXlsx(stmt, opts) {
    opts = opts || {};
    var txs = sorted(limitRows(stmt, opts));
    var rec = stmt.reconcile || Rec.reconcile(stmt);
    var multi = txs.some(function (t) { return t.source; });
    var hasCheck = txs.some(function (t) { return t.check; });
    var head = ['Date', 'Description'].concat(hasCheck ? ['Check #'] : [], ['Withdrawals', 'Deposits', 'Amount', 'Balance', 'Check']).concat(multi ? ['Statement'] : []);
    var flagged = {}; (rec.badRows || []).forEach(function (id) { flagged[id] = true; }); (rec.suspects || []).forEach(function (s) { if (s.id != null) flagged[s.id] = true; });
    var rows = [Object.assign(head.map(function (h) { return { v: h, s: 'header' }; }), { height: 22 })];
    txs.forEach(function (t) {
      var f = !!flagged[t.id], rc = rec.rowChecks && rec.rowChecks[t.id];
      var row = [{ v: serial(t.date), s: f ? 'flagDate' : 'date' }, { v: t.description, s: f ? 'flagText' : 'text' }];
      if (hasCheck) row.push(t.check ? { v: t.check, s: f ? 'flagText' : 'text' } : null);
      row.push(t.amountCents < 0 ? { v: -t.amountCents / 100, s: f ? 'flagMoney' : 'money' } : null);
      row.push(t.amountCents > 0 ? { v: t.amountCents / 100, s: f ? 'flagMoney' : 'money' } : null);
      row.push({ v: t.amountCents / 100, s: f ? 'flagMoney' : 'money' });
      row.push(t.balanceCents == null ? null : { v: t.balanceCents / 100, s: f ? 'flagMoney' : 'money' });
      row.push({ v: rc ? (rc.ok ? 'OK' : 'Balance mismatch') : (f ? 'Check' : ''), s: f ? 'flagText' : 'text' });
      if (multi) row.push({ v: t.source || '', s: f ? 'flagText' : 'text' });
      rows.push(row);
    });
    if (opts.watermark) rows.push([{ v: opts.watermark, s: 'note' }]);
    var widths = [12, 56].concat(hasCheck ? [10] : [], [15, 15, 15, 15, 16]).concat(multi ? [30] : []);
    var sheets = [{ name: 'Transactions', widths: widths, rows: rows, freezeRows: 1, filterRow: 1 }];

    var s = [];
    var L = function (a, b, st) { s.push([{ v: a, s: 'label' }, b == null ? null : { v: b, s: st || 'text' }]); };
    s.push([{ v: 'LedgerLocal \u2014 Statement Summary', s: 'title' }]);
    s.push([]);
    L('Bank', stmt.bank ? stmt.bank.name : '');
    if (stmt.accountLast4) L('Account (last 4)', stmt.accountLast4);
    L('Statement period', periodText(stmt.period));
    if (stmt.statements && stmt.statements.length) L('Statements merged', stmt.statements.length, 'int');
    if (stmt.duplicatesRemoved) L('Duplicates removed', stmt.duplicatesRemoved, 'int');
    s.push([]);
    L('Beginning balance', stmt.beginningCents == null ? 'n/a' : stmt.beginningCents / 100, 'money');
    L('Total deposits', rec.totalDepositsCents / 100, 'money');
    L('Total withdrawals', rec.totalWithdrawalsCents / 100, 'money');
    L('Ending balance (statement)', stmt.endingCents == null ? 'n/a' : stmt.endingCents / 100, 'money');
    L('Expected ending (computed)', rec.expectedEndingCents == null ? 'n/a' : rec.expectedEndingCents / 100, 'money');
    L('Difference', rec.discrepancyCents == null ? 'n/a' : rec.discrepancyCents / 100, 'money');
    s.push([{ v: 'Reconciliation status', s: 'label' }, { v: rec.status === 'reconciled' ? 'RECONCILED \u2713' : rec.status === 'mismatch' ? 'DOES NOT RECONCILE \u2717' : 'UNVERIFIED', s: rec.status === 'reconciled' ? 'good' : 'bad' }]);
    L('Transactions', txs.length, 'int');
    if (stmt.statements && stmt.statements.length > 1) {
      s.push([]);
      s.push(['Statement', 'Period', 'Beginning', 'Ending', 'Status'].map(function (h) { return { v: h, s: 'section' }; }));
      stmt.statements.forEach(function (x) { s.push([x.name, periodText(x.period), x.beginningCents == null ? 'n/a' : { v: x.beginningCents / 100, s: 'money' }, x.endingCents == null ? 'n/a' : { v: x.endingCents / 100, s: 'money' }, x.reconcile ? x.reconcile.status : '']); });
    }
    s.push([]);
    s.push([{ v: 'Monthly breakdown', s: 'title' }]);
    s.push(['Month', 'Deposits', 'Withdrawals', 'Net', 'Transactions'].map(function (h) { return { v: h, s: 'section' }; }));
    var tot = { d: 0, w: 0, n: 0 };
    Rec.monthly(txs).forEach(function (m) {
      s.push([{ v: mLabel(m.month), s: 'text' }, { v: m.depositsCents / 100, s: 'money' }, { v: m.withdrawalsCents / 100, s: 'money' }, { v: m.netCents / 100, s: 'money' }, { v: m.count, s: 'int' }]);
      tot.d += m.depositsCents; tot.w += m.withdrawalsCents; tot.n += m.count;
    });
    s.push([{ v: 'Total', s: 'bold' }, { v: tot.d / 100, s: 'boldmoney' }, { v: tot.w / 100, s: 'boldmoney' }, { v: (tot.d - tot.w) / 100, s: 'boldmoney' }, { v: tot.n, s: 'int' }]);
    if (opts.watermark) { s.push([]); s.push([{ v: opts.watermark, s: 'note' }]); }
    sheets.push({ name: 'Summary', widths: [30, 22, 16, 16, 16], rows: s, hideGrid: true });
    return Xlsx.buildXlsx(sheets, opts);
  }

  /* ----------------------------------------------------------------- OFX / QBO */
  function cyrb53(str, seed) {
    var h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (var i = 0, ch; i < str.length; i++) { ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  /** Stable transaction id: same transaction => same FITID on every export, so re-importing never duplicates. */
  function fitid(acct, t, ordinal) { var k = [acct, t.date, t.amountCents, String(t.description).toLowerCase().replace(/\s+/g, ' ').trim(), ordinal].join('|'); return 'LL' + cyrb53(k, 1) + cyrb53(k, 7).slice(0, 8); }

  function ofxText(s, max) {
    s = String(s == null ? '' : s); if (s.normalize) s = s.normalize('NFKD');
    s = s.replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
    if (max) s = s.slice(0, max).trim();
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function ofxDate(iso, hms) { return iso.replace(/-/g, '') + (hms || '120000') + '[0:GMT]'; }
  function pIso(p) { return p.y + '-' + ('0' + p.m).slice(-2) + '-' + ('0' + p.d).slice(-2); }

  /** opts: { format:'qbo'|'ofx', bankKey, bid, org, fid, bankId, acctId, acctType, currency, now:Date, maxRows } -> string (OFX 1.02 SGML) */
  function toOFX(stmt, opts) {
    opts = opts || {};
    var fmt = opts.format === 'ofx' ? 'ofx' : 'qbo';
    var key = opts.bankKey || (stmt.bank && stmt.bank.key) || 'generic';
    var bid = String(opts.bid || (BID_PRESETS[key] || BID_PRESETS.generic)[0]).replace(/[^0-9A-Za-z]/g, '');
    var org = ofxText(opts.org || ORG[key] || (stmt.bank && stmt.bank.name) || 'LedgerLocal Import', 32) || 'LedgerLocal Import';
    var isCard = opts.isCard != null ? opts.isCard : !!stmt.isCard;
    var acctId = ofxText(opts.acctId || (stmt.accountLast4 ? 'XXXX' + stmt.accountLast4 : '000000000'), 22) || '000000000';
    var bankId = ofxText(opts.bankId || ROUTING[key] || '000000000', 9);
    var acctType = (opts.acctType || 'CHECKING').toUpperCase();
    var cur = (opts.currency || 'USD').toUpperCase();
    var txs = sorted(limitRows(stmt, opts));
    var now = opts.now || new Date();
    var nowStr = now.getUTCFullYear() + ('0' + (now.getUTCMonth() + 1)).slice(-2) + ('0' + now.getUTCDate()).slice(-2) + ('0' + now.getUTCHours()).slice(-2) + ('0' + now.getUTCMinutes()).slice(-2) + ('0' + now.getUTCSeconds()).slice(-2) + '[0:GMT]';
    var dates = txs.map(function (t) { return t.date; });
    var dStart = stmt.period && stmt.period.start ? pIso(stmt.period.start) : (dates[0] || now.toISOString().slice(0, 10));
    var dEnd = stmt.period && stmt.period.end ? pIso(stmt.period.end) : (dates[dates.length - 1] || dStart);
    var rec = stmt.reconcile || Rec.reconcile(stmt);
    var ledger = stmt.endingCents != null ? stmt.endingCents : (rec.expectedEndingCents != null ? rec.expectedEndingCents : null);
    var L = [];
    L.push('OFXHEADER:100', 'DATA:OFXSGML', 'VERSION:102', 'SECURITY:NONE', 'ENCODING:USASCII', 'CHARSET:1252', 'COMPRESSION:NONE', 'OLDFILEUID:NONE', 'NEWFILEUID:NONE', '');
    L.push('<OFX>', '<SIGNONMSGSRSV1>', '<SONRS>', '<STATUS>', '<CODE>0', '<SEVERITY>INFO', '</STATUS>', '<DTSERVER>' + nowStr, '<LANGUAGE>ENG', '<FI>', '<ORG>' + org, '<FID>' + ofxText(opts.fid || bid, 32), '</FI>');
    if (fmt === 'qbo') L.push('<INTU.BID>' + bid);
    L.push('</SONRS>', '</SIGNONMSGSRSV1>');
    L.push(isCard ? '<CREDITCARDMSGSRSV1>' : '<BANKMSGSRSV1>', isCard ? '<CCSTMTTRNRS>' : '<STMTTRNRS>', '<TRNUID>1', '<STATUS>', '<CODE>0', '<SEVERITY>INFO', '</STATUS>', isCard ? '<CCSTMTRS>' : '<STMTRS>', '<CURDEF>' + cur);
    if (isCard) L.push('<CCACCTFROM>', '<ACCTID>' + acctId, '</CCACCTFROM>');
    else L.push('<BANKACCTFROM>', '<BANKID>' + bankId, '<ACCTID>' + acctId, '<ACCTTYPE>' + acctType, '</BANKACCTFROM>');
    L.push('<BANKTRANLIST>', '<DTSTART>' + ofxDate(dStart), '<DTEND>' + ofxDate(dEnd));
    var ord = {};
    txs.forEach(function (t) {
      var k = [t.date, t.amountCents, String(t.description).toLowerCase().replace(/\s+/g, ' ').trim()].join('|');
      var n = (ord[k] = (ord[k] || 0) + 1);
      var isCheck = !!t.check || /^check\s*#?\s*\d+/i.test(t.description);
      var chk = t.check || (/^check\s*#?\s*(\d+)/i.exec(t.description) || [])[1];
      var desc = ofxText(t.description, 255) || 'Transaction';
      L.push('<STMTTRN>', '<TRNTYPE>' + (isCheck && t.amountCents < 0 ? 'CHECK' : (t.amountCents < 0 ? 'DEBIT' : 'CREDIT')), '<DTPOSTED>' + ofxDate(t.date), '<TRNAMT>' + dollars(t.amountCents), '<FITID>' + fitid(acctId, t, n));
      if (isCheck && chk) L.push('<CHECKNUM>' + ofxText(chk, 12));
      L.push('<NAME>' + (ofxText(t.description, 32) || 'Transaction'), '<MEMO>' + desc, '</STMTTRN>');
    });
    L.push('</BANKTRANLIST>');
    if (ledger != null) L.push('<LEDGERBAL>', '<BALAMT>' + dollars(ledger), '<DTASOF>' + ofxDate(dEnd), '</LEDGERBAL>');
    L.push(isCard ? '</CCSTMTRS>' : '</STMTRS>', isCard ? '</CCSTMTTRNRS>' : '</STMTTRNRS>', isCard ? '</CREDITCARDMSGSRSV1>' : '</BANKMSGSRSV1>', '</OFX>', '');
    return L.join('\r\n');
  }

  return { toCSV: toCSV, toXlsx: toXlsx, toOFX: toOFX, fitid: fitid, BID_PRESETS: BID_PRESETS, ROUTING: ROUTING, ORG: ORG, dollars: dollars, sorted: sorted };
});
