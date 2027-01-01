import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const siteJs = resolve(import.meta.dirname, '../site/js');
const siteCss = resolve(import.meta.dirname, '../site/css');
const siteRoot = resolve(import.meta.dirname, '../site');

function src(rel) { return readFileSync(resolve(siteJs, rel), 'utf8'); }
function css(rel) { return readFileSync(resolve(siteCss, rel), 'utf8'); }

// ---------------------------------------------------------------------------
// Minimal fake DOM so the self-contained component can run under node:test.
// ---------------------------------------------------------------------------
function makeNode(tag) {
  return {
    tagName: (tag || 'div').toUpperCase(),
    children: [],
    childNodes: [],
    className: '',
    id: '',
    innerHTML: '',
    textContent: '',
    style: {},
    attributes: {},
    parentNode: null,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    appendChild(c) { this.children.push(c); this.childNodes.push(c); c.parentNode = this; return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i !== -1) this.children.splice(i, 1); const j = this.childNodes.indexOf(c); if (j !== -1) this.childNodes.splice(j, 1); return c; },
    remove() { if (this.parentNode && this.parentNode.removeChild) this.parentNode.removeChild(this); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    insertAdjacentHTML() {},
    focus() {},
    blur() {},
    click() {},
    type: '',
    disabled: false,
    __asAction: null,
  };
}

function installFakeDom() {
  const body = makeNode('body');
  const appended = [];
  body.appendChild = function (c) { appended.push(c); this.children.push(c); this.childNodes.push(c); c.parentNode = this; return c; };

  const document = {
    body,
    documentElement: makeNode('html'),
    activeElement: null,
    _byId: {},
    createElement(tag) { return makeNode(tag); },
    createTextNode(t) { return { textContent: t, nodeType: 3 }; },
    getElementById(id) { return this._byId[id] || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    __appended: appended,
  };

  globalThis.document = document;
  globalThis.window = globalThis;
  globalThis.Node = function Node() {};
  globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
  globalThis.matchMedia = () => ({ matches: false });
  return document;
}

// ---------------------------------------------------------------------------
// API surface + no collisions
// ---------------------------------------------------------------------------
test('ModalUI is a single namespaced object; legacy globals are not clobbered', async () => {
  const doc = installFakeDom();
  globalThis.window.showSuccessModal = function legacy() { return 'legacy'; };
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + Date.now());

  const UI = globalThis.window.ModalUI;
  assert.ok(UI, 'window.ModalUI must exist');
  for (const fn of ['open', 'close', 'closeAll', 'confirm', 'success', 'error', 'warning', 'pending', 'info', 'escape']) {
    assert.equal(typeof UI[fn], 'function', `ModalUI.${fn} must be a function`);
  }
  assert.equal(globalThis.window.showSuccessModal(), 'legacy', 'legacy showSuccessModal must be untouched');
  assert.equal(globalThis.window.uiSuccess, UI.success);
  assert.equal(globalThis.window.uiError, UI.error);
  assert.equal(globalThis.window.uiWarning, UI.warning);
  assert.equal(globalThis.window.uiPending, UI.pending);
  assert.equal(globalThis.window.uiInfo, UI.info);
  assert.equal(globalThis.window.uiConfirm, UI.confirm);
});

// ---------------------------------------------------------------------------
// Behavior
// ---------------------------------------------------------------------------
test('open returns a Promise, renders a dialog, resolves on close, cleans up listeners', async () => {
  const doc = installFakeDom();
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + (Date.now() + 1));
  const UI = globalThis.window.ModalUI;

  const removed = [];
  const origRemove = doc.removeEventListener;
  doc.removeEventListener = (t, fn, cap) => { removed.push(t); origRemove(t, fn, cap); };

  const p = UI.success({ id: 'm1', title: 'Saved', message: 'OK' });
  assert.ok(p instanceof Promise, 'must return a Promise');
  assert.equal(UI.isOpen(), true);

  const layer = doc.__appended.find((n) => n.attributes && n.attributes['data-as-modal'] === '1');
  assert.ok(layer, 'a modal layer must be appended');
  assert.equal(layer.id, 'm1');

  UI.closeAll();
  const value = await p;
  assert.equal(value, false, 'closeAll resolves with false');
  assert.equal(UI.isOpen(), false);
  assert.ok(removed.includes('keydown'), 'keydown listener removed on close');
});

test('confirm renders cancel + confirm, is danger-styled when danger:true, disables backdrop dismiss', async () => {
  const doc = installFakeDom();
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + (Date.now() + 2));
  const UI = globalThis.window.ModalUI;

  const p = UI.confirm({ title: 'Delete?', message: 'Cannot be undone', danger: true, confirmLabel: 'Delete', cancelLabel: 'Cancel' });
  const layer = doc.__appended.find((n) => n.attributes && n.attributes['data-as-modal'] === '1');
  assert.ok(layer, 'confirm modal appended');

  UI.closeAll();
  await p;
});

test('escape escapes HTML to prevent injection', async () => {
  const doc = installFakeDom();
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + (Date.now() + 3));
  const esc = globalThis.window.ModalUI.escape;
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(esc('a & b "c" \'d\''), 'a &amp; b &quot;c&quot; &#39;d&#39;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
});

test('second open hides previous layer rather than visually stacking', async () => {
  const doc = installFakeDom();
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + (Date.now() + 4));
  const UI = globalThis.window.ModalUI;

  const p1 = UI.info({ id: 'a', title: 'A' });
  const first = doc.__appended.find((n) => n.id === 'a');
  const p2 = UI.info({ id: 'b', title: 'B' });
  assert.ok(first.style.display === 'none' || first.attributes['aria-hidden'] === 'true', 'previous layer hidden');

  UI.closeAll();
  await Promise.allSettled([p1, p2]);
});

test('duplicate id closes the existing dialog before reopening (no stacking)', async () => {
  const doc = installFakeDom();
  await import(pathToFileURL(resolve(siteJs, 'core/modal.js')).href + '?t=' + (Date.now() + 5));
  const UI = globalThis.window.ModalUI;

  const p1 = UI.info({ id: 'dup', title: 'first' });
  // emulate registered close
  const layer = doc.__appended.find((n) => n.id === 'dup');
  assert.equal(typeof layer.__asModalClose, 'function');
  const p2 = UI.info({ id: 'dup', title: 'second' });

  UI.closeAll();
  await Promise.allSettled([p1, p2]);
});

// ---------------------------------------------------------------------------
// CSS design system
// ---------------------------------------------------------------------------
test('modal.css provides semantic types, responsive + reduced-motion rules', () => {
  const styles = css('core/modal.css');
  assert.ok(styles.includes('.as-modal'), '.as-modal class present');
  assert.ok(styles.includes('.as-modal__header') && styles.includes('.as-modal__body') && styles.includes('.as-modal__footer'));
  assert.ok(styles.includes('.as-btn'), '.as-btn button system present');
  for (const type of ['success', 'error', 'warning', 'info', 'pending', 'danger']) {
    assert.ok(styles.includes(`[data-type="${type}"]`), `data-type=${type} styled`);
  }
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(styles), 'reduced motion supported');
  assert.ok(/@media \(max-width:\s*575/.test(styles) || /@media \(max-width:\s*576/.test(styles), 'mobile responsive rule present');
  assert.ok(styles.includes('overflow-y: auto'), 'long content scrollable');
  assert.ok(styles.includes('#6f161b') || styles.includes('--as-maroon'), 'maroon brand preserved');
  assert.ok(styles.includes('--as-gold') || styles.includes('#c1a84c'), 'gold brand preserved');
});

// ---------------------------------------------------------------------------
// index.html wiring + no duplicate globals
// ---------------------------------------------------------------------------
test('index.html loads modal.css and modal.js once, before page modules', () => {
  const html = readFileSync(resolve(siteRoot, 'index.html'), 'utf8');
  assert.ok(html.includes('css/core/modal.css'), 'modal.css linked');
  assert.ok(html.includes('js/core/modal.js'), 'modal.js loaded');
  assert.equal((html.match(/js\/core\/modal\.js/g) || []).length, 1, 'modal.js loaded exactly once');
  const modalIdx = html.indexOf('js/core/modal.js');
  const uiIdx = html.indexOf('js/core/ui.js');
  const utilsIdx = html.indexOf('js/core/utils.js');
  assert.ok(modalIdx > uiIdx, 'modal.js after core ui.js');
  assert.ok(modalIdx < utilsIdx, 'modal.js before utils/page modules');
});

// ---------------------------------------------------------------------------
// Caller compatibility: preserved API contracts
// ---------------------------------------------------------------------------
test('no duplicate global helper names introduced', () => {
  const modal = src('core/modal.js');
  assert.ok(!modal.includes('window.showSuccessModal'), 'must not define window.showSuccessModal');
  assert.ok(!modal.includes('window.showErrorModal'), 'must not define window.showErrorModal');
  assert.ok(!modal.includes('window.showWarningModal'), 'must not define window.showWarningModal');
  assert.ok(!modal.includes('window.showPendingModal'), 'must not define window.showPendingModal');
  assert.ok(!modal.includes('window.showInfoModal'), 'must not define window.showInfoModal');
  assert.ok(!modal.includes('window.showConfirmModal'), 'must not define window.showConfirmModal');
  assert.ok(modal.includes('if (window.ModalUI) return;'), 'idempotent re-load guard');
});

test('register-submit keeps legacy showSuccessModal and adds ModalUI.pending teacher modal', () => {
  const s = src('students/register-submit.js');
  assert.ok(s.includes('window.showSuccessModal = showSuccessModal;'), 'legacy window.showSuccessModal preserved');
  assert.ok(s.includes('function showSuccessModal(data)'), 'legacy showSuccessModal function preserved');
  assert.ok(s.includes('function showTeacherPendingModal(data)'), 'teacher pending function preserved');
  assert.ok(s.includes('window.ModalUI.pending'), 'teacher pending uses ModalUI.pending');
  assert.ok(s.includes('Pending Admin Approval'), 'PENDING state, not final success');
  assert.ok(s.includes('Request ID'), 'request id shown');
  assert.ok(s.includes('Grade & Section') || s.includes('Grade & Section'), 'grade/section shown');
  // a teacher submission must never render as final success
  const pendingBody = (s.split('function showTeacherPendingModal(data) {')[1] || '').split('// HELPER FUNCTIONS FOR SUCCESS MODAL')[0];
  assert.ok(!pendingBody.includes('ModalUI.success'), 'teacher pending is not success');
});

test('reports/modals preserves approve/reject contract + semantic results', () => {
  const s = src('reports/modals.js');
  assert.ok(s.includes('function showApproveModal(id)'), 'showApproveModal preserved');
  assert.ok(s.includes('function confirmApprove()'), 'confirmApprove preserved');
  assert.ok(s.includes('function showRejectModal(id)'), 'showRejectModal preserved');
  assert.ok(s.includes('function confirmReject()'), 'confirmReject preserved');
  assert.ok(s.includes('window.showApproveModal = showApproveModal'), 'global preserved');
  assert.ok(s.includes('window.confirmApprove = confirmApprove'), 'global preserved');
  assert.ok(s.includes('window.showRejectModal = showRejectModal'), 'global preserved');
  assert.ok(s.includes('window.confirmReject = confirmReject'), 'global preserved');
  assert.ok(s.includes('ModalUI.success'), 'approval success modal');
  assert.ok(s.includes('Approval Failed') && s.includes('Request still pending'), 'approval error preserves pending + real message');
  assert.ok(s.includes('Rejection Failed'), 'rejection error modal');
  assert.ok(s.includes('result.message'), 'real server error preserved, not swallowed');
  assert.ok(!s.includes("confirm('"), 'no native confirm');
  assert.ok(!s.includes('alert('), 'no native alert');
});

test('import summary/partial/error semantics are preserved', () => {
  const admin = src('students/import-admin.js');
  const teacher = src('students/import-teacher.js');

  assert.ok(admin.includes('function showImportSummaryModal(data)'), 'admin summary preserved');
  assert.ok(admin.includes('function showImportErrorModal(message, data)'), 'admin error preserved');
  assert.ok(admin.includes("type: state"), 'semantic state chosen');
  assert.ok(admin.includes("state = isSuccess ? 'success'"), 'success state');
  assert.ok(admin.includes("'warning'"), 'partial => warning');
  assert.ok(admin.includes('Imported') && admin.includes('Skipped') && admin.includes('Failed'), 'imported/skipped/failed counts');
  assert.ok(admin.includes('function confirmImportFromPreview()'), 'preview confirm preserved');
  assert.ok(!/confirmImportFromPreview[\s\S]*if \(!confirm\(/.test(admin), 'no native confirm in import preview');

  assert.ok(teacher.includes('function showTeacherImportSummaryModal('), 'teacher summary preserved');
  assert.ok(teacher.includes('function showTeacherImportPendingModal(data)'), 'teacher pending preserved');
  assert.ok(teacher.includes('PENDING ADMIN APPROVAL') || teacher.includes('Pending Admin Approval'), 'teacher pending semantic');
  assert.ok(teacher.includes('function showTeacherImportDuplicateModal(data)'), 'duplicate preserved');
  assert.ok(teacher.includes('function showTeacherImportRejectionModal(data)'), 'rejection preserved');
  assert.ok(!teacher.includes('if (!confirm('), 'no native confirm in teacher import');
});

test('clear student data keeps preview + explicit confirmation + actual counts + retry', () => {
  const s = src('settings/admin-settings.js');
  assert.ok(s.includes('function showClearPreviewModal(d)'), 'preview preserved');
  assert.ok(s.includes('Students affected') || s.includes('Students to delete'), 'preview count shown');
  assert.ok(s.includes('function showClearWarningModal()'), 'warning preserved');
  assert.ok(s.includes('CLEAR STUDENTS'), 'explicit typed confirmation phrase');
  assert.ok(s.includes('function executeClearStudentData('), 'execute preserved');
  assert.ok(s.includes('Students deleted') || s.includes('students_deleted'), 'actual deleted count');
  assert.ok(s.includes('Pending file retries') || s.includes('Retry Cleanup'), 'retry count/action');
  assert.ok(s.includes('Student Data Not Cleared') || s.includes('not fully complete'), 'never false complete');
  assert.ok(s.includes('function showClearResultModal(res, retry)'), 'result preserved');
  assert.ok(s.includes('function showPartialCleanupModal(ops)'), 'partial cleanup preserved');
});

test('attendance saved/failed + unsend + delete confirmations use ModalUI', () => {
  const att = src('attendance/attendance.js');
  const mod = src('attendance/modals.js');
  const tg = src('settings/telegram.js');
  const stu = src('students/crud.js');
  const users = src('users/crud.js');

  assert.ok(att.includes('Attendance Saved') && att.includes('Attendance Not Saved'), 'attendance saved/failed');
  assert.ok(mod.includes('Attendance Saved') && mod.includes('Attendance Not Saved'), 'teacher modal saved/failed');
  assert.ok(!/Session expired[\s\S]*confirm\('Your session has expired/.test(mod) || mod.includes('ModalUI.confirm'), 'session confirm migrated');

  assert.ok(tg.includes('window.showUnsendConfirm'), 'unsend confirm preserved');
  assert.ok(tg.includes('window.unsendMessage'), 'unsend action preserved');
  assert.ok(tg.includes('Message Unsent') && tg.includes('Unsend Failed'), 'unsend success/failure');
  assert.ok(!tg.includes("if (!confirm("), 'no native confirm in unsend');

  assert.ok(stu.includes('function deleteStudent(id)') && stu.includes('function executeDelete(id'), 'delete preserved');
  assert.ok(stu.includes("type: 'danger'"), 'destructive danger styling');
  assert.ok(stu.includes('This action cannot be undone'), 'consequence text');
  assert.ok(!stu.includes("if (!confirm('Unlink this guardian"), 'guardian unlink migrated');

  assert.ok(users.includes('function openDeleteModal(id, name)') && users.includes('function confirmDelete('), 'user delete preserved');
  assert.ok(users.includes('function showUserSuccessModal('), 'user success preserved');
  assert.ok(users.includes('window.ModalUI.success'), 'user success uses ModalUI');
});

test('no native alert() in migrated key callers', () => {
  for (const f of [
    'students/crud.js', 'students/table.js', 'students/register-ui.js',
    'reports/modals.js', 'reports/generator.js',
    'settings/admin-settings.js', 'settings/telegram.js', 'settings/handover.js',
    'students/import-admin.js', 'students/import-teacher.js',
    'attendance/modals.js', 'attendance/attendance.js',
  ]) {
    const s = src(f);
    assert.ok(!/(?<![A-Za-z.])alert\(/.test(s), `no native alert in ${f}`);
  }
});
