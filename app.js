/* LedgerLocal UI controller. Everything runs in this tab: no file ever leaves the browser.
 * The only network read in this file loads the two same-origin SAMPLE statements that ship with the site. */
(function () {
  'use strict';
  var CFG = window.LL_CONFIG, P = window.LLParser, R = window.LLReconcile, B = window.LLBatch, X = window.LLExporters, Lic = window.LLLicense;
  var $ = function (id) { return document.getElementById(id); };
  var LS_LIC = 'ledgerlocal.license', LS_MAP = 'ledgerlocal.mappings.v1';
  var BANK_OPTIONS = [['generic', 'Generic'], ['chase', 'Chase'], ['bofa', 'Bank of America'], ['wells', 'Wells Fargo'], ['citi', 'Citibank'], ['amex', 'American Express']];
  var state = { pro: null, files: [], view: null, rec: null, busy: false, pdfjs: null, mapTarget: null, truncatedRows: 0 };

  /* ------------------------------------------------------------ helpers */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmt(c, dollar) {
    if (c == null) return '\u2013';
    var neg = c < 0; c = Math.abs(c);
    return (neg ? '-' : '') + (dollar ? '$' : '') + String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + ('0' + (c % 100)).slice(-2);
  }
  function parseMoney(s) {
    s = String(s || '').trim(); if (!s) return null;
    var neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/^\$/, '')) || /-$/.test(s);
    s = s.replace(/[()$,\s+-]/g, '');
    if (!/^\d*\.?\d{0,2}$/.test(s) || s === '' || s === '.') return undefined;
    var p = s.split('.'), c = parseInt(p[0] || '0', 10) * 100 + parseInt(((p[1] || '') + '00').slice(0, 2), 10);
    return neg ? -c : c;
  }
  function download(name, data, mime) {
    var blob = new Blob([data], { type: mime });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  function status(msg, err) { var el = $('parseStatus'); el.textContent = msg || ''; el.className = 'status' + (err ? ' err' : ''); }
  function isPlaceholder(u) { return !u || /REPLACE/.test(u); }
  function pIso(p) { return p ? p.y + '-' + ('0' + p.m).slice(-2) + '-' + ('0' + p.d).slice(-2) : ''; }

  /* ------------------------------------------------------------ licensing / pro */
  async function loadLicense() {
    var key = null; try { key = localStorage.getItem(LS_LIC); } catch (e) { /* storage blocked */ }
    state.pro = null;
    if (key) { var r = await Lic.verifyLicense(key, CFG.PUBLIC_KEY); if (r.valid) state.pro = { email: r.email, issued: r.issued, key: key }; }
    $('proBadge').hidden = !state.pro; $('licBtn').textContent = state.pro ? 'Pro license \u2713' : 'Enter license key';
    if (state.view) renderAll();
  }
  async function activate() {
    var key = $('licInput').value.trim(), msg = $('licMsg');
    var r = await Lic.verifyLicense(key, CFG.PUBLIC_KEY);
    if (!r.valid) { msg.className = 'small err-t'; msg.textContent = r.reason === 'format' ? 'That does not look like a LedgerLocal key (it should start with LL-PRO-).' : 'This key is not valid. Check for typos or contact support.'; return; }
    try { localStorage.setItem(LS_LIC, key.replace(/\s+/g, '')); } catch (e) { /* ignore */ }
    msg.className = 'small ok-t'; msg.textContent = 'Pro unlocked for ' + r.email + '. Thank you!';
    await loadLicense(); $('licRemove').hidden = false;
  }

  /* ------------------------------------------------------------ mappings */
  function readMaps() { try { return JSON.parse(localStorage.getItem(LS_MAP) || '{}') || {}; } catch (e) { return {}; } }
  function writeMaps(m) { try { localStorage.setItem(LS_MAP, JSON.stringify(m)); } catch (e) { /* ignore */ } }

  /* ------------------------------------------------------------ parsing */
  async function pdfjs() {
    if (!state.pdfjs) {
      state.pdfjs = await import('./vendor/pdf.min.mjs');
      state.pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', location.href).href;
      state.pdfWorker = new state.pdfjs.PDFWorker(); // one worker for the whole session
    }
    return state.pdfjs;
  }
  async function parseBytes(name, bytes, opts) {
    var lib = await pdfjs();
    var maxPages = state.pro ? 0 : CFG.FREE_MAX_PAGES;
    var ex = await P.extractPages(lib, bytes, { maxPages: maxPages, password: opts && opts.password, worker: state.pdfWorker });
    var o = { mapping: opts && opts.mapping || null, bankKey: opts && opts.bankKey };
    var res = P.parseStatement(ex, o);
    // taught mappings (Pro): try them when the built-in detection finds nothing
    if (state.pro && !o.mapping && (!res.headerFound || !res.transactions.length)) {
      var maps = readMaps(), keys = Object.keys(maps);
      for (var i = 0; i < keys.length; i++) {
        var t = P.parseStatement(ex, { mapping: maps[keys[i]] });
        if (t.transactions.length) { res = t; res.mappingName = keys[i]; break; }
      }
    }
    res.extracted = ex; res.fileName = name; res.fileBase = name.replace(/\.pdf$/i, '') || 'statement';
    if (res.truncated) res.warnings.unshift({ code: 'FREE_PAGES', message: 'Free preview reads the first ' + CFG.FREE_MAX_PAGES + ' of ' + res.pageCount + ' pages. Unlock Pro to convert every page.' });
    return res;
  }
  async function handleFiles(fileList, sampleName) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) { return /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name); });
    if (!files.length) { status('Please choose PDF files.', true); return; }
    if (!state.pro && files.length > 1) { status('Batch mode (several PDFs at once) is a Pro feature \u2014 converting the first file only.', false); files = files.slice(0, 1); }
    state.busy = true; state.files = [];
    try {
      for (var i = 0; i < files.length; i++) {
        status('Reading ' + files[i].name + ' (' + (i + 1) + '/' + files.length + ') \u2026');
        var buf = new Uint8Array(await files[i].arrayBuffer());
        var res;
        try { res = await parseBytes(files[i].name, buf); }
        catch (e) {
          if (e && e.code === 'PASSWORD') { var pw = window.prompt('This PDF is password-protected. Password for ' + files[i].name + ':'); if (!pw) throw e; res = await parseBytes(files[i].name, buf, { password: pw }); }
          else throw e;
        }
        state.files.push(res);
      }
      status('');
      buildView();
      $('results').hidden = false; renderAll();
      if (sampleName) status('Sample loaded \u2014 scroll down to explore the result.');
      $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { status(e && e.message || String(e), true); }
    state.busy = false;
  }
  async function loadSample(url, name) {
    try {
      status('Loading sample \u2026');
      var r = await fetch(url); if (!r.ok) throw new Error('sample not found');
      var blob = await r.blob();
      await handleFiles([new File([blob], name, { type: 'application/pdf' })], name);
    } catch (e) { status('Could not load the sample (open this page over http/https, not file://): ' + e.message, true); }
  }

  /* ------------------------------------------------------------ view model */
  function deepCopyTx(txs) { return txs.map(function (t) { return Object.assign({}, t); }); }
  function buildView() {
    if (state.files.length === 1) {
      var f = state.files[0];
      state.view = { single: true, bank: f.bank, period: f.period, beginningCents: f.beginningCents, endingCents: f.endingCents, isCard: f.isCard, accountLast4: f.accountLast4,
        transactions: deepCopyTx(f.transactions), fileBase: f.fileBase, warnings: f.warnings.slice(), noTextLayer: f.noTextLayer, fileName: f.fileName, pageCount: f.pageCount, layout: f.layout, source: f, truncated: f.truncated };
    } else {
      var m = B.mergeStatements(state.files.map(function (f) { return { name: f.fileName, result: f }; }));
      var warns = [];
      state.files.forEach(function (f) { f.warnings.forEach(function (w) { warns.push({ code: w.code, message: f.fileName + ': ' + w.message }); }); });
      m.gaps.forEach(function (g) { warns.push({ code: 'GAP', message: 'Gap between ' + g.from + ' (ending ' + fmt(g.endingCents, true) + ') and ' + g.to + ' (beginning ' + fmt(g.nextBeginningCents, true) + '): a statement may be missing.' }); });
      if (m.duplicatesRemoved) warns.push({ code: 'DUP', message: m.duplicatesRemoved + ' duplicate transaction(s) from overlapping statements were removed.' });
      Object.assign(m, { single: false, fileBase: 'ledgerlocal-merged-' + (m.period && m.period.start ? m.period.start.y : new Date().getFullYear()), warnings: warns, noTextLayer: false, fileName: state.files.length + ' statements', pageCount: state.files.reduce(function (n, f) { return n + f.pageCount; }, 0) });
      state.view = m;
    }
    state.exportBank = state.view.bank && state.view.bank.key || 'generic';
  }

  /* ------------------------------------------------------------ rendering */
  function recompute() { var v = state.view; v.transactions.forEach(function (t, i) { t.id = i + 1; }); state.rec = R.reconcile(v); v.reconcile = state.rec; }
  function renderAll() {
    var v = state.view; if (!v) return;
    recompute();
    $('fileTitle').textContent = v.single ? v.fileName : 'Merged: ' + v.fileName;
    var bits = [];
    if (v.bank) bits.push('Detected: ' + v.bank.name + (v.isCard ? ' (credit card)' : ''));
    if (v.period && v.period.start && v.period.end) bits.push(pIso(v.period.start) + ' \u2192 ' + pIso(v.period.end));
    bits.push(v.pageCount + ' page' + (v.pageCount === 1 ? '' : 's'));
    if (v.layout) bits.push(v.layout + ' amount column' + (v.layout === 'dual' ? 's' : ''));
    $('fileMeta').textContent = bits.join(' \u00b7 ');
    var sel = $('bankSelect'); if (!sel.options.length) sel.innerHTML = BANK_OPTIONS.map(function (b) { return '<option value="' + b[0] + '">' + b[1] + '</option>'; }).join('');
    sel.value = state.exportBank;
    $('noText').hidden = !v.noTextLayer;
    if (v.noTextLayer) $('noText').textContent = (v.warnings[0] && v.warnings[0].message) || 'No selectable text layer found.';
    $('warnList').innerHTML = v.warnings.filter(function (w) { return w.code !== 'NO_TEXT'; }).map(function (w) { return '<li>' + esc(w.message) + '</li>'; }).join('');
    renderStatements();
    renderTable();
    renderSummary();
    renderExportState();
  }
  function renderStatements() {
    var v = state.view, wrap = $('stmtListWrap'); wrap.hidden = v.single;
    if (v.single) return;
    $('stmtBody').innerHTML = v.statements.map(function (s, i) {
      var ok = s.reconcile.status === 'reconciled';
      return '<tr><td>' + esc(s.name) + '</td><td>' + esc(s.bank || '') + '</td><td>' + esc(pIso(s.period && s.period.start) + ' \u2192 ' + pIso(s.period && s.period.end)) + '</td><td class="num">' + s.rows + (s.duplicatesRemoved ? ' <span class="muted">(\u2212' + s.duplicatesRemoved + ' dup)</span>' : '') + '</td><td class="num">' + fmt(s.beginningCents) + '</td><td class="num">' + fmt(s.endingCents) + '</td><td class="' + (ok ? 'ok-t' : 'err-t') + '">' + (ok ? '\u2713 reconciled' : s.reconcile.status === 'mismatch' ? '\u2717 off by ' + fmt(Math.abs(s.reconcile.discrepancyCents || 0), true) : 'unverified') + '</td><td><button class="ibtn" data-rm-stmt="' + i + '" title="Remove this statement">\u2715</button></td></tr>';
    }).join('');
  }
  var MAX_ROWS_RENDER = 2000;
  function rowClass(t) {
    var rec = state.rec, c = '';
    if (rec.badRows.indexOf(t.id) >= 0) c = 'bad';
    else if (rec.suspects.some(function (s) { return s.id === t.id; })) c = 'sus';
    return c;
  }
  function renderTable() {
    var v = state.view, tb = $('txBody'), html = [];
    var shown = v.transactions.slice(0, MAX_ROWS_RENDER);
    shown.forEach(function (t, i) {
      html.push('<tr data-i="' + i + '" class="' + rowClass(t) + '"><td class="c-date"><input type="date" data-f="date" value="' + esc(t.date) + '" aria-label="Date"></td>' +
        '<td><input data-f="description" value="' + esc(t.description) + '" aria-label="Description"></td>' +
        '<td class="c-amt"><input class="amt' + (t.amountCents < 0 ? ' neg' : '') + '" data-f="amount" inputmode="decimal" value="' + fmt(t.amountCents) + '" aria-label="Amount"></td>' +
        '<td class="num c-bal">' + (t.balanceCents == null ? '' : fmt(t.balanceCents)) + '</td>' +
        '<td class="c-chk">' + esc(t.check || '') + '</td>' +
        '<td class="c-act"><button class="ibtn" data-act="flip" title="Flip sign (deposit \u21c4 withdrawal)">\u21c4</button><button class="ibtn" data-act="del" title="Delete row">\u2715</button></td></tr>');
    });
    tb.innerHTML = html.join('');
    $('txCount').textContent = '(' + v.transactions.length + ' rows' + (v.transactions.length > MAX_ROWS_RENDER ? ', first ' + MAX_ROWS_RENDER + ' shown \u2014 all are exported' : '') + ')';
  }
  function refreshChecks() {
    recompute(); renderSummary();
    var rows = $('txBody').rows;
    for (var i = 0; i < rows.length; i++) { var t = state.view.transactions[+rows[i].getAttribute('data-i')]; if (t) rows[i].className = rowClass(t); }
    renderExportState();
  }
  function renderSummary() {
    var v = state.view, rec = state.rec, ban = $('recBanner');
    if (document.activeElement !== $('begInput')) $('begInput').value = v.beginningCents == null ? '' : fmt(v.beginningCents);
    if (document.activeElement !== $('endInput')) $('endInput').value = v.endingCents == null ? '' : fmt(v.endingCents);
    $('sumDep').textContent = fmt(rec.totalDepositsCents, true); $('sumWd').textContent = fmt(-rec.totalWithdrawalsCents, true);
    $('sumExp').textContent = fmt(rec.expectedEndingCents, true);
    $('sumDiff').textContent = rec.discrepancyCents == null ? '\u2013' : fmt(rec.discrepancyCents, true);
    $('sumDiff').style.color = rec.discrepancyCents ? 'var(--red)' : '';
    var cls = rec.status === 'reconciled' ? 'ok' : rec.status === 'mismatch' ? 'bad' : 'unv';
    var icon = rec.status === 'reconciled' ? '\u2713 ' : rec.status === 'mismatch' ? '\u2717 ' : '! ';
    var extra = '';
    if (rec.suspects.length) extra = '<ul>' + rec.suspects.slice(0, 4).map(function (s) { return '<li>' + esc(s.reason) + '</li>'; }).join('') + '</ul>';
    ban.className = 'rec ' + cls; ban.innerHTML = icon + esc(rec.message) + extra;
    if (v.noTextLayer) { ban.className = 'rec bad'; ban.textContent = '\u2717 No transactions could be read from this PDF.'; }
  }
  function renderExportState() {
    var v = state.view, n = v.transactions.length, fn = $('freeNotice');
    if (!state.pro && n > CFG.FREE_MAX_ROWS) {
      fn.hidden = false; fn.innerHTML = '<b>Free preview:</b> exports contain the first ' + CFG.FREE_MAX_ROWS + ' of ' + n + ' rows. <a href="#pricing">Unlock Pro</a> for every row, batch tax-year mode and saved bank mappings.';
    } else if (!state.pro && v.truncated) { fn.hidden = false; fn.innerHTML = '<b>Free preview:</b> only the first ' + CFG.FREE_MAX_PAGES + ' pages were read. <a href="#pricing">Unlock Pro</a> for unlimited pages.'; }
    else fn.hidden = true;
    ['btnXlsx', 'btnCsv', 'btnQbo', 'btnOfx'].forEach(function (id) { $(id).disabled = !n; });
    // QBO bank ids
    var key = state.exportBank, presets = X.BID_PRESETS[key] || X.BID_PRESETS.generic, sel = $('qboBid');
    var prev = sel.value;
    sel.innerHTML = presets.map(function (b) { return '<option>' + b + '</option>'; }).join('') + '<option value="__custom">Custom\u2026</option>';
    if (prev && Array.prototype.some.call(sel.options, function (o) { return o.value === prev; })) sel.value = prev;
    $('qboBidCustom').hidden = sel.value !== '__custom';
    var card = v.isCard || key === 'amex'; $('qboAcctType').disabled = card;
    if (card) $('qboAcctType').value = 'CREDITLINE';
  }

  /* ------------------------------------------------------------ exports */
  function exportStmt() {
    var v = state.view, rec = state.rec;
    var txs = deepCopyTx(v.transactions);
    var out = Object.assign({}, v, { transactions: txs, reconcile: rec, bank: { key: state.exportBank, name: (BANK_OPTIONS.filter(function (b) { return b[0] === state.exportBank; })[0] || [0, 'Generic'])[1] } });
    return out;
  }
  function limits() { return state.pro ? {} : { maxRows: CFG.FREE_MAX_ROWS }; }
  function watermark() {
    var n = state.view.transactions.length;
    return !state.pro && n > CFG.FREE_MAX_ROWS ? 'FREE PREVIEW \u2014 first ' + CFG.FREE_MAX_ROWS + ' of ' + n + ' rows. Unlock all rows with LedgerLocal Pro: ' + CFG.HOMEPAGE_URL : null;
  }
  async function doExport(kind) {
    var s = exportStmt(), lim = limits(), name = s.fileBase || 'statement', wm = watermark();
    if (s.reconcile && s.reconcile.status === 'mismatch') {
      var diff = s.reconcile.discrepancyCents != null ? R.money(Math.abs(s.reconcile.discrepancyCents)) : 'an unknown amount';
      var ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('WARNING: This statement does NOT reconcile (off by ' + diff + '). Exporting before fixing the highlighted row(s) may put incorrect numbers into your accounting software.\n\nClick Cancel to fix the rows first, or OK to export anyway.')
        : true;
      if (!ok) { status('Export cancelled — fix the highlighted row(s) so the statement reconciles first.', true); return; }
    }
    try {
      if (kind === 'csv') download(name + '.csv', X.toCSV(s, Object.assign({ layout: $('csvLayout').value, watermark: wm }, lim)), 'text/csv;charset=utf-8');
      else if (kind === 'xlsx') download(name + '.xlsx', await X.toXlsx(s, Object.assign({ watermark: wm }, lim)), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      else {
        var bid = $('qboBid').value === '__custom' ? $('qboBidCustom').value.trim() : $('qboBid').value;
        if (kind === 'qbo' && !/^[0-9A-Za-z]{1,10}$/.test(bid)) { status('Enter a valid INTU.BID (letters/digits).', true); return; }
        var o = Object.assign({ format: kind, bankKey: state.exportBank, bid: bid, acctType: $('qboAcctType').value, acctId: $('qboAcct').value.trim() || undefined, isCard: s.isCard || state.exportBank === 'amex' }, lim);
        download(name + '.' + kind, X.toOFX(s, o), kind === 'qbo' ? 'application/vnd.intu.qbo' : 'application/x-ofx');
      }
      status('Saved ' + name + '.' + kind + ' to your Downloads folder.');
    } catch (e) { status('Export failed: ' + (e && e.message || e), true); }
  }

  /* ------------------------------------------------------------ mapping dialog */
  function openMapping() {
    var f = state.files[0]; if (!f || !f.extracted) { status('Load a statement first.', true); return; }
    state.mapTarget = f;
    var cands = P.headerCandidates(f.extracted);
    $('mapName').value = f.bank && f.bank.key !== 'generic' ? f.bank.name : (f.fileBase || 'My bank');
    $('mapLines').innerHTML = cands.length ? cands.map(function (c, i) { return '<label><input type="radio" name="mapLine" value="' + i + '"> <span class="muted">p' + c.page + '</span> ' + esc(c.segments.join('  |  ')) + '</label>'; }).join('') : '<p class="muted small" style="padding:10px">No candidate heading lines found on the first pages.</p>';
    state.mapCands = cands; $('mapRoles').innerHTML = ''; $('mapMsg').textContent = '';
    renderSavedMaps();
    $('mapDialog').showModal();
  }
  var ROLES = [['ignore', 'Ignore'], ['date', 'Date'], ['description', 'Description'], ['debit', 'Withdrawals / Debits'], ['credit', 'Deposits / Credits'], ['amount', 'Amount (signed)'], ['balance', 'Balance'], ['check', 'Check #']];
  function renderSavedMaps() {
    var maps = readMaps(), keys = Object.keys(maps);
    $('mapSaved').innerHTML = keys.length ? 'Saved mappings: ' + keys.map(function (k) { return esc(k) + ' <a href="#" data-del-map="' + esc(k) + '">remove</a>'; }).join(' \u00b7 ') : '';
  }
  function chosenMapping() {
    var sel = document.querySelector('input[name=mapLine]:checked'); if (!sel) return null;
    var c = state.mapCands[+sel.value], roles = [];
    $('mapRoles').querySelectorAll('select').forEach(function (s) { roles.push(s.value); });
    return P.buildMapping(c.segments, roles, { dateOrder: $('mapDateOrder').value });
  }
  async function applyMapping(save) {
    var m = chosenMapping(); var msg = $('mapMsg');
    if (!m) { msg.className = 'small err-t'; msg.textContent = 'Select the heading line first.'; return; }
    if (m.roles.indexOf('date') < 0 || !m.roles.some(function (r) { return r === 'amount' || r === 'debit' || r === 'credit'; })) { msg.className = 'small err-t'; msg.textContent = 'Mark at least a Date column and an Amount (or Debit/Credit) column.'; return; }
    if (save && !state.pro) { msg.className = 'small err-t'; msg.textContent = 'Saving mappings is a Pro feature \u2014 use \u201cApply once\u201d for now.'; return; }
    var f = state.mapTarget, res = P.parseStatement(f.extracted, { mapping: m, bankKey: f.bank && f.bank.key });
    if (!res.transactions.length) { msg.className = 'small err-t'; msg.textContent = 'No rows found with that mapping \u2014 check the roles and the date order.'; return; }
    Object.assign(f, res, { fileName: f.fileName, fileBase: f.fileBase, extracted: f.extracted });
    if (save) { var maps = readMaps(); maps[$('mapName').value.trim() || 'My bank'] = m; writeMaps(maps); }
    $('mapDialog').close(); buildView(); renderAll();
    status('Mapping applied' + (save ? ' and saved for next time.' : '.'));
  }

  /* ------------------------------------------------------------ events */
  function bind() {
    var dz = $('dropzone'), fi = $('fileInput');
    dz.addEventListener('click', function () { fi.click(); });
    dz.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } });
    fi.addEventListener('change', function () { handleFiles(fi.files); fi.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); }); });
    dz.addEventListener('drop', function (e) { handleFiles(e.dataTransfer.files); });
    document.addEventListener('dragover', function (e) { e.preventDefault(); }); document.addEventListener('drop', function (e) { if (!dz.contains(e.target)) { e.preventDefault(); } });
    $('btnSample').addEventListener('click', function () { loadSample('sample/sample-statement.pdf', 'sample-statement.pdf'); });
    $('btnSampleBad').addEventListener('click', function () { loadSample('sample/sample-statement-with-error.pdf', 'sample-statement-with-error.pdf'); });

    $('txBody').addEventListener('input', function (e) {
      var tr = e.target.closest('tr'); if (!tr) return;
      var t = state.view.transactions[+tr.getAttribute('data-i')], f = e.target.getAttribute('data-f');
      if (f === 'description') t.description = e.target.value;
      else if (f === 'date') { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) t.date = e.target.value; }
      else if (f === 'amount') { var c = parseMoney(e.target.value); e.target.classList.toggle('invalid', c === undefined || c === null); if (c != null) { t.amountCents = c; t.ambiguous = false; e.target.classList.toggle('neg', c < 0); } }
      if (f === 'amount') refreshChecks();
    });
    $('txBody').addEventListener('change', function (e) { if (e.target.getAttribute('data-f') === 'amount') { var tr = e.target.closest('tr'), t = state.view.transactions[+tr.getAttribute('data-i')]; e.target.value = fmt(t.amountCents); e.target.classList.remove('invalid'); } });
    $('txBody').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]'); if (!b) return;
      var i = +b.closest('tr').getAttribute('data-i'), v = state.view;
      if (b.getAttribute('data-act') === 'flip') v.transactions[i].amountCents = -v.transactions[i].amountCents; else v.transactions.splice(i, 1);
      recompute(); renderTable(); renderSummary(); renderExportState();
    });
    $('btnAddRow').addEventListener('click', function () {
      var v = state.view, last = v.transactions[v.transactions.length - 1];
      v.transactions.push({ id: 0, date: last ? last.date : (v.period && v.period.end ? pIso(v.period.end) : new Date().toISOString().slice(0, 10)), description: 'New transaction', amountCents: 0, balanceCents: null, check: null, seq: v.transactions.length });
      recompute(); renderTable(); renderSummary(); renderExportState();
      var rows = $('txBody').rows; var inp = rows[rows.length - 1] && rows[rows.length - 1].querySelector('input[data-f=description]'); if (inp) { inp.focus(); inp.select(); }
    });
    ['begInput', 'endInput'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        var c = parseMoney($(id).value); $(id).classList.toggle('invalid', c === undefined);
        if (c === undefined) return;
        state.view[id === 'begInput' ? 'beginningCents' : 'endingCents'] = c; recompute(); renderSummary(); refreshChecks();
      });
      $(id).addEventListener('blur', function () { renderSummary(); });
    });
    $('bankSelect').addEventListener('change', function () { state.exportBank = $('bankSelect').value; renderExportState(); });
    $('qboBid').addEventListener('change', function () { $('qboBidCustom').hidden = $('qboBid').value !== '__custom'; });
    $('stmtBody').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-rm-stmt]'); if (!b) return;
      state.files.splice(+b.getAttribute('data-rm-stmt'), 1);
      if (!state.files.length) { $('results').hidden = true; state.view = null; return; }
      buildView(); renderAll();
    });
    $('btnCsv').addEventListener('click', function () { doExport('csv'); });
    $('btnXlsx').addEventListener('click', function () { doExport('xlsx'); });
    $('btnQbo').addEventListener('click', function () { doExport('qbo'); });
    $('btnOfx').addEventListener('click', function () { doExport('ofx'); });
    $('btnMap').addEventListener('click', openMapping);

    // license dialog
    function openLic(e) { if (e) e.preventDefault(); $('licMsg').textContent = ''; $('licRemove').hidden = !state.pro; $('licDialog').showModal(); }
    $('licBtn').addEventListener('click', openLic); $('licLink').addEventListener('click', openLic);
    $('licActivate').addEventListener('click', activate);
    $('licRemove').addEventListener('click', function () { try { localStorage.removeItem(LS_LIC); } catch (e) { /* ignore */ } $('licInput').value = ''; $('licRemove').hidden = true; loadLicense(); $('licMsg').textContent = 'License removed from this browser.'; });

    // mapping dialog
    $('mapLines').addEventListener('change', function () {
      var sel = document.querySelector('input[name=mapLine]:checked'); if (!sel) return;
      var c = state.mapCands[+sel.value];
      $('mapRoles').innerHTML = c.segments.map(function (s, i) { return '<label>' + esc(s) + '<select>' + ROLES.map(function (r) { return '<option value="' + r[0] + '"' + (r[0] === c.guess[i] ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('') + '</select></label>'; }).join('');
    });
    $('mapApply').addEventListener('click', function () { applyMapping(false); });
    $('mapSave').addEventListener('click', function () { applyMapping(true); });
    $('mapSaved').addEventListener('click', function (e) { var a = e.target.closest('a[data-del-map]'); if (!a) return; e.preventDefault(); var m = readMaps(); delete m[a.getAttribute('data-del-map')]; writeMaps(m); renderSavedMaps(); });
  }

  /* ------------------------------------------------------------ boot */
  function boot() {
    var ph = isPlaceholder(CFG.EARLY_BIRD_URL) || isPlaceholder(CFG.STANDARD_URL);
    var sub = encodeURIComponent('LedgerLocal Pro license');
    $('buyEarly').href = isPlaceholder(CFG.EARLY_BIRD_URL) ? 'mailto:' + CFG.SUPPORT_EMAIL + '?subject=' + sub + '%20(early%20bird)' : CFG.EARLY_BIRD_URL;
    $('buyStd').href = isPlaceholder(CFG.STANDARD_URL) ? 'mailto:' + CFG.SUPPORT_EMAIL + '?subject=' + sub : CFG.STANDARD_URL;
    $('placeholderNote').hidden = !ph;
    $('priceEarly').textContent = CFG.EARLY_BIRD_PRICE; $('priceStd').textContent = CFG.STANDARD_PRICE; $('priceStd2').textContent = CFG.STANDARD_PRICE;
    ['supportLink', 'footSupport'].forEach(function (id) { var a = $(id); if (a) { a.href = 'mailto:' + CFG.SUPPORT_EMAIL; a.textContent = id === 'supportLink' ? CFG.SUPPORT_EMAIL : 'Support'; } });
    bind(); loadLicense();
    window.__LL = { state: state, handleFiles: handleFiles }; // test hook (read-only use)
  }
  boot();
})();
