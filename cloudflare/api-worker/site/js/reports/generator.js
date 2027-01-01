// ============================================
// REPORTS GENERATOR MODULE
// ============================================

// Cached payload from the last successful fetch  used by filterReportStatus()
// to re-filter the table client-side without re-hitting the API.
window._lastReportPayload = null;

function generateReport() {
    // Grade & Section come from the DB-driven dropdowns (admin); teachers are
    // scoped to their own advisory class below regardless of selection.
    const gradeSelectEl = document.getElementById('reportGradeSelect');
    const sectionSelectEl = document.getElementById('reportSectionSelect');
    let grade = gradeSelectEl && gradeSelectEl.value ? gradeSelectEl.value : 'all';
    let section = sectionSelectEl && sectionSelectEl.value ? sectionSelectEl.value : null;
    
    // Clear search when regenerating report with new filters
    window._reportSearchTerm = '';
    var searchInput = document.getElementById('reportSearchInput');
    if (searchInput) searchInput.value = '';
    var searchClear = document.getElementById('reportSearchClear');
    if (searchClear) searchClear.style.display = 'none';
    
    const date = document.getElementById('reportDate')?.value || new Date().toISOString().split('T')[0];
    
    const userRole = getReportsUserRole();
    if (userRole === 'Teacher') {
        const teacherGrade = getTeacherGrade();
        const teacherSection = getTeacherSection();
        if (teacherGrade) {
            grade = teacherGrade;
            section = teacherSection || null;
        }
    }
    
    const gradeLabel = (grade && grade !== 'all') ? 'Grade ' + grade : 'All Grades';
    const sectionLabel = section ? ' - Section ' + section : '';
    
    const results = document.getElementById('reportResults');
    if (results) results.style.display = 'block';
    
    const tableTitle = document.getElementById('reportTableTitle');
    if (tableTitle) {
        tableTitle.textContent = 'Attendance Report - ' + gradeLabel + sectionLabel;
    }
    
    window.currentSectionFilter = section;
    
    // Single canonical request. grade='all'/'': the API returns ALL students
    // in one query  no hardcoded grade list, no N+1 per-grade fan-out.
    fetchReportData('weekly', date, grade === 'all' ? '' : grade, section);
}



function fetchReportData(period, date, grade, section, callback) {
    let url = APP.BACKEND + "attendance_stats.php?action=get_report";
    url += '&period=' + encodeURIComponent(period);
    url += '&date=' + encodeURIComponent(date);
    if (grade && grade !== '') {
        url += '&grade=' + encodeURIComponent(grade);
    }
    if (section && section !== '') {
        url += '&section=' + encodeURIComponent(section);
    }
    
    console.log(' Fetching report data:', url);
    
    fetch(url, { credentials: 'include' })
        .then(response => {
            console.log(' Response status:', response.status);
            if (!response.ok) {
                throw new Error('HTTP error: ' + response.status);
            }
            return response.json();
        })
        .then(data => {
            console.log(' API Response:', data);
            
            if (data && data.success && data.data && data.data.students) {
                console.log(' Rendering real data with', data.data.students.length, 'students');
                // Cache the full payload for client-side re-filtering
                window._lastReportPayload = data.data;
                // Pass full payload (incl. is_school_day/day_finalized/has_records)
                renderReport(data.data);
            } else {
                console.warn(' No students found in response');
                window._lastReportPayload = { students: [], stats: {} };
                renderReport({ students: [], stats: {} });
            }
        })
        .catch(error => {
            console.error(' Error fetching report:', error);
            const hint = document.getElementById('reportHint');
            if (hint) {
                hint.innerHTML = '<i class="bi bi-exclamation-circle text-danger me-1"></i> Error loading data: ' + escapeHtml(error.message);
            }
            window._lastReportPayload = { students: [], stats: {}, load_error: true };
            renderReport({ students: [], stats: {}, load_error: true });
        });
}









// ============================================
// SECURITY (XSS): build one report row with every dynamic value HTML-escaped.
// The row markup itself is static; only the values are interpolated, and each
// is passed through escapeHtml() so DB/user content (names, remarks, section,
// status, ids) can never inject markup, script, or attributes. This is the
// project's existing shared encoder (js/core/utils.js); no ad-hoc sanitizer is
// used. Kept as a pure function so it can be unit-tested (see
// tests/xss-reports.test.mjs).
// ============================================
function buildReportRowHtml(student, index, statusColors) {
    student = student || {};
    const status = student.status || 'No Record';
    const statusClass = (statusColors && statusColors[status]) || 'badge-status-reports norecord';

    let fullName = student.first_name || '';
    if (student.middle_name) fullName += ' ' + student.middle_name;
    if (student.last_name) fullName += ' ' + student.last_name;
    fullName = fullName.trim() || 'Unknown';

    const timeIn = formatTimeDisplay(student.time_in || '--:--');
    const remarks = student.remarks || '\u2014';
    const studentId = student.student_id || 'N/A';
    const grade = student.grade || 'N/A';
    const section = student.section || 'N/A';

    return `
        <tr>
            <td class="text-muted small">${escapeHtml(String(index + 1))}</td>
            <td class="fw-medium">${escapeHtml(fullName)}</td>
            <td class="text-muted small">${escapeHtml(studentId)}</td>
            <td>${escapeHtml(grade)}</td>
            <td>${escapeHtml(section)}</td>
            <td>
                <span class="${escapeHtml(statusClass)}">
                    ${escapeHtml(status)}
                </span>
            </td>
            <td class="text-muted small">${escapeHtml(timeIn)}</td>
            <td class="text-muted small">${escapeHtml(remarks)}</td>
        </tr>
    `;
}

function renderReport(data, statusFilter) {
    console.log(' Rendering report with data:', data ? 'present' : 'none', 'statusFilter:', statusFilter);
    
    let students = [];
    let stats = {};
    
    if (data && data.students) {
        students = data.students;
        stats = data.stats || {};
    } else if (data && Array.isArray(data)) {
        students = data;
    } else {
        students = [];
        stats = {};
    }
    
    //  Stable summary counts: compute from original data BEFORE any filtering 
    const totalCount = students.length || 0;
    const presentCount = (stats.present || 0);
    const lateCount = (stats.late || 0);
    const halfDayCount = (stats.half_day || 0);
    const absentCount = (stats.absent || 0);
    const excusedCount = (stats.excused || 0);
    
    // Show/hide search bar
    const searchContainer = document.getElementById('reportSearchContainer');
    if (searchContainer) {
        searchContainer.style.display = totalCount > 0 ? 'block' : 'none';
    }
    
    //  Apply status filter 
    if (statusFilter && statusFilter !== 'all') {
        const filterMap = {
            'present': 'Present',
            'late': 'Late',
            'absent': 'Absent',
            'half_day': 'Half-Day',
            'excused': 'Excused'
        };
        const normalizedFilter = filterMap[statusFilter.toLowerCase()] || statusFilter;
        
        students = students.filter(student => {
            const studentStatus = student.status || 'No Record';
            return studentStatus.toLowerCase() === normalizedFilter.toLowerCase();
        });
    }
    
    //  Apply search filter 
    const searchTerm = (window._reportSearchTerm || '').trim().toLowerCase();
    if (searchTerm) {
        students = students.filter(student => {
            const lastName = (student.last_name || '').toLowerCase();
            const firstName = (student.first_name || '').toLowerCase();
            const middleName = (student.middle_name || '').toLowerCase();
            const fullName = ((student.first_name || '') + ' ' + (student.middle_name || '') + ' ' + (student.last_name || '')).trim().toLowerCase();
            const grade = String(student.grade || '').toLowerCase();
            const section = (student.section || '').toLowerCase();
            
            // Priority: last name > first name > full name > grade > section
            return lastName.indexOf(searchTerm) !== -1 ||
                   firstName.indexOf(searchTerm) !== -1 ||
                   fullName.indexOf(searchTerm) !== -1 ||
                   grade.indexOf(searchTerm) !== -1 ||
                   section.indexOf(searchTerm) !== -1;
        });
    }
    
    //  Update summary cards with STABLE counts (from original data) 
    const totalStudents = document.getElementById('reportTotalStudents');
    const presentEl = document.getElementById('reportPresent');
    const lateEl = document.getElementById('reportLate');
    const halfdayEl = document.getElementById('reportHalfDay');
    const absentEl = document.getElementById('reportAbsent');
    const excusedEl = document.getElementById('reportExcused');
    const rowCount = document.getElementById('reportRowCount');
    
    if (totalStudents) totalStudents.textContent = totalCount;
    if (presentEl) presentEl.textContent = presentCount;
    if (lateEl) lateEl.textContent = lateCount;
    if (halfdayEl) halfdayEl.textContent = halfDayCount;
    if (absentEl) absentEl.textContent = absentCount;
    if (excusedEl) excusedEl.textContent = excusedCount;
    if (rowCount) rowCount.textContent = students.length + ' students';
    
    // Honest state note: surface non-school-day / not-finalized / no-record
    // context from the canonical backend instead of implying fake absence.
    const noteEl = document.getElementById('reportStateNote');
    if (noteEl) {
        let note = null;
        if (data.is_school_day === false) {
            note = '<i class="bi bi-calendar-x me-2"></i><strong>Non-school day.</strong> Attendance was not expected on ' + escapeHtml(data.date || 'this date') + '.';
        } else if (data.has_records === false && data.day_finalized === false && totalCount > 0) {
            note = '<i class="bi bi-hourglass-split me-2"></i><strong>No attendance data yet.</strong> Absences are only determined after the session\'s Time-In window closes.';
        } else if (totalCount === 0) {
            note = '<i class="bi bi-calendar-x me-2"></i><strong>No students.</strong> Select a grade level and section to view attendance.';
        }
        if (note) {
            noteEl.innerHTML = note;
            noteEl.style.display = 'block';
        } else {
            noteEl.style.display = 'none';
        }
    }
    
    const tbody = document.getElementById('reportTableBody');
    if (!tbody) {
        console.error(' reportTableBody not found!');
        return;
    }
    
    if (!students || students.length === 0) {
        const filterLabel = statusFilter ? { present: 'Present', late: 'Late', absent: 'Absent', half_day: 'Half-Day' }[statusFilter] : null;
        let emptyMsg;
        if (searchTerm && filterLabel) {
            emptyMsg = 'No ' + filterLabel.toLowerCase() + ' students matching "' + (window._reportSearchTerm || '') + '".';
        } else if (searchTerm) {
            emptyMsg = 'No students matching "' + (window._reportSearchTerm || '') + '".';
        } else if (filterLabel) {
            emptyMsg = 'No ' + filterLabel.toLowerCase() + ' students found.';
        } else {
            emptyMsg = 'No students found for the selected grade/section.';
        }
        tbody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center py-4 text-muted">
                    <i class="bi bi-inbox display-6 d-block mb-2" style="font-size: 2rem;"></i>
                    <span>${escapeHtml(emptyMsg)}</span>
                    <br><small class="text-muted">Try selecting a different grade level or filter.</small>
                </td>
            </tr>
        `;
        return;
    }
    
    const statusColors = {
        'Present': 'badge-status-reports present',
        'Late': 'badge-status-reports late',
        'Absent': 'badge-status-reports absent',
        'Excused': 'badge-status-reports excused',
        'Half-Day': 'badge-status-reports halfday',
        'No Record': 'badge-status-reports norecord'
    };
    
    let html = '';
    students.forEach((student, index) => {
        html += buildReportRowHtml(student, index, statusColors);
    });
    
    tbody.innerHTML = html;
    console.log(' Report rendered successfully with', students.length, 'students');
}

// ============================================
// REPORT DATA HELPERS (shared by PDF & CSV export)
// ============================================

function _getExportData() {
    var payload = window._lastReportPayload;
    if (!payload || !payload.students) return null;

    var students = payload.students;
    var filter = (typeof reportsCurrentFilter !== 'undefined') ? reportsCurrentFilter : 'all';

    if (filter && filter !== 'all') {
        var filterMap = {
            'present': 'Present', 'late': 'Late', 'absent': 'Absent',
            'half_day': 'Half-Day', 'excused': 'Excused'
        };
        var normalized = filterMap[filter] || filter;
        students = students.filter(function(s) {
            return (s.status || 'No Record').toLowerCase() === normalized.toLowerCase();
        });
    }

    var title = 'Attendance Report';
    var titleEl = document.getElementById('reportTableTitle');
    if (titleEl) title = titleEl.textContent || title;

    var dateEl = document.getElementById('reportDate');
    var date = dateEl ? dateEl.value : new Date().toISOString().split('T')[0];

    var gradeSelect = document.getElementById('reportGradeSelect');
    var sectionSelect = document.getElementById('reportSectionSelect');
    var grade = (gradeSelect && gradeSelect.value && gradeSelect.value !== 'all') ? 'Grade ' + gradeSelect.value : 'All Grades';
    var section = (sectionSelect && sectionSelect.value) ? 'Section ' + sectionSelect.value : 'All Sections';

    return {
        title: title,
        date: date,
        grade: grade,
        section: section,
        filter: filter,
        students: students,
        stats: payload.stats || {}
    };
}

// ============================================
// PDF EXPORT
// ============================================

function exportReportPDF() {
    var data = _getExportData();
    if (!data || data.students.length === 0) {
        showNotification('No student data to export.', 'warning');
        if (window.ModalUI) {
            window.ModalUI.warning({
                title: 'Nothing to Export',
                status: 'No report data',
                message: 'The current report has no student rows, so no PDF was created.',
                note: 'Adjust the filters or generate the report again, then retry the export.',
                actions: [{ label: 'Close', variant: 'secondary', value: false, autofocus: true }]
            });
        }
        return;
    }

    if (typeof window.jspdf === 'undefined') {
        showNotification('PDF library is loading. Please try again.', 'warning');
        if (window.ModalUI) {
            window.ModalUI.info({
                title: 'PDF Library Still Loading',
                status: 'Nothing was exported',
                message: 'The PDF generator is still loading. Please try again in a moment.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        return;
    }

    var jsPDF = window.jspdf.jsPDF;
    var doc = new jsPDF('l', 'mm', 'a4'); // landscape for wide tables

    // Title
    var reportSchool = (window.getSchoolName ? window.getSchoolName() : 'School Attendance');
    doc.setFontSize(16);
    doc.setFont(undefined, 'bold');
    doc.text(reportSchool + ' - ' + data.title, 14, 15);

    // Filters
    doc.setFontSize(10);
    doc.setFont(undefined, 'normal');
    doc.text('Date: ' + data.date + '  |  ' + data.grade + '  |  ' + data.section, 14, 22);

    var filterLabel = { present: 'Present', late: 'Late', absent: 'Absent', half_day: 'Half-Day' }[data.filter] || 'All';
    doc.text('Status Filter: ' + filterLabel + '  |  Total: ' + data.students.length + ' students', 14, 28);

    // Table
    var rows = data.students.map(function(s, i) {
        return [
            i + 1,
            s.full_name || (s.first_name + ' ' + (s.last_name || '')),
            s.student_id || 'N/A',
            s.grade || 'N/A',
            s.section || 'N/A',
            s.status || 'No Record',
            s.time_in ? formatTimeDisplay(s.time_in) : '--:--',
            s.remarks || '\u2014'
        ];
    });

    doc.autoTable({
        startY: 33,
        head: [['#', 'Student Name', 'ID', 'Grade', 'Section', 'Status', 'Time In', 'Remarks']],
        body: rows,
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [139, 26, 26], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        columnStyles: {
            0: { cellWidth: 10 },
            1: { cellWidth: 55 },
            6: { cellWidth: 25 },
            7: { cellWidth: 35 }
        },
        margin: { left: 14, right: 14 },
        didDrawPage: function(hookData) {
            // Footer on every page
            doc.setFontSize(7);
            doc.setTextColor(150);
            doc.text(
                'AttendSync Report  |  Page ' + doc.internal.getCurrentPageInfo().pageNumber,
                14, doc.internal.pageSize.height - 8
            );
        }
    });

    var filename = 'AttendanceReport_' + data.date.replace(/-/g, '') + '.pdf';
    doc.save(filename);
    showNotification('PDF exported successfully.', 'success');
    if (window.ModalUI) {
        window.ModalUI.success({
            id: 'reportExportModal',
            title: 'Report Exported',
            status: 'PDF ready',
            message: 'The attendance report was generated and downloaded as a PDF.',
            details: [
                { label: 'File', value: filename, code: true },
                { label: 'Students', value: String(data.students.length) },
                { label: 'Date', value: data.date }
            ],
            actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
        });
    }
}

// ============================================
// CSV EXPORT
// ============================================

function exportReportExcel() {
    var data = _getExportData();
    if (!data || data.students.length === 0) {
        showNotification('No student data to export.', 'warning');
        if (window.ModalUI) {
            window.ModalUI.warning({
                title: 'Nothing to Export',
                status: 'No report data',
                message: 'The current report has no student rows, so no CSV was created.',
                note: 'Adjust the filters or generate the report again, then retry the export.',
                actions: [{ label: 'Close', variant: 'secondary', value: false, autofocus: true }]
            });
        }
        return;
    }

    var BOM = '\uFEFF';
    var headers = ['#', 'Student Name', 'Student ID', 'Grade', 'Section', 'Status', 'Time In', 'Time Out', 'Remarks'];
    var rows = data.students.map(function(s, i) {
        return [
            i + 1,
            '"' + (s.full_name || ((s.first_name || '') + ' ' + (s.last_name || ''))).replace(/"/g, '""') + '"',
            '"' + (s.student_id || 'N/A') + '"',
            '"' + (s.grade || 'N/A') + '"',
            '"' + (s.section || 'N/A') + '"',
            '"' + (s.status || 'No Record') + '"',
            '"' + (s.time_in ? formatTimeDisplay(s.time_in) : '--:--') + '"',
            '"' + (s.time_out ? formatTimeDisplay(s.time_out) : '--:--') + '"',
            '"' + (s.remarks || '\u2014') + '"'
        ];
    });

    var filterLabel = { present: 'Present', late: 'Late', absent: 'Absent', half_day: 'Half-Day' }[data.filter] || 'All';
    var meta = [
        'AttendSync - ' + data.title,
        'Date: ' + data.date,
        data.grade + ' | ' + data.section,
        'Status Filter: ' + filterLabel,
        'Total Students: ' + data.students.length,
        ''
    ];

    var csv = BOM + meta.join('\n') + '\n' + headers.join(',') + '\n' + rows.map(function(r) { return r.join(','); }).join('\n');

    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    var filename = 'AttendanceReport_' + data.date.replace(/-/g, '') + '.csv';
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showNotification('CSV exported successfully.', 'success');
    if (window.ModalUI) {
        window.ModalUI.success({
            id: 'reportExportModal',
            title: 'Report Exported',
            status: 'CSV ready',
            message: 'The attendance report was generated and downloaded as a CSV file.',
            details: [
                { label: 'File', value: filename, code: true },
                { label: 'Students', value: String(data.students.length) },
                { label: 'Date', value: data.date }
            ],
            actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
        });
    }
}

window.generateReport = generateReport;
window.fetchReportData = fetchReportData;
window.renderReport = renderReport;
window.exportReportPDF = exportReportPDF;
window.exportReportExcel = exportReportExcel;
window.buildReportRowHtml = buildReportRowHtml;

// ============================================
// ATTENDANCE REPORT SEARCH
// ============================================

window._reportSearchTerm = '';
var _reportSearchDebounce = null;

function onReportSearchInput(value) {
    clearTimeout(_reportSearchDebounce);
    _reportSearchDebounce = setTimeout(function() {
        window._reportSearchTerm = value.trim();
        var clearBtn = document.getElementById('reportSearchClear');
        if (clearBtn) clearBtn.style.display = value.trim() ? 'flex' : 'none';
        var payload = window._lastReportPayload;
        if (payload && payload.students) {
            renderReport(payload, typeof reportsCurrentFilter !== 'undefined' ? reportsCurrentFilter : 'all');
        }
    }, 200);
}

function clearReportSearch() {
    var input = document.getElementById('reportSearchInput');
    if (input) input.value = '';
    window._reportSearchTerm = '';
    var clearBtn = document.getElementById('reportSearchClear');
    if (clearBtn) clearBtn.style.display = 'none';
    var payload = window._lastReportPayload;
    if (payload && payload.students) {
        renderReport(payload, typeof reportsCurrentFilter !== 'undefined' ? reportsCurrentFilter : 'all');
    }
}

window.onReportSearchInput = onReportSearchInput;
window.clearReportSearch = clearReportSearch;
