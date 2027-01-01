/**
 * Admin → Settings → System Handover
 * Super Admin preparation module for official turnover.
 *
 * Every destructive operation is consented by the operator typing RESET TEST DATA.
 * Inventory numbers are read live from the server — never computed locally.
 */
(function () {
  'use strict';

  function qs(sel, scope) { return (scope || document).querySelector(sel); }
  function qsa(sel, scope) { return Array.from((scope || document).querySelectorAll(sel)); }
  function setText(id, v) { var e = document.getElementById(id); if (e) e.textContent = (v == null ? '—' : String(v)); }
  function setHTML(id, v) { var e = document.getElementById(id); if (e) e.innerHTML = (v == null ? '' : String(v)); }
  function show(id, v) { var e = document.getElementById(id); if (e) e.style.display = v ? '' : 'none'; }
  function setBadge(el, tone) { if (!el) return; el.className = 'badge ' + ({ ok: 'bg-success', warn: 'bg-warning text-dark', bad: 'bg-danger', info: 'bg-info text-dark', muted: 'bg-secondary' }[tone] || 'bg-secondary'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function api(path, opts) {
    var o = Object.assign({ credentials: 'include' }, opts || {});
    if (o.body && typeof o.body === 'object' && !(o.body instanceof FormData)) {
      o.body = JSON.stringify(o.body);
      o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
    }
    return fetch(path, o).then(function (r) { return r.json().then(function (j) { return { status: r.status, json: j }; }); });
  }
  function postJson(path, body) {
    return api(path, { method: 'POST', body: body || {} }).then(function (r) { return r; });
  }
  function notify(msg, type) {
    if (typeof showSettingsNotification === 'function') return showSettingsNotification(msg, type || 'info');
    var el = document.getElementById('handoverHandoverMsg'); if (el) el.textContent = msg;
  }

  // ---------- state ----------
  var lastInventory = null, lastChecklist = null, lastReport = null;

  // ---------- inventory ----------
  function renderInventory(inv) {
    lastInventory = inv;
    var permRows = inv.permanent && inv.permanent.rows_total;
    setText('handoverPermCount', permRows == null ? '—' : permRows.toLocaleString());
    setText('handoverTestStudents', (inv.test_fixtures && inv.test_fixtures.students_identified) == null ? '—' : String(inv.test_fixtures.students_identified));
    setText('handoverTestAttendance', (inv.test_fixtures && inv.test_fixtures.breakdown && inv.test_fixtures.breakdown.attendance) == null ? '—' : String(inv.test_fixtures.breakdown.attendance));
    var ptbody = qs('#handoverPermanentTable tbody');
    if (ptbody) {
      ptbody.innerHTML = (inv.permanent.tables || []).map(function (t) {
        return '<tr><td><code>' + esc(t.table) + '</code></td><td class="text-end">' + esc(t.rows == null ? 'n/a' : Number(t.rows).toLocaleString()) + '</td><td><span class="badge bg-info text-dark">' + esc(t.classification) + '</span></td></tr>';
      }).join('');
    }
    var ttbody = qs('#handoverTestTable tbody');
    if (ttbody) {
      ttbody.innerHTML = (inv.resettable.tables || []).map(function (t) {
        var testRows = (inv.test_fixtures && inv.test_fixtures.breakdown && inv.test_fixtures.breakdown[t.table]);
        return '<tr><td><code>' + esc(t.table) + '</code></td><td class="text-end">' + esc(testRows == null ? '—' : testRows) + '</td><td class="text-end">' + esc(t.rows == null ? 'n/a' : Number(t.rows).toLocaleString()) + '</td></tr>';
      }).join('');
    }
    var rtbody = qs('#handoverReviewTable tbody');
    if (rtbody) {
      rtbody.innerHTML = (inv.review_required.tables || []).map(function (t) {
        return '<tr><td><code>' + esc(t.table) + '</code></td><td>' + esc(t.reason) + '</td></tr>';
      }).join('');
    }
    setText('handoverInventoryMeta', 'Generated ' + (inv.generated_at || '') + ' — generator ' + (inv.generator || '') + '. Integrity: orphan_attendance=' + (inv.integrity && inv.integrity.orphan_attendance) + ', qr_unique=' + (inv.integrity && inv.integrity.qr_unique));
    setText('handoverLastReset', inv.totals ? ('System totals — attendance=' + inv.totals.attendance + ', scan_audit=' + inv.totals.scan_audit + ', notification_ledger=' + inv.totals.notification_ledger) : 'Inventory generated.');
    // switches
    var a = inv.integrity && inv.integrity.absence_automation_enabled; var n = inv.integrity && inv.integrity.absence_notifications_enabled;
    setText('handoverAbsenceSwitch', a ? 'automation ON' : 'automation OFF');
    setText('handoverNotifySwitch', n ? 'notifications ON' : 'notifications OFF');
  }

  function renderChecklist(cl) {
    lastChecklist = cl;
    setText('handoverChecklistScore', cl.passed + '/' + cl.total + ' (' + cl.progress + '%)');
    var bar = document.getElementById('handoverChecklistBar');
    if (bar) { bar.style.width = (cl.progress || 0) + '%'; bar.textContent = ''; }
    setText('handoverChecklistText', cl.progress + '%');
    var tbody = qs('#handoverChecklistTable tbody');
    if (tbody) {
      tbody.innerHTML = (cl.items || []).map(function (i) {
        var ok = i.pass;
        var badge = ok ? '<span class="badge bg-success">PASS</span>' : '<span class="badge bg-danger">FAIL</span>';
        var type = i.type === 'auto' ? '<span class="badge bg-info text-dark">auto</span>' : '<span class="badge bg-warning text-dark">manual</span>';
        var evidence = i.type === 'manual' && !i.pass
          ? '<div class="input-group input-group-sm mt-1"><input type="text" class="form-control handoverEvidence" placeholder="evidence (e.g. what you checked)" data-item="' + esc(i.id) + '" value="' + esc(i.evidence || '') + '"><button type="button" class="btn btn-outline-primary handoverMarkBtn" type="button" data-item="' + esc(i.id) + '"><i class="bi bi-check-lg"></i> Mark verified</button></div>'
          : '';
        return '<tr><td>' + esc(i.label) + '</td><td>' + type + '</td><td>' + badge + '</td><td><div class="small">' + esc(i.detail || '') + '</div>' + evidence + '</td></tr>';
      }).join('');
    }
    var canComplete = cl.all_complete;
    var btn = document.getElementById('handoverCompleteBtn');
    if (btn) btn.disabled = !canComplete;
    var bdg = document.getElementById('handoverReadyBadge');
    if (bdg) { bdg.textContent = canComplete ? 'READY FOR REVIEW' : 'NOT READY'; bdg.className = 'badge ' + (canComplete ? 'bg-success' : 'bg-warning text-dark'); }
    // un-verify buttons? keep simple
  }

  function renderBackups(list) {
    var tbody = qs('#handoverBackupTable tbody');
    var sel = document.getElementById('handoverBackupSelect');
    if (tbody) {
      if (!list || !list.length) { tbody.innerHTML = '<tr><td colspan="5" class="text-muted">No backup artifacts yet. Create one before reset.</td></tr>'; }
      else tbody.innerHTML = list.map(function (a) {
        var v = a.verified ? '<span class="badge bg-success">verified</span>' : '<span class="badge bg-danger">not verified</span>';
        var size = a.size_bytes == null ? '—' : (Number(a.size_bytes) >= 1024 ? (Number(a.size_bytes) / 1024).toFixed(1) + ' KB' : Number(a.size_bytes) + ' B');
        return '<tr><td><div class="fw-semibold">' + esc(a.id) + '</div><div class="small text-muted">' + esc(a.created_at) + '</div><div class="small text-muted">' + size + '</div></td><td class="small">' + esc(a.reason || '') + '</td><td class="text-end">' + esc(a.total_rows) + '</td><td>' + v + '</td><td class="d-flex gap-1"><button type="button" class="btn btn-sm btn-outline-info handoverVerifyBtn" data-id="' + esc(a.id) + '" title="Verify"><i class="bi bi-shield-check"></i></button><button type="button" class="btn btn-sm btn-outline-secondary handoverExportBtn" data-id="' + esc(a.id) + '" title="Export SQL"><i class="bi bi-download"></i></button><button type="button" class="btn btn-sm btn-outline-warning handoverRestoreBtn" data-id="' + esc(a.id) + '" title="Restore"><i class="bi bi-arrow-counterclockwise"></i></button></td></tr>';
      }).join('');
    }
    if (sel) {
      var cur = sel.value;
      sel.innerHTML = '<option value="">— select verified backup —</option>' + (list || []).filter(function (a) { return a.verified; }).map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.id) + ' (' + esc(a.total_rows) + ' rows, ' + esc(a.scope) + ')</option>';
      }).join('');
      if (cur) sel.value = cur;
    }
  }

  function renderAudits(audits) {
    var tbody = qs('#handoverAuditTable tbody');
    if (!tbody) return;
    if (!audits || !audits.length) { tbody.innerHTML = '<tr><td colspan="6" class="text-muted">No reset or audit events recorded.</td></tr>'; return; }
    tbody.innerHTML = audits.map(function (a) {
      var deleted = a.total_deleted ? Object.keys(a.total_deleted).map(function (k) { return k + '=' + a.total_deleted[k]; }).join(', ') : '—';
      var tone = /success|handed_over|complete/i.test(a.result || '') ? 'bg-success' : (/partial|fail|abort/i.test(a.result || '') ? 'bg-danger' : 'bg-secondary');
      return '<tr><td class="small">' + esc(a.timestamp || '') + '</td><td>' + esc(a.action) + '</td><td>' + esc(a.actor || '') + '</td><td><span class="badge ' + tone + '">' + esc(a.result || '') + '</span></td><td class="small">' + esc(deleted) + '</td><td>' + esc(a.reason || '') + '</td></tr>';
    }).join('');
  }

  // ---------- network calls ----------
  function refreshInventory() {
    var btn = document.getElementById('handoverRefreshInventoryBtn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Loading…'; }
    return api('/api/handover/inventory', { method: 'GET' }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success) renderInventory(r.json.data);
      else notify('Inventory load failed (HTTP ' + r.status + ').', 'error');
    }).catch(function () { notify('Inventory load failed.', 'error'); }).finally(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-arrow-clockwise me-1"></i>Refresh'; }
    });
  }
  function refreshChecklist() {
    return api('/api/handover/checklist', { method: 'GET' }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success) renderChecklist(r.json.data);
      else notify('Checklist load failed (HTTP ' + r.status + ').', 'error');
    }).catch(function () { notify('Checklist load failed.', 'error'); });
  }
  function refreshBackups() {
    return api('/api/handover/artifacts', { method: 'GET' }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success) renderBackups(r.json.data.artifacts);
      else notify('Backup list failed (HTTP ' + r.status + ').', 'error');
    }).catch(function () { notify('Backup list failed.', 'error'); });
  }
  function refreshAudits() {
    return api('/api/handover/audit', { method: 'GET' }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success) renderAudits(r.json.data.audits);
      else notify('Audit load failed (HTTP ' + r.status + ').', 'error');
    }).catch(function () { notify('Audit load failed.', 'error'); });
  }

  // ---------- preview ----------
  function currentScope() {
    return qsa('.handoverScope').filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
  }
  function buildScopeBody() {
    var body = { scope: currentScope() };
    var ds = document.getElementById('handoverDeleteTestStudents');
    var dg = document.getElementById('handoverDeleteTestGuardians');
    if (ds) body.delete_test_students = !!ds.checked;
    if (dg) body.delete_test_guardians = !!dg.checked;
    return body;
  }
  function setScope(scopeCsv) {
    var wanted = (scopeCsv || '').split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
    var boxes = qsa('.handoverScope');
    boxes.forEach(function (b) { b.checked = wanted.indexOf(b.value) !== -1; });
  }
  function previewReset() {
    var out = document.getElementById('handoverPreviewOut');
    var btn = document.getElementById('handoverPreviewBtn');
    var scopes = currentScope();
    if (!scopes.length) { notify('Select at least one scope (A, B, C).', 'error'); return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Computing…'; }
    postJson('/api/handover/preview', buildScopeBody()).then(function (r) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-eye me-1"></i>Preview impact'; }
      if (r.status !== 200 || !r.json || r.json.success === false) { notify('Preview failed: ' + ((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status)), 'error'); return; }
      var d = r.json.data;
      var s = [];
      s.push('Candidates to reset (test-linked rows only):');
      s.push('  attendance           : ' + d.counts.attendance);
      s.push('  scan_audit           : ' + d.counts.scan_audit);
      s.push('  notification_logs    : ' + d.counts.attendance_notification_logs);
      if (d.counts.students_to_remove) s.push('  students to remove (explicit fixtures) : ' + d.counts.students_to_remove);
      if (d.counts.guardian_links_to_remove) s.push('  guardian links to remove              : ' + d.counts.guardian_links_to_remove);
      if (d.counts.guardians_to_remove) s.push('  orphan guardians to remove          : ' + d.counts.guardians_to_remove);
      s.push('');
      s.push('Totals in database (ALL records):');
      s.push('  attendance total              : ' + d.permanent_before.attendance_total);
      s.push('  guardians total             : ' + d.permanent_before.guardians);
      s.push('  students total               : ' + d.permanent_before.students);
      s.push('  users total                  : ' + d.permanent_before.users);
      s.push('  ledger total                 : ' + d.permanent_before.ledger_total);
      s.push('');
      s.push('Nothing in permanent tables is touched. Review-required rows are never deleted.');
      s.push('Test fixtures: ' + (d.test_students.map(function (t) { return t.student_id; }).join(', ') || 'none'));
      out.textContent = s.join('\n');
      show('handoverPreviewOut', true);
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-eye me-1"></i>Preview impact'; }
      notify('Preview failed.', 'error');
    });
  }

  // ---------- backup ----------
  async function createBackup() {
    var reason = (document.getElementById('handoverBackupReason') || {}).value || '';
    var msg = document.getElementById('handoverBackupMsg');
    var btn = document.getElementById('handoverCreateBackupBtn');
    if (!reason || reason.trim().length < 3) { notify('Give a short reason for the backup (e.g. pre-turnover verification).', 'error'); return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Creating…'; }
    try {
      var r = await postJson('/api/handover/backup/create', { scope: currentScope(), delete_test_students: !!document.getElementById('handoverDeleteTestStudents')?.checked, delete_test_guardians: !!document.getElementById('handoverDeleteTestGuardians')?.checked, reason: reason.trim() });
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-plus-circle me-1"></i>Create verified backup'; }
      if (r.status !== 200 || !r.json || r.json.success === false) { if (msg) msg.textContent = 'Backup failed: ' + ((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status)); notify('Backup failed.', 'error'); await refreshBackups(); return; }
      if (msg) msg.textContent = 'Backup ' + r.json.data.artifact.id + ' verified ' + (r.json.data.artifact.verified ? 'OK' : 'FAILED') + ' — ' + r.json.data.artifact.total_rows + ' rows included.';
      notify('Backup verified (' + r.json.data.artifact.total_rows + ' rows).', 'success');
      await refreshBackups();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-plus-circle me-1"></i>Create verified backup'; }
      if (msg) msg.textContent = 'Backup failed (network).';
      notify('Backup failed.', 'error');
      await refreshBackups();
    }
  }

  // ---------- reset execute ----------
  function executeReset() {
    var confirm = (document.getElementById('handoverResetConfirm') || {}).value || '';
    var backupId = (document.getElementById('handoverBackupSelect') || {}).value || '';
    var msg = document.getElementById('handoverResetMsg');
    var btn = document.getElementById('handoverExecuteBtn');
    var reasonEl = document.getElementById('handoverBackupReason');
    var reason = reasonEl && reasonEl.value ? reasonEl.value.trim() : '';
    if (!backupId) { notify('Select a verified backup first.', 'error'); return; }
    if (confirm.trim() !== 'RESET TEST DATA') { notify('Type RESET TEST DATA exactly to proceed.', 'error'); return; }
    if (!reason || reason.length < 3) { notify('Give a short reason for the reset.', 'error'); return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Resetting…'; }
    if (msg) msg.textContent = 'Executing reset…';
    postJson('/api/handover/execute', { scope: currentScope(), delete_test_students: !!document.getElementById('handoverDeleteTestStudents')?.checked, delete_test_guardians: !!document.getElementById('handoverDeleteTestGuardians')?.checked, backup_id: backupId, reason: reason, confirm: confirm.trim() }).then(function (r) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-trash3 me-1"></i>EXECUTE RESET'; }
      if (r.status !== 200 || !r.json || r.json.success === false) {
        var detail = (r.json && r.json.message) || (r.json && r.json.error) || ('HTTP ' + r.status);
        if (r.json && r.json.reason) detail += ' Reason: ' + r.json.reason + '.';
        if (r.json && r.json.backup_fingerprint) detail += ' Backup fingerprint: ' + r.json.backup_fingerprint + '.';
        if (r.json && r.json.current_fingerprint) detail += ' Current fingerprint: ' + r.json.current_fingerprint + '.';
        if (r.json && r.json.backup_scope) detail += ' Backup scope: ' + r.json.backup_scope + '.';
        if (r.json && r.json.selected_scope) detail += ' Selected scope: ' + r.json.selected_scope + '.';
        if (r.json && r.json.fresh_backup_required) detail += ' A fresh verified backup is required.';
        if (msg) msg.textContent = 'Reset failed: ' + detail;
        notify('Reset stopped — verify no further changes were made.', 'error');
        refreshInventory(); refreshChecklist(); refreshAudits(); return;
      }
      if (msg) msg.textContent = 'Reset complete and verified. ' + JSON.stringify(r.json.data.total_deleted || {});
      notify('Test-data reset complete and verified.', 'success');
      refreshInventory(); refreshChecklist(); refreshAudits();
    }).catch(function () { if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-trash3 me-1"></i>EXECUTE RESET'; } if (msg) msg.textContent = 'Reset failed (network).'; notify('Reset failed. Refresh to inspect state.', 'error'); });
  }

  // ---------- checklist manual marks ----------
  function delegateMark(e) {
    var btn = e.target.closest ? e.target.closest('.handoverMarkBtn') : (e.target.classList && e.target.classList.contains('handoverMarkBtn') ? e.target : null);
    if (!btn) return;
    var item = btn.getAttribute('data-item');
    var input = (btn.closest('tr') || document).querySelector('.handoverEvidence[data-item="' + item + '"]');
    var evidence = input ? input.value.trim() : '';
    if (!evidence || evidence.length < 3) { notify('Write a short evidence note first.', 'error'); return; }
    btn.disabled = true;
    postJson('/api/handover/checklist/mark', { item: item, evidence: evidence }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success) { notify('Checklist item recorded.', 'success'); refreshChecklist(); }
      else { notify('Could not mark item (HTTP ' + r.status + ').', 'error'); }
      btn.disabled = false;
    }).catch(function () { btn.disabled = false; notify('Could not mark item.', 'error'); });
  }

  // ---------- report / completion ----------
  function generateReport() {
    var btn = document.getElementById('handoverGenerateReportBtn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Generating…'; }
    postJson('/api/handover/readiness/report', {}).then(function (r) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-text me-1"></i>Generate Readiness Report'; }
      if (r.status !== 200 || !r.json || r.json.success === false) { notify('Report not ready: ' + ((r.json && r.json.message) || ('HTTP ' + r.status)), 'error'); return; }
      lastReport = r.json.data.report;
      renderReport(lastReport);
      notify(lastReport.status === 'READY_FOR_REVIEW' ? 'Readiness: READY FOR REVIEW.' : 'Checklist incomplete — outstanding items flagged in report.', lastReport.status === 'READY_FOR_REVIEW' ? 'success' : 'warning');
    }).catch(function () { if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-file-text me-1"></i>Generate Readiness Report'; } notify('Report failed.', 'error'); });
  }
  function viewReport() {
    api('/api/handover/readiness/report', { method: 'GET' }).then(function (r) {
      if (r.status === 200 && r.json && r.json.success && r.json.data && r.json.data.report) renderReport(r.json.data.report);
      else notify('No report generated yet.', 'info');
    }).catch(function () { notify('Report load failed.', 'error'); });
  }
  function renderReport(rep) {
    var pre = document.getElementById('handoverReportPre');
    if (!pre) return;
    pre.textContent = JSON.stringify(rep, null, 2);
    show('handoverReportPre', true);
  }
  function completeHandover() {
    var btn = document.getElementById('handoverCompleteBtn');

    function doComplete(phrase) {
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i>Completing…'; }
      return postJson('/api/handover/complete', { confirm: String(phrase).trim(), note: 'Admin confirmed official turnover via System Handover panel.' }).then(function (r) {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-unlock me-1"></i>OFFICIAL HANDOVER'; }
        if (r.status !== 200 || !r.json || r.json.success === false) { notify('Completion blocked: ' + ((r.json && r.json.message) || ('HTTP ' + r.status)), 'error'); return false; }
        notify('Attendance automation remains OFF. Activate it from Attendance settings when the school is ready.', 'success');
        var st = document.getElementById('handoverCompleteState'); if (st) st.textContent = r.json.data.handover.at;
        refreshAudits();
        if (window.ModalUI) {
          window.ModalUI.success({
            id: 'handoverCompleteResult',
            title: 'Official Handover Complete',
            status: 'Automation remains OFF',
            message: 'AttendSync has been marked as officially handed over. Attendance automation is still disabled.',
            note: 'Activate attendance automation from Attendance settings when the school is ready.',
            actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
          });
        }
        return true;
      }).catch(function () { if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-unlock me-1"></i>OFFICIAL HANDOVER'; } notify('Completion failed.', 'error'); return false; });
    }

    if (window.ModalUI) {
      window.ModalUI.open({
        id: 'handoverCompleteModal',
        type: 'danger',
        title: 'Mark as Officially Handed Over?',
        status: 'Does NOT activate attendance automation',
        message: 'Proceed only when the school signs off. Type OFFICIALLY HANDED OVER to confirm official turnover.',
        content: '<div class="as-modal__content">' +
          '<label for="handoverConfirmPhrase" class="form-label" style="font-size:.74rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b;">Type <code>OFFICIALLY HANDED OVER</code></label>' +
          '<input type="text" class="form-control" id="handoverConfirmPhrase" autocomplete="off" spellcheck="false">' +
          '<div id="handoverPhraseError" class="text-danger mt-1" style="display:none;font-size:.78rem;">Type OFFICIALLY HANDED OVER exactly.</div>' +
          '</div>',
        backdropDismiss: false,
        actions: [
          { label: 'Cancel', variant: 'secondary', value: false },
          { label: 'Complete Handover', variant: 'danger', icon: 'bi-unlock', autofocus: true, busyLabel: 'Completing…',
            onClick: function () {
              var input = document.getElementById('handoverConfirmPhrase');
              var phrase = input ? input.value.trim() : '';
              var err = document.getElementById('handoverPhraseError');
              if (phrase !== 'OFFICIALLY HANDED OVER') {
                if (err) err.style.display = 'block';
                if (input) { input.style.borderColor = '#dc2626'; input.focus(); }
                return false;
              }
              if (err) err.style.display = 'none';
              return doComplete(phrase);
            } }
        ]
      });
      return;
    }

    // Legacy fallback when ModalUI is unavailable.
    var confirmed = window.confirm('Mark AttendSync as OFFICIALLY handed over? This does NOT activate attendance automation. Proceed only when the school signs off.');
    if (!confirmed) return;
    var phrase = window.prompt('Type OFFICIALLY HANDED OVER to confirm official turnover:', '');
    if (phrase === null) return;
    if (String(phrase).trim() !== 'OFFICIALLY HANDED OVER') { notify('Phrase mismatch — not marked.', 'error'); return; }
    doComplete(String(phrase).trim());
  }

  // ---------- wireup ----------
  var handoverInited = false;
  function initHandoverUI() {
    if (handoverInited || !document.getElementById('section-handover')) return;
    handoverInited = true;
    var bind = function (id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
    bind('handoverRefreshInventoryBtn', refreshInventory);
    bind('handoverRefreshAuditBtn', refreshAudits);
    bind('handoverPreviewBtn', previewReset);
    bind('handoverCreateBackupBtn', createBackup);
    bind('handoverListBackupsBtn', refreshBackups);
    bind('handoverExecuteBtn', executeReset);
    bind('handoverResetAttendanceBtn', function () { setScope('A'); previewReset(); });
    bind('handoverResetNotificationsBtn', function () { setScope('B'); previewReset(); });
    bind('handoverResetScansBtn', function () { setScope('C'); previewReset(); });
    bind('handoverResetAllApprovedBtn', function () { setScope('A,B,C'); previewReset(); });
    bind('handoverGenerateReportBtn', generateReport);
    bind('handoverViewReportBtn', viewReport);
    bind('handoverCompleteBtn', completeHandover);
    document.addEventListener('click', delegateMark);
    document.addEventListener('click', function (e) {
      var vb = e.target.closest && e.target.closest('.handoverVerifyBtn');
      if (vb) {
        var vid = vb.getAttribute('data-id');
        vb.disabled = true;
        api('/api/handover/artifacts/' + encodeURIComponent(vid) + '/verify', { method: 'GET' }).then(function (r) {
          vb.disabled = false;
          if (r.status === 200 && r.json && r.json.success) { notify('Backup ' + vid + ' verified.', 'success'); refreshBackups(); }
          else notify('Verification failed: ' + ((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status)), 'error');
        }).catch(function () { vb.disabled = false; notify('Verification failed.', 'error'); });
        return;
      }
      var rb = e.target.closest && e.target.closest('.handoverRestoreBtn');
      if (rb) {
        var rid = rb.getAttribute('data-id');

        function doRestore() {
          rb.disabled = true;
          return postJson('/api/handover/restore', { backup_id: rid, confirm: 'RESTORE BACKUP' }).then(function (r) {
            rb.disabled = false;
            if (r.status === 200 && r.json && r.json.success) { notify('Restore complete and verified.', 'success'); refreshInventory(); refreshBackups(); refreshAudits(); }
            else notify('Restore failed: ' + ((r.json && (r.json.message || r.json.error)) || ('HTTP ' + r.status)), 'error');
          }).catch(function () { rb.disabled = false; notify('Restore failed.', 'error'); });
        }

        if (window.ModalUI) {
          window.ModalUI.open({
            id: 'handoverRestoreModal',
            type: 'danger',
            title: 'Restore Backup?',
            status: 'Re-inserts captured rows',
            message: 'Restore backup ' + rid + '? This will re-insert its captured rows. Type RESTORE BACKUP to confirm.',
            content: '<div class="as-modal__content">' +
              '<label for="handoverRestorePhrase" class="form-label" style="font-size:.74rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b;">Type <code>RESTORE BACKUP</code></label>' +
              '<input type="text" class="form-control" id="handoverRestorePhrase" autocomplete="off" spellcheck="false">' +
              '<div id="handoverRestoreError" class="text-danger mt-1" style="display:none;font-size:.78rem;">Type RESTORE BACKUP exactly.</div>' +
              '</div>',
            backdropDismiss: false,
            actions: [
              { label: 'Cancel', variant: 'secondary', value: false },
              { label: 'Restore Backup', variant: 'danger', icon: 'bi-arrow-counterclockwise', autofocus: true, busyLabel: 'Restoring…',
                onClick: function () {
                  var input = document.getElementById('handoverRestorePhrase');
                  var phrase = input ? input.value.trim() : '';
                  var err = document.getElementById('handoverRestoreError');
                  if (phrase !== 'RESTORE BACKUP') {
                    if (err) err.style.display = 'block';
                    if (input) { input.style.borderColor = '#dc2626'; input.focus(); }
                    return false;
                  }
                  if (err) err.style.display = 'none';
                  return doRestore();
                } }
            ]
          });
          return;
        }

        // Legacy fallback
        if (!window.confirm('Restore backup ' + rid + '? This will re-insert its captured rows.')) return;
        var phrase = window.prompt('Type RESTORE BACKUP to confirm:', '');
        if (String(phrase).trim() !== 'RESTORE BACKUP') { notify('Restore cancelled.', 'error'); return; }
        doRestore();
        return;
      }
      var eb = e.target.closest && e.target.closest('.handoverExportBtn');
      if (!eb) return;
      var id = eb.getAttribute('data-id');
      api('/api/handover/artifacts/' + encodeURIComponent(id) + '/export', { method: 'GET' }).then(function (r) {
        if (r.status === 200 && r.json && r.json.success) {
          var pre = document.createElement('pre');
          pre.className = 'small mt-2'; pre.style.cssText = 'white-space:pre-wrap;background:#f1f5f9;padding:0.5rem;max-height:240px;overflow:auto;';
          pre.textContent = r.json.data.sql;
          var out = document.getElementById('handoverPreviewOut'); if (out) { out.textContent = r.json.data.sql; show('handoverPreviewOut', true); }
          notify('Restore SQL loaded below.', 'success');
        } else notify('Export failed (HTTP ' + r.status + ').', 'error');
      }).catch(function () { notify('Export failed.', 'error'); });
    });
    refreshInventory();
    refreshChecklist();
    refreshBackups();
    refreshAudits();
  }
  // The Settings fragment is loaded lazily by the SPA router. If the section
  // isn't here yet (SPA still on Dashboard), poll until it appears, then init.
  function initHandoverWhenReady() {
    if (handoverInited) return;
    if (document.getElementById('section-handover')) { initHandoverUI(); return; }
    setTimeout(initHandoverWhenReady, 250);
  }
  initHandoverWhenReady();

  window.initHandoverUI = initHandoverUI;
})();
