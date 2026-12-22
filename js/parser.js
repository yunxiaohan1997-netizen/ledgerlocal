/* LedgerLocal bank-statement parser. 100% client-side, no network, no dependencies.
 * Pipeline: pdf.js getTextContent() items -> visual lines (Y clustering + X sort) -> metadata (bank, period, balances)
 *           -> table header detection (vocabulary or user-taught mapping) -> row assembly (dual / single amount, wrapped descriptions)
 * All money is integer CENTS. Transaction amounts are signed from the account holder's view: deposits (+), withdrawals (-).
 * Credit-card statements are flipped to the same convention (charges -, payments +) and balances are negative when money is owed. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LLParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
    january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

  /* ------------------------------------------------------------------ amounts */
  /** Parse one money token. Handles $1,234.56  -35.00  (35.00)  35.00-  +35.00  35.00CR  35.00 DR  -$35.00  $-35.00.
   *  @returns {{cents:number, neg:boolean, explicit:boolean, crdr:string|null}|null} cents is the signed value. */
  function parseAmountToken(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim().replace(/[\u2212\u2013\u2014]/g, '-');
    if (!s) return null;
    var crdr = null, m = /(CR|DR)$/i.exec(s);
    if (m) { crdr = m[1].toUpperCase(); s = s.slice(0, -2).trim(); }
    var neg = false, explicit = false;
    if (/^\(.*\)$/.test(s)) { neg = true; explicit = true; s = s.slice(1, -1).trim(); }
    s = s.replace(/^\(+/, function () { neg = true; explicit = true; return ''; }).replace(/\)+$/, '').trim();
    if (/-$/.test(s)) { neg = true; explicit = true; s = s.slice(0, -1).trim(); }
    if (/^\+/.test(s)) { explicit = true; s = s.slice(1).trim(); }
    if (/^-/.test(s)) { neg = true; explicit = true; s = s.slice(1).trim(); }
    s = s.replace(/^(?:CDN\s?\$|CA\s?\$|US\s?\$|AU\s?\$|C\$|[\$\u20ac\u00a3\u00a5])\s*/i, '');
    if (/^-/.test(s)) { neg = true; explicit = true; s = s.slice(1).trim(); }
    if (/^\+/.test(s)) { explicit = true; s = s.slice(1).trim(); }
    var isUS = /^(\d{1,3}(,\d{3})+|\d+)\.\d{2}$/.test(s);
    var isEU = !isUS && /^(\d{1,3}([.\s\u00a0]\d{3})+|\d+),\d{2}$/.test(s);
    if (!isUS && !isEU) return null;
    var abs = parseInt(s.replace(/[,.\s\u00a0]/g, ''), 10);
    if (crdr === 'DR') { neg = true; explicit = true; } else if (crdr === 'CR') { neg = false; explicit = true; }
    return { cents: neg ? -abs : abs, neg: neg, explicit: explicit, crdr: crdr };
  }
  function isAmountToken(t) { return parseAmountToken(t) !== null; }

  function centsToString(c) {
    var neg = c < 0; c = Math.abs(Math.round(c));
    var s = (Math.floor(c / 100)) + '.' + ('0' + (c % 100)).slice(-2);
    return (neg ? '-' : '') + s;
  }

  /* ------------------------------------------------------------------ dates */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function fullYear(y) { y = parseInt(y, 10); if (y < 100) y += y < 70 ? 2000 : 1900; return y; }
  function validMD(m, d, y) { return m >= 1 && m <= 12 && d >= 1 && d <= (y ? daysInMonth(y, m) : (m === 2 ? 29 : daysInMonth(2001, m))); }
  function monthNum(w) { var k = String(w).toLowerCase().replace(/[.,]/g, ''); return MONTHS[k] || null; }

  /** Try to read a date at tokens[i]. @returns {{m,d,y|null,n}|null} n = number of tokens consumed. order: 'MDY' | 'DMY' */
  function dateAt(tokens, i, order) {
    var t = tokens[i] && tokens[i].t; if (!t) return null;
    var m, a, b, c, y;
    if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) { y = +m[1]; a = +m[2]; b = +m[3]; return validMD(a, b, y) ? { m: a, d: b, y: y, n: 1 } : null; }
    if ((m = /^(\d{1,2})([\/.-])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/.exec(t))) {
      if (m[2] !== '/' && !m[4]) return null; // "12-05" / "12.50" without year: too ambiguous
      if (m[2] === '.' && !m[4]) return null;
      a = +m[1]; b = +m[3]; y = m[4] ? fullYear(m[4]) : null;
      var mo = order === 'DMY' ? b : a, da = order === 'DMY' ? a : b;
      return validMD(mo, da, y) ? { m: mo, d: da, y: y, n: 1 } : null;
    }
    if ((m = /^(\d{1,2})-([A-Za-z]{3,9})-(\d{2}|\d{4})$/.exec(t)) && monthNum(m[2])) { y = fullYear(m[3]); return validMD(monthNum(m[2]), +m[1], y) ? { m: monthNum(m[2]), d: +m[1], y: y, n: 1 } : null; }
    var yTok = function (j) { var q = tokens[j] && /^(19|20)\d{2},?$/.exec(tokens[j].t); return q ? parseInt(q[0], 10) : null; };
    if ((m = /^([A-Za-z]{3,9})\.?,?$/.exec(t)) && monthNum(m[1])) { // "Jan 5" / "Jan 05, 2026"
      var dm = tokens[i + 1] && /^(\d{1,2})(?:st|nd|rd|th)?,?$/.exec(tokens[i + 1].t);
      if (!dm) return null;
      var yy = yTok(i + 2);
      if (!validMD(monthNum(m[1]), +dm[1], yy)) return null;
      return { m: monthNum(m[1]), d: +dm[1], y: yy, n: yy ? 3 : 2 };
    }
    if ((m = /^(\d{1,2})$/.exec(t)) && tokens[i + 1] && monthNum(tokens[i + 1].t) && /^[A-Za-z]{3,9}\.?,?$/.test(tokens[i + 1].t)) { // "05 Jan [2026]"
      var y2 = yTok(i + 2), mm = monthNum(tokens[i + 1].t);
      if (!validMD(mm, +m[1], y2)) return null;
      return { m: mm, d: +m[1], y: y2, n: y2 ? 3 : 2 };
    }
    return null;
  }
  function wordsToTokens(text) { return (text.match(/\S+/g) || []).map(function (w) { return { t: w }; }); }
  var DATE_TEXT = '(?:[A-Za-z]{3,9}\\.? \\d{1,2},? \\d{4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2} [A-Za-z]{3,9}\\.? \\d{4})';
  function findDates(text, order) { // all full dates (with year) in a text, with positions
    var re = new RegExp(DATE_TEXT, 'g'), out = [], m;
    while ((m = re.exec(text))) {
      var d = dateAt(wordsToTokens(m[0]), 0, order);
      if (d && d.y) out.push({ y: d.y, m: d.m, d: d.d, idx: m.index, end: m.index + m[0].length });
    }
    return out;
  }
  function iso(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
  function dayNum(y, m, d) { return Math.floor(Date.UTC(y, m - 1, d) / 86400000); }

  /** Infer the year of a date missing one, using the statement period (handles Dec->Jan rollovers). */
  function inferYear(m, d, ctx) {
    var p = ctx.period;
    if (p && p.start && p.end) {
      var lo = dayNum(p.start.y, p.start.m, p.start.d), hi = dayNum(p.end.y, p.end.m, p.end.d), best = null, bestDist = 1e9;
      [p.start.y - 1, p.start.y, p.end.y, p.end.y + 1].forEach(function (y) {
        if (!validMD(m, d, y)) return;
        var n = dayNum(y, m, d), dist = n < lo ? lo - n : n > hi ? n - hi : 0;
        if (dist < bestDist) { bestDist = dist; best = y; }
      });
      if (best) return best;
    }
    return ctx.fallbackYear || new Date().getFullYear();
  }

  /* ------------------------------------------------------------------ text -> lines */
  function median(a) { if (!a.length) return 0; var s = a.slice().sort(function (x, y) { return x - y; }); return s[s.length >> 1]; }

  /** Build visual lines from pdf.js text items: cluster by Y (with tolerance), sort left-to-right by X, split into word tokens with x-extents. */
  function buildLines(items, pageNo) {
    var its = [];
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      if (!it || typeof it.str !== 'string' || !it.str.trim() || !it.transform) continue;
      var tr = it.transform;
      if (Math.abs(tr[1]) > Math.abs(tr[0]) * 0.5 && Math.abs(tr[1]) > 0.5) continue; // rotated text
      var h = Math.abs(it.height) || Math.abs(tr[3]) || 9;
      var w = it.width > 0 ? it.width : 0.5 * h * it.str.length;
      its.push({ str: it.str, x: tr[4], y: tr[5], w: w, h: h });
    }
    its.sort(function (a, b) { return b.y - a.y || a.x - b.x; });
    var groups = [];
    its.forEach(function (it) {
      var g = groups[groups.length - 1];
      var tol = Math.min(4, Math.max(1.5, 0.4 * it.h));
      if (g && Math.abs(g.y - it.y) <= tol) g.items.push(it); else groups.push({ y: it.y, items: [it] });
    });
    var lines = groups.map(function (g) {
      g.items.sort(function (a, b) { return a.x - b.x; });
      var tokens = [], prev = null, hs = [];
      g.items.forEach(function (it) {
        hs.push(it.h);
        var re = /\S+/g, m, first = true, len = it.str.length;
        while ((m = re.exec(it.str))) {
          var tk = { t: m[0], x1: it.x + it.w * m.index / len, x2: it.x + it.w * (m.index + m[0].length) / len };
          var gap = tk.x1 - (tokens.length ? tokens[tokens.length - 1].x2 : -1e9);
          if (first && prev && !/\s$/.test(prev.str) && m.index === 0 && gap < 0.18 * it.h && gap > -2 && tokens.length) {
            var last = tokens[tokens.length - 1]; last.t += tk.t; last.x2 = tk.x2; // glued fragments ("1,234" + ".56")
          } else tokens.push(tk);
          first = false;
        }
        prev = it;
      });
      var h = median(hs);
      tokens = mergePrefixes(tokens, h);
      return { page: pageNo, y: g.y, h: h, x1: tokens.length ? tokens[0].x1 : 0, tokens: tokens, text: tokens.map(function (t) { return t.t; }).join(' ') };
    }).filter(function (l) { return l.tokens.length; });
    return lines;
  }
  /** Merge lone "$", "-", "($" prefixes and trailing CR/DR tokens into the neighbouring number. */
  function mergePrefixes(tokens, h) {
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i], n = tokens[i + 1];
      if (n && /^[-+($\u20ac\u00a3\u00a5]{1,2}$/.test(t.t) && /^[\d.]/.test(n.t) && n.x1 - t.x2 < 0.8 * h) { out.push({ t: t.t + n.t, x1: t.x1, x2: n.x2 }); i++; continue; }
      if (n && /^(CR|DR|-|\))$/i.test(n.t) && isAmountToken(t.t) && n.x1 - t.x2 < 1.2 * h) { out.push({ t: t.t + n.t, x1: t.x1, x2: n.x2 }); i++; continue; }
      out.push(t);
    }
    return out;
  }
  function segmentsOf(line, factor) {
    var gapMax = Math.max(4, (factor || 0.9) * (line.h || 9)), segs = [], cur = null;
    line.tokens.forEach(function (t) {
      if (cur && t.x1 - cur.x2 <= gapMax) { cur.text += ' ' + t.t; cur.x2 = t.x2; }
      else { cur = { text: t.t, x1: t.x1, x2: t.x2 }; segs.push(cur); }
    });
    return segs;
  }

  /** Extract text lines of every page with pdf.js. pdfjsLib = the real pdfjs-dist module. */
  async function extractPages(pdfjsLib, data, options) {
    options = options || {};
    var bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice ? data.slice(0) : data);
    var gd = { data: bytes, password: options.password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 };
    if (options.worker) gd.worker = options.worker; // reuse one long-lived worker (keeps working offline)
    var task = pdfjsLib.getDocument(gd);
    var doc;
    try { doc = await task.promise; }
    catch (e) {
      var err = new Error(e && e.name === 'PasswordException' ? 'This PDF is password-protected. Enter the password to continue.' : 'Could not read this PDF: ' + (e && e.message || e));
      err.code = e && e.name === 'PasswordException' ? 'PASSWORD' : 'BAD_PDF'; throw err;
    }
    var total = doc.numPages, limit = options.maxPages ? Math.min(total, options.maxPages) : total, pages = [];
    for (var p = 1; p <= limit; p++) {
      var page = await doc.getPage(p);
      var tc = await page.getTextContent();
      pages.push({ pageNumber: p, lines: buildLines(tc.items, p) });
      if (page.cleanup) page.cleanup();
    }
    if (doc.destroy) await doc.destroy();
    return { pages: pages, pageCount: total, parsedPages: limit };
  }

  /* ------------------------------------------------------------------ metadata */
  var BANKS = [
    { key: 'chase', name: 'Chase', re: /\bchase\b|jpmorgan/g, bid: '02430' },
    { key: 'bofa', name: 'Bank of America', re: /bank of america|bankofamerica|bofa\b/g, bid: '03000' },
    { key: 'wells', name: 'Wells Fargo', re: /wells ?fargo/g, bid: '03000' },
    { key: 'citi', name: 'Citibank', re: /citibank|citi ?bank|citigroup|citi\u00ae|\bciti\b/g, bid: '02430' },
    { key: 'amex', name: 'American Express', re: /american express|americanexpress|\bamex\b/g, bid: '03000', card: true }
  ];
  function detectBank(text) {
    text = text.toLowerCase();
    var best = null;
    BANKS.forEach(function (b) {
      var m = text.match(b.re); if (!m) return;
      var first = text.search(b.re);
      if (!best || m.length > best.count || (m.length === best.count && first < best.first)) best = { b: b, count: m.length, first: first };
    });
    return best ? { key: best.b.key, name: best.b.name, confidence: best.count >= 2 ? 'high' : 'medium', card: !!best.b.card } : { key: 'generic', name: 'Generic', confidence: 'none', card: false };
  }

  function detectPeriod(lines, order) {
    var cand = null;
    for (var i = 0; i < lines.length && !cand; i++) {
      var ds = findDates(lines[i].text, order);
      if (ds.length >= 2) {
        var between = lines[i].text.slice(ds[0].end, ds[1].idx);
        if (/^\s*(to|through|thru|-|\u2013|\u2014|and|until)\s*$/i.test(between)) cand = { start: ds[0], end: ds[1], line: lines[i].text };
      }
    }
    if (cand) {
      var s = cand.start, e = cand.end;
      if (dayNum(s.y, s.m, s.d) > dayNum(e.y, e.m, e.d)) { var t = s; s = e; e = t; }
      return { start: { y: s.y, m: s.m, d: s.d }, end: { y: e.y, m: e.m, d: e.d }, source: 'period' };
    }
    // single "closing/statement date"
    for (i = 0; i < lines.length; i++) {
      var m = /(closing|statement|billing)\s+date\D{0,6}/i.exec(lines[i].text);
      if (m) {
        var d1 = findDates(lines[i].text.slice(m.index), order)[0];
        if (d1) {
          var endN = dayNum(d1.y, d1.m, d1.d), st = new Date((endN - 31) * 86400000);
          return { start: { y: st.getUTCFullYear(), m: st.getUTCMonth() + 1, d: st.getUTCDate() }, end: { y: d1.y, m: d1.m, d: d1.d }, source: 'closing-date' };
        }
      }
    }
    return null;
  }
  function bareWord(t) { return t.toLowerCase().replace(/[^a-z]/g, ''); }
  /** Find "beginning/ending balance" amounts on a line (several per line are allowed). */
  function scanBalances(line) {
    var tk = line.tokens, out = [], marks = [];
    for (var i = 0; i < tk.length; i++) {
      var w = bareWord(tk[i].t), n = tk[i + 1] ? bareWord(tk[i + 1].t) : '';
      if (/^(beginning|opening|previous|starting|prior)$/.test(w) && n === 'balance') marks.push({ i: i, kind: 'begin', skip: 2 });
      else if (w === 'balance' && /^(forward|brought)$/.test(n) && !(i > 0 && /^(ending|closing|new)$/.test(bareWord(tk[i - 1].t)))) marks.push({ i: i, kind: 'begin', skip: 2 });
      else if (/^(ending|closing|new|final)$/.test(w) && n === 'balance') marks.push({ i: i, kind: 'end', skip: 2 });
    }
    marks.forEach(function (mk, idx) {
      var stop = marks[idx + 1] ? marks[idx + 1].i : tk.length, val = null;
      for (var j = mk.i + mk.skip; j < stop && !val; j++) { var a = parseAmountToken(tk[j].t); if (a) val = a; }
      if (val) out.push({ kind: mk.kind, cents: val.cents, line: line });
    });
    return out;
  }
  function detectAccountLast4(lines) {
    for (var i = 0; i < lines.length; i++) {
      var m = /(account|acct|card)\s*(number|no\.?|#|ending in|ending)?\s*[:#]?\s*((?:[xX*•.]+[\s-]*)?\d[\d\s-]{2,})/i.exec(lines[i].text);
      if (m) { var digits = m[3].replace(/\D/g, ''); if (digits.length >= 4) return digits.slice(-4); }
    }
    return null;
  }

  /* ------------------------------------------------------------------ table header detection */
  var HEADER_VOCAB = {
    date: ['date', 'transactiondate', 'postdate', 'postingdate', 'posteddate', 'trandate', 'effectivedate', 'dateoftransaction', 'transdate', 'datepaid'],
    description: ['description', 'details', 'transactiondetails', 'transaction', 'payee', 'merchant', 'memo', 'narrative', 'particulars', 'transactiondescription', 'merchantnameortransactiondescription', 'descriptionofactivity', 'activity', 'reference'],
    debit: ['withdrawals', 'withdrawal', 'debits', 'debit', 'withdrawalsdebits', 'withdrawalsanddebits', 'withdrawalsandotherdebits', 'moneyout', 'paidout', 'checksanddebits', 'debitamount', 'withdrawn', 'checksanddebitsother'],
    credit: ['deposits', 'deposit', 'credits', 'credit', 'depositscredits', 'depositsandcredits', 'depositsandadditions', 'depositsandothercredits', 'moneyin', 'paidin', 'additions', 'creditamount', 'deposited'],
    amount: ['amount', 'transactionamount', 'amountusd', 'amt', 'debitscredits', 'debitcredit', 'drcr', 'creditsdebits', 'creditdebit'],
    balance: ['balance', 'endingdailybalance', 'runningbalance', 'dailybalance', 'balanceusd', 'endingbalance', 'accountbalance'],
    check: ['check', 'checkno', 'checknumber', 'checknum', 'chk', 'chkno', 'checkn', 'checkorref', 'checkref']
  };
  var VOCAB_ROLE = {};
  Object.keys(HEADER_VOCAB).forEach(function (r) { HEADER_VOCAB[r].forEach(function (k) { VOCAB_ROLE[k] = r; }); });
  function headerKey(s) { return s.toLowerCase().replace(/#/g, 'no').replace(/[^a-z]/g, ''); }

  function numericRole(r) { return r === 'debit' || r === 'credit' || r === 'amount' || r === 'balance'; }

  /** Detect a header row by vocabulary. @returns {columns:[{role,x1,x2}]} | null */
  function detectHeader(line) {
    var tk = line.tokens, cols = [], i = 0;
    // a header row carries no money values
    if (tk.some(function (t) { return isAmountToken(t.t); })) return null;
    while (i < tk.length) {
      var matched = false;
      for (var L = Math.min(5, tk.length - i); L >= 1 && !matched; L--) {
        var key = '';
        for (var j = i; j < i + L; j++) key += headerKey(tk[j].t);
        var role = VOCAB_ROLE[key];
        if (role) { cols.push({ role: role, x1: tk[i].x1, x2: tk[i + L - 1].x2, text: tk.slice(i, i + L).map(function (t) { return t.t; }).join(' ') }); i += L; matched = true; }
      }
      if (!matched) i++;
    }
    var hasDate = cols.some(function (c) { return c.role === 'date'; });
    var numeric = cols.filter(function (c) { return numericRole(c.role); });
    if (!hasDate || !numeric.length || cols.length < 2) return null;
    if (tk.length > 14) return null; // a sentence, not a header
    // keep only the first date column; merge duplicate-role neighbours produced by tokens like "Withdrawals" "Debits"
    var seenDate = false;
    cols = cols.filter(function (c) { if (c.role === 'date') { if (seenDate) return false; seenDate = true; } return true; });
    return { columns: cols, source: 'vocab' };
  }
  function normSeg(s) { return s.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim(); }
  /** Match a header against a user-taught mapping {segments:[text], roles:[role]}. */
  function detectMappedHeader(line, mapping) {
    if (!mapping || !mapping.segments || !mapping.roles) return null;
    var segs = segmentsOf(line, mapping.gap || 0.9);
    if (segs.length < 2) return null;
    var want = mapping.segments.map(normSeg), have = segs.map(function (s) { return normSeg(s.text); });
    var hit = 0; want.forEach(function (w) { if (have.indexOf(w) >= 0) hit++; });
    if (hit < Math.max(2, Math.ceil(want.length * 0.6))) return null;
    var cols = [];
    want.forEach(function (w, i) {
      var idx = have.indexOf(w); if (idx < 0) return;
      var role = mapping.roles[i]; if (!role || role === 'ignore') return;
      cols.push({ role: role, x1: segs[idx].x1, x2: segs[idx].x2, text: segs[idx].text });
    });
    cols.sort(function (a, b) { return a.x1 - b.x1; });
    return cols.length ? { columns: cols, source: 'mapping' } : null;
  }

  var SECTION_WORDS = /^(deposits?|credits?|additions?|withdrawals?|debits?|checks?|paid|fees?|service|atm|electronic|other|and|card|purchases?|payments?|subtractions?|charges?|adjustments?|interest|transactions?|miscellaneous|automatic|online|bill|pay|&)$/;
  var SECTION_CREDIT = /deposit|credit|addition/, SECTION_DEBIT = /withdraw|debit|check|fee|purchase|subtraction/;
  /** A section title such as "Deposits and other credits" / "Withdrawals and other debits" / "Checks" / "Service fees" (words from a closed vocabulary only). */
  function sectionOf(line) {
    if (line.tokens.length > 8 || line.tokens.some(function (t) { return isAmountToken(t.t); })) return null;
    var text = line.text.toLowerCase().replace(/[–—-]\s*continued|\(continued\)|continued/g, ' ').replace(/[^a-z& ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    var words = text.split(' ');
    if (!words.every(function (w) { return SECTION_WORDS.test(w); })) return null;
    if (SECTION_CREDIT.test(text) && !SECTION_DEBIT.test(text)) return 'credit';
    if (SECTION_DEBIT.test(text) && !SECTION_CREDIT.test(text)) return 'debit';
    return null;
  }

  /** Min-cost, order-preserving assignment of n numeric tokens to m numeric columns (n<=m). */
  function assignMonotonic(toks, cols) {
    var n = toks.length, m = cols.length, best = null, bestCost = Infinity;
    function dist(t, c) { var tc = (t.x1 + t.x2) / 2, cc = (c.x1 + c.x2) / 2; return Math.min(Math.abs(t.x2 - c.x2), Math.abs(tc - cc), Math.abs(t.x1 - c.x1)); }
    (function rec(i, start, picked, cost) {
      if (cost >= bestCost) return;
      if (i === n) { best = picked.slice(); bestCost = cost; return; }
      for (var j = start; j <= m - (n - i); j++) { picked.push(j); rec(i + 1, j + 1, picked, cost + dist(toks[i], cols[j])); picked.pop(); }
    })(0, 0, [], 0);
    return best;
  }

  /* ------------------------------------------------------------------ statement parsing */
  var SKIP_DESC = /^(beginning|opening|previous|starting|ending|closing|new|prior)\s+balance|^balance\s+(forward|brought|carried)|^total\b/i;
  var END_MARK = /^(totals?\b|subtotal|daily (ledger )?balances?|ending daily balance|account summary|summary of|important information|overdraft|interest charge|fees? summary|rewards?\b)/i;

  /** Parse extracted pages. options: { mapping, dateOrder, bankKey, isCard, fallbackYear } */
  function parseStatement(extracted, options) {
    options = options || {};
    var pages = extracted.pages || extracted;
    var explicitOrder = (options.mapping && options.mapping.dateOrder) || options.dateOrder || null;
    var order = explicitOrder || 'MDY';
    var warnings = [], all = [];
    pages.forEach(function (p) { p.lines.forEach(function (l) { all.push(l); }); });
    if (!explicitOrder) {
      var dmyHits = 0, mdyHits = 0;
      all.forEach(function (l) {
        l.tokens.forEach(function (tk) {
          var dm = /^(\d{1,2})([\/.-])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/.exec(tk.t);
          if (!dm) return;
          if (dm[2] !== '/' && !dm[4]) return;
          var x = +dm[1], y = +dm[3];
          if (x > 12 && x <= 31 && y >= 1 && y <= 12) dmyHits++;
          else if (y > 12 && y <= 31 && x >= 1 && x <= 12) mdyHits++;
        });
      });
      if (dmyHits > 0 && mdyHits === 0) order = 'DMY';
    }
    var tokenCount = all.reduce(function (n, l) { return n + l.tokens.length; }, 0);
    var res = {
      bank: { key: 'generic', name: 'Generic', confidence: 'none' }, period: null, beginningCents: null, endingCents: null,
      isCard: false, transactions: [], warnings: warnings, pageCount: extracted.pageCount || pages.length, parsedPages: extracted.parsedPages || pages.length,
      truncated: !!(extracted.pageCount && extracted.parsedPages && extracted.parsedPages < extracted.pageCount),
      noTextLayer: false, headerFound: false, layout: null, accountLast4: null, usedMapping: false, dateOrder: order
    };
    if (tokenCount < 15) {
      res.noTextLayer = true;
      warnings.push({ code: 'NO_TEXT', message: 'This PDF has no selectable text layer (it looks like a scanned image). LedgerLocal v1 supports digital, text-based bank PDFs only. Download the PDF from your bank\u2019s website instead of scanning paper.' });
      return res;
    }
    var head = all.filter(function (l) { return l.page <= 2; });
    var bank = detectBank(head.map(function (l) { return l.text; }).join('\n'));
    if (options.bankKey) { var ob = BANKS.filter(function (b) { return b.key === options.bankKey; })[0]; bank = ob ? { key: ob.key, name: ob.name, confidence: 'user', card: !!ob.card } : (options.bankKey === 'generic' ? { key: 'generic', name: 'Generic', confidence: 'user', card: false } : bank); }
    res.bank = bank;
    var period = detectPeriod(head.concat(all), order);
    // fall back to the dates in "beginning/ending balance on <date>" phrases
    if (!period) {
      var bd = null, ed = null;
      head.forEach(function (l) {
        var m;
        if (!bd && (m = /(beginning|opening) balance on (.*)/i.exec(l.text))) bd = findDates(m[2], order)[0];
        if (!ed && (m = /(ending|closing) balance on (.*)/i.exec(l.text))) ed = findDates(m[2], order)[0];
      });
      if (bd && ed) period = { start: { y: bd.y, m: bd.m, d: bd.d }, end: { y: ed.y, m: ed.m, d: ed.d }, source: 'balance-dates' };
    }
    res.period = period;
    var fallbackYear = options.fallbackYear;
    if (!period) {
      var counts = {};
      head.forEach(function (l) { (l.text.match(/\b20\d{2}\b/g) || []).forEach(function (y) { counts[y] = (counts[y] || 0) + 1; }); });
      var ys = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || b - a; });
      if (ys.length) fallbackYear = +ys[0];
      warnings.push({ code: 'NO_PERIOD', message: 'Statement period not found; dates without a year were assumed to be in ' + (fallbackYear || new Date().getFullYear()) + '. Check the dates before exporting.' });
    }
    var ctx = { period: period, fallbackYear: fallbackYear };
    res.accountLast4 = detectAccountLast4(head);

    // beginning / ending balances
    var begins = [], ends = [];
    all.forEach(function (l) { scanBalances(l).forEach(function (b) { (b.kind === 'begin' ? begins : ends).push(b.cents); }); });
    var isCard = options.isCard != null ? !!options.isCard : !!bank.card || (/\bnew balance\b/i.test(head.map(function (l) { return l.text; }).join('\n')) && /(previous balance|payment due date|minimum payment)/i.test(head.map(function (l) { return l.text; }).join('\n')));
    res.isCard = isCard;
    var uniq = function (a) { return a.filter(function (v, i) { return a.indexOf(v) === i; }); };
    if (uniq(begins).length > 1) warnings.push({ code: 'BEGIN_CONFLICT', message: 'Several different beginning balances were found; using the first.' });
    if (uniq(ends).length > 1) warnings.push({ code: 'END_CONFLICT', message: 'Several different ending balances were found; using the first.' });
    // card balances are printed as amounts owed (positive) -> negative in account-holder terms; a credit balance flips to positive
    if (begins.length) res.beginningCents = isCard ? -begins[0] : begins[0];
    if (ends.length) res.endingCents = isCard ? -ends[0] : ends[0];

    // ---- rows
    var txs = [], header = null, inTable = false, section = null, cur = null, contCount = 0, prevLine = null, lastPage = 0, seq = 0, sawHeaderEver = false;
    var mapping = options.mapping || null;
    var dualSeen = false, singleSeen = false;

    function buildTx(line, startIdx, dateInfo) {
      // tokens after date(s)
      var toks = line.tokens.slice(startIdx);
      var zone = header && header.numeric.length ? header.zoneStart : -Infinity;
      var money = [], rest = [];
      toks.forEach(function (t) {
        var a = parseAmountToken(t.t);
        if (a && t.x2 > zone) money.push({ x1: t.x1, x2: t.x2, a: a, t: t.t }); else rest.push(t);
      });
      return { toks: toks, money: money, rest: rest };
    }
    function assignMoney(money, rest) {
      // returns {amountCents, balanceCents, signAmbiguous, extraDesc[]}
      var out = { amount: null, balance: null, ambiguous: false, explicit: false, extra: [] };
      if (!money.length) return out;
      var numCols = header ? header.numeric : null;
      if (!numCols || !numCols.length) { // headerless
        if (money.length === 1) { out.amount = money[0].a; }
        else { out.amount = money[0].a; out.balance = money[money.length - 1].a; if (money.length > 2) out.extra = money.slice(1, -1); }
        return out;
      }
      var m = money.slice();
      while (m.length > numCols.length) { var x = m.shift(); out.extra.push(x); }
      var picks = assignMonotonic(m, numCols);
      var debit = null, credit = null, amt = null, bal = null;
      m.forEach(function (t, i) {
        var col = numCols[picks[i]];
        if (col.role === 'debit') debit = t.a; else if (col.role === 'credit') credit = t.a; else if (col.role === 'amount') amt = t.a; else bal = t.a;
      });
      if (debit || credit) {
        var v = 0;
        if (credit) v += Math.abs(credit.cents);
        if (debit) v -= Math.abs(debit.cents);
        if (credit && credit.crdr === 'DR') v -= 2 * Math.abs(credit.cents);
        if (debit && debit.crdr === 'CR') v += 2 * Math.abs(debit.cents);
        out.amount = { cents: v, explicit: true, neg: v < 0 };
        out.explicit = true;
      } else if (amt) out.amount = amt;
      if (bal) out.balance = bal;
      return out;
    }
    function signed(a, cardMode, sec) {
      // a: parsed amount {cents, explicit, crdr}; returns {cents, ambiguous}
      if (a.crdr) return { cents: a.cents, ambiguous: false };
      if (cardMode) return { cents: -a.cents, ambiguous: false };
      if (a.explicit) return { cents: a.cents, ambiguous: false };
      if (sec === 'debit') return { cents: -Math.abs(a.cents), ambiguous: false };
      if (sec === 'credit') return { cents: Math.abs(a.cents), ambiguous: false };
      return { cents: a.cents, ambiguous: true };
    }

    function startTx(line, dateInfo, startIdx, hasHeader) {
      var b = buildTx(line, startIdx, dateInfo);
      var as = assignMoney(b.money, b.rest);
      // description: non-money tokens, minus a check-number column token
      var checkNo = null, descToks = b.rest.concat(as.extra.map(function (e) { return { t: e.t, x1: e.x1, x2: e.x2 }; })).sort(function (p, q) { return p.x1 - q.x1; });
      var ck = header && header.columns.filter(function (c) { return c.role === 'check'; })[0];
      if (ck) {
        var keep = [];
        descToks.forEach(function (t) {
          var c = (t.x1 + t.x2) / 2;
          if (!checkNo && /^#?\d{2,8}$/.test(t.t) && c >= ck.x1 - 12 && c <= ck.x2 + 12) checkNo = t.t.replace('#', ''); else keep.push(t);
        });
        descToks = keep;
      }
      var desc = descToks.map(function (t) { return t.t; }).join(' ').replace(/\s+/g, ' ').trim();
      if (!desc && checkNo) desc = 'Check #' + checkNo;
      var y = dateInfo.y || inferYear(dateInfo.m, dateInfo.d, ctx);
      var tx = { date: iso(y, dateInfo.m, dateInfo.d), description: desc, amountCents: null, balanceCents: null, check: checkNo, page: line.page, seq: seq++, ambiguous: false, hasAmount: false, yearInferred: !dateInfo.y };
      if (as.amount) {
        var sg = signed(as.amount, isCard, section);
        tx.amountCents = sg.cents; tx.ambiguous = sg.ambiguous && !as.explicit; tx.hasAmount = true;
        if (as.balance) tx.balanceCents = isCard ? -as.balance.cents : as.balance.cents;
      } else if (as.balance && !as.amount) { /* a balance-only row (daily balance) is not a transaction */ tx.hasAmount = false; tx.balanceOnly = true; }
      return tx;
    }

    pages.forEach(function (pg) {
      cur = null; contCount = 0; prevLine = null;
      pg.lines.forEach(function (line) {
        // 1. header rows
        var hd = mapping && detectMappedHeader(line, mapping) || detectHeader(line);
        if (hd) {
          var cols = hd.columns.slice().sort(function (a, b) { return a.x1 - b.x1; });
          var numeric = cols.filter(function (c) { return numericRole(c.role); });
          var dateCol = cols.filter(function (c) { return c.role === 'date'; })[0], descCol = cols.filter(function (c) { return c.role === 'description'; })[0];
          header = { columns: cols, numeric: numeric, zoneStart: Math.min.apply(null, numeric.map(function (c) { return c.x1; })) - 40,
            descX: descCol ? descCol.x1 : (dateCol ? dateCol.x2 : 0), source: hd.source };
          var hasDual = numeric.some(function (c) { return c.role === 'debit'; }) || numeric.some(function (c) { return c.role === 'credit'; });
          if (hasDual) dualSeen = true; else singleSeen = true;
          if (hd.source === 'mapping') res.usedMapping = true;
          inTable = true; cur = null; sawHeaderEver = true; prevLine = line; return;
        }
        var text = line.text;
        // 2. balance / total rows
        var lower = text.toLowerCase();
        var bal = scanBalances(line);
        var endish = END_MARK.test(text) || bal.some(function (b) { return b.kind === 'end'; });
        if (bal.length && !bal.some(function (b) { return b.kind === 'end'; })) { cur = null; prevLine = line; return; } // beginning-balance row
        if (endish) { cur = null; inTable = false; prevLine = line; return; }
        // 3. sections
        var sec = sectionOf(line);
        if (sec) { section = sec; cur = null; prevLine = line; return; }
        if (!inTable && !(options.assumeTable && !sawHeaderEver)) { prevLine = line; return; }
        // 4. rows
        var di = dateAt(line.tokens, 0, order), startIdx = 0;
        if (di) {
          startIdx = di.n;
          var di2 = dateAt(line.tokens, startIdx, order); // posted + transaction date pair
          if (di2) startIdx += di2.n;
          var tx = startTx(line, di, startIdx);
          if (SKIP_DESC.test(tx.description)) { cur = null; prevLine = line; return; }
          if (tx.balanceOnly) { cur = null; prevLine = line; return; }
          txs.push(tx); cur = tx; contCount = 0;
        } else {
          var hasMoney = line.tokens.some(function (t) { return parseAmountToken(t.t) && (!header || !header.numeric.length || t.x2 > header.zoneStart); });
          if (cur && !cur.hasAmount && hasMoney) { // wrapped row: amounts on a later line
            var b2 = buildTx(line, 0, null), a2 = assignMoney(b2.money, b2.rest);
            if (a2.amount) { var s2 = signed(a2.amount, isCard, section); cur.amountCents = s2.cents; cur.ambiguous = s2.ambiguous && !a2.explicit; cur.hasAmount = true; if (a2.balance) cur.balanceCents = isCard ? -a2.balance.cents : a2.balance.cents; }
            var d2 = b2.rest.map(function (t) { return t.t; }).join(' '); if (d2) cur.description = (cur.description + ' ' + d2).trim();
          } else if (cur && !hasMoney) { // wrapped description
            var lh = line.h || 9, gap = prevLine ? prevLine.y - line.y : 0;
            var okX = !header || line.x1 >= header.descX - 4;
            if (okX && gap <= 2.7 * lh && contCount < 4 && !/^page\s+\d+(\s+of\s+\d+)?$/i.test(text) && !/continued/i.test(lower)) { cur.description = (cur.description + ' ' + text).replace(/\s+/g, ' ').trim(); contCount++; }
            else cur = null;
          } else cur = null;
        }
        prevLine = line;
      });
    });
    // drop incomplete rows
    var dropped = txs.filter(function (t) { return !t.hasAmount; }).length;
    txs = txs.filter(function (t) { return t.hasAmount; });
    if (dropped) warnings.push({ code: 'INCOMPLETE_ROWS', message: dropped + ' date line(s) had no amount and were skipped.' });

    // resolve ambiguous signs with the running balance when possible
    var prevBal = res.beginningCents, amb = 0;
    txs.forEach(function (t) {
      if (t.ambiguous && t.balanceCents != null && prevBal != null) {
        if (prevBal + t.amountCents === t.balanceCents) t.ambiguous = false;
        else if (prevBal - t.amountCents === t.balanceCents) { t.amountCents = -t.amountCents; t.ambiguous = false; }
      }
      if (t.ambiguous) amb++;
      if (t.balanceCents != null) prevBal = t.balanceCents; else if (prevBal != null) prevBal += t.amountCents;
    });
    if (amb) warnings.push({ code: 'SIGN_AMBIGUOUS', message: amb + ' amount(s) have no sign (+/-, parentheses, DR/CR or section) and no balance column to infer one. Treated as deposits; flip any wrong rows in the preview.' });

    res.headerFound = sawHeaderEver;
    res.layout = sawHeaderEver ? (dualSeen && !singleSeen ? 'dual' : (singleSeen && !dualSeen ? 'single' : 'mixed')) : 'headerless';
    if (!sawHeaderEver) warnings.push({ code: 'NO_HEADER', message: 'No transaction table header (Date / Description / Amount ...) was recognised. Use \u201cMap columns\u201d to teach LedgerLocal this bank\u2019s layout once.' });
    if (!txs.length) warnings.push({ code: 'NO_TX', message: 'No transactions were found. If this is a text-based statement, use \u201cMap columns\u201d to point LedgerLocal at the table.' });
    if (res.beginningCents == null) warnings.push({ code: 'NO_BEGIN', message: 'Beginning balance not found \u2014 you can type it into the summary box to enable the reconciliation check.' });
    if (res.endingCents == null) warnings.push({ code: 'NO_END', message: 'Ending balance not found \u2014 you can type it into the summary box to enable the reconciliation check.' });
    // headerless: guess beginning/ending
    txs.forEach(function (t, i) { t.id = i + 1; delete t.hasAmount; delete t.balanceOnly; });
    res.transactions = txs;
    return res;
  }

  /** Lines the user can pick as the "header" when teaching a mapping (first 2 pages). */
  function headerCandidates(extracted) {
    var pages = extracted.pages || extracted, out = [];
    pages.slice(0, 2).forEach(function (p) {
      p.lines.forEach(function (l, i) {
        var segs = segmentsOf(l);
        if (segs.length >= 2 && segs.length <= 10 && !l.tokens.some(function (t) { return isAmountToken(t.t); }) && !/^[\d/.-]+$/.test(segs[0].text))
          out.push({ page: p.pageNumber, index: i, text: l.text, segments: segs.map(function (s) { return s.text; }), guess: segs.map(function (s) { return VOCAB_ROLE[headerKey(s.text)] || 'ignore'; }) });
      });
    });
    return out;
  }
  function buildMapping(segments, roles, extra) {
    var m = { v: 1, segments: segments.slice(), roles: roles.slice(), gap: 0.9, dateOrder: 'MDY' };
    if (extra) Object.keys(extra).forEach(function (k) { m[k] = extra[k]; });
    return m;
  }

  /** Convenience: pdf.js -> parsed statement. */
  async function parsePdf(pdfjsLib, data, options) {
    options = options || {};
    var ex = await extractPages(pdfjsLib, data, options);
    var r = parseStatement(ex, options);
    r.extracted = ex;
    return r;
  }

  return {
    parseAmountToken: parseAmountToken, centsToString: centsToString, dateAt: dateAt, findDates: findDates, inferYear: inferYear,
    buildLines: buildLines, segmentsOf: segmentsOf, extractPages: extractPages, detectBank: detectBank, detectPeriod: detectPeriod,
    detectHeader: detectHeader, parseStatement: parseStatement, parsePdf: parsePdf, headerCandidates: headerCandidates, buildMapping: buildMapping,
    BANKS: BANKS
  };
});
