/**
 * Dependency-free XLSX / ZIP / CSV engine for Cloudflare Workers.
 *
 * Why hand-rolled: Workers have no filesystem and we want no native deps.
 * ZIP read uses the Web `DecompressionStream('deflate-raw')` (available in
 * Workers) for deflated entries; ZIP write uses STORE (method 0), which Excel
 * accepts. XLSX is read/written as its underlying ZIP+XML parts directly.
 */
import { enc, dec } from './core.js';

// =====================================================================
// CRC32
// =====================================================================
let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}
function crc32(buf) {
  const t = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// =====================================================================
// compression helpers (Web Streams)
// =====================================================================
async function inflateRaw(data) {
  const ds = new DecompressionStream('deflate-raw');
  const s = new Blob([data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function deflateRaw(data) {
  const cs = new CompressionStream('deflate-raw');
  const s = new Blob([data]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// =====================================================================
// ZIP write (STORE)
// =====================================================================
export function zipCreate(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = f.data instanceof Uint8Array ? f.data : enc.encode(String(f.data));
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // UTF-8
    dv.setUint16(8, 0, true); // store
    dv.setUint16(10, dosTime, true);
    dv.setUint16(12, dosDate, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);
    offset += local.length + data.length;
  }

  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  for (const c of central) { out.set(c, p); p += c.length; }
  out.set(end, p);
  return out;
}

// =====================================================================
// ZIP read
// =====================================================================
/** Order-preserving entry list (duplicate names kept, unlike zipRead's Map). */
export async function zipReadEntries(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // find End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 66000; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid ZIP: EOCD not found');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Invalid ZIP: bad central header');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    // local header
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    entries.push({ name, bytes: method === 0 ? new Uint8Array(raw) : await inflateRaw(raw) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function zipRead(buf) {
  const files = new Map();
  for (const e of await zipReadEntries(buf)) files.set(e.name, e.bytes);
  return files;
}

// =====================================================================
// XML helpers
// =====================================================================
function xmlEscape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}
function xmlUnescape(s) {
  return String(s ?? '').replace(/&(?:amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-fA-F]+));/g, (m, d, h) => {
    if (d) return String.fromCodePoint(parseInt(d, 10));
    if (h) return String.fromCodePoint(parseInt(h, 16));
    return { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }[m];
  });
}
function colName(n) {
  let s = '';
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// =====================================================================
// XLSX write
// =====================================================================

// Fixed style registry emitted in styles.xml. Plain scalar cells use style 0,
// so every existing caller keeps byte-compatible behaviour. Cells may be given
// as { v, s } where s is one of these indices.
export const XLSX_STYLE = {
  DEFAULT: 0,   // plain
  HEADER: 1,    // bold, centered, bordered, header fill (wrap)
  TEXT: 2,      // left-aligned, bordered
  CENTER: 3,    // centered, bordered
  HALFDAY: 4,   // centered, bordered, gray fill (DepEd half-day shading)
  ABSENT: 5,    // centered, bordered, light-red fill
  TOTALS: 6,    // bold, centered, bordered
  TITLE: 7,     // bold 14pt
  LABEL: 8,     // bold, no border
  META: 9,      // plain, no border
  TOTALSFILL: 10, // bold, centered, bordered, light-yellow fill (subtotal rows)
};

function stylesXml() {
  const fonts = [
    '<font><sz val="11"/><name val="Calibri"/></font>',                 // 0 default
    '<font><b/><sz val="11"/><name val="Calibri"/></font>',             // 1 bold
    '<font><b/><sz val="14"/><name val="Calibri"/></font>',             // 2 title
  ];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',                  // 0 none
    '<fill><patternFill patternType="gray125"/></fill>',                // 1 gray125
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill>', // 2 header
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/></patternFill></fill>', // 3 half-day
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFCE4E4"/></patternFill></fill>', // 4 absent
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill>', // 5 subtotal
  ];
  const borders = [
    '<border/>',                                                        // 0 none
    '<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border>', // 1 thin
  ];
  const xf = (font, fill, border, align) =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${font ? ' applyFont="1"' : ''}${align ? ' applyAlignment="1"' : ''}>${align || ''}</xf>`;
  const center = '<alignment horizontal="center" vertical="center" wrapText="1"/>';
  const left = '<alignment horizontal="left" vertical="center"/>';
  const cellXfs = [
    xf(0, 0, 0, ''),                        // 0 DEFAULT
    xf(1, 2, 1, center),                    // 1 HEADER
    xf(0, 0, 1, left),                      // 2 TEXT
    xf(0, 0, 1, center),                    // 3 CENTER
    xf(0, 3, 1, center),                    // 4 HALFDAY
    xf(0, 4, 1, center),                    // 5 ABSENT
    xf(1, 0, 1, center),                    // 6 TOTALS
    xf(2, 0, 0, left),                      // 7 TITLE
    xf(1, 0, 0, left),                      // 8 LABEL
    xf(0, 0, 0, left),                      // 9 META
    xf(1, 5, 1, center),                    // 10 TOTALSFILL
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${cellXfs.length}">${cellXfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

export function xlsxWrite(sheets) {
  const sheetXml = sheets.map((sh) => {
    // Optional per-column widths: cols = [6, 32, 16, ...] or [{ width: 6 }, ...]
    let colsXml = '';
    if (Array.isArray(sh.cols) && sh.cols.length) {
      const entries = sh.cols.map((c, i) => {
        const w = typeof c === 'object' && c !== null ? Number(c.width) : Number(c);
        if (!Number.isFinite(w) || w <= 0) return '';
        return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
      }).filter(Boolean);
      if (entries.length) colsXml = `<cols>${entries.join('')}</cols>`;
    }
    const rows = sh.rows.map((row, ri) => {
      const cells = row.map((val, ci) => {
        const ref = `${colName(ci)}${ri + 1}`;
        // Cell objects: { v, s } where s indexes the style registry.
        let style = 0;
        if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
          style = Number(val.s) || 0;
          val = val.v;
        }
        const sAttr = style > 0 ? ` s="${style}"` : '';
        if (val === null || val === undefined || val === '') return style > 0 ? `<c r="${ref}"${sAttr}/>` : '';
        const num = typeof val === 'number' ? val : (/^-?\d+(\.\d+)?$/.test(String(val)) ? Number(val) : null);
        if (num !== null && String(val).trim() !== '' && !/^0\d/.test(String(val))) {
          return `<c r="${ref}"${sAttr}><v>${num}</v></c>`;
        }
        return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`;
      }).join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${colsXml}<sheetData>${rows}</sheetData></worksheet>`;
  });

  const sheetEntries = sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode(sheetXml[i]) }));
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sh, i) => `<sheet name="${xmlEscape(sh.name || `Sheet${i + 1}`)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((sh, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((sh, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const styles = stylesXml();

  return zipCreate([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rootRels) },
    { name: 'xl/workbook.xml', data: enc.encode(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
    { name: 'xl/styles.xml', data: enc.encode(styles) },
    ...sheetEntries,
  ]);
}

// =====================================================================
// XLSX read
// =====================================================================
export async function xlsxRead(buf) {
  const files = await zipRead(buf);
  const text = (name) => (files.get(name) ? dec.decode(files.get(name)) : null);

  // shared strings
  const shared = [];
  const ss = text('xl/sharedStrings.xml');
  if (ss) {
    for (const m of ss.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)) {
      const parts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => xmlUnescape(x[1]));
      shared.push(parts.join(''));
    }
  }

  const wb = text('xl/workbook.xml') || '';
  const relsXml = text('xl/_rels/workbook.xml.rels') || '';
  const relMap = {};
  for (const m of relsXml.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/>/g)) relMap[m[1]] = m[2].replace(/^\/?xl\//, '').replace(/^\//, '');
  const sheets = [];
  for (const m of wb.matchAll(/<sheet[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"[^>]*\/>/g)) {
    sheets.push({ name: xmlUnescape(m[1]), target: relMap[m[2]] || 'worksheets/sheet1.xml' });
  }
  if (!sheets.length) sheets.push({ name: 'Sheet1', target: 'worksheets/sheet1.xml' });

  const out = [];
  for (const sh of sheets) {
    const path = 'xl/' + sh.target.replace(/^\/?xl\//, '');
    const xml = text(path) || text('xl/worksheets/sheet1.xml') || '';
    const rows = [];
    // NOTE: cells with a style but no value are written self-closing
    // (`<c r="B7" s="23"/>`). A naive `<c[^>]*>...</c>` scan swallows the
    // following cell, shifting every value in the row — which corrupted
    // imports of real Excel files. Handle both forms explicitly.
    for (const rm of xml.matchAll(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g)) {
      const row = [];
      for (const cm of rm[0].matchAll(/<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g)) {
        const attrs = cm[1] !== undefined ? cm[1] : cm[2];
        const body = cm[1] !== undefined ? '' : cm[3];
        const refM = /r="([A-Z]+)\d+"/.exec(attrs);
        const idx = refM ? colIndex(refM[1]) : row.length;
        const t = /t="([^"]+)"/.exec(attrs)?.[1];
        let val = '';
        if (t === 'inlineStr') {
          val = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => xmlUnescape(x[1])).join('');
        } else if (t === 's') {
          const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
          val = vm ? (shared[parseInt(vm[1], 10)] ?? '') : '';
        } else {
          const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
          val = vm ? xmlUnescape(vm[1]) : '';
        }
        while (row.length < idx) row.push('');
        row[idx] = val;
      }
      rows.push(row);
    }
    out.push({ name: sh.name, rows });
  }
  return out;
}

// =====================================================================
// CSV parse (RFC-4180-ish, handles quotes + embedded newlines)
// =====================================================================
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', i = 0, inQ = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  while (i < text.length) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}
