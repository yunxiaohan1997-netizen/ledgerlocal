/* LedgerLocal: self-contained pure-JS .xlsx (Office Open XML) writer. No dependencies, no network.
 * Derived from the TableGrab writer; extended with named cell styles (dates, money, flagged rows, bold labels, titles),
 * several sheets, frozen header rows, autofilter and column widths. Deflate via CompressionStream (falls back to stored). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LLXlsx = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_ROWS = 1048575;

  /* ---------- zip ---------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function deflateRaw(bytes) {
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function buildZip(files, compress) {
    var enc = new TextEncoder();
    var canDeflate = compress !== false && typeof CompressionStream === 'function' && typeof Response === 'function';
    var d = new Date();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var entries = [], offset = 0, parts = [], i;
    for (i = 0; i < files.length; i++) {
      var nameB = enc.encode(files[i].name);
      var data = typeof files[i].data === 'string' ? enc.encode(files[i].data) : files[i].data;
      var method = 0, body = data;
      if (canDeflate && data.length > 64) {
        var z = await deflateRaw(data);
        if (z.length < data.length) { method = 8; body = z; }
      }
      var crc = crc32(data);
      var lh = new Uint8Array(30 + nameB.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, method, true);
      dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true); dv.setUint32(14, crc, true);
      dv.setUint32(18, body.length, true); dv.setUint32(22, data.length, true); dv.setUint16(26, nameB.length, true); dv.setUint16(28, 0, true);
      lh.set(nameB, 30);
      parts.push(lh, body);
      entries.push({ nameB: nameB, method: method, crc: crc, csize: body.length, usize: data.length, offset: offset });
      offset += lh.length + body.length;
    }
    var cdStart = offset, cdSize = 0;
    for (i = 0; i < entries.length; i++) {
      var e = entries[i];
      var ch = new Uint8Array(46 + e.nameB.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, e.method, true);
      cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, e.crc, true);
      cv.setUint32(20, e.csize, true); cv.setUint32(24, e.usize, true); cv.setUint16(28, e.nameB.length, true);
      cv.setUint32(42, e.offset, true);
      ch.set(e.nameB, 46);
      parts.push(ch); cdSize += ch.length;
    }
    var end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, cdStart, true);
    parts.push(end);
    var total = parts.reduce(function (n, p) { return n + p.length; }, 0);
    var out = new Uint8Array(total), o = 0;
    parts.forEach(function (p) { out.set(p, o); o += p.length; });
    return out;
  }


  /* ---------- xml helpers ---------- */
  function esc(s) {
    return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function colLetter(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function numStr(v) { return Number.isInteger(v) ? String(v) : String(parseFloat(v.toPrecision(15))); }
  /** Excel serial day number for a calendar date. */
  function excelDate(y, m, d) { return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000); }

  /* ---------- styles: name -> [numFmtId, fontId, fillId, borderId, alignmentXml] ---------- */
  var STYLE_DEFS = [
    ['default', 0, 0, 0, 0, ''],
    ['header', 0, 1, 2, 1, '<alignment vertical="center" wrapText="1"/>'],
    ['date', 164, 0, 0, 0, '<alignment horizontal="left"/>'],
    ['money', 165, 0, 0, 0, ''],
    ['int', 3, 0, 0, 0, ''],
    ['text', 0, 0, 0, 0, ''],
    ['wrap', 0, 0, 0, 0, '<alignment vertical="top" wrapText="1"/>'],
    ['bold', 0, 2, 0, 0, ''],
    ['boldmoney', 165, 2, 0, 0, ''],
    ['title', 0, 3, 0, 0, ''],
    ['label', 0, 2, 4, 0, ''],
    ['section', 0, 1, 2, 0, ''],
    ['flagText', 0, 0, 3, 0, ''],
    ['flagDate', 164, 0, 3, 0, '<alignment horizontal="left"/>'],
    ['flagMoney', 165, 0, 3, 0, ''],
    ['good', 0, 4, 5, 0, ''],
    ['bad', 0, 5, 3, 0, ''],
    ['note', 0, 6, 0, 0, '<alignment wrapText="1" vertical="top"/>']
  ];
  var STYLE_IDX = {};
  STYLE_DEFS.forEach(function (d, i) { STYLE_IDX[d[0]] = i; });

  function stylesXml(NS) {
    var xfs = STYLE_DEFS.map(function (d) {
      var al = d[5];
      return '<xf numFmtId="' + d[1] + '" fontId="' + d[2] + '" fillId="' + d[3] + '" borderId="0" xfId="0"' +
        (d[1] ? ' applyNumberFormat="1"' : '') + (d[2] ? ' applyFont="1"' : '') + (d[3] ? ' applyFill="1"' : '') + (al ? ' applyAlignment="1">' + al + '</xf>' : '/>');
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="' + NS + '">' +
      '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="#,##0.00;[Red]\\-#,##0.00"/></numFmts>' +
      '<fonts count="7">' +
      '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="16"/><color rgb="FF0F766E"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF166534"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF991B1B"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><i/><sz val="10"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font>' +
      '</fonts>' +
      '<fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFDE2E2"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE6F4F1"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="' + STYLE_DEFS.length + '">' + xfs + '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }

  function sheetName(name, used, idx) {
    var n = String(name || 'Sheet' + idx).replace(/[\\\/?*\[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet' + idx;
    var base = n, k = 2;
    while (used[n.toLowerCase()]) { n = base.slice(0, 28) + ' ' + k++; }
    used[n.toLowerCase()] = true;
    return n;
  }

  /** sheets: [{ name, widths?:number[], rows: Cell[][], freezeRows?:number, filterRow?:number (1-based header row to autofilter) }]
   *  Cell = null | string | number | { v: string|number, s?: styleName }.  Returns Promise<Uint8Array> (.xlsx bytes). */
  async function buildXlsx(sheets, options) {
    options = options || {};
    var used = {}, sst = [], sstIndex = Object.create(null), sstCount = 0;
    function sharedString(s) {
      sstCount++;
      if (s.length > 32767) s = s.slice(0, 32767);
      var i = sstIndex[s];
      if (i === undefined) { i = sst.length; sst.push(s); sstIndex[s] = i; }
      return i;
    }
    var sheetXmls = [], names = [];
    sheets.forEach(function (sh, si) {
      names.push(sheetName(sh.name, used, si + 1));
      var rows = (sh.rows || []).slice(0, MAX_ROWS);
      var ncols = Math.max(1, (sh.widths || []).length, rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0));
      var widths = (sh.widths || []).slice(); while (widths.length < ncols) widths.push(12);
      var xml = [];
      rows.forEach(function (row, r) {
        var rn = r + 1;
        xml.push('<row r="' + rn + '"' + (row.height ? ' ht="' + row.height + '" customHeight="1"' : '') + '>');
        for (var c = 0; c < ncols; c++) {
          var cell = row[c];
          if (cell == null || cell === '') continue;
          var v = cell, sty = 'default';
          if (typeof cell === 'object') { v = cell.v; sty = cell.s || 'default'; }
          if (v == null || v === '') { if (sty === 'default') continue; xml.push('<c r="' + colLetter(c) + rn + '" s="' + STYLE_IDX[sty] + '"/>'); continue; }
          var ref = colLetter(c) + rn, si2 = STYLE_IDX[sty] || 0;
          if (typeof v === 'number' && isFinite(v)) xml.push('<c r="' + ref + '" s="' + si2 + '"><v>' + numStr(v) + '</v></c>');
          else xml.push('<c r="' + ref + '" s="' + si2 + '" t="s"><v>' + sharedString(String(v)) + '</v></c>');
        }
        xml.push('</row>');
      });
      var lastRef = colLetter(ncols - 1) + Math.max(rows.length, 1);
      var freeze = sh.freezeRows || 0;
      var view = '<sheetViews><sheetView workbookViewId="0"' + (si === 0 ? ' tabSelected="1"' : '') + (sh.hideGrid ? ' showGridLines="0"' : '') + '>' +
        (freeze ? '<pane ySplit="' + freeze + '" topLeftCell="A' + (freeze + 1) + '" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A' + (freeze + 1) + '" sqref="A' + (freeze + 1) + '"/>' : '') + '</sheetView></sheetViews>';
      sheetXmls.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<dimension ref="A1:' + lastRef + '"/>' + view + '<sheetFormatPr defaultRowHeight="15"/>' +
        '<cols>' + widths.map(function (wd, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + wd + '" customWidth="1"/>'; }).join('') + '</cols>' +
        '<sheetData>' + xml.join('') + '</sheetData>' +
        (sh.filterRow ? '<autoFilter ref="A' + sh.filterRow + ':' + colLetter(ncols - 1) + Math.max(rows.length, sh.filterRow) + '"/>' : '') +
        '</worksheet>');
    });

    var NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    var REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    var XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    var files = [];
    files.push({ name: '[Content_Types].xml', data: XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheetXmls.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>' });
    files.push({ name: '_rels/.rels', data: XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', data: XML + '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews><sheets>' +
      names.map(function (n, i) { return '<sheet name="' + esc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetXmls.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheetXmls.length + 1) + '" Type="' + REL + '/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId' + (sheetXmls.length + 2) + '" Type="' + REL + '/sharedStrings" Target="sharedStrings.xml"/></Relationships>' });
    files.push({ name: 'xl/styles.xml', data: stylesXml(NS) });
    files.push({ name: 'xl/sharedStrings.xml', data: XML + '<sst xmlns="' + NS + '" count="' + sstCount + '" uniqueCount="' + sst.length + '">' +
      sst.map(function (s) { return '<si><t xml:space="preserve">' + esc(s) + '</t></si>'; }).join('') + '</sst>' });
    sheetXmls.forEach(function (x, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: x }); });
    return buildZip(files, options.compress);
  }

  return { buildXlsx: buildXlsx, buildZip: buildZip, crc32: crc32, excelDate: excelDate };
});
