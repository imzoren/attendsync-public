/**
 * AttendSync — template-driven XLSX generation for SF2 / SF4.
 *
 * The official DepEd workbooks (backend/excel/templates/*.xls) are embedded as
 * .xlsx at build time (see tools/build-xlsx-templates.php + xlsx-templates.js).
 * This module opens that real template, fills ONLY the dynamic regions, and
 * re-packages it — so the exported workbook keeps the official worksheet name,
 * header/footer labels, guidelines text, merged cells, column widths, row
 * heights, cell styles, page setup and margins, instead of imitating them.
 *
 * Design notes
 *  - Sheet XML is manipulated as text: the template's `<sheetData>` rows are
 *    parsed into a light model, columns are addressed by index, and the sheet is
 *    re-serialised. Everything outside `<sheetData>`/`/`<mergeCells>` is passed
 *    through byte-for-byte (page setup, protection, print options, theme, ...).
 *  - New cell values are written as inline strings, so sharedStrings.xml is
 *    never touched and template strings stay valid.
 *  - Attendance marks follow the template's own legend (row 51 of SF2):
 *      Present / No Record -> blank, Absent -> "X",
 *      Late / Excused -> upper shading, Half-Day -> lower shading.
 *    A dependency-free Worker cannot emit the template's PNG triangle overlays,
 *    so shading is expressed as a solid grey fill (documented limitation).
 *  - Only cells that already exist in the template are styled by reference; new
 *    fills are appended to styles.xml without shifting existing style ids.
 */
import { zipRead, zipCreate } from './xlsx.js';
import { enc, dec } from './core.js';
import { SF2_TEMPLATE_B64, SF4_TEMPLATE_B64 } from './xlsx-templates.js';
import { TRI_UPPER_B64, TRI_LOWER_B64 } from './triangle-assets.js';

// =====================================================================
// small helpers
// =====================================================================
function b64bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function colName(n) {
  let s = ''; n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function colIdxRef(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
function xmlEscape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}
function splitTag(xml, tag) {
  const i = xml.indexOf('<' + tag);
  if (i < 0) return null;
  const gt = xml.indexOf('>', i);
  const openTag = xml.slice(i, gt + 1);
  const close = '</' + tag + '>';
  const c = xml.indexOf(close, gt);
  if (c < 0) return null;
  return { pre: xml.slice(0, i), openTag, inner: xml.slice(gt + 1, c), post: xml.slice(c + close.length), close };
}
function refWith(part, inner, count) {
  const open = count === null || count === undefined ? part.openTag : part.openTag.replace(/count="\d+"/, `count="${count}"`);
  return part.pre + open + inner + part.close + part.post;
}

// =====================================================================
// sheet model
// =====================================================================
function parseCells(inner) {
  const cells = [];
  const re = /<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g;
  let m;
  while ((m = re.exec(inner))) {
    const tag = m[0];
    const selfClose = tag.endsWith('/>');
    const oi = tag.indexOf('>');
    const attrs = tag.slice(2, selfClose ? tag.length - 2 : oi);
    const body = selfClose ? '' : tag.slice(oi + 1, tag.length - 4);
    const ref = /r="([A-Z]+)\d+"/.exec(attrs);
    const s = /s="(\d+)"/.exec(attrs);
    const t = /t="([^"]+)"/.exec(attrs);
    cells.push({ col: ref ? colIdxRef(ref[1]) : cells.length, s: s ? Number(s[1]) : 0, t: t ? t[1] : null, body });
  }
  return cells;
}

function parseSheetXml(xml) {
  const sdOpen = '<sheetData>';
  const sdClose = '</sheetData>';
  const s = xml.indexOf(sdOpen);
  const e = xml.indexOf(sdClose);
  if (s < 0 || e < 0) throw new Error('template sheet has no <sheetData>');
  const head = xml.slice(0, s);
  const body = xml.slice(s + sdOpen.length, e);
  let tail = xml.slice(e + sdClose.length);

  // pull the <mergeCells> block out of the tail so we can regenerate it
  let tailBefore = tail, tailAfter = '', mergeBlock = null;
  const mi = tail.indexOf('<mergeCells');
  if (mi >= 0) {
    const c = tail.indexOf('</mergeCells>', mi);
    const end = c >= 0 ? c + '</mergeCells>'.length : tail.indexOf('/>', mi) + 2;
    tailBefore = tail.slice(0, mi);
    tailAfter = tail.slice(end);
    mergeBlock = tail.slice(mi, end);
  }

  const rows = [];
  const rowRe = /<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(body))) {
    const tag = rm[0];
    const selfClose = tag.endsWith('/>');
    const oi = tag.indexOf('>');
    let attrs = tag.slice(4, selfClose ? tag.length - 2 : oi); // after '<row'
    let hidden = false;
    if (/hidden="1"/.test(attrs)) { hidden = true; attrs = attrs.replace(/\s*hidden="1"/, ''); }
    const htM = /ht="([\d.]+)"/.exec(attrs);
    const ht = htM ? Number(htM[1]) : null;
    const inner = selfClose ? '' : tag.slice(oi + 1, tag.length - 6);
    attrs = attrs.replace(/\s*r="\d+"/, '');
    rows.push({ attrs, hidden, cells: parseCells(inner), ht });
  }

  const merges = [];
  if (mergeBlock) {
    for (const mm of mergeBlock.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
      merges.push({ c1: colIdxRef(mm[1]), r1: Number(mm[2]), c2: colIdxRef(mm[3]), r2: Number(mm[4]) });
    }
  }

  // Column widths live in <cols> inside `head`; row heights are per-row `ht=".."`
  const cols = [];
  const colsBlock = /<cols>([\s\S]*?)<\/cols>/.exec(head);
  if (colsBlock) {
    for (const cm of colsBlock[1].matchAll(/<col\b[^>]*\/>/g)) {
      const min = /min="(\d+)"/.exec(cm[0]);
      const max = /max="(\d+)"/.exec(cm[0]);
      const w = /width="([\d.]+)"/.exec(cm[0]);
      if (!min || !max || !w) continue;
      for (let i = Number(min[1]) - 1; i <= Number(max[1]) - 1; i++) cols[i] = Number(w[1]);
    }
  }
  return { head, tailBefore, tailAfter, rows, merges, cols };
}

function cellXml(c, rowNum) {
  const ref = colName(c.col) + rowNum;
  let attrs = ` r="${ref}"`;
  if (c.s) attrs += ` s="${c.s}"`;
  if (c.t) attrs += ` t="${c.t}"`;
  if (!c.body) return `<c${attrs}/>`;
  return `<c${attrs}>${c.body}</c>`;
}
function rowXml(row, num) {
  const open = `<row r="${num}"${row.attrs}${row.hidden ? ' hidden="1"' : ''}>`;
  return open + row.cells.map((c) => cellXml(c, num)).join('') + '</row>';
}
function serializeSheet(model, merges) {
  const rowsXml = model.rows.map((r, i) => rowXml(r, i + 1)).join('');
  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${colName(m.c1)}${m.r1}:${colName(m.c2)}${m.r2}"/>`).join('')}</mergeCells>`
    : '';
  return model.head + '<sheetData>' + rowsXml + '</sheetData>' + model.tailBefore + mergeXml + model.tailAfter;
}

// --- row/cell editing ---------------------------------------------------
function rowOf(model, rowNum) { return model.rows[rowNum - 1]; }
function cloneRow(row) { return { attrs: row.attrs, hidden: row.hidden, ht: row.ht, cells: row.cells.map((c) => ({ ...c })) }; }

/** Remove one attribute from a row's attribute string (name must match exactly). */
function stripAttr(attrs, name) {
  return attrs.replace(new RegExp(`(^|\\s)${name}="[^"]*"`, 'g'), '');
}
/** Hide an unused template row (kept so the form's grid geometry is intact). */
function hideRow(row) {
  row.hidden = true;
  row.attrs = ` customHeight="1" ht="0"` + stripAttr(stripAttr(row.attrs, 'ht'), 'customHeight');
}

function cellAt(row, col) { return row.cells.find((c) => c.col === col); }

/** Set a value. `style` (optional) overrides the cell's style id. */
function setValue(row, col, value, style) {
  let cell = cellAt(row, col);
  if (!cell) {
    cell = { col, s: 0, t: null, body: '' };
    row.cells.push(cell);
    row.cells.sort((a, b) => a.col - b.col);
  }
  if (style !== undefined && style !== null) cell.s = style;
  if (value === null || value === undefined || value === '') { cell.t = null; cell.body = ''; return cell; }
  if (typeof value === 'number' && Number.isFinite(value)) {
    cell.t = null; cell.body = `<v>${value}</v>`; return cell;
  }
  cell.t = 'inlineStr';
  cell.body = `<is><t xml:space="preserve">${xmlEscape(value)}</t></is>`;
  return cell;
}
/**
 * Write an absent-day 'X' using the TEMPLATE cell's own style id (font,
 * alignment). The legacy PHP generator suppresses the font for 'X' cells
 * (formula-level Arial 9 absent stamp may be absent from the original
 * template entirely — see sf2_excel_generator.php's `$visual['mark'] = 'X'`
 * branch which applies `X` with the TEMPLATE style id, not a custom font).
 */
function setAbsentX(row, col) {
  let cell = cellAt(row, col);
  if (!cell) {
    cell = { col, s: 0, t: null, body: '' };
    row.cells.push(cell);
    row.cells.sort((a, b) => a.col - b.col);
  }
  cell.t = 'inlineStr';
  cell.body = `<is><t xml:space="preserve">X</t></is>`;
  return cell;
}
function setFill(row, col, styleId) {
  let cell = cellAt(row, col);
  if (!cell) { cell = { col, s: 0, t: null, body: '' }; row.cells.push(cell); row.cells.sort((a, b) => a.col - b.col); }
  cell.s = styleId;
}

// =====================================================================
// styles.xml — append shaded variants of an existing cell style
// =====================================================================
const FILL_COLORS = {
  late: 'FFD9D9D9',
  excused: 'FFD9D9D9',
  halfday: 'FFA6A6A6',
};

function makeStyleExtender(stylesXml) {
  const fillsPart = splitTag(stylesXml, 'fills');
  const xfsPart = splitTag(stylesXml, 'cellXfs');
  if (!fillsPart || !xfsPart) return { styleFor: (s) => s, xml: () => stylesXml };

  const fillEls = fillsPart.inner.match(/<fill>[\s\S]*?<\/fill>|<fill\/>/g) || [];
  const xfEls = xfsPart.inner.match(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g) || [];
  const cache = new Map();
  let mutated = false;

  function styleFor(baseIdx, key) {
    const color = FILL_COLORS[key];
    if (!color) return baseIdx;
    const ck = `${baseIdx}|${key}`;
    if (cache.has(ck)) return cache.get(ck);
    const base = xfEls[baseIdx];
    if (!base) return baseIdx;
    mutated = true;
    const fillIdx = fillEls.length;
    fillEls.push(`<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`);
    let xf = base;
    if (/fillId="\d+"/.test(xf)) xf = xf.replace(/fillId="\d+"/, `fillId="${fillIdx}"`);
    else xf = xf.replace(/<xf\b/, `<xf fillId="${fillIdx}"`);
    if (/applyFill="\d"/.test(xf)) xf = xf.replace(/applyFill="\d"/, 'applyFill="1"');
    else xf = xf.replace(/<xf\b/, '<xf applyFill="1"');
    const xfIdx = xfEls.length;
    xfEls.push(xf);
    cache.set(ck, xfIdx);
    return xfIdx;
  }

  return {
    styleFor,
    xml: () => {
      if (!mutated) return stylesXml;
      let out = stylesXml;
      out = refWith(outParts(out, 'fills'), fillEls.join(''), fillEls.length);
      out = refWith(outParts(out, 'cellXfs'), xfEls.join(''), xfEls.length);
      return out;
    },
  };
}
function outParts(xml, tag) { return splitTag(xml, tag); }

// =====================================================================
// template open / package
// =====================================================================
async function openTemplate(b64) {
  const files = await zipRead(b64bytes(b64));
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const sheetXml = dec.decode(files.get(sheetPath));
  return { files, sheetPath, sheetXml };
}

function repackage(files, sheetPath, sheetXml, stylesXml) {
  const order = [];
  const data = new Map();
  for (const [name] of files) order.push(name);
  data.set(sheetPath, enc.encode(sheetXml));
  if (stylesXml !== null) data.set('xl/styles.xml', enc.encode(stylesXml));
  const out = [];
  for (const name of order) {
    if (data.has(name)) { out.push({ name, data: data.get(name) }); data.delete(name); }
    else out.push({ name, data: files.get(name) });
  }
  for (const [name, d] of data) out.push({ name, data: d });
  return zipCreate(out);
}

// =====================================================================
// SF2 triangle overlays (official DepEd half-shading)
// =====================================================================
//
// The legacy PHP generator embeds two 120x100 PNG triangles as XLSX
// drawings anchored to the day cell: `tri_upper.png` for Late/Excused
// (upper-half shading) and `tri_lower.png` for Half-Day (lower-half
// shading). This re-creates that embedding with a twoCellAnchor so the
// shaded half of the merged day cell matches the official form exactly.
// `editAs="oneCell"` keeps the triangle at its computed pixel size
// instead of stretching with the cell.
const EMU_PER_PX = 9525;

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function colWidthPx(cols, colIdx) {
  const w = cols[colIdx] || 2.85546875;
  let widthPx = Math.round(w * 7 + 5);
  if (widthPx < 18) widthPx = 26;
  widthPx = Math.max(22, widthPx - 1);
  return widthPx;
}

function rowHeightPx(rows, rowIdx) {
  const ht = rows[rowIdx - 1]?.ht;
  let pt = ht && ht > 0 ? ht : 20.1;
  let px = Math.round(pt * 96 / 72);
  if (px < 20) px = 27;
  px = Math.max(20, px - 1);
  return px;
}

async function applyDrawings(files, sheetPath, sheetXml, overlays, cols, rows, dataRowMerges) {
  if (!overlays || !overlays.length) return { files, sheetXml };

  // merged-cell partner lookup (start col -> end col) for the data rows
  const mergeEnd = new Map();
  for (const dm of dataRowMerges) mergeEnd.set(dm.c1, dm.c2);

  const mediaUpper = b64ToUint8(TRI_UPPER_B64);
  const mediaLower = b64ToUint8(TRI_LOWER_B64);

  // Build anchors
  const anchors = [];
  let rId = 1;
  const upperRid = 'rId1', lowerRid = 'rId2';
  let picId = 1;
  for (const ov of overlays) {
    const fromCol = ov.col;
    const fromRow = ov.row - 1; // 0-based
    const span = (mergeEnd.get(fromCol) ?? fromCol) - fromCol + 1;
    const toCol = fromCol + span;
    const toRow = fromRow + 1;
    const isUpper = ov.half === 'upper';
    const mediaRid = isUpper ? upperRid : lowerRid;
    const name = isUpper ? 'tri_upper' : 'tri_lower';
    const widthPx = Math.max(22, colWidthPx(cols, fromCol) * (span || 1) - 1);
    const heightPx = rowHeightPx(rows, ov.row);

    // PhpSpreadsheet computes the merged-cell width as the sum of both
    // column widths; mirror that here.
    let colWidth = cols[fromCol] || 2.85546875;
    const partner = mergeEnd.get(fromCol);
    if (partner !== undefined) {
      colWidth += (cols[partner] || 2);
    }
    let widthPx2 = Math.round(colWidth * 7 + 5);
    if (widthPx2 < 18) widthPx2 = 26;
    widthPx2 = Math.max(22, widthPx2 - 1);

    const cx = widthPx2 * EMU_PER_PX;
    const cy = heightPx * EMU_PER_PX;

    anchors.push(
      `<xdr:twoCellAnchor editAs="oneCell">` +
      `<xdr:from><xdr:col>${fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
      `<xdr:to><xdr:col>${toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
      `<xdr:pic>` +
      `<xdr:nvPicPr><xdr:cNvPr id="${picId}" name="${name}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
      `<xdr:blipFill><a:blip r:embed="${mediaRid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
      `<xdr:spPr><a:xfrm><a:off x="1" y="1"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></xdr:spPr>` +
      `</xdr:pic>` +
      `<xdr:clientData/>` +
      `</xdr:twoCellAnchor>`,
    );
    picId++;
  }

  const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join('')}</xdr:wsDr>`;

  const drawingRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/tri_upper.png"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/tri_lower.png"/></Relationships>`;

  // Assign a fresh rId for the drawing relationship in sheet1.xml.rels
  const sheetRelsName = 'xl/worksheets/_rels/sheet1.xml.rels';
  let sheetRels = files.get(sheetRelsName) ? dec.decode(files.get(sheetRelsName)) : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;
  const existingIds = [...sheetRels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
  const nextId = existingIds.length ? Math.max(...existingIds) + 1 : 1;
  const drawingRid = `rId${nextId}`;
  const drawingRelType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
  const relEntry = `<Relationship Id="${drawingRid}" Type="${drawingRelType}" Target="../drawings/drawing1.xml"/>`;
  if (sheetRels.includes('</Relationships>')) {
    sheetRels = sheetRels.replace('</Relationships>', relEntry + '</Relationships>');
  } else {
    // self-closing <Relationships .../>
    sheetRels = sheetRels.replace(/\/>\s*$/, `>${relEntry}</Relationships>`);
  }
  files.set(sheetRelsName, enc.encode(sheetRels));

  // Patch sheet1.xml: append <drawing/> before </worksheet>
  const newSheetXml = sheetXml.replace('</worksheet>', `<drawing r:id="${drawingRid}"/></worksheet>`);

  // Add the new parts to the package
  files.set('xl/drawings/drawing1.xml', enc.encode(drawingXml));
  files.set('xl/drawings/_rels/drawing1.xml.rels', enc.encode(drawingRels));
  files.set('xl/media/tri_upper.png', mediaUpper);
  files.set('xl/media/tri_lower.png', mediaLower);

  // Patch [Content_Types].xml to declare the PNG default + drawing override
  const ctName = '[Content_Types].xml';
  let ct = files.get(ctName) ? dec.decode(files.get(ctName)) : '';
  if (ct) {
    if (!/Extension="png"/.test(ct)) {
      ct = ct.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
    }
    if (!/PartName="\/xl\/drawings\/drawing1.xml"/.test(ct)) {
      ct = ct.replace('</Types>', '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>');
    }
    files.set(ctName, enc.encode(ct));
  }

  return { files, sheetXml: newSheetXml };
}

// =====================================================================
// SF2
// =====================================================================
const SF2_DATA_START = 8;
const SF2_FOOTER_ROW = 50;
const SF2_LAST_ROW = 82;
const SF2_DAY_COLUMNS = {
  1: { 1: 'F', 2: 'H', 3: 'I', 4: 'J', 5: 'K' },
  2: { 1: 'L', 2: 'N', 3: 'O', 4: 'P', 5: 'Q' },
  3: { 1: 'R', 2: 'T', 3: 'U', 4: 'V', 5: 'X' },
  4: { 1: 'Z', 2: 'AB', 3: 'AC', 4: 'AD', 5: 'AE' },
  5: { 1: 'AF', 2: 'AG', 3: 'AI', 4: 'AJ', 5: 'AK' },
};
const PRESENTISH = new Set(['Present', 'Late', 'Half-Day']);
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const YEAR_LEVEL = { 7: 'Year I', 8: 'Year II', 9: 'Year III', 10: 'Year IV', 11: 'Year V', 12: 'Year VI' };

/** ISO weekday (1=Mon .. 7=Sun) for a YYYY-MM-DD string. */
function isoDow(date) {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)));
  const g = d.getUTCDay();
  return g === 0 ? 7 : g;
}
/**
 * Map a calendar day to the template's fixed 5 week-blocks (each block holds
 * Mon..Fri, see SF2_DAY_COLUMNS). Matches the authoritative PHP/reference
 * sf2DayColumn mapping exactly:
 *   dow  = (($day + $firstDow - 2) % 7) + 1  (1=Mon..7=Sun)
 *   week = (int)ceil(($day + $firstDow - 1) / 7)
 * Sat/Sun and week < 1 || week > 5 are unmappable in the official 5-block
 * template (do not fabricate columns).
 */
function dayColumn(day, firstDow) {
  const dow = ((day + firstDow - 2) % 7) + 1;
  if (dow > 5) return null;                       // Sat/Sun: not a school weekday column
  const week = Math.ceil((day + firstDow - 1) / 7);
  if (week < 1 || week > 5) return null;
  return SF2_DAY_COLUMNS[week]?.[dow] ?? null;
}
function monthFirstDow(year, month) {
  return isoDow(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`);
}

function sf2Name(s) {
  // Matches the legacy PHP SF2 generator exactly: full_name if present,
  // otherwise "Last, First Middlename" (full middle name, no abbreviation).
  if (String(s.full_name || '').trim()) return String(s.full_name).trim();
  const ln = String(s.last_name || '').trim();
  const fn = String(s.first_name || '').trim();
  const mn = String(s.middle_name || '').trim();
  if (ln || fn) return `${ln}, ${fn}${mn ? ' ' + mn : ''}`.trim();
  if (s.student_id) return s.student_id;
  return '';
}

/**
 * @param {object} input
 *   month, year, grade, section, schoolYear, monthName
 *   dates: ['YYYY-MM-DD', ...]  school days, chronological
 *   students: [{ student:{last_name,first_name,middle_name,gender}, cells:{date:status} }]
 *   schoolName, schoolId, adviser, principal
 */
export async function renderSf2(input) {
  const { files, sheetPath, sheetXml } = await openTemplate(SF2_TEMPLATE_B64);
  const stylesXml = dec.decode(files.get('xl/styles.xml'));
  const model = parseSheetXml(sheetXml);

  const isG = (r, g) => String(r.student.gender || '').toLowerCase() === g;
  const male = input.students.filter((r) => isG(r, 'male'));
  const female = input.students.filter((r) => isG(r, 'female'));
  const others = input.students.filter((r) => !isG(r, 'male') && !isG(r, 'female'));

  // ---- row budget (template ships 42 data rows: 8..49) ----
  const available = SF2_FOOTER_ROW - SF2_DATA_START; // 42
  const blocks = [];
  if (male.length) blocks.push({ label: 'MALE TOTAL Per Day', list: male });
  if (female.length) blocks.push({ label: 'FEMALE TOTAL Per Day', list: female });
  if (others.length) blocks.push({ label: 'TOTAL (Gender Not Specified)', list: others, unspecified: true });
  const needed = input.students.length + blocks.length + 2; // + COMBINED TOTAL + Total for the Month
  const insert = Math.max(0, needed - available);
  if (insert > 0) {
    const proto = model.rows[SF2_DATA_START - 1];
    for (let k = 0; k < insert; k++) model.rows.splice(SF2_FOOTER_ROW - 1, 0, cloneRow(proto));
  }
  const footer = SF2_FOOTER_ROW + insert;   // shifted footer row number
  const dataSlots = available + insert;

  // ---- merges: keep static ones (shift footer refs), regenerate data rows ----
  const dataRowMerges = model.merges.filter((m) => m.r1 === SF2_DATA_START).map((m) => ({ c1: m.c1, c2: m.c2 }));
  const merges = [];
  for (const m of model.merges) {
    if (m.r1 >= SF2_DATA_START && m.r1 < SF2_FOOTER_ROW) continue;
    if (m.r1 >= SF2_FOOTER_ROW) merges.push({ c1: m.c1, r1: m.r1 + insert, c2: m.c2, r2: m.r2 + insert });
    else merges.push(m);
  }

  // ---- header ----
  const h = (n) => rowOf(model, n);
  setValue(h(3), colIdxRef('F'), input.schoolId || '');
  setValue(h(3), colIdxRef('M'), input.schoolYear || '');
  setValue(h(3), colIdxRef('AA'), input.monthName || MONTH_NAMES[(input.month || 1) - 1]);
  setValue(h(4), colIdxRef('F'), input.schoolName || '');
  const yl = YEAR_LEVEL[parseInt(input.grade, 10)];
  setValue(h(4), colIdxRef('AA'), `Grade ${input.grade || ''}${yl ? ` (${yl})` : ''}`);
  setValue(h(4), colIdxRef('AM'), input.section || '');

  // ---- day-number row 6 (weekday letters already live in row 7) ----
  const firstDow = monthFirstDow(input.year, input.month);
  const dayCols = {};   // date -> column letters
  const row6 = h(6);
  for (const date of input.dates) {
    const day = parseInt(date.slice(8), 10);
    const col = dayColumn(day, firstDow);
    if (!col) continue;
    dayCols[date] = col;
    setValue(row6, colIdxRef(col), day);
  }

  // ---- data rows: Male, Female, (Unspecified) with per-block totals ----
  let rowNum = SF2_DATA_START;
  let studentNo = 0;
  const dayPresentAll = {}; for (const d of input.dates) dayPresentAll[d] = 0;
  let grandP = 0, grandA = 0;
  // Triangle overlays for Late/Excused (upper) and Half-Day (lower) — these
  // are the official SF2 half-shading treatment, drawn as PNGs anchored to
  // the merged day cell (matches the legacy PHP generator's post-process).
  const overlays = [];

  const writeStudent = (rec) => {
    const row = rowOf(model, rowNum);
    studentNo++;
    setValue(row, 0, studentNo);
    setValue(row, colIdxRef('C'), sf2Name(rec.student));
    let p = 0, a = 0;
    for (const date of input.dates) {
      const col = dayCols[date];
      if (!col) continue;
      const status = rec.cells[date] || 'No Record';
      if (status === 'Absent') {
        // Template style id (font/alignment) preserved from the original
        // form; PHP also centered a stamp font here, but the template's own
        // day-cell style is the authoritative styling for the output.
        setAbsentX(row, colIdxRef(col));
        a++;
      } else if (status === 'Late' || status === 'Excused' || status === 'Half-Day') {
        // official half-shading via triangle overlay (no solid fill — the
        // triangle IS the mark, matching the official form exactly)
        overlays.push({ col: colIdxRef(col), row: rowNum, half: status === 'Half-Day' ? 'lower' : 'upper' });
      } else {
        setValue(row, colIdxRef(col), '');
      }
      if (PRESENTISH.has(status)) { p++; dayPresentAll[date]++; }
    }
    setValue(row, colIdxRef('AM'), a);
    setValue(row, colIdxRef('AO'), p);
    rowNum++;
    return { p, a };
  };

  const writeTotals = (label, count, perDay, totalA, totalP) => {
    const row = rowOf(model, rowNum);
    setValue(row, 0, count);
    setValue(row, colIdxRef('C'), label);
    for (const date of input.dates) {
      const col = dayCols[date];
      if (!col) continue;
      const v = perDay[date] || 0;
      if (v > 0) setValue(row, colIdxRef(col), v);
    }
    setValue(row, colIdxRef('AM'), totalA);
    setValue(row, colIdxRef('AO'), totalP);
    rowNum++;
  };

  for (const block of blocks) {
    const perDay = {}; for (const d of input.dates) perDay[d] = 0;
    let bp = 0, ba = 0;
    for (const rec of block.list) {
      const { p, a } = writeStudent(rec);
      bp += p; ba += a;
      for (const date of input.dates) {
        const st = rec.cells[date] || 'No Record';
        if (PRESENTISH.has(st)) perDay[date]++;
      }
    }
    writeTotals(block.label, block.list.length, perDay, ba, bp);
    grandP += bp; grandA += ba;
  }

  writeTotals('COMBINED TOTAL Per Day', input.students.length, dayPresentAll, grandA, grandP);
  {
    const row = rowOf(model, rowNum);
    setValue(row, 0, '');
    setValue(row, colIdxRef('C'), 'Total for the Month');
    setValue(row, colIdxRef('AM'), grandA);
    setValue(row, colIdxRef('AO'), grandP);
    rowNum++;
  }
  const lastUsedRow = rowNum - 1;

  // hide unused data rows (official form keeps the rows, we just don't show them)
  for (let r = rowNum; r < footer; r++) {
    const row = rowOf(model, r);
    if (row) hideRow(row);
  }

  // ---- footer (shifted): month/days labels, summary counts, signatories ----
  const mappedCount = Object.keys(dayCols).length;
  setValue(h(footer), colIdxRef('AM'), `Month : ${input.monthName || ''}`);
  setValue(h(footer), colIdxRef('AP'), `No. of Days of Classes: ${mappedCount}`);
  setValue(h(footer + 2), colIdxRef('AR'), male.length);
  setValue(h(footer + 2), colIdxRef('AS'), female.length);
  setValue(h(footer + 2), colIdxRef('AT'), male.length + female.length);
  setValue(h(75 + insert), colIdxRef('AN'), input.adviser || 'Not Assigned Yet');
  setValue(h(81 + insert), colIdxRef('AN'), input.principal || 'Not Assigned Yet');

  // ---- data-row merges for every output data row ----
  for (let r = SF2_DATA_START; r < footer; r++) {
    for (const dm of dataRowMerges) merges.push({ c1: dm.c1, r1: r, c2: dm.c2, r2: r });
  }

  let outXml = serializeSheet(model, merges);
  outXml = outXml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:AU${SF2_LAST_ROW + insert}"/>`);
  const drawn = await applyDrawings(files, sheetPath, outXml, overlays, model.cols, model.rows, dataRowMerges);
  return repackage(drawn.files, sheetPath, drawn.sheetXml, null);
}

// =====================================================================
// SF4
// =====================================================================
const SF4_DATA_START = 8;
const SF4_FOOTER_ROW = 22;
const SF4_LAST_ROW = 26;

/**
 * @param {object} input
 *   month, year, monthName, schoolYear
 *   schoolName, schoolId, region, division
 *   rows: [{ grade, section, adviser, male, female, total, dailyAvg, percentage,
 *            nlpaPrev, nlpaMonth, transferredPrev, transferredMonth,
 *            transferredInPrev, transferredInMonth }]
 */
export async function renderSf4(input) {
  const { files, sheetPath, sheetXml } = await openTemplate(SF4_TEMPLATE_B64);
  const stylesXml = dec.decode(files.get('xl/styles.xml'));
  const model = parseSheetXml(sheetXml);

  const rowsData = input.rows || [];
  const available = SF4_FOOTER_ROW - SF4_DATA_START; // 14
  const needed = rowsData.length + 1;                // + TOTAL
  const insert = Math.max(0, needed - available);
  if (insert > 0) {
    const proto = model.rows[SF4_DATA_START - 1];
    for (let k = 0; k < insert; k++) model.rows.splice(SF4_FOOTER_ROW - 1, 0, cloneRow(proto));
  }
  const footer = SF4_FOOTER_ROW + insert;

  const dataRowMerges = model.merges.filter((m) => m.r1 === SF4_DATA_START).map((m) => ({ c1: m.c1, c2: m.c2 }));
  const merges = [];
  for (const m of model.merges) {
    if (m.r1 >= SF4_DATA_START && m.r1 < SF4_FOOTER_ROW) continue;
    if (m.r1 >= SF4_FOOTER_ROW) merges.push({ c1: m.c1, r1: m.r1 + insert, c2: m.c2, r2: m.r2 + insert });
    else merges.push(m);
  }

  const h = (n) => rowOf(model, n);
  setValue(h(3), colIdxRef('H'), input.schoolId || '');
  setValue(h(3), colIdxRef('O'), input.region || '');
  setValue(h(3), colIdxRef('AD'), input.division || '');
  setValue(h(4), colIdxRef('H'), input.schoolName || '');
  setValue(h(4), colIdxRef('AD'), input.schoolYear || '');
  setValue(h(4), colIdxRef('AU'), input.monthName || MONTH_NAMES[(input.month || 1) - 1]);

  const C = {
    grade: colIdxRef('A'), section: colIdxRef('C'), adviser: colIdxRef('F'),
    male: colIdxRef('J'), female: colIdxRef('K'), total: colIdxRef('M'),
    dailyAvg: colIdxRef('Q'), pct: colIdxRef('T'),
    nlpaPrev: colIdxRef('Y'), nlpaMonth: colIdxRef('AB'), nlpaSum: colIdxRef('AF'),
    outPrev: colIdxRef('AI'), outMonth: colIdxRef('AM'), outSum: colIdxRef('AQ'),
    inPrev: colIdxRef('AU'), inMonth: colIdxRef('AX'), inSum: colIdxRef('BA'),
  };

  const totals = { male: 0, female: 0, total: 0 };
  let rowNum = SF4_DATA_START;
  for (const r of rowsData) {
    const row = rowOf(model, rowNum);
    const male = Number(r.male) || 0, female = Number(r.female) || 0;
    const total = Number(r.total) || (male + female);
    const nlpaPrev = Number(r.nlpaPrev) || 0, nlpaMonth = Number(r.nlpaMonth) || 0;
    const outPrev = Number(r.transferredPrev) || 0, outMonth = Number(r.transferredMonth) || 0;
    const inPrev = Number(r.transferredInPrev) || 0, inMonth = Number(r.transferredInMonth) || 0;
    setValue(row, C.grade, r.grade);
    setValue(row, C.section, r.section);
    setValue(row, C.adviser, r.adviser || 'No adviser assigned yet');
    setValue(row, C.male, male); setValue(row, C.female, female); setValue(row, C.total, total);
    setValue(row, C.dailyAvg, Number(r.dailyAvg) || 0);
    setValue(row, C.pct, Number(r.percentage) || 0);
    setValue(row, C.nlpaPrev, nlpaPrev); setValue(row, C.nlpaMonth, nlpaMonth); setValue(row, C.nlpaSum, nlpaPrev + nlpaMonth);
    setValue(row, C.outPrev, outPrev); setValue(row, C.outMonth, outMonth); setValue(row, C.outSum, outPrev + outMonth);
    setValue(row, C.inPrev, inPrev); setValue(row, C.inMonth, inMonth); setValue(row, C.inSum, inPrev + inMonth);
    totals.male += male; totals.female += female; totals.total += total;
    rowNum++;
  }
  {
    const row = rowOf(model, rowNum);
    setValue(row, C.grade, 'TOTAL');
    setValue(row, C.male, totals.male); setValue(row, C.female, totals.female); setValue(row, C.total, totals.total);
    rowNum++;
  }
  for (let r = rowNum; r < footer; r++) {
    const row = rowOf(model, r);
    if (row) hideRow(row);
  }

  for (let r = SF4_DATA_START; r < footer; r++) {
    for (const dm of dataRowMerges) merges.push({ c1: dm.c1, r1: r, c2: dm.c2, r2: r });
  }

  // ---- official footer / signature block -------------------------------
  // Mirrors backend/excel/excel_generator.php::updateFooter():
  //   AC{footer+1}  -> School Head (Principal) printed name
  //   AR{footer+2}  -> "Prepared by: <exporting user> | Generated thru LIS"
  //   A{SF4_LAST_ROW} -> "Generated on: <date>"
  const principalRow = rowOf(model, footer + 1);
  if (principalRow) setValue(principalRow, colIdxRef('AC'), input.principal || 'Not Assigned Yet');
  if (input.preparedBy && String(input.preparedBy).trim() !== '') {
    const preparedRow = rowOf(model, footer + 2);
    if (preparedRow) setValue(preparedRow, colIdxRef('AR'), `Prepared by: ${input.preparedBy} | Generated thru LIS`);
  }
  if (input.generatedOn) {
    const sharedXml = files.has('xl/sharedStrings.xml') ? dec.decode(files.get('xl/sharedStrings.xml')) : '';
    const shared = [];
    for (const sm of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(sm[1].replace(/<[^>]+>/g, ''));
    const cellText = (cell) => {
      if (!cell) return '';
      if (cell.t === 's') {
        const vm = /<v>(\d+)<\/v>/.exec(cell.body || '');
        return vm ? (shared[Number(vm[1])] || '') : '';
      }
      return String(cell.body || '').replace(/<[^>]+>/g, '');
    };
    for (let r = SF4_LAST_ROW + insert; r >= footer; r--) {
      const row = rowOf(model, r);
      if (!row) continue;
      if (/Generated on/i.test(cellText(cellAt(row, colIdxRef('A'))))) {
        setValue(row, colIdxRef('A'), `Generated on: ${input.generatedOn}`);
        break;
      }
    }
  }

  let outXml = serializeSheet(model, merges);
  outXml = outXml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:BB${SF4_LAST_ROW + insert}"/>`);
  return repackage(files, sheetPath, outXml, null);
}

export { MONTH_NAMES };
