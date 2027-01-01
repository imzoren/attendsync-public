/**
 * SF2 / SF4 template-faithful export tests.
 *
 * Generates real workbooks from the embedded official templates and asserts the
 * output keeps the template's structure (worksheet name, official labels,
 * merged cells, page setup, column grid) while carrying the correct attendance
 * data, gender grouping and totals.
 *
 * Run: node --test tests/report-templates.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { renderSf2, renderSf4 } from '../src/template-xlsx.js';
import { xlsxRead, zipRead } from '../src/xlsx.js';
import { dec } from '../src/core.js';

const OUT = process.env.AS_OUT_DIR || 'C:/Users/mondi_ulerofm/AppData/Local/Temp/opencode/at-out';
mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------------
// fixtures (never real student data)
// ---------------------------------------------------------------------
function weekdays(year, month) {
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(date);
  }
  return out;
}
function mkStudent(first, last, gender, middle = '') { return { first_name: first, last_name: last, middle_name: middle, gender }; }
function mkCells(dates, statusFor) { const c = {}; for (const d of dates) c[d] = statusFor(d) || 'No Record'; return c; }

// 2024-02 is a leap year month starting on a Thursday.
const FEB24 = weekdays(2024, 2);

// ---------------------------------------------------------------------
// helpers to inspect the produced package directly
// ---------------------------------------------------------------------
async function partsOf(bytes) {
  const files = await zipRead(bytes);
  return {
    files,
    sheet: dec.decode(files.get('xl/worksheets/sheet1.xml')),
    workbook: dec.decode(files.get('xl/workbook.xml')),
    styles: dec.decode(files.get('xl/styles.xml')),
  };
}
function mergesOf(sheetXml) {
  const out = [];
  for (const m of sheetXml.matchAll(/<mergeCell ref="([A-Z]+\d+):([A-Z]+\d+)"/g)) out.push(m[1] + ':' + m[2]);
  return out;
}
function rowXml(sheetXml, n) {
  return new RegExp(`<row r="${n}"[^>]*>[\\s\\S]*?</row>`).exec(sheetXml)?.[0] || '';
}

// =====================================================================
test('SF2 export uses the official template (structure + labels + grid)', async () => {
  const students = [
    { student: mkStudent('Ana', 'Bautista', 'Female', 'Reyes'), cells: mkCells(FEB24, (d) => (d.endsWith('-01') ? 'Present' : 'Present')) },
    { student: mkStudent('Ben', 'Cruz', 'Male', 'D'), cells: mkCells(FEB24, (d) => (d.endsWith('-02') ? 'Absent' : 'Present')) },
    { student: mkStudent('Cara', 'Dizon', 'Female'), cells: mkCells(FEB24, (d) => (d.endsWith('-05') ? 'Late' : (d.endsWith('-06') ? 'Half-Day' : (d.endsWith('-07') ? 'Excused' : 'Present')))) },
    { student: mkStudent("O'Neil", 'E<h>&"amp"', 'Male'), cells: mkCells(FEB24, () => 'No Record') },
    { student: mkStudent('Zoë', 'Ünïcode', 'Female'), cells: mkCells(FEB24, (d) => (d.endsWith('-08') ? 'Absent' : 'Present')) },
    { student: mkStudent('=HYPERLINK("x")', 'Fórmula', 'Male'), cells: mkCells(FEB24, () => 'Present') },
  ];
  const bytes = await renderSf2({
    month: 2, year: 2024, grade: '7', section: 'A', schoolYear: '2023 - 2024', monthName: 'February',
    dates: FEB24, students, schoolName: 'Test NHS', schoolId: '304704', adviser: "Mr. O'Brien", principal: 'Dr. A. Head',
  });
  writeFileSync(`${OUT}/sf2_feb2024.xlsx`, bytes);

  const { sheet, workbook, styles } = await partsOf(bytes);

  // 1) official worksheet name comes from the template
  assert.match(workbook, /name="school_form_2_ver2014\.2\.1\.1"/);

  // 2) official form headings are still present (template labels, not invented)
  for (const label of [
    'School Form 2 (SF2) Daily Attendance Report of Learners',
    'GUIDELINES:',
    '1. CODES FOR CHECKING ATTENDANCE',
    'MALE TOTAL Per Day',
    'FEMALE TOTAL Per Day',
    'COMBINED TOTAL Per Day',
    'Total for the Month',
    '(Signature of Adviser over Printed Name)',
    '(Signature of School Head over Printed Name)',
  ]) {
    const shared = true; // label may live in sharedStrings.xml
    const ss = sheet.includes(label) || dec.decode((await partsOf(bytes)).files.get('xl/sharedStrings.xml')).includes(label);
    assert.ok(ss, `expected template label: ${label} (shared=${shared})`);
  }

  // 3) print setup preserved from the template
  assert.match(sheet, /<pageSetup[^>]*orientation="landscape"/);
  assert.match(sheet, /paperSize="9"/);

  // 4) day numbers land in the template's week grid for February 2024 (starts Thu)
  const r6 = rowXml(sheet, 6);
  const dayCell = (ref) => new RegExp(`<c r="${ref}"[^>]*>(?:<v>(\\d+)</v>)?`).exec(r6)?.[1];
  assert.equal(dayCell('J6'), '1', 'Feb 1 (Thu) -> column J');
  assert.equal(dayCell('K6'), '2', 'Feb 2 (Fri) -> column K');
  assert.equal(dayCell('L6'), '5', 'Feb 5 (Mon) -> column L (week block 2)');
  assert.equal(dayCell('F6'), undefined, 'no Monday in week block 1 for Feb 2024');

  // 5) gender grouping: male block then female block, serial numbers 1..n
  const rows = await xlsxRead(bytes);
  const body = rows[0].rows.map((r) => (r || []).map((v) => (v === undefined ? '' : v)));
  const findRow = (needle) => body.findIndex((r) => r.includes(needle));
  const maleTotal = findRow('MALE TOTAL Per Day');
  const femaleTotal = findRow('FEMALE TOTAL Per Day');
  const combined = findRow('COMBINED TOTAL Per Day');
  assert.ok(maleTotal > 0 && femaleTotal > maleTotal && combined > femaleTotal, 'block order Male -> Female -> Combined');
  const namesIn = (a, b) => body.slice(a, b).map((r) => r[2]).filter(Boolean);
  // SF2 name composition matches the legacy PHP SF2 generator:
  // full_name if present, else "Last, First MiddleName" (full middle name).
  assert.deepEqual(namesIn(findRow('MALE TOTAL Per Day') - 3, maleTotal).sort(), ['Cruz, Ben D', "E<h>&\"amp\", O'Neil", 'Fórmula, =HYPERLINK("x")'].sort().map((s) => s));
  assert.equal(namesIn(maleTotal + 1, femaleTotal).length, 3, 'three female learners');

  // 6) totals reconcile: MALE TOTAL row carries the learner count
  const maleRow = body[maleTotal];
  assert.equal(Number(maleRow[0]), 3, 'MALE TOTAL count = 3 learners');

  // 7) summary counts in the shifted footer
  const arRow = body.find((r) => r.some((c) => typeof c === 'string' && c.includes('Enrolment as of (1st Friday of June)')));
  assert.ok(arRow, 'summary table present');
  assert.equal(Number(arRow[43]), 3, 'AR = male count');
  assert.equal(Number(arRow[44]), 3, 'AS = female count');
  assert.equal(Number(arRow[45]), 6, 'AT = total');

  // 8) Late/Half-Day/Excused are rendered via the official triangle overlays
  //    (PNG drawings anchored to the merged day cell), not just a solid fill
  const files = (await partsOf(bytes)).files;
  assert.ok(files.has('xl/media/tri_upper.png') && files.has('xl/media/tri_lower.png'),
            'triangle PNG assets embedded');
  assert.match(sheet, /<drawing r:id="rId\d+"\/>/, 'sheet references the drawing part');
  const drawingXml = dec.decode(files.get('xl/drawings/drawing1.xml'));
  assert.ok((drawingXml.match(/<xdr:twoCellAnchor/g) || []).length >= 3,
            'one two-cell anchor per shaded mark');
  assert.ok(drawingXml.includes('tri_upper') && drawingXml.includes('tri_lower'),
            'upper (Late/Excused) and lower (Half-Day) triangles both present');

  // 9) data-row merges regenerated for every data row
  const merges = mergesOf(sheet);
  assert.ok(merges.includes('A8:B8') && merges.includes('C8:E8') && merges.includes('AQ8:AU8'));

  // 10) unsafe names stay text (no <f> formula cells anywhere)
  assert.equal((sheet.match(/<f[ >]/g) || []).length, 0, 'no formula cells');
});

// =====================================================================
test('SF2 maps days per official 5-week template/PHP (unmappable week-6 days are not fabricated)', async () => {
  // March 2026 starts on a Sunday. The authoritative PHP/reference mapping
  // (ceil((day+firstDow-1)/7), Sat/Sun skipped, week 1..5 only) places 20 of the
  // 22 Mon-Fri weekdays into the official 5 week-blocks; days 30-31 fall in
  // week 6 and are NOT representable in the fixed DepEd SF2 template. The
  // renderer must follow the official template (no fabricated columns) and must
  // place every template-mappable day correctly.
  const dates = weekdays(2026, 3); // 22 Mon-Fri days
  const students = [{ student: mkStudent('Solo', 'Learner', 'Male'), cells: mkCells(dates, () => 'Present') }];
  const bytes = await renderSf2({
    month: 3, year: 2026, grade: '7', section: 'A', schoolYear: '2025 - 2026', monthName: 'March',
    dates, students, schoolName: 'Test NHS', schoolId: '304704', adviser: 'Adviser', principal: 'Head',
  });
  writeFileSync(`${OUT}/sf2_mar2026.xlsx`, bytes);
  const { sheet } = await partsOf(bytes);
  const r6 = rowXml(sheet, 6);
  const present = [...r6.matchAll(/<c r="([A-Z]+\d+)"[^>]*><v>(\d+)<\/v>/g)].map((m) => Number(m[2]));
  // Official 5-week template constraint: week-6 days (30,31 for Mar 2026 start=Sun) unmappable.
  assert.equal(present.length, 20, `20 template-mappable school days placed (of ${dates.length}); week-6 days omitted per official form`);
  assert.ok(!present.includes(30) && !present.includes(31), 'week-6 days 30,31 not fabricated outside the 5-week template');
  assert.ok(present.includes(2) && present.includes(23), 'representative mappable days present');
});

// =====================================================================
test('SF2 grows the data region when a class exceeds the template\'s 42 rows', async () => {
  // Real classes (e.g. production 7-A with 42 learners + 3 summary rows = 45)
  // do not fit the template's fixed 42 data rows, so the generator must
  // insert rows and shift the whole footer block - exactly what the PHP
  // generator does with insertNewRowBefore().
  const dates = weekdays(2026, 3);
  const students = [];
  for (let i = 0; i < 45; i++) {
    students.push({
      student: mkStudent(`Learner${String(i).padStart(2, '0')}`, 'Bigclass', i % 2 ? 'Female' : 'Male', i % 2 ? 'M' : 'N'),
      cells: mkCells(dates, () => 'Present'),
    });
  }
  const bytes = await renderSf2({
    month: 3, year: 2026, grade: '7', section: 'A', schoolYear: '2025 - 2026', monthName: 'March',
    dates, students, schoolName: 'Test NHS', schoolId: '304704', adviser: 'Adviser', principal: 'Head',
  });
  writeFileSync(`${OUT}/sf2_bigclass.xlsx`, bytes);
  const { sheet } = await partsOf(bytes);
  const rows = (await xlsxRead(bytes))[0].rows;

  // 45 learners + 2 block totals + 2 grand totals = 49 rows => 7 rows inserted
  // => footer moves from row 50 to row 57 and the sheet grows from 82 to 89 rows.
  assert.match(sheet, /<dimension ref="A1:AU89"/, 'dimension grows with the inserted rows');
  const body = rows.map((r) => (r || []).map((v) => (v === undefined ? '' : v)));
  assert.ok(body.some((r) => r[2] === 'MALE TOTAL Per Day'), 'male totals row present');
  assert.ok(body.some((r) => r[2] === 'FEMALE TOTAL Per Day'), 'female totals row present');
  assert.ok(body.some((r) => r[2] === 'COMBINED TOTAL Per Day'), 'combined totals row present');
  assert.ok(body.some((r) => r[2] === 'Total for the Month'), 'monthly total row present');

  const totalRows = body.filter((r) => r[2] === 'COMBINED TOTAL Per Day' || r[2] === 'Total for the Month');
  assert.equal(totalRows.length, 2, 'both grand-total rows present exactly once');

  // footer labels land on the shifted rows, not the stale template positions
  assert.ok(body.some((r) => String(r[38]).includes('Month : March')), 'Month label in the shifted footer row 57');
  // March 2026 (start=Sun) has 22 Mon-Fri weekdays but only 20 fit the official
  // 5-week SF2 template (days 30-31 fall in week 6). The footer reports mappable days.
  assert.ok(body.some((r) => String(r[41]).includes('No. of Days of Classes: 20')), 'day-count label shifted too (template-mappable days)');
  const summaryRow = body.find((r) => r.some((c) => typeof c === 'string' && c.includes('Enrolment as of (1st Friday of June)')));
  assert.ok(summaryRow, 'summary table present in the shifted footer');
  assert.equal(Number(summaryRow[43]), 23, 'AR = 23 male learners');
  assert.equal(Number(summaryRow[44]), 22, 'AS = 22 female learners');
  assert.equal(Number(summaryRow[45]), 45, 'AT = 45 total learners');

  // no duplicated rows on a second export
  const bytes2 = await renderSf2({
    month: 3, year: 2026, grade: '7', section: 'A', schoolYear: '2025 - 2026', monthName: 'March',
    dates, students, schoolName: 'Test NHS', schoolId: '304704', adviser: 'Adviser', principal: 'Head',
  });
  assert.equal((await xlsxRead(bytes2))[0].rows.length, rows.length, 'repeated export is stable');
});

// =====================================================================
test('SF4 export uses the official template (structure + labels + totals)', async () => {
  const rows = [
    { grade: '7', section: 'A', adviser: 'Adviser One', male: 20, female: 22, total: 42, dailyAvg: 40.5, percentage: 96.43, nlpa: 1, transferred_out: 0 },
    { grade: '7', section: 'B', adviser: 'Adviser Two', male: 24, female: 18, total: 42, dailyAvg: 41, percentage: 97.6, nlpa: 0, transferred_out: 1 },
  ].map((r) => ({
    grade: r.grade, section: r.section, adviser: r.adviser, male: r.male, female: r.female, total: r.total,
    dailyAvg: r.dailyAvg, percentage: r.percentage,
    nlpaPrev: 0, nlpaMonth: r.nlpa, transferredPrev: 0, transferredMonth: r.transferred_out,
    transferredInPrev: 0, transferredInMonth: 0,
  }));
  const bytes = await renderSf4({
    month: 10, year: 2026, monthName: 'October', schoolYear: '2026 - 2027',
    schoolName: 'Test NHS', schoolId: '304704', region: 'CARAGA', division: 'Agusan del Sur',
    principal: 'Dr. Maria Principal', preparedBy: 'Admin User', generatedOn: 'Monday, October 19, 2026',
    rows,
  });
  writeFileSync(`${OUT}/sf4_oct2026.xlsx`, bytes);

  const { sheet, workbook } = await partsOf(bytes);
  assert.match(workbook, /name="school_form_4_ver2014\.2\.1\.1"/);
  assert.match(sheet, /<pageSetup[^>]*orientation="landscape"/);

  const shared = dec.decode((await partsOf(bytes)).files.get('xl/sharedStrings.xml'));
  for (const label of ['School Form 4 (SF4) Monthly Learner', 'TRANSFERRED OUT', 'TRANSFERRED IN', 'NLPA', 'Prepared and Submitted by:']) {
    assert.ok(sheet.includes(label) || shared.includes(label), `expected label ${label}`);
  }

  const body = (await xlsxRead(bytes))[0].rows;
  const topHeader = body.find((r) => r && r.includes('REGISTERED LEARNERS (As of End of the Month)'));
  assert.ok(topHeader, 'official REGISTERED LEARNERS header retained');
  const mfRow = body[6];
  assert.ok(mfRow.includes('M') && mfRow.includes('F') && mfRow.includes('T'), 'official M/F/T sub-header row retained');
  const totalRow = body.find((r) => r && r[0] === 'TOTAL' && Number(r[9]) > 0);
  assert.ok(totalRow, 'TOTAL row present');
  assert.equal(Number(totalRow[9]), 44, 'TOTAL registered male');
  assert.equal(Number(totalRow[10]), 40, 'TOTAL registered female');
  assert.equal(Number(totalRow[12]), 84, 'TOTAL registered learners');

  const merges = mergesOf(sheet);
  assert.ok(merges.includes('A8:B8') && merges.includes('C8:E8') && merges.includes('F8:I8'), 'per-class merges normalized');
  assert.ok(!merges.some((m) => m.startsWith('A16:I16')), 'leftover A:I data merge removed');

  // Official signature block: the Principal must appear on the "Prepared and
  // Submitted by:" line (AC23 -> row 23, col AC) and the exporting user on the
  // AR24 "Prepared by:" line, never in an adviser/reporting column.
  const principalRow = body[22] || [];
  assert.equal(principalRow[28], 'Dr. Maria Principal', 'principal printed in AC23 (School Head signature line)');
  const preparedRow = body[23] || [];
  assert.match(String(preparedRow[43] || ''), /Prepared by: Admin User \| Generated thru LIS/, 'prepared-by written to AR24');
  const generatedRow = body.find((r) => r && String(r[0]).startsWith('Generated on:'));
  assert.ok(generatedRow && generatedRow[0] === 'Generated on: Monday, October 19, 2026', 'generated-on refreshed');
});
