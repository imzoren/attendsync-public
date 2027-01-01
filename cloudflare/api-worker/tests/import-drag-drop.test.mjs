import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync(new URL('../site/js/students/import-ui.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../site/js/students/import-admin.js', import.meta.url), 'utf8');
const register = readFileSync(new URL('../site/js/students/register.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../site/pages/register-student.html', import.meta.url), 'utf8');

// ---------- A. Drag-and-drop wiring ----------

test('import drop zone exists in register-student.html', () => {
  assert.match(page, /id="importDropZone"/);
  assert.match(page, /id="import_file"/);
  assert.match(page, /accept="\.xlsx,\.xls,\.csv"/);
});

test('initImportDropZone binds dragenter, dragover, dragleave, drop', () => {
  assert.match(ui, /function initImportDropZone/);
  assert.match(ui, /addEventListener\('dragenter'/);
  assert.match(ui, /addEventListener\('dragover'/);
  assert.match(ui, /addEventListener\('dragleave'/);
  assert.match(ui, /addEventListener\('drop'/);
});

test('drop/drag handlers preventDefault + stopPropagation (no browser navigation)', () => {
  assert.match(ui, /e\.preventDefault\(\); e\.stopPropagation\(\);/);
  assert.match(ui, /dropEffect = 'copy'/);
});

test('drop is idempotent and never attaches duplicate listeners', () => {
  assert.match(ui, /if \(zone\.__importDropBound\) return;/);
  assert.match(ui, /zone\.__importDropBound = true;/);
});

test('document-level guard blocks browser navigate-to-dropped-file', () => {
  assert.match(ui, /__importGlobalDragBound/);
  assert.match(ui, /document\.addEventListener\('dragover', function \(e\) \{ e\.preventDefault\(\); \}/);
  assert.match(ui, /document\.addEventListener\('drop'/);
  // native file-input drops are still allowed
  assert.match(ui, /e\.target\.type === 'file'/);
});

test('drop populates file input via DataTransfer + falls back gracefully', () => {
  assert.match(ui, /new DataTransfer\(\)/);
  assert.match(ui, /dt\.items\.add\(file\)/);
  assert.match(ui, /input\.files = dt\.files/);
  assert.match(ui, /window\.__droppedImportFile/);
});

test('drop never auto-imports; user must click Import/Preview', () => {
  // processDroppedImportFile only stages + previews; it must not call handleImport/previewImport.
  const fn = ui.slice(ui.indexOf('function processDroppedImportFile'), ui.indexOf('// Idempotent:'));
  assert.doesNotMatch(fn, /handleImport\(/);
  assert.doesNotMatch(fn, /previewImport\(/);
});

// ---------- supported formats + rejection ----------

test('supported import formats are xlsx/xls/csv only', () => {
  assert.match(ui, /SUPPORTED_IMPORT_EXTS = \['xlsx', 'xls', 'csv'\]/);
  assert.match(ui, /function isSupportedImportFile/);
});

test('unsupported + empty files are rejected gracefully', () => {
  assert.match(ui, /function rejectImportFile/);
  assert.match(ui, /Unsupported file type/);
  assert.match(ui, /file\.size === 0/);
  assert.match(ui, /empty \(0 bytes\)/i);
});

test('invalid drop does not replace a staged valid file silently', () => {
  // rejectImportFile shows error; setImportFile is only called for supported non-empty files.
  const fn = ui.slice(ui.indexOf('function processDroppedImportFile'), ui.indexOf('// Idempotent:'));
  assert.match(fn, /if \(!isSupportedImportFile\(file\)\)/);
  assert.match(fn, /setImportFile\(file\)/);
});

// ---------- duplicate processing prevention ----------

test('handleImport prevents duplicate in-flight processing', () => {
  assert.match(admin, /if \(handleImport\._inFlight\) return;/);
  assert.match(admin, /handleImport\._inFlight = true;/);
  assert.match(admin, /handleImport\._inFlight = false;/);
  assert.match(admin, /\.finally\(function\(\) \{/);
});

test('handleImport accepts a dropped-file fallback', () => {
  assert.match(admin, /window\.__droppedImportFile/);
  assert.match(admin, /var excelFile = hasInputFile \? fileInput\.files\[0\] : \(fileInput\.files\[0\] \|\| droppedFile\)/);
});

// ---------- init wiring + lifecycle ----------

test('initImportDropZone is exposed and called on SPA render', () => {
  assert.match(ui, /window\.initImportDropZone = initImportDropZone/);
  assert.match(register, /if \(typeof initImportDropZone === 'function'\) initImportDropZone\(\);/);
});

// ---------- photo folder ----------

test('photo folder uses native webkitdirectory picker + existing clear', () => {
  assert.match(page, /id="photo_folder"/);
  assert.match(page, /webkitdirectory/);
  assert.match(page, /onchange="updatePhotoPreview\(\)"/);
  assert.match(ui, /function updatePhotoPreview/);
  assert.match(ui, /function clearPhotoPreview/);
});

test('photo matching is case-insensitive + strips directory prefixes + filters valid image exts', () => {
  assert.match(ui, /\['jpg', 'jpeg', 'png', 'webp'\]/);
  assert.match(admin, /validPhotoExts = \['jpg','jpeg','png','webp'\]/);
  assert.match(admin, /\.toLowerCase\(\)/); // photoFileMap keys lowercased
  // backend strips webkitdirectory prefixes + lowercases
  const reports = readFileSync(new URL('../src/handlers/reports.js', import.meta.url), 'utf8');
  assert.match(reports, /function normalizePhotoFileName/);
});

test('not claiming folder imported when nothing selected', () => {
  assert.match(ui, /No supported photos found/);
  assert.match(admin, /No photo folder selected/);
});
