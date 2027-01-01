// ============================================
// REPORTS REQUESTS TABLE & STATS MODULE
// v2  Client-side pagination for correct filtering
// ============================================

function updateRequestBadge(count) {
    const badge = document.getElementById('requestBadge');
    if (badge) {
        if (count > 0) {
            badge.style.display = 'inline';
            badge.textContent = count;
        } else {
            badge.style.display = 'none';
        }
    }
}

// ============================================
// DATA LOADING  fetches ALL requests (no limit)
// Client-side filtering + pagination applied after.
// ============================================

function loadReportsData(page) {
    // If called from old pagination links without args, default to 1
    if (typeof page !== 'number') page = 1;

    let url = APP.BACKEND + 'approval_api.php?action=get_requests&limit=9999&offset=0';

    console.log('Loading requests from:', url);

    fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            if (data.success) {
                reportsData = data.data || [];
                reportsTotalItems = reportsData.length;
                reportsCurrentPage = 1;

                // Populate grade dropdown options from data
                populateRequestGradeDropdown(reportsData);

                // Apply filters and render
                applyRequestFilters();
                loadStats();
            } else {
                reportsShowNotification(data.message || 'Failed to load requests', 'danger');
            }
        })
        .catch(error => {
            console.error('Error loading requests:', error);
            reportsShowNotification('Error loading requests: ' + error.message, 'danger');
        });
}

function updateRequestStats(requests) {
    // Stats reflect the CURRENT non-status filters (total before status split)
    const total = requests.length;
    const pending = requests.filter(r => r.status === 'pending').length;
    const approved = requests.filter(r => r.status === 'approved').length;
    const rejected = requests.filter(r => r.status === 'rejected').length;

    const totalEl = document.getElementById('totalRequests');
    const pendingEl = document.getElementById('pendingRequests');
    const approvedEl = document.getElementById('approvedRequests');
    const rejectedEl = document.getElementById('rejectedRequests');

    if (totalEl) totalEl.textContent = total;
    if (pendingEl) pendingEl.textContent = pending;
    if (approvedEl) approvedEl.textContent = approved;
    if (rejectedEl) rejectedEl.textContent = rejected;
}

function loadStats() {
    fetch(APP.BACKEND + 'approval_api.php?action=get_stats', { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                const stats = data.data;
                updateRequestBadge(stats.pending || 0);
            }
        })
        .catch(error => console.error('Error loading stats:', error));
}

// ============================================
// POST-APPROVAL / POST-REJECTION ADMIN DATA SYNCHRONIZATION
// After an Admin approves (or rejects) a teacher registration
// request and the backend has committed the change, refresh every
// affected Admin surface immediately - WITHOUT requiring logout,
// login, or a full app restart.
// ============================================

function refreshAdminDataAfterApproval() {
    // Teacher Requests queue + pending badge always refresh.
    try { loadReportsData(); } catch (e) { console.warn('Post-approval refresh (requests) failed:', e); }
    try { if (typeof window.fetchNotificationCount === 'function') window.fetchNotificationCount(); } catch (e) { /* best effort */ }

    const route = (typeof window.currentRoute === 'string') ? window.currentRoute : '';

    // Admin Dashboard -> live stats (Total Students, per-grade/section counts, pie, class table).
    // Refreshed unconditionally so the cached stats are fresh even when the
    // dashboard is not the active view (it re-renders on next entry anyway).
    try { if (typeof window.loadDashboardData === 'function') window.loadDashboardData(); } catch (e) { console.warn('Post-approval dashboard refresh failed:', e); }

    // Admin Students directory -> reload honoring the current filters/search.
    if (route === 'students') {
        try {
            const ns = (typeof AttendSync !== 'undefined' && AttendSync.Students) ? AttendSync.Students.list : null;
            const page = (ns && ns.state && typeof ns.state.currentPage === 'number') ? ns.state.currentPage : 1;
            if (typeof window.loadStudents === 'function') window.loadStudents(page);
        } catch (e) { console.warn('Post-approval students refresh failed:', e); }
    }

    // SF2 / Attendance roster -> reload matrix for current grade/section/month.
    if (route === 'consolidated') {
        try { if (typeof window.refreshAttendance === 'function') window.refreshAttendance(); } catch (e) { console.warn('Post-approval SF2 refresh failed:', e); }
    }

    // Reports -> regenerate official report from current data.
    if (route === 'reports') {
        try { if (typeof window.generateReport === 'function') window.generateReport(); } catch (e) { console.warn('Post-approval reports refresh failed:', e); }
    }
}

window.refreshAdminDataAfterApproval = refreshAdminDataAfterApproval;

// ============================================
// TABLE RENDERING
// ============================================

// ============================================
// SECURITY (XSS): build one request row with every dynamic value escaped.
// Request data is teacher-submitted and cross-user (names, grade/section,
// teacher name, type, status), so it is untrusted. Static markup is preserved;
// only values are interpolated and each passes through escapeHtml(). The row
// id is coerced to a Number before being used inside an inline handler, so no
// raw value can break out of the attribute. Pure function  unit-testable
// (see tests/xss-reports.test.mjs).
// ============================================
function buildRequestRowHtml(request, isAdminView) {
    request = request || {};
    const isBatch = request.is_batch == 1;
    const studentCount = request.student_count || 1;

    let displayGrade = 'N/A';
    let displaySection = 'N/A';
    let displayName = 'New Student';

    let requestData = null;
    try {
        requestData = typeof request.request_data === 'string'
            ? JSON.parse(request.request_data) : request.request_data;
    } catch (e) {
        requestData = null;
    }

    if (isBatch) {
        if (Array.isArray(requestData) && requestData.length > 0) {
            const firstStudent = requestData[0];
            displayGrade = firstStudent.grade || request.teacher_grade || 'N/A';
            displaySection = firstStudent.section || request.teacher_section || 'N/A';
            displayName = studentCount + ' student(s)';
        }
    } else {
        displayName = request.student_name || (requestData ?
            (requestData.first_name || '') + ' ' + (requestData.last_name || '') : 'New Student');
        displayGrade = requestData ? (requestData.grade || 'N/A') : 'N/A';
        displaySection = requestData ? (requestData.section || 'N/A') : 'N/A';
    }

    const typeLabel = {
        'register': isBatch ? 'Register Batch' : 'Register',
        'edit': 'Edit',
        'drop': 'Drop'
    }[request.request_type] || request.request_type;

    const statusBadge = {
        'pending': 'bg-warning bg-opacity-10 text-warning',
        'approved': 'bg-success bg-opacity-10 text-success',
        'rejected': 'bg-danger bg-opacity-10 text-danger'
    }[request.status] || 'bg-secondary bg-opacity-10 text-secondary';

    const statusLabel = String(request.status || '').charAt(0).toUpperCase() + String(request.status || '').slice(1);

    const date = new Date(request.created_at);
    const dateStr = isNaN(date.getTime())
        ? '\u2014'
        : (date.toLocaleDateString('en-US') + ' ' + date.toLocaleTimeString('en-US', {hour: '2-digit', minute:'2-digit', hour12: true}));

    // Numeric id only  never interpolate a raw value into an inline handler.
    const reqId = Number(request.id);
    const safeId = Number.isFinite(reqId) ? reqId : 0;

    let actionsHtml;
    if (isAdminView && request.status === 'pending') {
        actionsHtml = `
            <div class="actions-group">
                <button class="btn btn-sm btn-success" onclick="showApproveModal(${safeId})" title="Approve">
                    <i class="bi bi-check-lg"></i>
                </button>
                <button class="btn btn-sm btn-danger" onclick="showRejectModal(${safeId})" title="Reject">
                    <i class="bi bi-x-lg"></i>
                </button>
                <button class="btn btn-sm btn-outline-secondary" onclick="viewRequest(${safeId})" title="View Details">
                    <i class="bi bi-eye"></i>
                </button>
            </div>
        `;
    } else {
        actionsHtml = `
            <div class="actions-group">
                <button class="btn btn-sm btn-outline-secondary" onclick="viewRequest(${safeId})" title="View Details">
                    <i class="bi bi-eye"></i>
                </button>
            </div>
        `;
    }

    let studentCountHtml = '';
    if (isBatch) {
        studentCountHtml = `<span class="badge bg-primary bg-opacity-10 text-primary ms-1">${escapeHtml(String(studentCount))} students</span>`;
    }

    const teacherDisplay = isAdminView ? escapeHtml(request.teacher_name || 'Unknown') : '<span class="text-muted">&mdash;</span>';

    return `
        <tr>
            <td><span class="badge ${escapeHtml(statusBadge)}">${escapeHtml(statusLabel)}</span></td>
            <td>${escapeHtml(typeLabel)}</td>
            <td>${escapeHtml(displayName)} ${studentCountHtml}</td>
            <td><span class="badge bg-light text-dark">${escapeHtml(displayGrade)} - ${escapeHtml(displaySection)}</span></td>
            <td>${teacherDisplay}</td>
            <td class="text-muted small">${escapeHtml(dateStr)}</td>
            <td>${actionsHtml}</td>
        </tr>
    `;
}

function renderReportsTable(requests) {
    const container = document.getElementById('reportsTableBody');
    if (!container) return;

    if (!requests || requests.length === 0) {
        container.innerHTML = `
            <tr>
                <td colspan="7" class="text-center py-4 text-muted">
                    <i class="bi bi-inbox" style="font-size: 2rem;"></i>
                    <div class="mt-2">No teacher requests found for the selected filters.</div>
                    <small class="text-muted">Try adjusting your filter criteria.</small>
                </td>
            </tr>
        `;
        return;
    }

    const isAdminView = getReportsUserRole() === 'Administrator';
    let html = '';

    requests.forEach(request => {
        html += buildRequestRowHtml(request, isAdminView);
    });

    container.innerHTML = html;
}

function renderFilteredRequestsTable(requests) {
    renderReportsTable(requests);
}

// ============================================
// CLIENT-SIDE PAGINATION
// ============================================

function renderClientPagination() {
    const container = document.getElementById('reportsPagination');
    if (!container) return;

    if (reportsTotalPages <= 1) {
        container.innerHTML = '';
        return;
    }

    let html = '<ul class="pagination pagination-sm justify-content-center">';

    // Prev
    html += reportsCurrentPage > 1
        ? `<li class="page-item"><a class="page-link" href="#" onclick="goToRequestPage(${reportsCurrentPage - 1}); return false;">&laquo;</a></li>`
        : `<li class="page-item disabled"><a class="page-link" href="#">&laquo;</a></li>`;

    // Page numbers (show max 7 pages with ellipsis)
    var startPage = Math.max(1, reportsCurrentPage - 3);
    var endPage = Math.min(reportsTotalPages, startPage + 6);
    startPage = Math.max(1, endPage - 6);

    if (startPage > 1) {
        html += `<li class="page-item"><a class="page-link" href="#" onclick="goToRequestPage(1); return false;">1</a></li>`;
        if (startPage > 2) html += `<li class="page-item disabled"><a class="page-link">&hellip;</a></li>`;
    }

    for (var i = startPage; i <= endPage; i++) {
        html += i === reportsCurrentPage
            ? `<li class="page-item active"><a class="page-link" href="#">${i}</a></li>`
            : `<li class="page-item"><a class="page-link" href="#" onclick="goToRequestPage(${i}); return false;">${i}</a></li>`;
    }

    if (endPage < reportsTotalPages) {
        if (endPage < reportsTotalPages - 1) html += `<li class="page-item disabled"><a class="page-link">&hellip;</a></li>`;
        html += `<li class="page-item"><a class="page-link" href="#" onclick="goToRequestPage(${reportsTotalPages}); return false;">${reportsTotalPages}</a></li>`;
    }

    // Next
    html += reportsCurrentPage < reportsTotalPages
        ? `<li class="page-item"><a class="page-link" href="#" onclick="goToRequestPage(${reportsCurrentPage + 1}); return false;">&raquo;</a></li>`
        : `<li class="page-item disabled"><a class="page-link" href="#">&raquo;</a></li>`;

    html += '</ul>';

    var from = (reportsCurrentPage - 1) * reportsItemsPerPage + 1;
    var to = Math.min(reportsCurrentPage * reportsItemsPerPage, reportsTotalItems);
    html += `<div class="text-muted small text-center mt-1">Showing ${from}${to} of ${reportsTotalItems}</div>`;

    container.innerHTML = html;
}

function goToRequestPage(page) {
    reportsCurrentPage = page;
    var filtered = getFilteredRequests();
    var start = (reportsCurrentPage - 1) * reportsItemsPerPage;
    var pageData = filtered.slice(start, start + reportsItemsPerPage);
    renderReportsTable(pageData);
    renderClientPagination();
}

// ============================================
// VIEW REQUEST DETAIL
// ============================================

function viewRequest(id) {
    fetch(APP.BACKEND + `approval_api.php?action=get_request&id=${id}`, { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                showRequestModal(data.data);
            } else {
                reportsShowNotification(data.message || 'Failed to load request', 'danger');
            }
        })
        .catch(error => {
            console.error('Error loading request:', error);
            reportsShowNotification('Error loading request details', 'danger');
        });
}

// Expose globally
window.updateRequestBadge = updateRequestBadge;
window.loadReportsData = loadReportsData;
window.updateRequestStats = updateRequestStats;
window.loadStats = loadStats;
window.renderReportsTable = renderReportsTable;
window.buildRequestRowHtml = buildRequestRowHtml;
window.renderFilteredRequestsTable = renderFilteredRequestsTable;
window.renderClientPagination = renderClientPagination;
window.goToRequestPage = goToRequestPage;
window.viewRequest = viewRequest;

window.toggleTeacherRequests = function() {
    console.warn('toggleTeacherRequests() is deprecated. Use switchReportsTab("requests") instead.');
    if (typeof switchReportsTab === 'function') {
        switchReportsTab('requests');
    }
};
