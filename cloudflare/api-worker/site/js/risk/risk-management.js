/**
 * AttendSync - Risk Management Module
 * Initial functional UI for the Risk System.
 * All data comes from backend/risk_api.php  no frontend risk calculations.
 */

// ============================================
// STATE
// ============================================
var riskState = {
    currentTab: 'overview',
    activeFilter: 'high',
    studentsRisk: [],
    filteredStudents: [],
    alerts: [],
    interventions: [],
    summary: null,
    config: {},
    analytics: null,
    isLoading: false,
    userRole: '',
    userGrade: '',
    userSection: ''
};

// ============================================
// INITIALIZATION
// ============================================
function initRiskManagement() {
    console.log('Risk Management: Initializing...');

    var user = {};
    try { user = JSON.parse(sessionStorage.getItem('currentUser') || '{}'); } catch(e) {}
    riskState.userRole = user.role || '';
    riskState.userGrade = user.grade || '';
    riskState.userSection = user.section || '';

    // Show admin-only elements
    if (riskState.userRole === 'Administrator') {
        var configTab = document.getElementById('riskConfigTab');
        if (configTab) configTab.style.display = '';
        var actionsBar = document.getElementById('riskActionsBar');
        if (actionsBar) actionsBar.style.display = '';
    }

    // Populate grade filter for teachers
    if (riskState.userRole === 'Teacher' && riskState.userGrade) {
        var gradeFilter = document.getElementById('riskGradeFilter');
        if (gradeFilter) {
            gradeFilter.value = riskState.userGrade;
            gradeFilter.disabled = true;
        }
    }

    // GETs are read-only now (Phase 5): persist missing evaluations via the
    // explicit POST ensure first, then load. Failure to ensure still loads
    // whatever is cached.
    fetch(APP.BACKEND + 'risk_api.php?action=ensure_evaluations', { method: 'POST', credentials: 'include' })
        .catch(function(){})
        .then(function(){ loadRiskSummary(); filterOverviewCards('high'); });
    console.log('Risk Management initialized');
}

// ============================================
// TAB SWITCHING
// ============================================
function switchRiskTab(tab) {
    riskState.currentTab = tab;

    // Update tab buttons
    document.querySelectorAll('.risk-tab').forEach(function(btn) {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });

    // Update tab content
    document.querySelectorAll('.risk-tab-content').forEach(function(el) {
        el.classList.remove('active');
    });
    var target = document.getElementById('riskTab-' + tab);
    if (target) target.classList.add('active');

    // Load data for the selected tab
    switch(tab) {
        case 'overview':
            loadRiskSummary();
            filterOverviewCards('high');
            break;
        case 'students':
            loadStudentsRisk();
            break;
        case 'alerts':
            loadAlerts();
            break;
        case 'interventions':
            loadInterventions();
            break;
        case 'analytics':
            loadAnalytics();
            break;
        case 'config':
            loadRiskConfig();
            break;
    }
}

// ============================================
// RISK SUMMARY (Overview Tab)
// ============================================
function loadRiskSummary() {
    var container = document.getElementById('riskSummaryCards');
    if (!container) return;

    fetch(APP.BACKEND + 'risk_api.php?action=get_risk_summary', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                var d = data.data;
                // riskSummary() returns { by_level:{LOW,MODERATE,HIGH}, open_interventions,
                // active_alerts, cached_students, last_evaluated }. The cards were reading
                // non-existent `total_students`/`low_count`/`moderate_count`/`high_count`/
                // `intervention_required` -> always 0. Map the real fields (back-compat fallbacks).
                var by = d.by_level || {};
                setText('riskTotalEvaluated', d.evaluated_students != null ? d.evaluated_students : 0);
                setText('riskLowCount', (by.LOW != null ? by.LOW : (d.low_count || 0)));
                setText('riskModerateCount', (by.MODERATE != null ? by.MODERATE : (d.moderate_count || 0)));
                setText('riskHighCount', (by.HIGH != null ? by.HIGH : (d.high_count || 0)));
                setText('riskInterventionCount', (d.open_interventions != null ? d.open_interventions : (d.intervention_required || 0)));
                setText('riskActiveAlerts', (d.active_alerts || 0));
                riskState.summary = d;
            } else {
                showToast('Failed to load risk summary', 'error');
            }
        })
        .catch(function(err) {
            console.error('Risk summary error:', err);
            // Total Students card removed; only evaluated counters remain.
            setText('riskLowCount', '--');
            setText('riskModerateCount', '--');
            setText('riskHighCount', '--');
            setText('riskInterventionCount', '--');
            setText('riskActiveAlerts', '--');
        });
}

// ============================================
// STUDENTS RISK LIST (Students Tab)
// ============================================
function loadStudentsRisk() {
    var container = document.getElementById('studentsRiskContainer');
    if (!container) return;
    container.innerHTML = '<div class="risk-loading">Loading student risk data...</div>';

    var gradeFilter = document.getElementById('riskGradeFilter');
    var url = APP.BACKEND + 'risk_api.php?action=get_students_risk';
    if (gradeFilter && gradeFilter.value) {
        url += '&grade=' + encodeURIComponent(gradeFilter.value);
    }

    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                // get_students_risk returns { students: [...], total }; accept array too.
                var payload = data.data;
                var list = Array.isArray(payload) ? payload : ((payload && payload.students) || []);
                riskState.studentsRisk = list;
                riskState.filteredStudents = list.slice();
                renderStudentsRiskTable(container, riskState.filteredStudents);
            } else {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-inbox"></i>No risk data available.</div>';
            }
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-error"><i class="bi bi-exclamation-triangle"></i> Failed to load student risk data.</div>';
        });
}

function filterStudentRisk() {
    var level = (document.getElementById('riskLevelFilter') || {}).value || '';
    var grade = (document.getElementById('riskGradeFilter') || {}).value || '';
    var search = (document.getElementById('riskSearchFilter') || {}).value.toLowerCase();

    riskState.filteredStudents = (riskState.studentsRisk || []).filter(function(s) {
        if (level && s.risk_level !== level) return false;
        var info = s.student_info || s;
        if (grade && (info.grade || '') !== grade) return false;
        if (search) {
            var fullName = ((info.first_name) || '') + ' ' + ((info.last_name) || '');
            if (fullName.toLowerCase().indexOf(search) === -1) return false;
        }
        return true;
    });

    var container = document.getElementById('studentsRiskContainer');
    if (container) renderStudentsRiskTable(container, riskState.filteredStudents);
}

function renderStudentsRiskTable(container, students) {
    if (!students || students.length === 0) {
        container.innerHTML = '<div class="risk-empty"><i class="bi bi-inbox"></i>No students currently require attendance-risk monitoring. Risk evaluations will appear when sufficient SF2 attendance records are available.</div>';
        return;
    }

    var html = '<div class="risk-table-wrapper"><table class="risk-table">';
    html += '<thead><tr>';
    html += '<th>Student</th><th>Grade</th><th>Section</th>';
    html += '<th>Attendance %</th><th>Total Absences</th><th>Consec. Absences</th>';
    html += '<th>Consec. Lates</th><th>Risk Level</th><th>Trigger</th>';
    html += '<th>Intervention</th><th>Last Evaluated</th>';
    html += '</tr></thead><tbody>';

    students.forEach(function(s) {
        // riskStudents returns c.*, s.student_id AS student_code, s.first_name, s.last_name,
        // s.grade, s.section (no nested student_info). Fall back to top-level fields.
        var info = s.student_info || { first_name: s.first_name || '', last_name: s.last_name || '', grade: s.grade || '', section: s.section || '', student_id: s.student_code || '' };
        var name = (info.first_name || s.first_name || '') + ' ' + (info.last_name || s.last_name || '');
        var isInsufficient = (s.risk_level === 'INSUFFICIENT_DATA');
        var riskClass = isInsufficient ? 'risk-badge-insufficient' : ('risk-badge-' + (s.risk_level || 'low').toLowerCase());
        var riskLabel = isInsufficient ? 'Not Yet Evaluated' : (s.risk_level || '--');
        var evalDate = s.evaluated_at ? formatDateTime(s.evaluated_at) : '--';
        var studentId = s.student_id;
        var grade = info.grade || s.grade || '';
        var section = info.section || s.section || '';
        var studentCode = info.student_id || s.student_code || '';

        html += '<tr>';
        html += '<td><a class="risk-student-link" href="javascript:void(0)" onclick="navigateToSF2ForStudent(' + studentId + ',\'' + riskEscapeHtml(grade) + '\',\'' + riskEscapeHtml(section) + '\',\'' + riskEscapeHtml(studentCode) + '\',\'' + riskJsStr(name) + '\')" title="View attendance for ' + riskEscapeHtml(name) + '"><strong>' + riskEscapeHtml(name) + '</strong></a><br><small class="text-muted">' + riskEscapeHtml(studentCode) + '</small></td>';
        html += '<td>' + riskEscapeHtml(grade) + '</td>';
        html += '<td>' + riskEscapeHtml(section) + '</td>';
        html += '<td>' + (s.attendance_pct != null ? s.attendance_pct + '%' : '--') + '</td>';
        html += '<td>' + (s.total_absences || 0) + '</td>';
        html += '<td>' + (s.consecutive_absences || 0) + '</td>';
        html += '<td>' + (s.consecutive_lates || 0) + '</td>';
        html += '<td><span class="risk-badge ' + riskClass + '">' + riskEscapeHtml(riskLabel || s.risk_level || '--') + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(formatTriggerReasons(s.trigger_reasons)) + '</small></td>';
        if (s.requires_intervention == 1) {
            html += '<td><a class="risk-intervention-flag risk-intervention-link" href="javascript:void(0)" onclick="navigateToInterventionForStudent(' + studentId + ')" title="View intervention for ' + riskEscapeHtml(name) + '"><i class="bi bi-exclamation-circle"></i> Yes</a></td>';
        } else {
            html += '<td><span class="text-muted">No</span></td>';
        }
        html += '<td><small class="text-muted">' + evalDate + '</small></td>';
        html += '</tr>';
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
}

// ============================================
// ALERTS
// ============================================
function loadAlerts() {
    var container = document.getElementById('alertsContainer');
    if (!container) return;
    container.innerHTML = '<div class="risk-loading">Loading alerts...</div>';

    var status = (document.getElementById('alertStatusFilter') || {}).value || '';
    var riskLevel = (document.getElementById('alertRiskFilter') || {}).value || '';

    var url = APP.BACKEND + 'risk_api.php?action=get_risk_alerts&limit=100';
    if (status) url += '&status=' + encodeURIComponent(status);
    if (riskLevel) url += '&risk_level=' + encodeURIComponent(riskLevel);

    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                // get_risk_alerts returns { alerts: [...], total }; accept array too.
                var alerts = Array.isArray(data.data) ? data.data : ((data.data && data.data.alerts) || []);
                riskState.alerts = alerts;
                renderAlertsTable(container, alerts);
            } else {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-bell-slash"></i>No alerts found.</div>';
            }
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-error"><i class="bi bi-exclamation-triangle"></i> Failed to load alerts.</div>';
        });
}

function renderAlertsTable(container, alerts) {
    if (!alerts || alerts.length === 0) {
        container.innerHTML = '<div class="risk-empty"><i class="bi bi-bell-slash"></i>No alerts match the current filters.</div>';
        return;
    }

    var canManage = riskState.userRole === 'Administrator' || riskState.userRole === 'Teacher';
    var html = '<div class="risk-table-wrapper"><table class="risk-table">';
    html += '<thead><tr>';
    html += '<th>Student</th><th>Risk Level</th><th>Alert Type</th>';
    html += '<th>Trigger</th><th>Message</th><th>Status</th>';
    html += '<th>Assigned To</th><th>Created</th>';
    if (canManage) html += '<th>Actions</th>';
    html += '</tr></thead><tbody>';

    alerts.forEach(function(a) {
        var name = (a.first_name || '') + ' ' + (a.last_name || '');
        var riskClass = 'risk-badge-' + (a.risk_level || 'low').toLowerCase();
        var statusClass = 'risk-status-' + (a.status || 'active');
        var assignedName = a.assigned_first_name ? (a.assigned_first_name + ' ' + a.assigned_last_name) : 'Unassigned';
        var created = a.created_at ? formatDateTime(a.created_at) : '--';

        html += '<tr>';
        html += '<td><a class="risk-student-link" href="javascript:void(0)" onclick="navigateToSF2ForStudent(' + a.student_id + ',\'' + riskEscapeHtml(a.grade || '') + '\',\'' + riskEscapeHtml(a.section || '') + '\',\'' + riskEscapeHtml(a.student_code || '') + '\',\'' + riskJsStr(name) + '\')" title="View attendance for ' + riskEscapeHtml(name) + '"><strong>' + riskEscapeHtml(name) + '</strong></a><br><small class="text-muted">' + riskEscapeHtml(a.student_code || '') + '</small></td>';
        html += '<td><span class="risk-badge ' + riskClass + '">' + riskEscapeHtml(a.risk_level || '') + '</span></td>';
        html += '<td>' + riskEscapeHtml(a.alert_type || '') + '</td>';
        html += '<td><small>' + riskEscapeHtml(a.trigger_reason || '') + '</small></td>';
        html += '<td><small>' + riskEscapeHtml(truncate(a.message || '', 60)) + '</small></td>';
        html += '<td><span class="risk-status-badge ' + statusClass + '">' + riskEscapeHtml(a.status || '') + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(assignedName) + '</small></td>';
        html += '<td><small class="text-muted">' + created + '</small></td>';

        if (canManage) {
            html += '<td>';
            if (a.status === 'active') {
                html += '<button class="risk-btn risk-btn-acknowledge me-1" onclick="acknowledgeAlert(' + a.id + ')" title="Acknowledge">Acknowledge</button>';
                html += '<button class="risk-btn risk-btn-resolve" onclick="resolveAlert(' + a.id + ')" title="Resolve">Resolve</button>';
            } else if (a.status === 'acknowledged') {
                html += '<button class="risk-btn risk-btn-resolve" onclick="resolveAlert(' + a.id + ')" title="Resolve">Resolve</button>';
            } else {
                html += '<span class="text-muted small">--</span>';
            }
            html += '</td>';
        }

        html += '</tr>';
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
}

function acknowledgeAlert(alertId) {
    var btn = event.target;
    btn.disabled = true;
    btn.textContent = '...';

    fetch(APP.BACKEND + 'risk_api.php?action=acknowledge_alert', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'alert_id=' + alertId
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data.success) {
            showToast('Alert acknowledged', 'success');
            loadAlerts();
        } else {
            showToast(data.message || 'Failed to acknowledge alert', 'error');
            btn.disabled = false;
            btn.textContent = 'Acknowledge';
        }
    })
    .catch(function(err) {
        showToast('Error acknowledging alert', 'error');
        btn.disabled = false;
        btn.textContent = 'Acknowledge';
    });
}

function resolveAlert(alertId) {
    var notes = prompt('Resolution notes (optional):');
    if (notes === null) return; // User cancelled

    var btn = event.target;
    btn.disabled = true;
    btn.textContent = '...';

    var body = 'alert_id=' + alertId;
    if (notes) body += '&resolution_notes=' + encodeURIComponent(notes);

    fetch(APP.BACKEND + 'risk_api.php?action=resolve_alert', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data.success) {
            showToast('Alert resolved', 'success');
            loadAlerts();
        } else {
            showToast(data.message || 'Failed to resolve alert', 'error');
            btn.disabled = false;
            btn.textContent = 'Resolve';
        }
    })
    .catch(function(err) {
        showToast('Error resolving alert', 'error');
        btn.disabled = false;
        btn.textContent = 'Resolve';
    });
}

// ============================================
// INTERVENTIONS
// ============================================
function loadInterventions() {
    var container = document.getElementById('interventionsContainer');
    if (!container) return;
    container.innerHTML = '<div class="risk-loading">Loading interventions...</div>';

    var status = (document.getElementById('interventionStatusFilter') || {}).value || '';
    var url = APP.BACKEND + 'risk_api.php?action=get_interventions&limit=100';
    if (status) url += '&status=' + encodeURIComponent(status);

    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                // get_interventions returns { interventions: [...], total }; accept array too.
                var list = Array.isArray(data.data) ? data.data : ((data.data && data.data.interventions) || []);
                riskState.interventions = list;
                renderInterventionsTable(container, list);
            } else {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-clipboard"></i>No intervention records found.</div>';
            }
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-error"><i class="bi bi-exclamation-triangle"></i> Failed to load interventions.</div>';
        });
}

function renderInterventionsTable(container, interventions) {
    if (!interventions || interventions.length === 0) {
        container.innerHTML = '<div class="risk-empty"><i class="bi bi-clipboard"></i>No intervention records match the current filters.</div>';
        return;
    }

    var canManage = riskState.userRole === 'Administrator' || riskState.userRole === 'Teacher';
    var html = '<div class="risk-table-wrapper"><table class="risk-table">';
    html += '<thead><tr>';
    html += '<th>Student</th><th>Risk Level</th><th>Reason</th>';
    html += '<th>Assigned To</th><th>Status</th>';
    html += '<th>Notes</th><th>Created</th>';
    if (canManage) html += '<th>Actions</th>';
    html += '</tr></thead><tbody>';

    interventions.forEach(function(iv) {
        var name = (iv.first_name || '') + ' ' + (iv.last_name || '');
        var riskClass = 'risk-badge-' + (iv.risk_level || 'low').toLowerCase();
        var statusClass = 'risk-status-' + (iv.status || 'open');
        var assignedName = iv.assigned_first_name ? (iv.assigned_first_name + ' ' + iv.assigned_last_name) : 'Unassigned';
        var created = iv.created_at ? formatDateTime(iv.created_at) : '--';

        html += '<tr data-student-id="' + iv.student_id + '">';
        html += '<td><a class="risk-student-link" href="javascript:void(0)" onclick="navigateToSF2ForStudent(' + iv.student_id + ',\'' + riskEscapeHtml(iv.grade || '') + '\',\'' + riskEscapeHtml(iv.section || '') + '\',\'' + riskEscapeHtml(iv.student_code || '') + '\',\'' + riskJsStr(name) + '\')" title="View attendance for ' + riskEscapeHtml(name) + '"><strong>' + riskEscapeHtml(name) + '</strong></a><br><small class="text-muted">' + riskEscapeHtml(iv.student_code || '') + '</small></td>';
        html += '<td><span class="risk-badge ' + riskClass + '">' + riskEscapeHtml(iv.risk_level || '') + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(iv.reason || '') + '</small></td>';
        html += '<td><small>' + riskEscapeHtml(assignedName) + '</small></td>';
        html += '<td><span class="risk-status-badge ' + statusClass + '">' + riskEscapeHtml((iv.status || '').replace('_', ' ')) + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(truncate(iv.intervention_notes || iv.resolution_notes || '--', 40)) + '</small></td>';
        html += '<td><small class="text-muted">' + created + '</small></td>';

        if (canManage) {
            html += '<td>';
            if (iv.status !== 'resolved') {
                html += '<button class="risk-btn risk-btn-notes me-1" onclick="updateInterventionNotes(' + iv.id + ')" title="Add Notes">Notes</button>';
                if (iv.status === 'open') {
                    html += '<button class="risk-btn risk-btn-acknowledge me-1" onclick="updateInterventionStatus(' + iv.id + ', \'in_progress\')" title="Start">Start</button>';
                }
                html += '<button class="risk-btn risk-btn-resolve" onclick="resolveIntervention(' + iv.id + ')" title="Resolve">Resolve</button>';
            } else {
                html += '<span class="text-muted small">Resolved</span>';
            }
            html += '</td>';
        }

        html += '</tr>';
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;

    _highlightInterventionStudent();
}

function _highlightInterventionStudent() {
    var studentId = sessionStorage.getItem('riskHighlightStudentId');
    if (!studentId) return;
    sessionStorage.removeItem('riskHighlightStudentId');

    var row = document.querySelector('#interventionsContainer tr[data-student-id="' + studentId + '"]');
    if (!row) return;

    row.classList.add('risk-row-highlight');
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });

    setTimeout(function() {
        row.classList.remove('risk-row-highlight');
    }, 3000);
}

function updateInterventionNotes(interventionId) {
    var notes = prompt('Intervention notes:');
    if (notes === null) return;

    var body = 'intervention_id=' + interventionId + '&intervention_notes=' + encodeURIComponent(notes);

    fetch(APP.BACKEND + 'risk_api.php?action=update_intervention', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data.success) {
            showToast('Intervention notes updated', 'success');
            loadInterventions();
        } else {
            showToast(data.message || 'Failed to update intervention', 'error');
        }
    })
    .catch(function(err) {
        showToast('Error updating intervention', 'error');
    });
}

function updateInterventionStatus(interventionId, status) {
    var body = 'intervention_id=' + interventionId + '&status=' + status;

    fetch(APP.BACKEND + 'risk_api.php?action=update_intervention', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data.success) {
            showToast('Intervention status updated', 'success');
            loadInterventions();
        } else {
            showToast(data.message || 'Failed to update intervention', 'error');
        }
    })
    .catch(function(err) {
        showToast('Error updating intervention', 'error');
    });
}

function resolveIntervention(interventionId) {
    var notes = prompt('Resolution notes:');
    if (notes === null) return;

    var body = 'intervention_id=' + interventionId + '&status=resolved&resolution_notes=' + encodeURIComponent(notes);

    fetch(APP.BACKEND + 'risk_api.php?action=update_intervention', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data.success) {
            showToast('Intervention resolved', 'success');
            loadInterventions();
        } else {
            showToast(data.message || 'Failed to resolve intervention', 'error');
        }
    })
    .catch(function(err) {
        showToast('Error resolving intervention', 'error');
    });
}

// ============================================
// ANALYTICS
// ============================================
function loadAnalytics() {
    var container = document.getElementById('analyticsContainer');
    if (!container) return;
    container.innerHTML = '<div class="risk-loading">Loading analytics...</div>';

    fetch(APP.BACKEND + 'risk_api.php?action=get_risk_analytics', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                riskState.analytics = data.data;
                renderAnalytics(container, data.data);
            } else {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-bar-chart"></i>No analytics data available.</div>';
            }
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-error"><i class="bi bi-exclamation-triangle"></i> Failed to load analytics. ' + (err.message || '') + '</div>';
        });
}

function renderAnalytics(container, analytics) {
    var html = '';

    // Summary section
    if (analytics.summary) {
        var s = analytics.summary;
        html += '<div class="risk-section"><div class="risk-section-header"><h6><i class="bi bi-graph-up me-2"></i>School-Wide Summary</h6></div>';
        html += '<div class="risk-table-wrapper"><table class="risk-table"><tbody>';
        html += '<tr><td><strong>Total Evaluated</strong></td><td>' + (s.total_evaluated || s.total_students || 0) + '</td>';
        html += '<td><strong>Low Risk</strong></td><td>' + (s.low_count || 0) + '</td>';
        html += '<td><strong>Moderate Risk</strong></td><td>' + (s.moderate_count || 0) + '</td>';
        html += '<td><strong>High Risk</strong></td><td>' + (s.high_count || 0) + '</td>';
        html += '<td><strong>Intervention Required</strong></td><td>' + (s.intervention_required || 0) + '</td>';
        html += '<td><strong>Avg Attendance</strong></td><td>' + (s.avg_attendance_pct != null ? s.avg_attendance_pct + '%' : '--') + '</td>';
        html += '<td><strong>Active Alerts</strong></td><td>' + (s.active_alerts || 0) + '</td>';
        html += '</tr></tbody></table></div></div>';
    }

    // By Grade
    if (analytics.by_grade && analytics.by_grade.length > 0) {
        html += '<div class="risk-section"><div class="risk-section-header"><h6><i class="bi bi-mortarboard me-2"></i>Risk by Grade</h6></div>';
        html += '<div class="risk-table-wrapper"><table class="risk-table"><thead><tr>';
        html += '<th>Grade</th><th>Total</th><th>Low</th><th>Moderate</th><th>High</th>';
        html += '</tr></thead><tbody>';
        analytics.by_grade.forEach(function(g) {
            html += '<tr>';
            html += '<td><strong>Grade ' + riskEscapeHtml(g.grade || '') + '</strong></td>';
            html += '<td>' + (g.total || 0) + '</td>';
            html += '<td><span class="risk-badge risk-badge-low">' + (g.low_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-moderate">' + (g.moderate_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-high">' + (g.high_count || 0) + '</span></td>';
            html += '</tr>';
        });
        html += '</tbody></table></div></div>';
    }

    // By Section
    if (analytics.by_section && analytics.by_section.length > 0) {
        html += '<div class="risk-section"><div class="risk-section-header"><h6><i class="bi bi-collection me-2"></i>Risk by Section</h6></div>';
        html += '<div class="risk-table-wrapper"><table class="risk-table"><thead><tr>';
        html += '<th>Grade</th><th>Section</th><th>Total</th><th>Low</th><th>Moderate</th><th>High</th>';
        html += '</tr></thead><tbody>';
        analytics.by_section.forEach(function(sec) {
            html += '<tr>';
            html += '<td>Grade ' + riskEscapeHtml(sec.grade || '') + '</td>';
            html += '<td>' + riskEscapeHtml(sec.section || '') + '</td>';
            html += '<td>' + (sec.total || 0) + '</td>';
            html += '<td><span class="risk-badge risk-badge-low">' + (sec.low_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-moderate">' + (sec.moderate_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-high">' + (sec.high_count || 0) + '</span></td>';
            html += '</tr>';
        });
        html += '</tbody></table></div></div>';
    }

    // By Teacher
    if (analytics.by_teacher && analytics.by_teacher.length > 0) {
        html += '<div class="risk-section"><div class="risk-section-header"><h6><i class="bi bi-person-badge me-2"></i>Risk by Teacher/Adviser</h6></div>';
        html += '<div class="risk-table-wrapper"><table class="risk-table"><thead><tr>';
        html += '<th>Teacher</th><th>Advisory</th><th>Total</th><th>Low</th><th>Moderate</th><th>High</th>';
        html += '</tr></thead><tbody>';
        analytics.by_teacher.forEach(function(t) {
            var tName = (t.first_name || '') + ' ' + (t.last_name || '');
            html += '<tr>';
            html += '<td>' + riskEscapeHtml(tName) + '</td>';
            html += '<td>Grade ' + riskEscapeHtml(t.grade || '') + ' - ' + riskEscapeHtml(t.section || '') + '</td>';
            html += '<td>' + (t.total || 0) + '</td>';
            html += '<td><span class="risk-badge risk-badge-low">' + (t.low_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-moderate">' + (t.moderate_count || 0) + '</span></td>';
            html += '<td><span class="risk-badge risk-badge-high">' + (t.high_count || 0) + '</span></td>';
            html += '</tr>';
        });
        html += '</tbody></table></div></div>';
    }

    if (!html) {
        html = '<div class="risk-empty"><i class="bi bi-bar-chart"></i>No analytics data available.</div>';
    }

    container.innerHTML = html;
}

// ============================================
// RISK CONFIGURATION
// ============================================
function loadRiskConfig() {
    var container = document.getElementById('configContainer');
    if (!container) return;
    container.innerHTML = '<div class="risk-loading">Loading configuration...</div>';

    fetch(APP.BACKEND + 'risk_api.php?action=get_risk_config', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                riskState.config = data.data;
                renderRiskConfig(container, data.data);
            } else {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-gear"></i>No configuration available.</div>';
            }
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-error"><i class="bi bi-exclamation-triangle"></i> Failed to load configuration.</div>';
        });
}

function renderRiskConfig(container, config) {
    var html = '<div class="risk-config-grid">';

    html += '<div class="risk-config-item">';
    html += '<label>Risk System Enabled</label>';
    html += '<select id="cfg_risk_enabled"><option value="1"' + (config.risk_enabled === '1' ? ' selected' : '') + '>Enabled</option><option value="0"' + (config.risk_enabled === '0' ? ' selected' : '') + '>Disabled</option></select>';
    html += '<div class="config-hint">Enable or disable the risk evaluation system.</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>Low Risk Attendance Rate (%)</label>';
    html += '<input type="number" id="cfg_risk_low_attendance_rate_threshold" value="' + riskEscapeHtml(config.risk_low_attendance_rate_threshold || '95') + '" min="50" max="100">';
    html += '<div class="config-hint">Minimum attendance percentage for Low Risk (50-100).</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>Moderate: Consecutive Absences</label>';
    html += '<input type="number" id="cfg_risk_moderate_consecutive_absence_threshold" value="' + riskEscapeHtml(config.risk_moderate_consecutive_absence_threshold || '2') + '" min="1" max="30">';
    html += '<div class="config-hint">Consecutive absences triggering Moderate Risk.</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>Moderate: Total Absences</label>';
    html += '<input type="number" id="cfg_risk_moderate_total_absence_threshold" value="' + riskEscapeHtml(config.risk_moderate_total_absence_threshold || '2') + '" min="1" max="50">';
    html += '<div class="config-hint">Total absences in period triggering Moderate Risk.</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>Moderate: Consecutive Lates</label>';
    html += '<input type="number" id="cfg_risk_moderate_consecutive_late_threshold" value="' + riskEscapeHtml(config.risk_moderate_consecutive_late_threshold || '3') + '" min="1" max="30">';
    html += '<div class="config-hint">Consecutive lates triggering Moderate Risk.</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>High: Consecutive Absences</label>';
    html += '<input type="number" id="cfg_risk_high_consecutive_absence_threshold" value="' + riskEscapeHtml(config.risk_high_consecutive_absence_threshold || '5') + '" min="2" max="50">';
    html += '<div class="config-hint">Consecutive absences triggering High Risk.</div>';
    html += '</div>';

    html += '<div class="risk-config-item">';
    html += '<label>Evaluation Lookback Days</label>';
    html += '<input type="number" id="cfg_risk_evaluation_lookback_days" value="' + riskEscapeHtml(config.risk_evaluation_lookback_days || '30') + '" min="7" max="180">';
    html += '<div class="config-hint">Number of school days to analyze for risk evaluation.</div>';
    html += '</div>';

    html += '</div>';

    html += '<div class="risk-config-save">';
    html += '<button class="btn btn-primary" onclick="saveRiskConfig()" id="saveRiskConfigBtn"><i class="bi bi-check-lg me-1"></i> Save Configuration</button>';
    html += '<span class="text-muted small ms-2" id="configSaveStatus"></span>';
    html += '</div>';

    container.innerHTML = html;
}

function saveRiskConfig() {
    var btn = document.getElementById('saveRiskConfigBtn');
    var status = document.getElementById('configSaveStatus');
    btn.disabled = true;
    btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i> Saving...';

    var payload = {
        risk_enabled: document.getElementById('cfg_risk_enabled').value,
        risk_low_attendance_rate_threshold: document.getElementById('cfg_risk_low_attendance_rate_threshold').value,
        risk_moderate_consecutive_absence_threshold: document.getElementById('cfg_risk_moderate_consecutive_absence_threshold').value,
        risk_moderate_total_absence_threshold: document.getElementById('cfg_risk_moderate_total_absence_threshold').value,
        risk_moderate_consecutive_late_threshold: document.getElementById('cfg_risk_moderate_consecutive_late_threshold').value,
        risk_high_consecutive_absence_threshold: document.getElementById('cfg_risk_high_consecutive_absence_threshold').value,
        risk_evaluation_lookback_days: document.getElementById('cfg_risk_evaluation_lookback_days').value
    };

    fetch(APP.BACKEND + 'risk_api.php?action=save_risk_config', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(function(r) {
        return r.text().then(function(text) {
            if (!r.ok) {
                var errMsg = 'Server error (' + r.status + ')';
                try { var j = JSON.parse(text); if (j && j.message) errMsg = j.message; } catch(e) {}
                throw new Error(errMsg);
            }
            try {
                return JSON.parse(text);
            } catch(e) {
                throw new Error('Invalid server response. Please try again.');
            }
        });
    })
    .then(function(data) {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-check-lg me-1"></i> Save Configuration';

        if (data.success) {
            showToast(data.message || 'Risk configuration saved successfully', 'success');
            if (status)         status.textContent = 'Saved at ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }) + '  recalculating...';
            loadRiskConfig();
            _autoRecalculateAfterSave(status);
        } else {
            var msg = data.message || 'Failed to save configuration';
            if (data.data && data.data.errors) {
                msg += ': ' + Object.values(data.data.errors).join(', ');
            }
            showToast(msg, 'error');
            if (status) status.textContent = 'Save failed';
        }
    })
    .catch(function(err) {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-check-lg me-1"></i> Save Configuration';
        showToast(err.message || 'Error saving configuration', 'error');
        if (status) status.textContent = 'Save failed';
    });
}

function _autoRecalculateAfterSave(statusEl) {
    fetch(APP.BACKEND + 'risk_api.php?action=recalculate_all_risk', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
    })
    .then(function(r) {
        return r.text().then(function(text) {
            if (!r.ok) {
                var errMsg = 'Recalculation failed (' + r.status + ')';
                try { var j = JSON.parse(text); if (j && j.message) errMsg = j.message; } catch(e) {}
                throw new Error(errMsg);
            }
            try {
                return JSON.parse(text);
            } catch(e) {
                throw new Error('Invalid server response during recalculation');
            }
        });
    })
    .then(function(data) {
        if (data.success) {
            var d = data.data;
            var msg = 'Recalculated: ' + d.evaluated + '/' + d.total_active_students + ' students';
            if (d.errors > 0) msg += ' (' + d.errors + ' errors)';
            showToast(msg, d.errors > 0 ? 'warning' : 'success');
            if (statusEl)         statusEl.textContent = 'Saved & recalculated at ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
        } else {
            showToast('Recalculation: ' + (data.message || 'Unknown error'), 'warning');
            if (statusEl) statusEl.textContent = 'Saved but recalculation failed';
        }
        switchRiskTab(riskState.currentTab);
    })
    .catch(function(err) {
        showToast('Recalculation failed: ' + err.message, 'warning');
        if (statusEl) statusEl.textContent = 'Saved but recalculation failed';
    });
}

// ============================================
// RECALCULATE ALL RISK
// ============================================
function recalculateAllRisk() {
    window.ModalUI.confirm({
        title: 'Recalculate Risk for All Students?',
        message: 'This recalculates risk for every student and may take a moment. No records are edited.',
        confirmLabel: 'Recalculate',
        confirmIcon: 'bi-arrow-repeat',
        cancelLabel: 'Cancel',
        backdropDismiss: false
    }).then(function (confirmed) {
    if (!confirmed) return;

    var btn = document.getElementById('recalcAllBtn');
    var status = document.getElementById('recalcStatus');
    btn.disabled = true;
    btn.innerHTML = '<i class="bi bi-hourglass-split me-1"></i> Recalculating...';
    if (status) status.textContent = 'Processing...';

    fetch(APP.BACKEND + 'risk_api.php?action=recalculate_all_risk', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
    })
        .then(function(r) {
            return r.text().then(function(text) {
                if (!r.ok) {
                    var errMsg = 'Server error (' + r.status + ')';
                    try { var j = JSON.parse(text); if (j && j.message) errMsg = j.message; } catch(e) {}
                    throw new Error(errMsg);
                }
                try {
                    return JSON.parse(text);
                } catch(e) {
                    throw new Error('Invalid server response. Please try again.');
                }
            });
        })
        .then(function(data) {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i> Recalculate All Risk';
            if (data.success) {
                var d = data.data || {};
                // riskRecalculateAll returns { evaluated, high, moderate, low } (no total_active_students/errors/message).
                var total = (d.total_active_students != null) ? d.total_active_students : d.evaluated;
                if (status) status.textContent = 'Done: ' + d.evaluated + '/' + total + ' evaluated' +
                    ' (high ' + (d.high || 0) + ', moderate ' + (d.moderate || 0) + ', low ' + (d.low || 0) + ')';
                showToast(data.message || ('Recalculated risk for ' + (d.evaluated || 0) + ' student(s).'), (d.errors > 0) ? 'warning' : 'success');
            } else {
                if (status) status.textContent = 'Error: ' + data.message;
                showToast('Error: ' + data.message, 'error');
            }
            // Refresh current tab
            switchRiskTab(riskState.currentTab);
        })
        .catch(function(err) {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i> Recalculate All Risk';
            if (status) status.textContent = 'Error: ' + err.message;
            showToast('Error during recalculation: ' + err.message, 'error');
        });
    });
}

// ============================================
// OVERVIEW CARD FILTER (Inline List)
// ============================================
function filterOverviewCards(type) {
    riskState.activeFilter = type;
    setActiveCard(type);

    var titleEl = document.getElementById('riskOverviewListTitle');
    var container = document.getElementById('riskOverviewListContainer');
    if (!container) return;

    var titles = {
        total: { icon: 'bi-people', color: '', text: 'All Evaluated Students' },
        low: { icon: 'bi-check-circle', color: 'text-success', text: 'Low Risk Students' },
        moderate: { icon: 'bi-exclamation-triangle', color: 'text-warning', text: 'Moderate Risk Students' },
        high: { icon: 'bi-exclamation-octagon', color: 'text-danger', text: 'High Risk Students' },
        intervention: { icon: 'bi-clipboard-check', color: '', text: 'Students Requiring Intervention' },
        alerts: { icon: 'bi-bell', color: '', text: 'Active Risk Alerts' }
    };
    var info = titles[type] || titles.high;
    if (titleEl) titleEl.innerHTML = '<i class="bi ' + info.icon + ' me-2 ' + info.color + '"></i>' + info.text;

    container.innerHTML = '<div class="risk-loading">Loading...</div>';

    if (type === 'alerts') {
        _loadInlineAlerts(container);
    } else {
        _loadInlineStudents(type, container);
    }
}

function setActiveCard(type) {
    document.querySelectorAll('.risk-summary-cards .risk-card').forEach(function(card) {
        card.classList.remove('active');
    });
    var selector = '.risk-card-' + type;
    var activeCard = document.querySelector(selector);
    if (activeCard) activeCard.classList.add('active');
}

function _loadInlineStudents(type, container) {
    var url = APP.BACKEND + 'risk_api.php?action=get_students_risk';
    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (!data.success || !data.data) {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-exclamation-triangle"></i>Failed to load data.</div>';
                return;
            }
            // get_students_risk returns { students: [...], total }; accept array too.
            var payload = data.data;
            var students = Array.isArray(payload) ? payload : ((payload && payload.students) || []);
            if (type === 'low') students = students.filter(function(s) { return s.risk_level === 'LOW'; });
            else if (type === 'moderate') students = students.filter(function(s) { return s.risk_level === 'MODERATE'; });
            else if (type === 'high') students = students.filter(function(s) { return s.risk_level === 'HIGH'; });
            else if (type === 'intervention') students = students.filter(function(s) { return s.requires_intervention == 1; });

            if (students.length === 0) {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-inbox"></i>No students currently require attendance-risk monitoring. Risk evaluations will appear when sufficient SF2 attendance records are available.</div>';
                return;
            }
            container.innerHTML = _buildInlineStudentTable(students);
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-empty"><i class="bi bi-exclamation-triangle"></i>Error loading data.</div>';
        });
}

function _loadInlineAlerts(container) {
    var url = APP.BACKEND + 'risk_api.php?action=get_risk_alerts&status=active&limit=200';
    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (!data.success || !data.data) {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-exclamation-triangle"></i>Failed to load alerts.</div>';
                return;
            }
            // get_risk_alerts returns { alerts: [...], total }; accept array too.
            var alerts = Array.isArray(data.data) ? data.data : ((data.data && data.data.alerts) || []);
            if (alerts.length === 0) {
                container.innerHTML = '<div class="risk-empty"><i class="bi bi-bell-slash"></i>No active alerts.</div>';
                return;
            }
            container.innerHTML = _buildInlineAlertTable(alerts);
        })
        .catch(function(err) {
            container.innerHTML = '<div class="risk-empty"><i class="bi bi-exclamation-triangle"></i>Error loading alerts.</div>';
        });
}

function _buildInlineStudentTable(students) {
    var html = '<div class="risk-table-wrapper"><table class="risk-table">';
    html += '<thead><tr>';
    html += '<th>Student</th><th>Grade</th><th>Section</th>';
    html += '<th>Attendance %</th><th>Consec. Absences</th><th>Consec. Lates</th>';
    html += '<th>Risk Level</th><th>Trigger</th><th>Intervention</th>';
    html += '</tr></thead><tbody>';

    students.forEach(function(s) {
        // riskStudents returns top-level first_name/last_name/grade/section/student_code; no nested student_info.
        var info = s.student_info || { first_name: s.first_name || '', last_name: s.last_name || '', grade: s.grade || '', section: s.section || '', student_id: s.student_code || '' };
        var name = (info.first_name || s.first_name || '') + ' ' + (info.last_name || s.last_name || '');
        var isInsufficient = (s.risk_level === 'INSUFFICIENT_DATA');
        var riskClass = isInsufficient ? 'risk-badge-insufficient' : ('risk-badge-' + (s.risk_level || 'low').toLowerCase());
        var riskLabel = isInsufficient ? 'Not Yet Evaluated' : (s.risk_level || '--');
        var studentId = s.student_id;
        var grade = info.grade || s.grade || '';
        var section = info.section || s.section || '';
        var studentCode = info.student_id || s.student_code || '';

        html += '<tr>';
        html += '<td><a class="risk-student-link" href="javascript:void(0)" onclick="navigateToSF2ForStudent(' + studentId + ',\'' + riskEscapeHtml(grade) + '\',\'' + riskEscapeHtml(section) + '\',\'' + riskEscapeHtml(studentCode) + '\',\'' + riskJsStr(name) + '\')" title="View attendance for ' + riskEscapeHtml(name) + '"><strong>' + riskEscapeHtml(name) + '</strong></a><br><small class="text-muted">' + riskEscapeHtml(studentCode) + '</small></td>';
        html += '<td>' + riskEscapeHtml(grade) + '</td>';
        html += '<td>' + riskEscapeHtml(section) + '</td>';
        html += '<td>' + (s.attendance_pct != null ? s.attendance_pct + '%' : '--') + '</td>';
        html += '<td>' + (s.consecutive_absences || 0) + '</td>';
        html += '<td>' + (s.consecutive_lates || 0) + '</td>';
        html += '<td><span class="risk-badge ' + riskClass + '">' + riskEscapeHtml(riskLabel || s.risk_level || '--') + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(formatTriggerReasons(s.trigger_reasons)) + '</small></td>';
        if (s.requires_intervention == 1) {
            html += '<td><a class="risk-intervention-flag risk-intervention-link" href="javascript:void(0)" onclick="navigateToInterventionForStudent(' + studentId + ')" title="View intervention for ' + riskEscapeHtml(name) + '"><i class="bi bi-exclamation-circle"></i> Yes</a></td>';
        } else {
            html += '<td><span class="text-muted">No</span></td>';
        }
        html += '</tr>';
    });

    html += '</tbody></table></div>';
    return html;
}

function _buildInlineAlertTable(alerts) {
    var html = '<div class="risk-table-wrapper"><table class="risk-table">';
    html += '<thead><tr>';
    html += '<th>Student</th><th>Alert Type</th><th>Risk Level</th>';
    html += '<th>Trigger</th><th>Status</th><th>Created</th>';
    html += '</tr></thead><tbody>';

    alerts.forEach(function(a) {
        var name = (a.first_name || '') + ' ' + (a.last_name || '');
        var riskClass = 'risk-badge-' + (a.risk_level || 'low').toLowerCase();
        var statusClass = 'risk-status-' + (a.status || 'active');
        var created = a.created_at ? formatDateTime(a.created_at) : '--';

        html += '<tr>';
        html += '<td><a class="risk-student-link" href="javascript:void(0)" onclick="navigateToSF2ForStudent(' + a.student_id + ',\'' + riskEscapeHtml(a.grade || '') + '\',\'' + riskEscapeHtml(a.section || '') + '\',\'' + riskEscapeHtml(a.student_code || '') + '\',\'' + riskJsStr(name) + '\')" title="View attendance for ' + riskEscapeHtml(name) + '"><strong>' + riskEscapeHtml(name) + '</strong></a><br><small class="text-muted">' + riskEscapeHtml(a.student_code || '') + '</small></td>';
        html += '<td>' + riskEscapeHtml(a.alert_type || '') + '</td>';
        html += '<td><span class="risk-badge ' + riskClass + '">' + riskEscapeHtml(a.risk_level || '') + '</span></td>';
        html += '<td><small>' + riskEscapeHtml(a.trigger_reason || '') + '</small></td>';
        html += '<td><span class="risk-status-badge ' + statusClass + '">' + riskEscapeHtml(a.status || '') + '</span></td>';
        html += '<td><small class="text-muted">' + created + '</small></td>';
        html += '</tr>';
    });

    html += '</tbody></table></div>';
    return html;
}

// ============================================
// NAVIGATION: RISK  INTERVENTION
// ============================================
function navigateToInterventionForStudent(studentId) {
    sessionStorage.setItem('riskHighlightStudentId', String(studentId));
    switchRiskTab('interventions');
}

// ============================================
// NAVIGATION: RISK  SF2 ATTENDANCE
// ============================================
function navigateToSF2ForStudent(studentId, grade, section, studentCode, studentName) {
    // Validate: never navigate without an exact student id. Falling back to a
    // name would risk selecting another student with a similar name.
    if (studentId === undefined || studentId === null || studentId === '' || studentId === 0) {
        if (typeof showNotification === 'function') {
            showNotification('Unable to open attendance: student ID is missing.', 'warning');
        } else {
            console.warn('navigateToSF2ForStudent: missing studentId');
        }
        return;
    }
    // Clear any previous highlight state so a stale target never leaks.
    try { sessionStorage.removeItem('sf2HighlightStudentId'); } catch (e) {}
    try { sessionStorage.removeItem('sf2HighlightStudentCode'); } catch (e) {}
    try { sessionStorage.removeItem('sf2HighlightGrade'); } catch (e) {}
    try { sessionStorage.removeItem('sf2HighlightSection'); } catch (e) {}
    try { sessionStorage.removeItem('sf2HighlightStudentName'); } catch (e) {}
    try { sessionStorage.setItem('sf2HighlightStudentId', String(studentId)); } catch (e) {}
    if (studentCode) try { sessionStorage.setItem('sf2HighlightStudentCode', String(studentCode)); } catch (e) {}
    if (grade) try { sessionStorage.setItem('sf2HighlightGrade', String(grade)); } catch (e) {}
    if (section) try { sessionStorage.setItem('sf2HighlightSection', String(section)); } catch (e) {}
    if (studentName) try { sessionStorage.setItem('sf2HighlightStudentName', String(studentName)); } catch (e) {}
    // Navigation nonce so the destination can detect a fresh request even when
    // the same student is clicked twice in a row.
    try { sessionStorage.setItem('sf2HighlightNonce', String(Date.now())); } catch (e) {}
    loadPage('consolidated');
}

// ============================================
// UTILITY FUNCTIONS
// ============================================
function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
}

function riskJsStr(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function riskEscapeHtml(text) {
    if (!text) return '';
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function truncate(text, maxLen) {
    if (!text) return '';
    return text.length > maxLen ? text.substring(0, maxLen) + '...' : text;
}

function formatDateTime(dateStr) {
    if (!dateStr) return '--';
    try {
        var d = new Date(dateStr);
        if (isNaN(d.getTime())) return dateStr;
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ' ' +
               d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    } catch(e) {
        return dateStr;
    }
}

function formatTriggerReasons(reasons) {
    if (!reasons || !Array.isArray(reasons) || reasons.length === 0) return '--';
    return reasons.join('; ');
}

// ============================================
// EXPOSE GLOBALLY
// ============================================
window.initRiskManagement = initRiskManagement;
window.switchRiskTab = switchRiskTab;
window.loadRiskSummary = loadRiskSummary;
window.loadStudentsRisk = loadStudentsRisk;
window.filterStudentRisk = filterStudentRisk;
window.loadAlerts = loadAlerts;
window.acknowledgeAlert = acknowledgeAlert;
window.resolveAlert = resolveAlert;
window.loadInterventions = loadInterventions;
window.updateInterventionNotes = updateInterventionNotes;
window.updateInterventionStatus = updateInterventionStatus;
window.resolveIntervention = resolveIntervention;
window.loadAnalytics = loadAnalytics;
window.loadRiskConfig = loadRiskConfig;
window.saveRiskConfig = saveRiskConfig;
window.recalculateAllRisk = recalculateAllRisk;
window.filterOverviewCards = filterOverviewCards;
window.setActiveCard = setActiveCard;
window.navigateToInterventionForStudent = navigateToInterventionForStudent;
window.navigateToSF2ForStudent = navigateToSF2ForStudent;

console.log('Risk Management module loaded');
