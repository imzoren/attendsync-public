// ============================================
// REPORTS FILTERS & UI NAVIGATION MODULE
// v2  Refactored Teacher Requests UI
// ============================================

// ============================================
// ATTENDANCE REPORT UI (unchanged)
// ============================================

function initReportsUI() {
    const userRole = getReportsUserRole();
    const teacherGrade = getTeacherGrade();
    const teacherSection = getTeacherSection();
    const teacherName = getTeacherFullName();
    const today = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('reportDate');
    if (dateInput) dateInput.value = today;

    if (userRole === 'Teacher') {
        const badge = document.getElementById('teacherAdvisoryBadge');
        if (badge) {
            badge.style.display = 'block';
            document.getElementById('teacherNameDisplay').textContent = teacherName;
            if (teacherGrade) {
                document.getElementById('teacherGradeNum').textContent = teacherGrade;
                document.getElementById('teacherSectionLetter').textContent = teacherSection || 'N/A';
                fetchClassSize(teacherGrade, teacherSection);
            } else {
                document.getElementById('teacherGradeNum').textContent = '\u2014';
                document.getElementById('teacherSectionLetter').textContent = '\u2014';
                if (typeof showNotification === 'function') {
                    showNotification('Teacher grade not assigned; showing All Grades.', 'info');
                }
            }
        }

        const gradeSelect = document.getElementById('reportGradeSelect');
        if (gradeSelect) {
            if (teacherGrade) {
                gradeSelect.value = teacherGrade;
                gradeSelect.disabled = true;
                gradeSelect.title = 'Auto-set to your assigned grade level';
            } else {
                gradeSelect.value = '';
                gradeSelect.disabled = false;
                gradeSelect.title = 'No grade assigned; select manually';
            }
        }

        const sectionSelect = document.getElementById('reportSectionSelect');
        if (sectionSelect) {
            if (teacherGrade && teacherSection) {
                sectionSelect.value = teacherSection;
                sectionSelect.disabled = true;
                sectionSelect.title = 'Auto-set to your assigned section';
            } else {
                sectionSelect.value = '';
                sectionSelect.disabled = false;
                sectionSelect.title = 'No section assigned; select manually';
            }
        }

        const titleEl = document.querySelector('.page-head span');
        if (titleEl) titleEl.textContent = teacherGrade ? 'My Class Report' : 'Requests';

        const subtitle = document.getElementById('reportsSubtitle');
        if (subtitle) {
            subtitle.innerHTML = teacherGrade
                ? 'Viewing <strong>Grade ' + teacherGrade + (teacherSection ? ' - Section ' + teacherSection : '') + '</strong>'
                : '';
        }

        const tabsContainer = document.getElementById('gradeTabsContainer');
        if (tabsContainer) tabsContainer.style.display = teacherGrade ? 'none' : 'block';

    } else if (userRole === 'Administrator') {
        const tabsContainer = document.getElementById('gradeTabsContainer');
        if (tabsContainer) tabsContainer.style.display = 'block';

        const badge = document.getElementById('teacherAdvisoryBadge');
        if (badge) badge.style.display = 'none';

        const subtitle = document.getElementById('reportsSubtitle');
        if (subtitle) subtitle.innerHTML = '';

        loadReportGradeOptions();

        try {
            const storedFilters = sessionStorage.getItem('reports_filters');
            if (storedFilters) {
                const filters = JSON.parse(storedFilters);
                sessionStorage.removeItem('reports_filters');
                if (filters.grade) {
                    currentSelectedGrade = filters.grade;
                    setTimeout(function() {
                        var gs = document.getElementById('reportGradeSelect');
                        if (gs) { gs.value = filters.grade; loadReportSectionOptions(filters.grade); }
                        if (filters.section) {
                            setTimeout(function() {
                                var ss = document.getElementById('reportSectionSelect');
                                if (ss) ss.value = filters.section;
                                if (typeof generateReport === 'function') generateReport();
                            }, 600);
                        }
                    }, 300);
                }
            }
        } catch (e) { /* ignore */ }
    }

    updateReportsTimestamp();
    if (window.reportsIntervalId) clearInterval(window.reportsIntervalId);
    window.reportsIntervalId = setInterval(updateReportsTimestamp, 30000);
}

window.stopReportsInterval = function() {
    if (window.reportsIntervalId) { clearInterval(window.reportsIntervalId); window.reportsIntervalId = null; }
};

// ============================================
// ATTENDANCE REPORT: SECTION DROPDOWN
// ============================================

function loadReportSectionOptions(grade) {
    var select = document.getElementById('reportSectionSelect');
    if (!select) return;
    select.innerHTML = '<option value="">All Sections</option>';
    if (!grade || grade === 'all') { select.disabled = true; return; }
    select.disabled = false;
    select.innerHTML = '<option value="">Loading sections\u2026</option>';

    fetch(APP.BACKEND + 'attendance_api.php?action=get_sections&grade=' + encodeURIComponent(grade), { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            select.innerHTML = '<option value="">All Sections</option>';
            if (data.success && data.data && data.data.length > 0) {
                data.data.map(function(s) { return String(s.section || s); })
                    .sort(function(a, b) { return (parseInt(a)||0) - (parseInt(b)||0) || a.localeCompare(b); })
                    .forEach(function(section) {
                        var opt = document.createElement('option');
                        opt.value = section; opt.textContent = section;
                        select.appendChild(opt);
                    });
                select.disabled = false;
            } else {
                var opt = document.createElement('option');
                opt.disabled = true; opt.textContent = 'No sections with registered students';
                select.appendChild(opt);
            }
        })
        .catch(function() { select.innerHTML = '<option value="">All Sections</option>'; });
}

function onReportGradeChange(grade) {
    loadReportSectionOptions(grade);
    filterByGrade(grade);
}

function onReportSectionChange(section) {
    if (typeof generateReport === 'function') generateReport();
}

// ============================================
// ATTENDANCE REPORT: GRADE DROPDOWN
// ============================================

function loadReportGradeOptions() {
    var select = document.getElementById('reportGradeSelect');
    if (!select) return;

    fetch(APP.BACKEND + 'attendance_api.php?action=get_grades', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            select.innerHTML = '';
            var allOpt = document.createElement('option');
            allOpt.value = 'all'; allOpt.textContent = 'All Grades';
            select.appendChild(allOpt);

            if (data.success && data.data && data.data.length > 0) {
                data.data.map(function(g) { return String(g.grade || g); })
                    .sort(function(a, b) { return (parseInt(a)||0) - (parseInt(b)||0) || a.localeCompare(b); })
                    .forEach(function(grade) {
                        var opt = document.createElement('option');
                        opt.value = grade; opt.textContent = 'Grade ' + grade;
                        select.appendChild(opt);
                    });
                select.value = currentSelectedGrade && currentSelectedGrade !== 'all' ? currentSelectedGrade : 'all';
                var effectiveGrade = select.value && select.value !== 'all' ? select.value : null;
                if (typeof loadReportSectionOptions === 'function') loadReportSectionOptions(effectiveGrade);
            }
        })
        .catch(function() {
            select.innerHTML = '<option value="all">All Grades</option>';
        });
}

function filterByGrade(grade) {
    currentSelectedGrade = grade;
    var gradeSelect = document.getElementById('reportGradeSelect');
    if (gradeSelect) gradeSelect.value = grade || 'all';
    var sectionSelect = document.getElementById('reportSectionSelect');
    if (sectionSelect) sectionSelect.value = '';
    if (grade === 'all') {
        var container = document.getElementById('sectionCardsContainer');
        if (container) { container.style.display = 'none'; container.innerHTML = ''; }
        var tableTitle = document.getElementById('reportTableTitle');
        if (tableTitle) tableTitle.textContent = 'Attendance Report - All Grades';
    }
    generateReport();
}

// ============================================
// TEACHER REQUESTS: FILTER STATE
// ============================================

var teacherReqFilters = {
    status: 'all',
    day: 'all',
    month: 'all',
    year: 'all',
    grade: 'all',
    search: ''
};

// ============================================
// TEACHER REQUESTS: BUILD UI
// ============================================

function buildReportsUI(userRole) {
    var container = document.getElementById('reportsContent');
    if (!container) return;

    // Reset filter state on fresh build  use current month/year as defaults
    var now = new Date();
    teacherReqFilters = {
        status: 'all',
        day: 'all',
        month: String(now.getMonth() + 1),
        year: String(now.getFullYear()),
        grade: 'all',
        search: ''
    };

    container.innerHTML = buildRequestStatsHTML() + buildRequestFiltersHTML() + buildRequestTableHTML();
}

function buildRequestStatsHTML() {
    return '<div class="requests-stats-grid">'
        + requestStatCard('total', 'bi-people', 'Total', 'totalRequests', 'all')
        + requestStatCard('pending', 'bi-hourglass-split', 'Pending', 'pendingRequests', 'pending')
        + requestStatCard('approved', 'bi-check-circle', 'Approved', 'approvedRequests', 'approved')
        + requestStatCard('rejected', 'bi-x-circle', 'Rejected', 'rejectedRequests', 'rejected')
        + '</div>';
}

function requestStatCard(type, icon, label, id, statusVal) {
    return '<div class="stat-card-requests stat-' + type + (statusVal === 'all' ? ' active-filter' : '') + '" '
        + 'onclick="filterRequestByStatus(\'' + statusVal + '\')" style="cursor:pointer;">'
        + '<div class="stat-icon"><i class="bi ' + icon + '"></i></div>'
        + '<div><div class="stat-number" id="' + id + '">0</div>'
        + '<div class="stat-label">' + label + '</div></div></div>';
}

function buildRequestFiltersHTML() {
    var now = new Date();
    var currentYear = now.getFullYear();
    var currentMonth = now.getMonth() + 1;
    var daysInMonth = new Date(currentYear, currentMonth, 0).getDate();

    var html = '<div class="requests-filters">';

    // Search
    html += '<div class="search-wrapper">'
        + '<i class="bi bi-search"></i>'
        + '<input type="text" id="requestSearchInput" placeholder="Search by student name..." '
        + 'oninput="onRequestSearchChange(this.value)"></div>';

    // Day dropdown
    html += '<div class="filter-group">'
        + '<label class="filter-label">Day</label>'
        + '<select id="reqFilterDay" class="form-select form-select-sm" onchange="onRequestDayChange(this.value)" style="width:auto;min-width:90px;">'
        + '<option value="all">All Days</option>';
    for (var d = 1; d <= 31; d++) {
        html += '<option value="' + d + '">' + d + '</option>';
    }
    html += '</select></div>';

    // Month dropdown
    var months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    html += '<div class="filter-group">'
        + '<label class="filter-label">Month</label>'
        + '<select id="reqFilterMonth" class="form-select form-select-sm" onchange="onRequestMonthChange(this.value)" style="width:auto;min-width:110px;">'
        + '<option value="all">All Months</option>';
    months.forEach(function(m, i) {
        var selected = (i + 1) === currentMonth ? ' selected' : '';
        html += '<option value="' + (i + 1) + '"' + selected + '>' + m + '</option>';
    });
    html += '</select></div>';

    // Year dropdown
    html += '<div class="filter-group">'
        + '<label class="filter-label">Year</label>'
        + '<select id="reqFilterYear" class="form-select form-select-sm" onchange="onRequestYearChange(this.value)" style="width:auto;min-width:90px;">'
        + '<option value="all">All Years</option>'
        + '<option value="' + currentYear + '" selected>' + currentYear + '</option>'
        + '<option value="' + (currentYear - 1) + '">' + (currentYear - 1) + '</option>'
        + '<option value="' + (currentYear - 2) + '">' + (currentYear - 2) + '</option>'
        + '</select></div>';

    // Grade dropdown (populated later by populateRequestGradeDropdown)
    html += '<div class="filter-group">'
        + '<label class="filter-label">Grade</label>'
        + '<select id="reqFilterGrade" class="form-select form-select-sm" onchange="onRequestGradeChange(this.value)" style="width:auto;min-width:100px;">'
        + '<option value="all">All Grades</option>'
        + '</select></div>';

    html += '</div>';
    return html;
}

function buildRequestTableHTML() {
    return '<div class="requests-table-wrapper">'
        + '<table class="requests-table">'
        + '<thead><tr>'
        + '<th>Status</th><th>Type</th><th>Student Name</th>'
        + '<th>Grade/Section</th><th>Submitted By</th><th>Submitted Date</th><th>Actions</th>'
        + '</tr></thead>'
        + '<tbody id="reportsTableBody">'
        + '<tr><td colspan="7" class="text-center py-4 text-muted">'
        + '<div class="spinner-border spinner-border-sm text-primary me-2"></div>Loading requests...'
        + '</td></tr>'
        + '</tbody></table></div>'
        + '<div id="reportsPagination" class="d-flex justify-content-between align-items-center mt-3"></div>';
}

// ============================================
// TEACHER REQUESTS: POPULATE GRADE DROPDOWN
// ============================================

function populateRequestGradeDropdown(requests) {
    var select = document.getElementById('reqFilterGrade');
    if (!select) return;

    var grades = new Set();
    requests.forEach(function(r) {
        var rd = typeof r.request_data === 'string' ? JSON.parse(r.request_data) : r.request_data;
        if (rd && rd.grade) grades.add(String(rd.grade));
    });

    select.innerHTML = '<option value="all">All Grades</option>';
    Array.from(grades)
        .sort(function(a, b) { return (parseInt(a)||0) - (parseInt(b)||0); })
        .forEach(function(g) {
            var opt = document.createElement('option');
            opt.value = g; opt.textContent = 'Grade ' + g;
            select.appendChild(opt);
        });
}

// ============================================
// TEACHER REQUESTS: FILTER HANDLERS
// ============================================

function filterRequestByStatus(status) {
    teacherReqFilters.status = status;

    // Update card active states
    document.querySelectorAll('.stat-card-requests').forEach(function(card) {
        card.classList.remove('active-filter');
    });
    var cards = document.querySelectorAll('.stat-card-requests');
    var statusIdx = { 'all': 0, 'pending': 1, 'approved': 2, 'rejected': 3 };
    if (typeof statusIdx[status] === 'number' && cards[statusIdx[status]]) {
        cards[statusIdx[status]].classList.add('active-filter');
    }

    reportsCurrentFilter = status;
    reportsCurrentPage = 1;
    applyRequestFilters();
}

function onRequestDayChange(val) { teacherReqFilters.day = val; reportsCurrentPage = 1; applyRequestFilters(); }
function onRequestMonthChange(val) { teacherReqFilters.month = val; reportsCurrentPage = 1; applyRequestFilters(); }
function onRequestYearChange(val) { teacherReqFilters.year = val; reportsCurrentPage = 1; applyRequestFilters(); }
function onRequestGradeChange(val) { teacherReqFilters.grade = val; reportsCurrentPage = 1; applyRequestFilters(); }
function onRequestSearchChange(val) { teacherReqFilters.search = val.trim().toLowerCase(); reportsCurrentPage = 1; applyRequestFilters(); }

function searchRequests() { onRequestSearchChange(document.getElementById('requestSearchInput').value); }
function clearSearch() {
    var input = document.getElementById('requestSearchInput');
    if (input) input.value = '';
    teacherReqFilters.search = '';
    reportsCurrentPage = 1;
    applyRequestFilters();
}

// Legacy aliases for backward compat
function filterRequestsByStatus(status) { filterRequestByStatus(status); }
function filterRequestsByDate() { /* deprecated  date dropdowns replaced this */ }
function filterRequestsByGrade() { /* deprecated  grade dropdown replaced this */ }

// ============================================
// TEACHER REQUESTS: UNIFIED FILTER
// ============================================

function getFilteredRequests() {
    var filtered = (reportsData || []).slice();
    var f = teacherReqFilters;

    // Status
    if (f.status !== 'all') {
        filtered = filtered.filter(function(r) { return r.status === f.status; });
    }

    // Grade
    if (f.grade !== 'all') {
        filtered = filtered.filter(function(r) {
            var rd = typeof r.request_data === 'string' ? JSON.parse(r.request_data) : r.request_data;
            return rd && String(rd.grade) === String(f.grade);
        });
    }

    // Date: Day / Month / Year (combine)
    if (f.day !== 'all' || f.month !== 'all' || f.year !== 'all') {
        filtered = filtered.filter(function(r) {
            var d = new Date(r.created_at);
            if (f.day !== 'all' && d.getDate() !== parseInt(f.day)) return false;
            if (f.month !== 'all' && (d.getMonth() + 1) !== parseInt(f.month)) return false;
            if (f.year !== 'all' && d.getFullYear() !== parseInt(f.year)) return false;
            return true;
        });
    }

    // Search
    if (f.search !== '') {
        filtered = filtered.filter(function(r) {
            var rd = typeof r.request_data === 'string' ? JSON.parse(r.request_data) : r.request_data;
            var name = r.student_name || (rd ? (rd.first_name || '') + ' ' + (rd.last_name || '') : '');
            return name.toLowerCase().indexOf(f.search) !== -1;
        });
    }

    return filtered;
}

function applyRequestFilters() {
    var filtered = getFilteredRequests();

    // Update stats based on filtered data (before status filter is applied by cards)
    // Actually, stats should reflect the non-status filters so the card counts are meaningful
    var nonStatusFiltered = (reportsData || []).slice();
    var f = teacherReqFilters;

    if (f.grade !== 'all') {
        nonStatusFiltered = nonStatusFiltered.filter(function(r) {
            var rd = typeof r.request_data === 'string' ? JSON.parse(r.request_data) : r.request_data;
            return rd && String(rd.grade) === String(f.grade);
        });
    }
    if (f.day !== 'all' || f.month !== 'all' || f.year !== 'all') {
        nonStatusFiltered = nonStatusFiltered.filter(function(r) {
            var d = new Date(r.created_at);
            if (f.day !== 'all' && d.getDate() !== parseInt(f.day)) return false;
            if (f.month !== 'all' && (d.getMonth() + 1) !== parseInt(f.month)) return false;
            if (f.year !== 'all' && d.getFullYear() !== parseInt(f.year)) return false;
            return true;
        });
    }
    if (f.search !== '') {
        nonStatusFiltered = nonStatusFiltered.filter(function(r) {
            var rd = typeof r.request_data === 'string' ? JSON.parse(r.request_data) : r.request_data;
            var name = r.student_name || (rd ? (rd.first_name || '') + ' ' + (rd.last_name || '') : '');
            return name.toLowerCase().indexOf(f.search) !== -1;
        });
    }

    // Stats show counts by status (from non-status-filtered data)
    updateRequestStats(nonStatusFiltered);

    // Pagination
    reportsTotalItems = filtered.length;
    reportsTotalPages = Math.ceil(reportsTotalItems / reportsItemsPerPage) || 1;
    if (reportsCurrentPage > reportsTotalPages) reportsCurrentPage = reportsTotalPages;

    var start = (reportsCurrentPage - 1) * reportsItemsPerPage;
    var pageData = filtered.slice(start, start + reportsItemsPerPage);

    renderReportsTable(pageData);
    renderClientPagination();
}

function resetFilters() {
    teacherReqFilters = { status: 'all', day: 'all', month: 'all', year: 'all', grade: 'all', search: '' };
    reportsCurrentPage = 1;
    reportsCurrentFilter = 'all';

    var input = document.getElementById('requestSearchInput');
    if (input) input.value = '';

    // Reset dropdowns
    ['reqFilterDay', 'reqFilterMonth', 'reqFilterYear', 'reqFilterGrade'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.value = 'all';
    });

    // Reset year to current year
    var yearEl = document.getElementById('reqFilterYear');
    if (yearEl) yearEl.value = String(new Date().getFullYear());
    teacherReqFilters.year = String(new Date().getFullYear());

    // Reset month to current month
    var monthEl = document.getElementById('reqFilterMonth');
    if (monthEl) monthEl.value = String(new Date().getMonth() + 1);
    teacherReqFilters.month = String(new Date().getMonth() + 1);

    // Reset card active states
    document.querySelectorAll('.stat-card-requests').forEach(function(card) {
        card.classList.remove('active-filter');
    });
    var cards = document.querySelectorAll('.stat-card-requests');
    if (cards[0]) cards[0].classList.add('active-filter');

    applyRequestFilters();
}

// Legacy sync function  no longer needed (dropdowns handle their own state)
function syncDateFilterActiveState() { /* no-op: date dropdowns replace buttons */ }

// ============================================
// TIMESTAMP & CLASS SIZE
// ============================================

function updateReportsTimestamp() {
    var el = document.getElementById('reportsLastUpdated');
    if (!el) return;
    el.textContent = new Date().toLocaleDateString('en-US', {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: true
    });
}

function fetchClassSize(grade, section) {
    if (!grade) return;
    var url = APP.BACKEND + "students.php?limit=999";
    if (grade) url += '&grade=' + encodeURIComponent(grade);
    if (section) url += '&section=' + encodeURIComponent(section);

    fetch(url, { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                var el = document.getElementById('teacherClassSize');
                if (el) el.textContent = data.data.length || 0;
            }
        })
        .catch(function() {});
}

function generateGradeFilters() { /* deprecated  grade dropdown replaced pills */ }

// ============================================
// GLOBAL EXPORTS
// ============================================

window.initReportsUI = initReportsUI;
window.buildReportsUI = buildReportsUI;
window.generateGradeFilters = generateGradeFilters;
window.filterByGrade = filterByGrade;
window.filterRequestByStatus = filterRequestByStatus;
window.filterRequestsByStatus = filterRequestsByStatus;
window.filterRequestsByDate = filterRequestsByDate;
window.filterRequestsByGrade = filterRequestsByGrade;
window.onRequestDayChange = onRequestDayChange;
window.onRequestMonthChange = onRequestMonthChange;
window.onRequestYearChange = onRequestYearChange;
window.onRequestGradeChange = onRequestGradeChange;
window.onRequestSearchChange = onRequestSearchChange;
window.searchRequests = searchRequests;
window.clearSearch = clearSearch;
window.applyRequestFilters = applyRequestFilters;
window.getFilteredRequests = getFilteredRequests;
window.resetFilters = resetFilters;
window.syncDateFilterActiveState = syncDateFilterActiveState;
window.updateReportsTimestamp = updateReportsTimestamp;
window.fetchClassSize = fetchClassSize;
window.loadReportGradeOptions = loadReportGradeOptions;
window.loadReportSectionOptions = loadReportSectionOptions;
window.onReportGradeChange = onReportGradeChange;
window.onReportSectionChange = onReportSectionChange;
window.populateRequestGradeDropdown = populateRequestGradeDropdown;
