// ============================================
// SF4 REPORT & SNAPSHOT MANAGEMENT MODULE
// ============================================

// ============================================
// APP CONFIG - FIXED
// ============================================

if (typeof APP === 'undefined') {
    var APP = {
        BACKEND: '/backend/'
    };
    console.log(' APP object was undefined, created default:', APP);
}

// ============================================
// SF4 SCHOOL CONFIG CACHE - DYNAMIC (single source: settings table)
// ============================================
var sf4SchoolConfigCache = null;
var sf4SchoolConfigPromise = null;
function fetchSF4SchoolConfig() {
    if (sf4SchoolConfigCache) return Promise.resolve(sf4SchoolConfigCache);
    if (sf4SchoolConfigPromise) return sf4SchoolConfigPromise;
    sf4SchoolConfigPromise = fetch(APP.BACKEND + 'sf4_config_api.php', { credentials: 'include' })
        .then(sf4Json)
        .then(function(res) {
            if (res.success && res.data) {
                sf4SchoolConfigCache = res.data;
                // Also cache principal for export consistency
                return sf4SchoolConfigCache;
            }
            throw new Error(res.message || 'Failed to load school config');
        })
        .catch(function(err) {
            console.warn('SF4 school config load failed, using defaults:', err);
            // Fallback defaults - never hardcode principal
            sf4SchoolConfigCache = {
                school_name: (window.getSchoolName ? window.getSchoolName() : 'School Name'),
                school_id: (window.getSchoolId ? window.getSchoolId() : ''),
                division: '',
                district: '',
                region: '',
                principal: 'Not Assigned Yet',
                prepared_by: (function(){
                    try {
                        var u = JSON.parse(sessionStorage.getItem('currentUser')||'{}');
                        var parts=[u.first_name,u.middle_name,u.last_name,u.suffix].filter(Boolean);
                        return parts.join(' ')||'Not Assigned Yet';
                    } catch(e){ return 'Not Assigned Yet'; }
                })()
            };
            return sf4SchoolConfigCache;
        });
    return sf4SchoolConfigPromise;
}

// ============================================
// LOAD SF4 DATA - ALWAYS ALL CLASSES
// ============================================

/** API responses must be JSON; an HTML/error page fails with a clear,
    non-crashing message instead of "Unexpected token '<'". */
function sf4Json(response) {
    if (!response.ok) throw new Error('HTTP error: ' + response.status);
    return response.text().then(function (text) {
        try {
            return JSON.parse(text);
        } catch (e) {
            throw new Error('The server returned an invalid response. Please try again.');
        }
    });
}

function sf4ErrorState(container, message) {
    container.innerHTML = `
        <div class="alert alert-danger d-flex align-items-center justify-content-between" role="alert">
            <span><i class="bi bi-exclamation-triangle-fill me-2"></i>${message}</span>
            <button class="btn btn-sm btn-outline-primary ms-3" onclick="loadSF4Data()">
                <i class="bi bi-arrow-clockwise me-1"></i>Retry
            </button>
        </div>
    `;
    if (window.ModalUI) {
        window.ModalUI.error({ title: 'SF4 Report Error', status: 'Report could not be loaded', message: String(message || 'Unable to load the SF4 report.'), note: 'No report data was fabricated. Retry after checking your connection.', actions: [{ label: 'Retry', variant: 'primary', value: true, autofocus: true, onClick: function () { loadSF4Data(); } }, { label: 'Close', variant: 'secondary', value: false }] });
    }
}

function loadSF4Data() {
    console.log(' Loading SF4 Data (ALL CLASSES)...');
    
    var container = document.getElementById('sf4ContentArea');
    if (!container) {
        console.error(' sf4ContentArea not found');
        return Promise.reject(new Error('sf4ContentArea not found'));
    }
    
    // Show loading spinner
    container.innerHTML = `
        <div class="text-center py-5" id="sf4LoadingSpinner">
            <div class="spinner-border text-primary" role="status">
                <span class="visually-hidden">Loading...</span>
            </div>
            <p class="text-muted mt-2">Loading Complete School SF4 Report...</p>
            <div class="loading-progress mt-2" style="font-size:0.85rem; color:#94a3b8;"></div>
        </div>
    `;
    
    return new Promise(function(resolve, reject) {
        // Fetch school config in parallel (single source of truth)
        var schoolConfigPromise = fetchSF4SchoolConfig();
        // Get all grades first
        Promise.all([
            fetch(APP.BACKEND + 'attendance_api.php?action=get_grades', { credentials: 'include' }).then(sf4Json),
            schoolConfigPromise
        ])
            .then(function(allResults) {
                var gradesData = allResults[0];
                var sf4Cfg = allResults[1];
                window._sf4SchoolCfg = sf4Cfg;
                return gradesData;
            })
            .then(function(gradesData) {
                if (!gradesData.success || !gradesData.data || gradesData.data.length === 0) {
                    container.innerHTML = `
                        <div class="alert alert-warning">
                            <i class="bi bi-exclamation-triangle me-2"></i>
                            No grades found in the system.
                        </div>
                    `;
                    resolve();
                    return;
                }
                
                var grades = gradesData.data.sort(function(a, b) { return parseInt(a) - parseInt(b); });
                console.log(' Grades found:', grades);
                
                var schoolYear = document.getElementById('sf4SchoolYearFilter')?.value || '2026-2027';
                var sf4MonthFilter = document.getElementById('sf4MonthFilter');
                var month = sf4MonthFilter ? parseInt(sf4MonthFilter.value) : new Date().getMonth() + 1;
                var year = APP.syCalendarYear(schoolYear, month);
                
                var allClassData = [];
                var totalClasses = 0;
                var loadedClasses = 0;
                
                // For each grade, get sections and fetch SF4 data
                var gradePromises = grades.map(function(grade) {
                    return fetch(APP.BACKEND + 'attendance_api.php?action=get_sections&grade=' + encodeURIComponent(grade), { credentials: 'include' })
                        .then(sf4Json)
                        .then(function(sectionsData) {
                            if (!sectionsData.success || !sectionsData.data || sectionsData.data.length === 0) {
                                return [];
                            }
                            
                            var sections = sectionsData.data.sort(function(a, b) {
                                var aNum = parseInt(a);
                                var bNum = parseInt(b);
                                if (!isNaN(aNum) && !isNaN(bNum)) {
                                    return aNum - bNum;
                                }
                                return a.localeCompare(b);
                            });
                            
                            totalClasses += sections.length;
                            
                            var sectionPromises = sections.map(function(section) {
                                // Fetch SF4 data for this grade & section
                                var url = APP.BACKEND + 'attendance_api.php?action=get_sf4_data&grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section) + '&month=' + month + '&year=' + year + '&school_year=' + encodeURIComponent(schoolYear);
                                
                                return fetch(url, { credentials: 'include' })
                                    .then(sf4Json)
                                    .then(function(data) {
                                        loadedClasses++;
                                        updateLoadingProgress(container, loadedClasses, totalClasses);
                                        
                                        if (data.success && data.data) {
                                            return {
                                                grade: grade,
                                                section: section,
                                                data: data.data
                                            };
                                        } else {
                                            // Return empty data if API fails
                                            return {
                                                grade: grade,
                                                section: section,
                                                data: { 
                                                    students: [], 
                                                    summary: { total: 0, active: 0, transferred: 0, nlpa: 0, dropped: 0, male: 0, female: 0 },
                                                    class_info: { adviser_name: null, adviser_found: false },
                                                    attendance_summary: { daily_average: 0, percentage: 0, school_days: 0 },
                                                    snapshot_data: { nlpa_previous: 0, transferred_out_previous: 0, transferred_in_previous: 0, transferred_in_month: 0 }
                                                }
                                            };
                                        }
                                    })
                                    .catch(function(err) {
                                        loadedClasses++;
                                        console.error('Error fetching SF4 for', grade, section, err);
                                        return {
                                            grade: grade,
                                            section: section,
                                            data: { 
                                                students: [], 
                                                summary: { total: 0, active: 0, transferred: 0, nlpa: 0, dropped: 0, male: 0, female: 0 },
                                                class_info: { adviser_name: null, adviser_found: false },
                                                attendance_summary: { daily_average: 0, percentage: 0, school_days: 0 },
                                                snapshot_data: { nlpa_previous: 0, transferred_out_previous: 0, transferred_in_previous: 0, transferred_in_month: 0 }
                                            }
                                        };
                                    });
                            });
                            
                            return Promise.all(sectionPromises);
                        })
                        .catch(function(err) {
                            console.error('Error fetching sections for grade', grade, err);
                            return [];
                        });
                });
                
                Promise.all(gradePromises)
                    .then(function(results) {
                        results.forEach(function(gradeResults) {
                            if (gradeResults && gradeResults.length > 0) {
                                gradeResults.forEach(function(item) {
                                    if (item && item.data) {
                                        allClassData.push(item);
                                    }
                                });
                            }
                        });
                        
                        console.log(' All classes loaded:', allClassData.length);
                        
                        if (allClassData.length === 0) {
                            container.innerHTML = `
                                <div class="alert alert-warning">
                                    <i class="bi bi-exclamation-triangle me-2"></i>
                                    No class data found. Please ensure students are enrolled.
                                </div>
                            `;
                            resolve();
                            return;
                        }
                        
                        try {
                            renderAllSF4Report(allClassData, container);
                            resolve();
                        } catch (renderErr) {
                            // A renderer exception must never leave a blank container
                            console.error('SF4 render error:', renderErr);
                            sf4ErrorState(container, 'SF4 failed to render: ' + (renderErr.message || renderErr));
                            resolve();
                        }
                    })
                    .catch(function(err) {
                        console.error('Error loading all SF4 data:', err);
                        container.innerHTML = `
                            <div class="alert alert-danger">
                                <i class="bi bi-exclamation-triangle-fill me-2"></i>
                                Error loading all classes: ${err.message}
                            </div>
                        `;
                        resolve();
                    });
            })
            .catch(function(error) {
                console.error('Error loading grades:', error);
                sf4ErrorState(container, 'Unable to load the SF4 report: ' + error.message);
                resolve();
            });
    });
}

// ============================================
// UPDATE LOADING PROGRESS
// ============================================

function updateLoadingProgress(container, loaded, total) {
    var progressEl = container.querySelector('.loading-progress');
    if (progressEl) {
        var percent = Math.round((loaded / total) * 100);
        progressEl.textContent = 'Loading: ' + loaded + '/' + total + ' classes (' + percent + '%)';
    }
}

// ============================================
// RENDER ALL SF4 REPORT - ONE ROW PER CLASS
// ============================================

function renderAllSF4Report(allClassData, container) {
    console.log(' Rendering ALL SF4 report with', allClassData.length, 'classes');
    
    var schoolYear = document.getElementById('sf4SchoolYearFilter')?.value || '2026-2027';
    var sf4MonthFilter = document.getElementById('sf4MonthFilter');
    var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var currentMonth = sf4MonthFilter ? monthNames[parseInt(sf4MonthFilter.value) - 1] : monthNames[new Date().getMonth()];
    
    var cfg = window._sf4SchoolCfg || sf4SchoolConfigCache || {};
    var schoolName = cfg.school_name || (window.getSchoolName ? window.getSchoolName() : 'School Name');
    var schoolId = cfg.school_id || (window.getSchoolId ? window.getSchoolId() : '');
    var division = cfg.division || '';
    var region = cfg.region || '';
    var principalName = cfg.principal || 'Not Assigned Yet';
    // Prepared By: current user (from config or session)
    var preparedByName = cfg.prepared_by || (function(){
        try {
            var u = JSON.parse(sessionStorage.getItem('currentUser')||'{}');
            var parts=[u.first_name,u.middle_name,u.last_name,u.suffix].filter(Boolean);
            return parts.join(' ')||'Not Assigned Yet';
        } catch(e){ return 'Not Assigned Yet'; }
    })();
    // Guard against hardcoded fake names
    if (['ALGERD POGI','GERMAN TALAGON','ALGERD','GERMAN'].indexOf(principalName.toUpperCase())!==-1) principalName='Not Assigned Yet';
    if (['ALGERD POGI','GERMAN TALAGON'].indexOf(preparedByName.toUpperCase())!==-1) preparedByName='Not Assigned Yet';
    
    var classRows = [];
    var grandTotal = { 
        male: 0, female: 0, total: 0, 
        attendanceDailyAvg: 0, attendancePercentage: 0, 
        nlpaPrev: 0, nlpaMonth: 0, nlpaTotal: 0,
        transferredPrev: 0, transferredMonth: 0, transferredTotal: 0,
        transferredInPrev: 0, transferredInMonth: 0, transferredInTotal: 0 
    };
    
    var totalStudentsAll = 0;
    var rowNo = 1;
    var hasAnyAdviser = false;
    var adviserNames = [];
    
    // Process each class data
    allClassData.forEach(function(classData) {
        var grade = classData.grade;
        var section = classData.section;
        var data = classData.data || {};
        
        var summary = data.summary || { 
            total: 0, active: 0, transferred: 0, nlpa: 0, dropped: 0, male: 0, female: 0 
        };
        var classInfo = data.class_info || { adviser_name: null, adviser_found: false };
        var attendanceSummary = data.attendance_summary || { 
            daily_average: 0, percentage: 0, school_days: 0 
        };
        var snapshotData = data.snapshot_data || { 
            nlpa_previous: 0, 
            transferred_out_previous: 0, 
            transferred_in_previous: 0,
            transferred_in_month: 0
        };
        
        var maleCount = summary.male || 0;
        var femaleCount = summary.female || 0;
        var totalCount = summary.total || 0;
        var nlpaMonth = summary.nlpa || 0;
        var transferredMonth = summary.transferred || 0;
        
        var attendanceDailyAvg = attendanceSummary.daily_average || 0;
        var attendancePercentage = attendanceSummary.percentage || 0;
        
        var adviserName = classInfo.adviser_name || 'No adviser assigned yet';
        if (adviserName && adviserName !== 'No adviser assigned yet') {
            hasAnyAdviser = true;
            adviserNames.push(adviserName);
        }
        
        // NO FABRICATION: Do not split movement by gender - Total only, M/F remain empty
        var nlpaPrev = snapshotData.nlpa_previous || 0;
        var nlpaTotal = nlpaPrev + nlpaMonth;
        var toPrev = snapshotData.transferred_out_previous || 0;
        var toTotal = toPrev + transferredMonth;
        var tiPrev = snapshotData.transferred_in_previous || 0;
        var tiMonth = snapshotData.transferred_in_month || 0;
        var tiTotal = tiPrev + tiMonth;
        
        classRows.push({
            no: rowNo++,
            grade: grade,
            section: section,
            adviser: adviserName,
            male: maleCount,
            female: femaleCount,
            total: totalCount,
            attendanceDailyAvg: attendanceDailyAvg,
            attendancePercentage: attendancePercentage,
            nlpaPrev: nlpaPrev,
            nlpaMonth: nlpaMonth,
            nlpaTotal: nlpaTotal,
            transferredPrev: toPrev,
            transferredMonth: transferredMonth,
            transferredTotal: toTotal,
            transferredInPrev: tiPrev,
            transferredInMonth: tiMonth,
            transferredInTotal: tiTotal,
            hasStudents: totalCount > 0,
            remarks: totalCount === 0 ? 'No learners registered yet' : ''
        });
        
        // Update grand totals
        grandTotal.male += maleCount;
        grandTotal.female += femaleCount;
        grandTotal.total += totalCount;
        grandTotal.nlpaMonth += nlpaMonth;
        grandTotal.nlpaTotal += (snapshotData.nlpa_previous || 0) + nlpaMonth;
        grandTotal.transferredMonth += transferredMonth;
        grandTotal.transferredTotal += (snapshotData.transferred_out_previous || 0) + transferredMonth;
        grandTotal.transferredInMonth += tiMonth;
        grandTotal.transferredInTotal += tiTotal;
        totalStudentsAll += totalCount;
    });
    
    // Adviser removed from SF4 per official template - no adviser header
    
    // Build HTML
    var html = `
    <div class="sf4-official">
        <!-- SF4 HEADER -->
        <div class="sf4-header" style="background:white; border-radius:8px; padding:10px 16px; margin-bottom:12px; border:1px solid #e2e8f0; box-shadow:0 1px 3px rgba(0,0,0,0.04);">
            <div style="text-align:center; font-size:0.65rem; color:#64748b; font-weight:500; letter-spacing:0.5px; text-transform:uppercase; margin-bottom:2px;">
                Republic of the Philippines  Department of Education
            </div>
            <div style="text-align:center; font-size:0.95rem; font-weight:700; color:#8b1a1a; letter-spacing:0.5px; margin-bottom:2px;">
                ${schoolName}
            </div>
            <div style="text-align:center; font-size:0.65rem; color:#475569; margin-bottom:6px;">
                School ID: ${schoolId}  Region: ${region}  Division: ${division}
            </div>
            <div style="text-align:center; border-top:1px solid #e2e8f0; padding-top:6px; margin-bottom:4px;">
                <span style="font-size:0.85rem; font-weight:700; color:#1e293b; letter-spacing:1px;">School Form 4 (SF4)</span>
                <span style="font-size:0.55rem; color:#94a3b8; margin-left:8px;">Monthly Learner's Movement & Attendance</span>
            </div>
            <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:4px 20px; padding-top:4px; border-top:1px solid #e2e8f0;">
                <span style="font-size:0.7rem; color:#475569;">
                    <span style="color:#94a3b8;">School Year:</span> 
                    <strong style="color:#1e293b;">${schoolYear}</strong>
                </span>
                <span style="font-size:0.7rem; color:#475569;">
                    <span style="color:#94a3b8;">Month:</span> 
                    <strong style="color:#1e293b;">${currentMonth}</strong>
                </span>
                <span style="font-size:0.7rem; color:#475569;">
                    <span style="color:#94a3b8;">Grade:</span> 
                    <strong style="color:#1e293b;">All Levels (${classRows.length} classes)</strong>
                </span>
                <span style="font-size:0.7rem; color:#475569;">
                    <span style="color:#94a3b8;">Region/Division:</span> 
                    <strong style="color:#1e293b;">${region} / ${division}</strong>
                </span>
                <span style="font-size:0.7rem; color:#475569;">
                    <span style="color:#94a3b8;">School Head:</span> 
                    <strong style="color:#1e293b; text-decoration:underline;">${principalName}</strong>
                </span>
            </div>
        </div>
        
        <!-- SF4 TABLE -->
        <div class="sf4-table-wrapper" style="overflow-x:auto; background:white; border-radius:8px; border:1px solid #e2e8f0; box-shadow:0 1px 3px rgba(0,0,0,0.04);">
            <table class="sf4-official-table" style="min-width:900px; font-size:10px; border-collapse:collapse; width:100%;">
                <thead>
                    <tr style="background:#f5f5f5; text-align:center; vertical-align:middle;">
                        <th rowspan="3" style="position:sticky; left:0; z-index:20; vertical-align:middle; width:24px; font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#f5f5f5;">#</th>
                        <th rowspan="3" style="position:sticky; left:24px; z-index:20; vertical-align:middle; width:50px; font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 2px; background:#f5f5f5;">Grade</th>
                        <th rowspan="3" style="position:sticky; left:74px; z-index:20; vertical-align:middle; width:45px; font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 2px; background:#f5f5f5;">Section</th>
                        <th rowspan="3" style="position:sticky; left:119px; z-index:20; vertical-align:middle; width:80px; font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 3px; background:#f5f5f5;">Adviser</th>
                        <th colspan="3" style="font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#e8f0fe; width:36px;" title="Registered Learners">Reg</th>
                        <th colspan="6" style="font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#fff3cd; width:72px;">Attendance</th>
                        <th colspan="9" style="font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#d4edda; width:108px;">NLPA</th>
                        <th colspan="9" style="font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#f8d7da; width:108px;">Transferred Out</th>
                        <th colspan="9" style="font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px; background:#d1ecf1; width:108px;">Transferred In</th>
                        <th rowspan="3" style="vertical-align:middle; width:45px; font-weight:bold; font-size:8px; border:1px solid #ddd; padding:2px 1px;">Remarks</th>
                    </tr>
                    
                    <tr style="background:#f5f5f5; text-align:center; vertical-align:middle;">
                        <th style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;">M</th>
                        <th style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;">F</th>
                        <th style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;">T</th>
                        
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;" title="Daily Average">Avg</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;" title="Percentage for the Month">%</th>
                        
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;" title="(A) Cumulative as of Previous Month">Prev</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;" title="(B) For the Month">Month</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;" title="(A+B) Cumulative as of End of the Month">Total</th>
                        
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;" title="(A) Cumulative as of Previous Month">Prev</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;" title="(B) For the Month">Month</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;" title="(A+B) Cumulative as of End of the Month">Total</th>
                        
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;" title="(A) Cumulative as of Previous Month">Prev</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;" title="(B) For the Month">Month</th>
                        <th colspan="3" style="font-weight:bold; font-size:7px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;" title="(A+B) Cumulative as of End of the Month">Total</th>
                    </tr>
                    
                    <tr style="background:#f5f5f5; text-align:center; vertical-align:middle;">
                        <th style="border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;"></th>
                        <th style="border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;"></th>
                        <th style="border:1px solid #ddd; padding:1px 1px; background:#e8f0fe;"></th>
                        
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#fff3cd;">T</th>
                        
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d4edda;">T</th>
                        
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#f8d7da;">T</th>
                        
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">T</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">M</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">F</th>
                        <th style="font-weight:bold; font-size:6px; border:1px solid #ddd; padding:1px 1px; background:#d1ecf1;">T</th>
                    </tr>
                </thead>
                <tbody>
    `;
    
    if (classRows.length === 0) {
        html += `
            <tr>
                <td colspan="41" class="text-center py-4 text-muted" style="text-align:center; padding:20px 0; color:#94a3b8; font-size:10px;">
                    <i class="bi bi-inbox" style="font-size:1.2rem; display:block; margin-bottom:4px;"></i>
                    No classes found in the system.
                </td>
            </tr>
        `;
    } else {
        classRows.forEach(function(row) {
            var hasData = row.hasStudents;
            
            html += `
                <tr style="text-align:center; ${!hasData ? 'color:#94a3b8;' : ''}" data-grade="${row.grade}" data-section="${row.section}">
                    <td style="position:sticky; left:0; z-index:10; border:1px solid #ddd; padding:2px 1px; font-weight:bold; background:white; font-size:9px;">${row.no}</td>
                    <td style="position:sticky; left:24px; z-index:10; border:1px solid #ddd; padding:2px 2px; text-align:left; background:white; font-size:9px;">${row.grade}</td>
                    <td style="position:sticky; left:74px; z-index:10; border:1px solid #ddd; padding:2px 2px; text-align:left; background:white; font-size:9px;">${row.section}</td>
                    <td style="position:sticky; left:119px; z-index:10; border:1px solid #ddd; padding:2px 3px; text-align:left; background:white; font-size:8px; word-wrap:break-word; white-space:normal; max-width:80px; overflow-wrap:break-word;" title="${row.adviser}">${row.adviser}</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px;">${row.male}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px;">${row.female}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.total}</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.attendanceDailyAvg}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.attendancePercentage}%</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.nlpaPrev}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.nlpaMonth}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.nlpaTotal}</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredPrev}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredMonth}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredTotal}</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredInPrev}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredInMonth}</td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
                    <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${row.transferredInTotal}</td>
                    
                    <td style="border:1px solid #ddd; padding:2px 1px; text-align:left; font-style:italic; ${!hasData ? 'color:#94a3b8;' : ''} font-size:7px;">${row.remarks}</td>
                </tr>
            `;
        });
    }
    
    // GRAND TOTAL
    html += `
        <tr style="text-align:center; background:#f8fafc; font-weight:bold;">
            <td colspan="4" style="position:sticky; left:0; z-index:10; border:1px solid #ddd; padding:2px 2px; text-align:right; font-weight:bold; background:#f8fafc; font-size:8px;">GRAND TOTAL</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px;">${grandTotal.male}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px;">${grandTotal.female}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.total}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.attendanceDailyAvg}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.attendancePercentage}%</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">0</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.nlpaMonth}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.nlpaTotal}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">0</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.transferredMonth}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.transferredTotal}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.transferredInPrev}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.transferredInMonth}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-size:9px; color:#94a3b8;"></td><td style="border:1px solid #ddd; padding:2px 1px; font-weight:bold; font-size:9px;">${grandTotal.transferredInTotal}</td>
            <td style="border:1px solid #ddd; padding:2px 1px; text-align:left; font-style:italic; color:#94a3b8; font-size:7px;"></td>
        </tr>
    `;
    
    html += `
                </tbody>
            </table>
        </div>
    `;
    
    // CERTIFICATION AND FOOTER
    var now = new Date();
    var dateStr = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    
    html += `
        <div class="sf4-certification" style="margin-top:8px; padding-top:6px; border-top:1px solid #e2e8f0; display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap;">
            <div style="flex:1; text-align:center; min-width:100px;">
                <div style="border-bottom:1px solid #1e293b; width:60%; margin:0 auto 2px auto; height:16px;"></div>
                <div style="font-size:7px; font-weight:600; color:#475569;">Prepared and Submitted by:</div>
                <div style="font-size:9px; font-weight:700; color:#1e293b;">${preparedByName}</div>
                <div style="font-size:7px; color:#94a3b8;">Signature over Printed Name</div>
            </div>
            <div style="flex:1; text-align:center; min-width:100px;">
                <div style="border-bottom:1px solid #1e293b; width:60%; margin:0 auto 2px auto; height:16px;"></div>
                <div style="font-size:7px; font-weight:600; color:#475569;">Certified Correct by:</div>
                <div style="font-size:9px; font-weight:700; color:#1e293b;">${principalName}</div>
                <div style="font-size:7px; color:#94a3b8;">School Head / Principal</div>
            </div>
        </div>
        <div style="margin-top:4px; padding-top:4px; border-top:1px solid #e2e8f0; text-align:center;">
            <div style="font-size:7px; color:#94a3b8;">
                Generated by AttendSync v2.0 on ${dateStr}  ${classRows.length} classes  ${totalStudentsAll} learners
            </div>
        </div>
        
        <div class="sf4-snapshot-notice no-print" style="margin-top:4px; padding:3px 8px; border-radius:4px; background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; font-size:8px; display:flex; align-items:center; gap:4px;">
            <i class="bi bi-database-check" style="font-size:10px;"></i>
            <span>Complete School Report  ${classRows.length} classes  ${totalStudentsAll} learners</span>
        </div>
    </div>
    `;
    
    container.innerHTML = html;
    
    var countEl = document.getElementById('sf4RecordCount');
    if (countEl) {
        countEl.textContent = totalStudentsAll + ' learners  ' + classRows.length + ' classes';
    }
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.loadSF4Data = loadSF4Data;
// Legacy export: "all classes" SF4 rendering was consolidated into loadSF4Data.
// Kept as a safe no-op so export paths that probe for it don't crash.
window.loadAllSF4Data = function (container) {
    console.warn('loadAllSF4Data is deprecated; use loadSF4Data().');
    if (typeof loadSF4Data === 'function') return loadSF4Data();
    return Promise.resolve();
};
window.renderAllSF4Report = renderAllSF4Report;
window.updateLoadingProgress = updateLoadingProgress;

// ============================================
// SF4 FILTER INITIALIZATION
// ============================================

function initSF4Filters() {
    var monthFilter = document.getElementById('sf4MonthFilter');
    var syFilter = document.getElementById('sf4SchoolYearFilter');

    if (monthFilter) {
        var currentMonth = new Date().getMonth() + 1;
        monthFilter.value = currentMonth;
    }

    if (syFilter && syFilter.options.length === 0) {
        var currentYear = new Date().getFullYear();
        var years = [];
        for (var y = currentYear + 1; y >= currentYear - 2; y--) {
            years.push((y - 1) + '-' + y);
        }
        years.forEach(function(sy) {
            var opt = document.createElement('option');
            opt.value = sy;
            opt.textContent = sy;
            syFilter.appendChild(opt);
        });
        var defaultSY = currentYear + '-' + (currentYear + 1);
        if (syFilter.querySelector('option[value="' + defaultSY + '"]')) {
            syFilter.value = defaultSY;
        }
    }

    setupSF4FilterListeners();
}

function setupSF4FilterListeners() {
    var monthFilter = document.getElementById('sf4MonthFilter');
    var syFilter = document.getElementById('sf4SchoolYearFilter');

    if (monthFilter) {
        monthFilter.onchange = function() {
            console.log('SF4 Month changed:', this.value);
            if (typeof loadSF4Data === 'function') loadSF4Data();
        };
    }
    if (syFilter) {
        syFilter.onchange = function() {
            console.log('SF4 School Year changed:', this.value);
            if (typeof loadSF4Data === 'function') loadSF4Data();
        };
    }
}

function getSF4FilterValues() {
    var monthFilter = document.getElementById('sf4MonthFilter');
    var syFilter = document.getElementById('sf4SchoolYearFilter');
    var schoolYear = syFilter ? syFilter.value : '2026-2027';
    var month = monthFilter ? parseInt(monthFilter.value) : new Date().getMonth() + 1;
    var year = APP.syCalendarYear(schoolYear, month);
    return { schoolYear: schoolYear, month: month, year: year };
}

window.initSF4Filters = initSF4Filters;
window.getSF4FilterValues = getSF4FilterValues;