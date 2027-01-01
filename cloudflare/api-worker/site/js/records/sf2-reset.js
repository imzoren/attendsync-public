/**
 * SF2 / Attendance Records Reset — frontend wiring.
 * Loads the preview from /api/sf2/reset/preview, manages verified backup
 * creation/selection/export, and gates the destructive Reset action behind
 * typed confirmation + a verified backup.
 */
(function () {
  'use strict';

  function qs(sel, scope) { return (scope || document).querySelector(sel); }
  function qsa(sel, scope) { return Array.from((scope || document).querySelectorAll(sel)); }
  function setText(id, v) { var el = document.getElementById(id); if (el) el.textContent = v == null ? '—' : String(v); }
  function setHTML(id, v) { var el = document.getElementById(id); if (el) el.innerHTML = v == null ? '' : String(v); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function show(id, visible) { var el = document.getElementById(id); if (el) el.style.display = visible ? '' : 'none'; }
  function notify(msg, type) {
    if (typeof showToast === 'function') return showToast(msg, type || 'info');
    var el = document.getElementById('sf2ResetMsg'); if (el) el.textContent = msg;
  }
  function postJson(path, body) {
    return fetch(path, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (r) { return r.json().then(function (j) { return { status: r.status, json: j }; }); });
  }
  function getJson(path) {
    return fetch(path, { method: 'GET', credentials: 'include' }).then(function (r) { return r.json().then(function (j) { return { status: r.status, json: j }; }); });
  }

  // ---------- state ----------
  var previewData = null;
  var backupSelected = null;

  // ---------- preview render ----------
  function renderPreview(data) {
    previewData = data;
    var rows = [];
    var pair = function (label, value, preserve) {
      rows.push([esc(label), String(value == null ? '—' : value), preserve ? '<span class="badge bg-info text-dark">PRESERVED</span>' : '<span class="badge bg-danger">DELETE</span>']);
    };
    if (data && data.attendance) pair('Attendance rows', data.attendance.rows, false);
    if (data && data.scan_audit) pair('QR / scanner audit rows', data.scan_audit.rows, false);
    if (data && data.attendance_notification_logs) pair('Notification ledger rows', data.attendance_notification_logs.rows, false);
    if (data && data.students) pair('Students', data.students.permanent, true);
    if (data && data.guardians) pair('Guardians', data.guardians.permanent, true);
    if (data && data.student_guardians) pair('Student-guardian links', data.student_guardians.permanent, true);
    if (data && data.users) pair('Users (teachers / admin)', data.users.permanent, true);
    if (data && data.settings) pair('Settings rows', data.settings.permanent, true);
    if (data && data.school_calendar) pair('School calendar rows', data.school_calendar.permanent, true);
    var tbody = qs('#sf2PreviewCounts tbody');
    if (tbody) tbody.innerHTML = rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td class="text-end">' + r[1] + '</td><td>' + r[2] + '</td></tr>'; }).join('');
    var switches = document.getElementById('sf2ResetMsg');
    if (switches) {
      switches.innerHTML = '<div class="small text-muted">Absence automation: <strong>' + esc(data.absence_automation_enabled) + '</strong> · Guardian notifications: <strong>' + esc(data.absence_notifications_enabled) + '</strong> · Today: ' + esc(data.today) + '</div>';
    }
    updateExecuteEnabled();
  }

  function renderPreviewFallback() {
    var tbody = qs('#sf2PreviewCounts tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="3" class="text-danger">Could not load inventory.</td></tr>';
  }

  function refreshPreview() {
    return getJson('/api/sf2/reset/preview').then(function (r) {
      if (r.status === 200 && r.json && r.json.success) renderPreview(r.json.data);
      else renderPreviewFallback();
    }).catch(renderPreviewFallback);
  }

  // ---------- backups ----------
  function loadBackupList() {
    return getJson('/api/sf2/reset/artifacts').then(function (r) {
      if (r.status !== 200 || !r.json || r.json.success === false) { show('sf2BackupList', false); return; }
      var list = r.json.data.artifacts || [];
      var sel = document.getElementById('sf2BackupSelect');
      if (!sel) return;
      if (!list.length) { show('sf2BackupList', false); return; }
      show('sf2BackupList', true);
      var current = sel.value;
      sel.innerHTML = '<option value="">— select a verified backup —</option>' + list.filter(function (a) { return a.verified; }).map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.id) + ' (' + esc(a.total_rows) + ' rows, verified ' + esc(a.verified_at || '') + ')</option>';
      }).join('');
      if (current) sel.value = current;
      if (sel.value) backupSelected = sel.value;
      updateExecuteEnabled();
    }).catch(function () { show('sf2BackupList', false); });
  }

  function createBackup() {
    var reason = (document.getElementById('sf2BackupReason') || {}).value || '';
    var status = document.getElementById('sf2BackupStatus');
    var btn = document.getElementById('sf2CreateBackupBtn');
    var trimmed = reason.trim();
    if (trimmed.length < 3) { notify('Please provide a short reason (e.g. “pre-turnover SF2 reset”).', 'error'); return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Creating…'; }
    postJson('/api/sf2/reset/backup/create', { reason: trimmed }).then(function (r) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-shield-lock me-1"></i>Create verified backup'; }
      if (r.status !== 200 || !r.json || r.json.success === false) {
        if (status) status.textContent = 'Backup failed: ' + ((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status));
        notify('Backup failed.', 'error');
        return;
      }
      if (status) status.textContent = 'Backup ' + r.json.data.artifact.id + ' verified (' + r.json.data.artifact.total_rows + ' rows).';
      notify('Backup verified and restorable.', 'success');
      backupSelected = r.json.data.artifact.id;
      loadBackupList();
      updateExecuteEnabled();
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-shield-lock me-1"></i>Create verified backup'; }
      notify('Backup failed (network).', 'error');
    });
  }

  function selectBackupFromList() {
    var sel = document.getElementById('sf2BackupSelect');
    backupSelected = sel && sel.value ? sel.value : null;
    if (backupSelected) {
      var status = document.getElementById('sf2BackupStatus');
      if (status) status.textContent = 'Selected backup ' + backupSelected + '.';
    }
    updateExecuteEnabled();
  }

  // ---------- execute ----------
  function updateExecuteEnabled() {
    var btn = document.getElementById('sf2ExecuteResetBtn');
    var phrase = (document.getElementById('sf2ConfirmPhrase') || {}).value || '';
    var phraseOk = phrase.trim() === 'RESET SF2 RECORDS';
    if (btn) btn.disabled = !(backupSelected && phraseOk);
  }

  function executeReset() {
    var btn = document.getElementById('sf2ExecuteResetBtn');
    var reasonEl = document.getElementById('sf2BackupReason');
    var reason = reasonEl && reasonEl.value ? reasonEl.value.trim() : '';
    var phrase = (document.getElementById('sf2ConfirmPhrase') || {}).value || '';
    var msg = document.getElementById('sf2ResetMsg');
    if (phrase.trim() !== 'RESET SF2 RECORDS') { notify('Type RESET SF2 RECORDS exactly.', 'error'); return; }
    if (!backupSelected) { notify('Select a verified backup first.', 'error'); return; }
    if (!reason || reason.length < 3) { notify('Provide a short reason.', 'error'); return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Resetting…'; }
    if (msg) msg.innerHTML = '<span class="text-muted"><i class="bi bi-arrow-repeat me-1"></i>Executing SF2 reset — please wait…</span>';
    postJson('/api/sf2/reset/execute', { backup_id: backupSelected, reason: reason, confirm: 'RESET SF2 RECORDS' }).then(function (r) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-arrow-counterclockwise me-1"></i>Reset SF2 Records'; }
      if (r.status !== 200 || !r.json || r.json.success === false) {
        if (msg) msg.innerHTML = '<span class="text-danger"><i class="bi bi-x-circle me-1"></i>' + esc((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status)) + '</span>';
        notify('SF2 reset could not complete safely.', 'error');
        return;
      }
      if (msg) msg.innerHTML = '<span class="text-success"><i class="bi bi-check-circle me-1"></i><strong>SF2 records reset.</strong> Attendance automation and guardian notifications are now OFF. The school admin can enable them from Attendance Settings when ready.</span>';
      notify('SF2 reset complete — attendance automation and guardian notifications are OFF.', 'success');
      show('sf2ResetMsg', true);
      // Clear the phrase so the button cannot be re-clicked accidentally
      var p = document.getElementById('sf2ConfirmPhrase'); if (p) p.value = '';
      backupSelected = null;
      loadBackupList();
      refreshPreview();
      updateExecuteEnabled();
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-arrow-counterclockwise me-1"></i>Reset SF2 Records'; }
      if (msg) msg.innerHTML = '<span class="text-danger"><i class="bi bi-x-circle me-1"></i>Network error.</span>';
      notify('SF2 reset could not complete.', 'error');
    });
  }

  // ---------- wireup ----------
  function initSf2Reset() {
    if (!document.getElementById('sf2ResetModal')) return;
    var role = '';
    try { role = (JSON.parse(sessionStorage.getItem('currentUser') || '{}').role || ''); } catch(e) {}
    if (role && role !== 'Administrator') return;
    var bind = function (id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
    bind('sf2PreviewBtn', refreshPreview);
    bind('sf2CreateBackupBtn', createBackup);
    var selBackup = document.getElementById('sf2BackupSelect'); if (selBackup) selBackup.addEventListener('change', selectBackupFromList);
    var phrase = document.getElementById('sf2ConfirmPhrase'); if (phrase) phrase.addEventListener('input', updateExecuteEnabled);
    bind('sf2ExecuteResetBtn', executeReset);
    // When the modal opens, refresh preview + backup list
    var modal = document.getElementById('sf2ResetModal');
    if (modal && typeof modal.addEventListener === 'function') {
      modal.addEventListener('shown.bs.modal', function () { refreshPreview(); loadBackupList(); });
    }
    refreshPreview();
    loadBackupList();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSf2Reset);
  } else { initSf2Reset(); }
  window.initSf2Reset = initSf2Reset;
})();
