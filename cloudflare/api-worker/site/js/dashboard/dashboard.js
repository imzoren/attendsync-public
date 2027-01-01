/**
 * AttendSync - Dashboard Core Module & Orchestrator
 * 
 * UPDATED: Real attendance data from attendance_api.php
 * UPDATED: All Classes Overview table with real attendance rates
 * UPDATED: Clickable rows navigate to reports with filters
 * UPDATED: Time filter (Daily/Weekly/Monthly) for attendance column
 * UPDATED: Session support (Morning + Afternoon) with Missing Time Out
 * @version 3.1 - REAL ATTENDANCE DATA
 */

// ============================================
// CHART PERIOD STATE
// ============================================

let currentChartPeriod = 'weekly';
let dashboardRefreshInterval = null;
let classOverviewData = [];
let attendanceCache = {};

// Date-aware cache: a closed month can never change, so it is kept for the
// whole session. The current/future month uses a short TTL so a new scan shows
// up promptly without re-reading every class's month on each 2-minute refresh.
var ATTENDANCE_CACHE_TTL_CURRENT_MS = 60 * 1000;

function dashboardManilaToday() {
    if (typeof window.manilaYMD === 'function') {
        try { return window.manilaYMD(new Date()); } catch (e) { /* fall through */ }
    }
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function isPastDashboardMonth(month, year) {
    var parts = dashboardManilaToday().split('-').map(Number);
    var cy = parts[0], cm = parts[1];
    if (!cy || !cm) return false;
    return (year < cy) || (year === cy && month < cm);
}

function readAttendanceCache(cacheKey, month, year) {
    var entry = attendanceCache[cacheKey];
    if (!entry) return null;
    if (entry.permanent) return entry.data;
    if (Date.now() - entry.at < ATTENDANCE_CACHE_TTL_CURRENT_MS) return entry.data;
    delete attendanceCache[cacheKey];
    return null;
}

function writeAttendanceCache(cacheKey, month, year, data) {
    attendanceCache[cacheKey] = {
        data: data,
        at: Date.now(),
        permanent: isPastDashboardMonth(month, year)
    };
}

// A successful scan anywhere in the app invalidates the in-memory view.
window.addEventListener('attendance:changed', function () {
    attendanceCache = {};
});

// ============================================
// INITIALIZATION
// ============================================

/**
 * The SPA injects the dashboard HTML immediately before calling init, but in
 * practice the chart/table containers can still be absent for one frame (e.g.
 * on a cold hash navigation). Defer data rendering until they exist so the
 * chart and class table are not silently dropped with a console warning.
 */
function whenDashboardDomReady(fn, tries) {
    var remaining = tries == null ? 20 : tries;
    function attempt() {
        var chart = document.getElementById('weeklyBars');
        var table = document.getElementById('classTableBody');
        if (chart && table) { fn(); return; }
        if (remaining-- > 0) { setTimeout(attempt, 50); return; }
        console.warn(' dashboard containers unavailable after wait; rendering anyway');
        fn();
    }
    attempt();
}
window.whenDashboardDomReady = whenDashboardDomReady;

function initializeDashboardPage() {
    console.log(' Initializing Dashboard v3.1 (Real Attendance Data)...');
    
    const user = getCurrentUser();
    if (!user) {
        console.error('No user found');
        return;
    }
    
    console.log('User:', user);

    // Show stat card skeletons while data loads
    if (typeof Loading !== 'undefined') {
        ['totalStudents', 'presentToday', 'lateToday', 'halfDayToday', 'absentToday'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el) {
                el._originalContent = el.innerHTML;
                el.innerHTML = '<div class="stat-skeleton-pulse"></div>';
            }
        });
    }
    
    // Update Welcome Hero greeting and quick action buttons based on user role
    const greetingEl = document.getElementById('dashboardGreeting');
    const heroActionsEl = document.getElementById('heroActions');
    if (user.role === 'Teacher') {
        if (greetingEl) greetingEl.textContent = 'Teacher!';
        if (heroActionsEl) {
            heroActionsEl.innerHTML = `
                <button class="btn btn-hero" onclick="loadPage('teacher-qr-scanner')"><i class="bi bi-upc-scan"></i> Scan QR</button>
                <button class="btn btn-hero-outline" onclick="loadPage('teacher-register')"><i class="bi bi-person-plus"></i> Register Student</button>
                <button class="btn btn-hero-outline" onclick="loadPage('consolidated')"><i class="bi bi-journal-text"></i> Attendance</button>
            `;
        }
    } else {
        if (greetingEl) greetingEl.textContent = 'Administrator!';
        if (heroActionsEl) {
            heroActionsEl.innerHTML = `
                <button class="btn btn-hero" onclick="loadPage('fingerprint')"><i class="bi bi-upc-scan"></i> Scan QR</button>
                <button class="btn btn-hero-outline" onclick="loadPage('register-student')"><i class="bi bi-person-plus"></i> Register Student</button>
                <button class="btn btn-hero-outline" onclick="loadPage('reports')"><i class="bi bi-file-earmark-bar-graph"></i> View Reports</button>
            `;
        }
    }
    if (typeof updateDate === 'function') updateDate();
    
    if (user.role === 'Teacher' && user.grade && user.section) {
        const banner = document.getElementById('teacherClassBanner');
        if (banner) {
            banner.style.display = 'flex';
            const bg = document.getElementById('bannerGrade');
            const bs = document.getElementById('bannerSection');
            if (bg) bg.textContent = 'Grade ' + user.grade;
            if (bs) bs.textContent = 'Section ' + user.section;
            
            const schoolYear = document.getElementById('schoolYearFilter')?.value || '2026-2027';
            const bsy = document.getElementById('bannerSchoolYear');
            if (bsy) bsy.textContent = schoolYear;
        }
        
        const title = document.getElementById('classTableTitle');
        if (title) {
            title.textContent = 'Your Class - Grade ' + user.grade + ' - Section ' + user.section;
        }
    } else {
        const title = document.getElementById('classTableTitle');
        if (title) {
            title.textContent = 'All Classes Overview';
        }
    }
    
    setupChartPeriodDropdown();
    setupClassTimeFilter();
    setupDashboardHeroScroll();
    whenDashboardDomReady(loadDashboardData);
    startAutoRefresh();
}

// ============================================
// CLASS TIME FILTER
// ============================================

function setupClassTimeFilter() {
    const existingFilter = document.getElementById('classTimeFilter');
    if (existingFilter) {
        existingFilter.addEventListener('change', function() {
            console.log(' Class time filter changed to:', this.value);
            refreshClassTable();
        });
        console.log(' Class time filter already exists');
        return;
    }
    
    const tableWrap = document.querySelector('.table-wrap');
    if (!tableWrap) return;
    
    const titleRow = tableWrap.querySelector('.card-title');
    if (!titleRow) return;
    
    const filterContainer = document.createElement('div');
    filterContainer.className = 'd-flex align-items-center gap-2';
    filterContainer.style.marginLeft = 'auto';
    
    const filterLabel = document.createElement('span');
    filterLabel.className = 'text-muted small';
    filterLabel.textContent = 'Show:';
    filterLabel.style.fontSize = '0.7rem';
    
    const filterSelect = document.createElement('select');
    filterSelect.id = 'classTimeFilter';
    filterSelect.className = 'form-select form-select-sm';
    filterSelect.style.width = 'auto';
    filterSelect.style.fontSize = '0.75rem';
    filterSelect.style.padding = '0.25rem 1.5rem 0.25rem 0.5rem';
    filterSelect.style.borderRadius = '6px';
    filterSelect.style.border = '1px solid #e2e8f0';
    filterSelect.style.background = 'white';
    
    const options = [
        { value: 'daily', label: 'Daily' },
        { value: 'weekly', label: 'Weekly' },
        { value: 'monthly', label: 'Monthly' }
    ];
    
    options.forEach(opt => {
        const option = document.createElement('option');
        option.value = opt.value;
        option.textContent = opt.label;
        filterSelect.appendChild(option);
    });
    
    filterSelect.value = 'monthly';
    
    filterSelect.addEventListener('change', function() {
        console.log(' Class time filter changed to:', this.value);
        refreshClassTable();
    });
    
    filterContainer.appendChild(filterLabel);
    filterContainer.appendChild(filterSelect);
    
    const titleContainer = titleRow.parentElement;
    if (titleContainer) {
        titleContainer.style.display = 'flex';
        titleContainer.style.alignItems = 'center';
        titleContainer.style.flexWrap = 'wrap';
        titleContainer.style.gap = '8px';
        titleContainer.appendChild(filterContainer);
    }
    
    console.log(' Class time filter added');
}

// ============================================
// REFRESH CLASS TABLE
// ============================================

function refreshClassTable() {
    const timeFilter = document.getElementById('classTimeFilter');
    const period = timeFilter ? timeFilter.value : 'monthly';
    console.log(' Refreshing class table with period:', period);
    
    if (classOverviewData.length > 0) {
        renderClassTable(classOverviewData, period);
    } else {
        loadDashboardData();
    }
}

// ============================================
// FETCH REAL ATTENDANCE DATA
// ============================================

function fetchRealAttendanceData(grade, section, month, year) {
    const cacheKey = grade + '|' + section + '|' + month + '|' + year;

    const cached = readAttendanceCache(cacheKey, month, year);
    if (cached) {
        return Promise.resolve(cached);
    }
    
    const url = APP.BACKEND + 'attendance_api.php?action=get_sf4_data&grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section) + '&month=' + month + '&year=' + year;
    
    return fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            if (data.success && data.data) {
                writeAttendanceCache(cacheKey, month, year, data.data);
                return data.data;
            }
            return null;
        })
        .catch(error => {
            console.error('Error fetching attendance for', grade, section, error);
            return null;
        });
}

// ============================================
// LOAD DASHBOARD DATA
// ============================================

function loadDashboardData() {
    console.log(' Loading dashboard data...');
    
    const user = getCurrentUser();
    // School-local (Asia/Manila) date, matching the server's manilaToday() used
    // by the stats endpoint. Using the browser clock would mis-date the view for
    // users in another timezone.
    const today = (typeof window.manilaYMD === 'function') ? window.manilaYMD(new Date()) : null;
    const todayParts = (today || '').split('-').map(Number);
    const month = todayParts[1] || (new Date().getMonth() + 1);
    const year = todayParts[0] || new Date().getFullYear();
    // Never wipe the whole cache here: loadDashboardData runs on every 2-minute
    // auto-refresh, and past months are immutable. fetchRealAttendanceData
    // applies a short TTL to the current month instead.
    
    // Build URL with filters
    let url = APP.BACKEND + 'attendance_stats.php?action=get_stats';
    
    if (user && user.role === 'Teacher' && user.grade && user.section) {
        url += '&grade=' + encodeURIComponent(user.grade) + '&section=' + encodeURIComponent(user.section);
    }
    
    fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            console.log(' Dashboard data received:', data);

            if (data.success) {
                window._lastDashboardStats = data.data || {};
                clearDashboardError();
                updateDashboardUI(data.data);
            } else {
                console.warn(' Stats API returned failure:', data.message);
                window._lastDashboardStats = {};
                showDashboardError(data.message || 'Failed to load statistics');
            }

            loadClassOverviewData(month, year);
        })
        .catch(error => {
            // Never render fabricated zeros when the backend fails 
            // surface the error state instead.
            console.error(' Error loading dashboard:', error);
            window._lastDashboardStats = {};
            showDashboardError(error.message || 'Connection error');
            loadClassOverviewData(month, year);
        });
}

// ============================================
// ATTENDANCE STATE BANNER  honest empty/pending states
// ============================================

function renderAttendanceStateBanner(stats) {
    const banner = document.getElementById('attendanceStateBanner');
    if (!banner) return;

    const total = stats.total_students || 0;
    let html = null;
    let tone = 'info';

    if (stats.day_finalized && total > 0
        && (stats.today_absent || 0) === total && !stats.has_records) {
        tone = 'warning';
        html = `<i class="bi bi-exclamation-triangle me-2"></i><strong>Finalized day with no attendance records</strong>
                &mdash; all ${total} enrolled student(s) are legitimately absent for ${stats.date || 'today'}.`;
    }
    // NOTE: The former "No attendance data yet..." pending banner was
    // removed (UI-only change). Empty days are handled inside the
    // widgets themselves (chart/pie empty states). Attendance logic,
    // finalization and absence calculation are unchanged.

    if (html) {
        banner.className = `alert alert-${tone} d-flex align-items-center animate-in`;
        banner.style.display = 'flex';
        banner.innerHTML = html;
    } else {
        banner.style.display = 'none';
        banner.innerHTML = '';
    }
}

// ============================================
// DASHBOARD ERROR / EMPTY STATES
// ============================================

function showDashboardError(message) {
    ['totalStudents', 'presentToday', 'lateToday', 'halfDayToday', 'absentToday'].forEach(function (id) {
        const el = document.getElementById(id);
        if (el) el.textContent = '--';
    });
    // Resolve chart/pie loading overlays  without this they stayed on
    // "Loading chart data..." / "Loading attendance..." forever on failure.
    const wl = document.getElementById('weeklyChartLoading');
    if (wl) wl.style.setProperty('display', 'none', 'important');
    const we = document.getElementById('weeklyChartEmpty');
    if (we) {
        we.style.setProperty('display', 'flex', 'important');
        we.innerHTML = '<i class="bi bi-wifi-off text-muted mb-2" style="font-size:1.5rem;opacity:.5;"></i>' +
            '<span class="text-muted" style="font-size:0.85rem;">Attendance trend unavailable: ' + (message || '') + '</span>';
    }
    const wc = document.getElementById('weeklyChartContainer');
    if (wc) wc.style.setProperty('display', 'none', 'important');
    const pl = document.getElementById('pieChartLoading');
    if (pl) pl.style.setProperty('display', 'none', 'important');
    const pc = document.getElementById('pieChartContainer');
    if (pc) pc.style.setProperty('display', 'none', 'important');

    if (typeof showToast === 'function') {
        showToast('Failed to load dashboard statistics: ' + message, 'error');
    }
}

function clearDashboardError() {
    // Values are re-rendered by updateDashboardUI(); nothing else needed here.
}

// ============================================
// LOAD CLASS OVERVIEW DATA WITH REAL ATTENDANCE
// ============================================

function loadClassOverviewData(month, year) {
    console.log(' Loading class overview data with real attendance...');
    
    const user = getCurrentUser();
    const todayYMD = (typeof window.manilaYMD === 'function') ? window.manilaYMD(new Date()) : '';
    const tp = todayYMD.split('-').map(Number);
    const currentMonth = month || tp[1] || (new Date().getMonth() + 1);
    const currentYear = year || tp[0] || new Date().getFullYear();

    // Show skeleton while loading
    const classTbody = document.getElementById('classTableBody');
    if (classTbody && typeof Loading !== 'undefined') {
        classTbody.innerHTML = '<tr><td colspan="6">' + Loading.tableSkeleton(6, 5) + '</td></tr>';
    }
    
    let url = APP.BACKEND + 'students.php?limit=1000';
    
    if (user && user.role === 'Teacher' && user.grade && user.section) {
        url += `&grade=${encodeURIComponent(user.grade)}&section=${encodeURIComponent(user.section)}`;
    }
    
    fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            if (data.success && data.data) {
                const classMap = {};
                data.data.forEach(student => {
                    const key = student.grade + '|' + student.section;
                    if (!classMap[key]) {
                        classMap[key] = {
                            grade: student.grade,
                            section: student.section,
                            students: []
                        };
                    }
                    classMap[key].students.push(student);
                });
                
                const classData = Object.values(classMap).map(cls => {
                    const male = cls.students.filter(s => s.gender === 'Male' || s.gender === 'M').length;
                    const female = cls.students.filter(s => s.gender === 'Female' || s.gender === 'F').length;
                    return {
                        grade: cls.grade,
                        section: cls.section,
                        male: male,
                        female: female,
                        total: cls.students.length,
                        students: cls.students
                    };
                });
                
                classData.sort((a, b) => {
                    if (a.grade !== b.grade) return (a.grade || 0) - (b.grade || 0);
                    return (a.section || '').localeCompare(b.section || '');
                });
                
                classOverviewData = classData;
                console.log(' Class overview data loaded:', classData.length, 'classes');
                
                // Fetch real attendance data for each class
                const fetchPromises = classData.map(cls => {
                    return fetchRealAttendanceData(cls.grade, cls.section, currentMonth, currentYear)
                        .then(attendanceData => {
                            cls.attendanceData = attendanceData;
                            return cls;
                        })
                        .catch(() => {
                            cls.attendanceData = null;
                            return cls;
                        });
                });
                
                Promise.all(fetchPromises).then(updatedClassData => {
                    classOverviewData = updatedClassData;
                    
                    const timeFilter = document.getElementById('classTimeFilter');
                    const period = timeFilter ? timeFilter.value : 'monthly';
                    renderClassTable(updatedClassData, period);
                });
                
            } else {
                console.warn(' No student data found');
                showClassTableEmpty();
            }
        })
        .catch(error => {
            console.error(' Error loading class overview:', error);
            showClassTableError(error.message);
        });
}

// ============================================
// RENDER CLASS TABLE WITH REAL ATTENDANCE
// ============================================

function renderClassTable(classData, period) {
    const tbody = document.getElementById('classTableBody');
    if (!tbody) {
        console.warn(' classTableBody not found');
        return;
    }
    
    if (!classData || classData.length === 0) {
        showClassTableEmpty();
        return;
    }
    
    const periodLabel = period.charAt(0).toUpperCase() + period.slice(1);
    console.log(' Rendering class table with period:', periodLabel);
    
    let html = '';
    
    classData.forEach((cls) => {
        // Calculate real attendance rate from actual data
        let attendanceRate = calculateRealAttendanceRate(cls, period);

        const hasData = cls.attendanceData && cls.attendanceData.attendance_summary;
        let rateCell;
        if (!hasData || attendanceRate <= 0) {
            rateCell = '<span class="badge-attendance text-muted" style="background:#f1f5f9;color:#64748b;" title="No attendance records for this period"></span>';
        } else {
            let badgeClass = 'badge-attendance success';
            if (attendanceRate < 70) {
                badgeClass = 'badge-attendance danger';
            } else if (attendanceRate < 85) {
                badgeClass = 'badge-attendance warning';
            }
            rateCell = `<span class="${badgeClass}">${attendanceRate}%</span>`;
        }
        
        const onclick = `navigateToReports('${cls.grade}', '${cls.section}')`;
        
        html += `
            <tr class="class-row clickable" onclick="${onclick}" data-grade="${cls.grade}" data-section="${cls.section}">
                <td><strong>${cls.grade || 'N/A'}</strong></td>
                <td>${cls.section || 'N/A'}</td>
                <td class="text-center">${cls.male || 0}</td>
                <td class="text-center">${cls.female || 0}</td>
                <td class="text-center"><strong>${cls.total || 0}</strong></td>
                <td class="text-center">
                    ${rateCell}
                </td>
            </tr>
        `;
    });
    
    tbody.innerHTML = html;
    
    const title = document.getElementById('classTableTitle');
    if (title) {
        const user = getCurrentUser();
        if (user && user.role === 'Teacher') {
            title.textContent = 'Your Class - ' + classData.length + ' section(s)';
        } else {
            title.textContent = 'All Classes Overview (' + classData.length + ' classes)';
        }
    }
    
    console.log(' Class table rendered with', classData.length, 'classes');
}

// ============================================
// CALCULATE REAL ATTENDANCE RATE
// ============================================

function calculateRealAttendanceRate(cls, period) {
    const attendanceData = cls.attendanceData;
    
    if (!attendanceData || !attendanceData.attendance_summary) {
        return calculateFallbackRate(cls, period);
    }
    
    const summary = attendanceData.attendance_summary;
    const students = attendanceData.students || [];
    
    let totalPresent = 0;
    let totalStudents = 0;
    
    // Use real data from attendance_summary
    if (summary.daily_average !== undefined && summary.school_days !== undefined) {
        // If we have daily average, calculate percentage
        const dailyAvg = summary.daily_average || 0;
        const schoolDays = summary.school_days || 1;
        const totalPossible = schoolDays * cls.total;
        
        if (totalPossible > 0) {
            const rate = Math.round((dailyAvg / cls.total) * 100);
            return Math.min(100, Math.max(0, rate));
        }
    }
    
    // If we have student-level data, compute from attendance
    if (students.length > 0) {
        let totalDays = 0;
        let presentDays = 0;
        
        students.forEach(student => {
            if (student.present_count !== undefined) {
                presentDays += student.present_count || 0;
                totalDays += student.present_count || 0;
                totalDays += student.absent_count || 0;
            }
        });
        
        if (totalDays > 0) {
            const rate = Math.round((presentDays / totalDays) * 100);
            return Math.min(100, Math.max(0, rate));
        }
    }
    
    // Fallback to summary percentage
    if (summary.percentage !== undefined) {
        return Math.round(summary.percentage);
    }
    
    return calculateFallbackRate(cls, period);
}

// ============================================
// FALLBACK RATE CALCULATION
// ============================================

function calculateFallbackRate(cls, period) {
    // No fabricated numbers: when real attendance data is unavailable the
    // class overview must show an explicit "no data" value (0 / em dash),
    // never a random percentage.
    return 0;
}

// ============================================
// NAVIGATE TO REPORTS WITH FILTERS
// ============================================

function navigateToReports(grade, section) {
    console.log(' Navigating to reports with grade:', grade, 'section:', section);
    
    try {
        const filters = {
            grade: grade,
            section: section,
            from: 'dashboard_click'
        };
        sessionStorage.setItem('reports_filters', JSON.stringify(filters));
        console.log(' Filters stored in sessionStorage:', filters);
    } catch (e) {
        console.warn(' Could not store filters in sessionStorage:', e);
    }
    
    if (typeof loadPage === 'function') {
        loadPage('reports');
    } else {
        console.error(' loadPage function not found');
        window.location.href = 'index.html?page=reports';
    }
}

// ============================================
// TABLE STATE FUNCTIONS
// ============================================

function showClassTableEmpty() {
    const tbody = document.getElementById('classTableBody');
    if (tbody) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="text-center py-4 text-muted">
                    <i class="bi bi-inbox display-6 d-block mb-2"></i>
                    No classes found
                </td>
            </tr>
        `;
    }
}

function showClassTableError(message) {
    const tbody = document.getElementById('classTableBody');
    if (tbody) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="text-center py-4 text-danger">
                    <i class="bi bi-exclamation-triangle-fill display-6 d-block mb-2"></i>
                    Error loading classes: ${message || 'Unknown error'}
                </td>
            </tr>
        `;
    }
}

// ============================================
// UPDATE DASHBOARD UI - WITH REAL DATA
// ============================================

function updateDashboardUI(data) {
    const stats = data || {};
    const user = getCurrentUser();
    const sessions = stats.sessions || {};
    
    window._lastDashboardStats = stats;
    
    // Get totals  ALL authoritative values come from attendance_stats.php
    const totalStudents = stats.total_students || 0;
    const presentToday = stats.today_present || 0;
    const lateToday = stats.today_late || 0;
    const missingToday = stats.today_missing_time_out || 0;
    // Absent/Half-Day/Excused are computed server-side per student using the
    // canonical merge rules. Never derived client-side.
    const absentToday = stats.today_absent !== undefined ? stats.today_absent : 0;
    const halfDayToday = stats.today_half_day || 0;
    const excusedToday = stats.today_excused || 0;
    
    // Consistent numeric empty-state rule: attendance cards ALWAYS show
    // numbers (0 when nothing is determinable). Context comes from the
    // state banner below  never from mixed ""/blank placeholders.
    const noDataPending = stats.is_school_day === false
        || (!stats.has_records && !stats.day_finalized);

    const presentDisplay = noDataPending ? 0 : presentToday;
    const lateDisplay = noDataPending ? 0 : lateToday;
    const halfDayDisplay = noDataPending ? 0 : halfDayToday;
    const absentDisplay = noDataPending ? 0 : absentToday;

    // Update stats cards
    const ts = document.getElementById('totalStudents');
    const pt = document.getElementById('presentToday');
    const lt = document.getElementById('lateToday');
    const ht = document.getElementById('halfDayToday');
    const at = document.getElementById('absentToday');

    if (ts) ts.textContent = totalStudents;
    if (pt) pt.textContent = presentDisplay;
    if (lt) lt.textContent = lateDisplay;
    if (ht) ht.textContent = halfDayDisplay;
    if (at) at.textContent = absentDisplay;

    renderAttendanceStateBanner(stats);
    
    // Session-specific stats
    const morningStats = sessions.morning || { present: 0, late: 0, missing_time_out: 0 };
    const afternoonStats = sessions.afternoon || { present: 0, late: 0, missing_time_out: 0 };
    
    const morningPresent = document.getElementById('morningPresent');
    const morningLate = document.getElementById('morningLate');
    const morningMissing = document.getElementById('morningMissing');
    const afternoonPresent = document.getElementById('afternoonPresent');
    const afternoonLate = document.getElementById('afternoonLate');
    const afternoonMissing = document.getElementById('afternoonMissing');
    
    if (morningPresent) morningPresent.textContent = morningStats.present || 0;
    if (morningLate) morningLate.textContent = morningStats.late || 0;
    if (morningMissing) {
        morningMissing.textContent = morningStats.missing_time_out || 0;
        morningMissing.className = (morningStats.missing_time_out || 0) > 0 ? 'text-danger' : 'text-muted';
    }
    
    if (afternoonPresent) afternoonPresent.textContent = afternoonStats.present || 0;
    if (afternoonLate) afternoonLate.textContent = afternoonStats.late || 0;
    if (afternoonMissing) {
        afternoonMissing.textContent = afternoonStats.missing_time_out || 0;
        afternoonMissing.className = (afternoonStats.missing_time_out || 0) > 0 ? 'text-danger' : 'text-muted';
    }
    
    // Update Telegram stats
    const linkedStudents = stats.telegram_linked || 0;
    const pendingStudents = stats.telegram_pending || 0;
    const totalGuardians = stats.total_guardians || 0;
    const linkedGuardians = stats.linked_guardians || 0;
    const coveragePercent = stats.telegram_coverage || 0;
    
    const telegramLinkedEl = document.getElementById('telegramLinked');
    const telegramPendingEl = document.getElementById('telegramPending');
    const telegramGuardiansEl = document.getElementById('telegramGuardians');
    const telegramCoverageEl = document.getElementById('telegramCoverage');
    
    if (telegramLinkedEl) {
        telegramLinkedEl.textContent = linkedStudents;
        telegramLinkedEl.title = linkedGuardians + ' guardian(s) linked';
    }
    if (telegramPendingEl) telegramPendingEl.textContent = pendingStudents;
    if (telegramGuardiansEl) telegramGuardiansEl.textContent = totalGuardians;
    if (telegramCoverageEl) {
        telegramCoverageEl.textContent = coveragePercent + '%';
        const color = coveragePercent >= 80 ? 'success' : (coveragePercent >= 50 ? 'warning' : 'danger');
        telegramCoverageEl.className = 'text-' + color;
    }
    
    // Update siblings info
    const siblingsEl = document.getElementById('guardiansWithSiblings');
    if (siblingsEl && stats.guardians_with_siblings !== undefined) {
        siblingsEl.textContent = stats.guardians_with_siblings;
    }
    
    const orphanEl = document.getElementById('orphanStudents');
    if (orphanEl && stats.orphan_students !== undefined) {
        orphanEl.textContent = stats.orphan_students;
        orphanEl.className = stats.orphan_students > 0 ? 'text-warning' : 'text-success';
    }
    
    // Toggle Pie Chart UI
    const pieLoading = document.getElementById('pieChartLoading');
    const pieContainer = document.getElementById('pieChartContainer');
    if (pieLoading) pieLoading.style.setProperty('display', 'none', 'important');
    if (pieContainer) pieContainer.style.setProperty('display', 'block', 'important');

    // Update pie chart with raw counts (consistent zero-state; Half-Day shown
    // within the absent segment share). No data => all-zero donut.
    if (typeof updatePieChart === 'function') {
        updatePieChart(
            noDataPending ? 0 : presentToday,
            noDataPending ? 0 : lateToday,
            noDataPending ? 0 : absentToday,
            noDataPending ? 0 : halfDayToday
        );
    }
    
    // Update chart with period
    if (typeof updateWeeklyChart === 'function') {
        console.log(' Updating chart with period:', currentChartPeriod);
        updateWeeklyChart(stats, currentChartPeriod);
    } else {
        console.warn(' updateWeeklyChart is not available');
    }
}

// ============================================
// AUTO-REFRESH FUNCTIONS
// ============================================

function startAutoRefresh() {
    if (dashboardRefreshInterval) {
        clearInterval(dashboardRefreshInterval);
        dashboardRefreshInterval = null;
    }
    
    console.log(' Starting auto-refresh (every 2 minutes; hidden tabs do not poll)...');
    
    dashboardRefreshInterval = setInterval(function() {
        if (document.hidden) return; // do not poll while the tab is closed to the user
        console.log(' Auto-refreshing dashboard data...');
        loadDashboardData();
    }, 120000);
}

function stopAutoRefresh() {
    if (dashboardRefreshInterval) {
        clearInterval(dashboardRefreshInterval);
        dashboardRefreshInterval = null;
        console.log(' Auto-refresh stopped');
    }
    cleanupDashboardHeroScroll();
}

// ============================================
// DASHBOARD HERO SCROLL-AWAY EFFECT
// ============================================

let isDashboardHeroCollapsed = false;
let heroAnimationCooldown = 0;

function setupDashboardHeroScroll() {
    cleanupDashboardHeroScroll();
    
    const hero = document.querySelector('.dashboard-hero');
    if (!hero) return;
    
    // Always start expanded when loaded/navigated to
    hero.classList.remove('hero-collapsed');
    isDashboardHeroCollapsed = false;
    
    function onScroll() {
        const heroEl = document.querySelector('.dashboard-hero');
        if (!heroEl) return;
        
        const scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
        const isMobile = window.innerWidth < 768;
        const collapseThreshold = isMobile ? 35 : 50;
        const restoreThreshold = 10;
        
        const now = Date.now();
        if (now < heroAnimationCooldown) return;
        
        if (scrollY > collapseThreshold && !isDashboardHeroCollapsed) {
            isDashboardHeroCollapsed = true;
            heroEl.classList.add('hero-collapsed');
            heroAnimationCooldown = now + 420; // Matches transition duration
        } else if (scrollY <= restoreThreshold && isDashboardHeroCollapsed) {
            isDashboardHeroCollapsed = false;
            heroEl.classList.remove('hero-collapsed');
            heroAnimationCooldown = now + 420;
        }
    }
    
    // Wheel event listener at top of page for instant response when scrolling up
    function onWheel(e) {
        if (e.deltaY < 0 && isDashboardHeroCollapsed) {
            const scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
            if (scrollY <= 15) {
                const heroEl = document.querySelector('.dashboard-hero');
                if (heroEl) {
                    isDashboardHeroCollapsed = false;
                    heroEl.classList.remove('hero-collapsed');
                    heroAnimationCooldown = Date.now() + 420;
                }
            }
        }
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    
    window._dashboardHeroScrollHandler = onScroll;
    window._dashboardHeroWheelHandler = onWheel;
}

function cleanupDashboardHeroScroll() {
    if (window._dashboardHeroScrollHandler) {
        window.removeEventListener('scroll', window._dashboardHeroScrollHandler);
        window._dashboardHeroScrollHandler = null;
    }
    if (window._dashboardHeroWheelHandler) {
        window.removeEventListener('wheel', window._dashboardHeroWheelHandler);
        window._dashboardHeroWheelHandler = null;
    }
    isDashboardHeroCollapsed = false;
}

// ============================================
// CHART PERIOD DROPDOWN
// ============================================

function setupChartPeriodDropdown() {
    const dropdown = document.getElementById('chartPeriodSelect');
    if (!dropdown) {
        console.warn(' chartPeriodSelect dropdown not found');
        return;
    }
    
    dropdown.value = currentChartPeriod;
    
    dropdown.addEventListener('change', function() {
        currentChartPeriod = this.value;
        console.log(' Chart period changed to:', currentChartPeriod);
        
        // Update subtitle text
        const subtitle = document.getElementById('chartSubtitle');
        if (subtitle) {
            subtitle.textContent = currentChartPeriod === 'monthly'
                ? 'Monthly attendance by status'
                : 'Last 7 days attendance by status';
        }
        
        if (typeof updateWeeklyChart === 'function') {
            updateWeeklyChart(window._lastDashboardStats || {}, currentChartPeriod);
        } else {
            console.warn(' updateWeeklyChart function not found');
        }
    });
    
    console.log(' Chart period dropdown setup complete');
}

// ============================================
// GET CURRENT USER  canonical impl in js/core/data.js
// ============================================

// ============================================
// TELEGRAM STATUS HELPERS
// ============================================

function getTelegramStatusBadge(student) {
    if (student.guardian_id && student.guardian_telegram_status === 'linked') {
        return '<span class="badge bg-success bg-opacity-10 text-success"><i class="bi bi-check-circle-fill me-1"></i> Linked</span>';
    }
    if (student.telegram_status === 'Linked' || student.telegram_status === 'linked') {
        return '<span class="badge bg-success bg-opacity-10 text-success"><i class="bi bi-check-circle-fill me-1"></i> Linked</span>';
    }
    return '<span class="badge bg-warning bg-opacity-10 text-warning"><i class="bi bi-clock me-1"></i> Pending</span>';
}

function getTelegramTooltip(student) {
    if (student.guardian_id && student.guardian_telegram_status === 'linked') {
        return 'Linked via ' + (student.guardian_name || 'Guardian');
    }
    if (student.telegram_status === 'Linked' || student.telegram_status === 'linked') {
        return 'Linked (legacy)';
    }
    return 'Pending Telegram linking';
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.initializeDashboardPage = initializeDashboardPage;
window.loadDashboardData = loadDashboardData;
window.updateDashboardUI = updateDashboardUI;
window.setupChartPeriodDropdown = setupChartPeriodDropdown;
window.setupClassTimeFilter = setupClassTimeFilter;
window.loadClassOverviewData = loadClassOverviewData;
window.renderClassTable = renderClassTable;
window.refreshClassTable = refreshClassTable;
window.navigateToReports = navigateToReports;
window.calculateRealAttendanceRate = calculateRealAttendanceRate;
window.calculateFallbackRate = calculateFallbackRate;
window.currentChartPeriod = currentChartPeriod;
window.startAutoRefresh = startAutoRefresh;
window.stopAutoRefresh = stopAutoRefresh;
window.setupDashboardHeroScroll = setupDashboardHeroScroll;
window.cleanupDashboardHeroScroll = cleanupDashboardHeroScroll;
window.getTelegramStatusBadge = getTelegramStatusBadge;
window.getTelegramTooltip = getTelegramTooltip;
window.fetchRealAttendanceData = fetchRealAttendanceData;

console.log(' Dashboard orchestrator loaded (v3.1 - Real Attendance Data)');