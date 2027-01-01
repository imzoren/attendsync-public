// scanner-ui.js

function getHalfDayBadge(status) {
    if (!status) return '';
    const s = status.toLowerCase();
    if (s === 'half-day') {
        return '';
    }
    return '';
}

function getHalfDayBadgeColor(status) {
    if (!status) return '';
    const s = status.toLowerCase();
    if (s === 'half-day') {
        return 'status-halfday';
    }
    return '';
}

function initScannerTabs() {
    console.log(' Initializing Scanner Tabs...');
    
    const tabs = document.querySelectorAll('.scanner-tab');
    const dashboardSection = document.getElementById('attendanceDashboard');
    const scannerSection = document.getElementById('scannerWrapper');
    const dashboardFilters = document.getElementById('dashboardFilters');

    if (!tabs.length || !dashboardSection || !scannerSection) {
        var mode = AttendSync.Attendance.scanner.state.mode;
        if (mode === 'teacher-qr') {
            console.log(' Teacher mode: no scanner tabs needed, returning gracefully');
            return;
        }
        console.log(' Scanner tabs not found - DOM not ready');
        setTimeout(function() {
            console.log(' Retrying tab initialization...');
            initScannerTabs();
        }, 300);
        return;
    }

    tabs.forEach(function(tab) {
        var newTab = tab.cloneNode(true);
        tab.parentNode.replaceChild(newTab, tab);
    });

    var freshTabs = document.querySelectorAll('.scanner-tab');
    var activeTab = 'dashboard';
    
    try {
        localStorage.removeItem('scannerActiveTab');
    } catch (e) {
        console.warn('Could not clear tab state:', e);
    }
    
    freshTabs.forEach(function(tab) {
        tab.classList.remove('active');
        tab.setAttribute('aria-selected', 'false');
        if (tab.dataset.tab === 'dashboard') {
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
        }
    });

    dashboardSection.style.display = 'block';
    if (dashboardFilters) dashboardFilters.style.display = 'block';
    scannerSection.style.display = 'none';
    
    AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
    AttendSync.Attendance.scanner.state.isScanning = false;
    AttendSync.Attendance.scanner.state.isCameraStarted = false;
    AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
    
    updateScannerStatus('Ready');
    var scanPrompt = document.getElementById('scanPrompt');
    if (scanPrompt) scanPrompt.textContent = 'Click Start Scanner to begin';

    freshTabs.forEach(function(tab) {
        tab.addEventListener('click', function(e) {
            e.preventDefault();
            var tabName = this.dataset.tab;
            console.log(' Tab clicked:', tabName);
            if (tabName !== window.currentTab) {
                switchScannerTab(tabName);
            }
        });
    });

    window.currentTab = 'dashboard';
    AttendSync.Attendance.scanner.state.isTabInitialized = true;
    
    console.log(' Scanner Tabs initialized (active: dashboard)');
    console.log('    Camera will NOT auto-start - waiting for user');
}

function switchScannerTab(tabName) {
    if (window.isTabSwitching) {
        console.log(' Tab switch already in progress');
        return;
    }
    window.isTabSwitching = true;

    console.log(' Switching to tab:', tabName);

    const tabs = document.querySelectorAll('.scanner-tab');
    const dashboardSection = document.getElementById('attendanceDashboard');
    const scannerSection = document.getElementById('scannerWrapper');
    const dashboardFilters = document.getElementById('dashboardFilters');

    if (!dashboardSection || !scannerSection) {
        console.warn(' Tab sections not found');
        window.isTabSwitching = false;
        return;
    }

    if (window.currentTab === 'scanner' && tabName !== 'scanner') {
        console.log(' Destroying scanner when switching away from scanner tab...');
        destroyScanner();
    }

    window.currentTab = tabName;

    tabs.forEach(function(tab) {
        tab.classList.remove('active');
        tab.setAttribute('aria-selected', 'false');
        if (tab.dataset.tab === tabName) {
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
        }
    });

    if (tabName === 'dashboard') {
        dashboardSection.style.display = 'block';
        if (dashboardFilters) dashboardFilters.style.display = 'block';
        scannerSection.style.display = 'none';
        
        if (typeof loadAttendanceLog === 'function') {
            loadAttendanceLog();
        }
        if (typeof loadAttendanceStats === 'function') {
            loadAttendanceStats();
        }
        
        console.log(' Switched to Attendance Monitoring tab');
        
    } else if (tabName === 'scanner') {
        dashboardSection.style.display = 'none';
        if (dashboardFilters) dashboardFilters.style.display = 'none';
        scannerSection.style.display = 'block';
        
        AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
        AttendSync.Attendance.scanner.state.isScanning = false;
        AttendSync.Attendance.scanner.state.isCameraStarted = false;
        AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
        
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            updateScannerStatus('InsecureContext');
        } else {
            updateScannerStatus('Ready');
            var scanPrompt = document.getElementById('scanPrompt');
            if (scanPrompt) scanPrompt.textContent = 'Click Start Scanner to begin';
        }
        
        console.log(' Switched to Emergency Scanner tab - camera idle, ready for start');
    }

    window.isTabSwitching = false;
}

function getStudentPhotoHTML(record) {
    if (record.photo && record.photo !== '' && record.photo !== null) {
        var photoPath = APP.BASE_PATH + record.photo;
        var initials = getInitialsFromName(record.student_name || 'Student');
        return `<img class="student-avatar-sm" src="${escapeHtml(photoPath)}" alt="${escapeHtml(record.student_name || '')}" 
                    onerror="this.style.display='none';this.parentElement.innerHTML='<span class=\\'avatar-sm\\'>${escapeHtml(initials)}</span>'">`;
    } else {
        return `<span class="avatar-sm">${escapeHtml(getInitialsFromName(record.student_name || 'Student'))}</span>`;
    }
}

function showStudentInfo(data, type) {
    var card = document.getElementById('studentInfoCard');
    if (!card) return;
    
    card.style.display = 'block';
    card.classList.add('visible');
    
    var session = data?.session || 'morning';
    var sessionLabel = session.charAt(0).toUpperCase() + session.slice(1);
    var sessionIcon = session === 'morning' ? '' : '';
    
    var sessionBadge = document.getElementById('sessionBadge');
    if (sessionBadge) {
        sessionBadge.textContent = sessionIcon + ' ' + sessionLabel;
        sessionBadge.className = 'session-badge ' + session;
    }
    
    var initials = getInitialsFromName(data.student_name || 'Student');
    
    var avatarEl = document.getElementById('studentCardAvatar');
    if (avatarEl) {
        if (data.photo && data.photo !== '' && data.photo !== null) {
            var photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(data.photo) : '';
            avatarEl.innerHTML = `<img src="${escapeHtml(photoPath)}" alt="${escapeHtml(data.student_name || 'Student')}" onerror="this.style.display='none';this.parentElement.innerHTML='<div class=\\'avatar-placeholder\\'>${escapeHtml(initials)}</div>'">`;
        } else {
            avatarEl.innerHTML = `<div class="avatar-placeholder">${escapeHtml(initials)}</div>`;
        }
    }
    
    document.getElementById('studentCardName').textContent = data.student_name || 'Unknown Student';
    
    var studentId = data.student_id || data.id || '--';
    document.getElementById('studentCardId').textContent = ' ID: ' + studentId;
    
    var grade = data.grade || '';
    var section = data.section || '';
    var gradeSection = grade && section ? 'Grade ' + grade + ' - Section ' + section : 'No class assigned';
    document.getElementById('studentCardClass').textContent = ' ' + gradeSection;
    
    var timeIn = data.time_in || data.time || null;
    var timeOut = data.time_out || null;
    
    if (type === 'time_out' && data.time_out) {
        timeOut = data.time_out;
    }
    if (data.time_out_display) {
        timeOut = data.time_out_display;
    }
    
    var timeInDisplay = timeIn ? formatTimeDisplay(timeIn) : '--:--';
    var timeOutDisplay = timeOut ? formatTimeDisplay(timeOut) : '--:--';
    
    if (!timeOut && timeIn) {
        timeOutDisplay = '<span style="color:#f59e0b;"> Waiting...</span>';
    } else if (!timeOut) {
        timeOutDisplay = '';
    }
    
    document.getElementById('studentCardTimeIn').innerHTML = timeInDisplay;
    document.getElementById('studentCardTimeOut').innerHTML = timeOutDisplay;
    
    var statusLabel = document.querySelector('.status-label');
    var statusDot = document.querySelector('.status-dot');
    var displayStatus = data.status || 'Scanned';
    
    if (displayStatus === 'Half-Day') {
        statusLabel.textContent = ' ' + sessionLabel + ' Half-Day';
        statusLabel.style.color = '#8b5cf6';
        statusDot.style.background = '#8b5cf6';
    } else if (type === 'time_in') {
        statusLabel.textContent = ' ' + sessionLabel + ' Time In';
        statusLabel.style.color = '#10b981';
        statusDot.style.background = '#10b981';
    } else if (type === 'time_out') {
        statusLabel.textContent = ' ' + sessionLabel + ' Time Out';
        statusLabel.style.color = '#3b82f6';
        statusDot.style.background = '#3b82f6';
    } else if (type === 'missing_time_out') {
        statusLabel.textContent = ' ' + sessionLabel + ' Missing Time Out';
        statusLabel.style.color = '#ef4444';
        statusDot.style.background = '#ef4444';
    } else if (displayStatus === 'Late') {
        statusLabel.textContent = ' ' + sessionLabel + ' Late';
        statusLabel.style.color = '#f59e0b';
        statusDot.style.background = '#f59e0b';
    } else if (displayStatus === 'Missing Time Out') {
        statusLabel.textContent = ' ' + sessionLabel + ' Missing Time Out';
        statusLabel.style.color = '#ef4444';
        statusDot.style.background = '#ef4444';
    } else {
        statusLabel.textContent = ' ' + sessionLabel + ' ' + (displayStatus || 'Scanned');
        statusLabel.style.color = '#6366f1';
        statusDot.style.background = '#6366f1';
    }
    
    document.getElementById('studentCardTime').textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    
    var extraEl = document.getElementById('studentCardExtra');
    if (data.school_id || data.guardian_name) {
        extraEl.style.display = 'flex';
        document.getElementById('studentCardSchoolId').textContent = data.school_id || '--';
        document.getElementById('studentCardGuardian').textContent = data.guardian_name || '--';
    } else {
        extraEl.style.display = 'none';
    }
    
    var scanPrompt = document.getElementById('scanPrompt');
    if (scanPrompt) {
        var icon = type === 'time_in' ? '' : type === 'time_out' ? '' : '';
        var statusText = type === 'missing_time_out' ? 'Missing Time Out' : (type === 'time_in' ? 'Time In' : 'Time Out');
        scanPrompt.textContent = icon + ' ' + (data.student_name || 'Student') + ' - ' + sessionLabel + ' ' + statusText;
    }
}

function getFullName(student) {
    if (typeof window.getFullName === 'function' && window.getFullName !== getFullName) {
        return window.getFullName(student);
    }
    var parts = [];
    if (student.first_name) parts.push(student.first_name);
    if (student.middle_name) parts.push(student.middle_name);
    if (student.last_name) parts.push(student.last_name);
    return parts.join(' ') || 'Unknown';
}

function getInitialsFromName(name) {
    if (!name) return '??';
    var parts = name.split(' ');
    if (parts.length >= 2) {
        return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
    } else if (parts.length === 1) {
        return parts[0].charAt(0).toUpperCase();
    }
    return '??';
}

function updateScannerStatus(status) {
    var label = document.getElementById('scannerStatusLabel');
    var badge = document.getElementById('scannerStatusBadge');
    var deviceStatus = document.getElementById('scannerDeviceStatus');
    var prompt = document.getElementById('scanPrompt');
    
    // SPA LIFECYCLE: async callbacks can fire after the page DOM is replaced;
    // never crash on missing status elements.
    if (!badge) return;
    
    if (status === 'Online') {
        badge.className = 'scanner-status-badge online';
        if (AttendSync.Attendance.scanner.state.isCameraStarted) {
            if (label) label.textContent = 'Scanning';
            if (deviceStatus) deviceStatus.textContent = 'Camera Active';
            if (prompt) prompt.textContent = ' Scanning QR codes...';
        } else {
            if (label) label.textContent = 'Ready';
            if (deviceStatus) deviceStatus.textContent = 'Standby';
            if (prompt) prompt.textContent = 'Click Start Scanner to begin';
        }
    } else if (status === 'Offline') {
        badge.className = 'scanner-status-badge offline';
        if (label) label.textContent = 'Offline';
        if (deviceStatus) deviceStatus.textContent = 'Inactive';
        if (prompt) prompt.textContent = 'Scanner is offline. Click Start to enable.';
    } else if (status === 'Ready') {
        badge.className = 'scanner-status-badge ready';
        if (label) label.textContent = 'Ready';
        if (deviceStatus) deviceStatus.textContent = 'Standby';
        if (prompt) prompt.textContent = 'Click Start Scanner to begin';
    } else if (status === 'InsecureContext') {
        badge.className = 'scanner-status-badge offline';
        if (label) label.textContent = 'Camera Blocked';
        if (deviceStatus) deviceStatus.textContent = 'Use HTTPS/localhost';
        if (prompt) prompt.textContent = ' Camera requires HTTPS or localhost.';
    } else if (status === 'CameraBlocked') {
        badge.className = 'scanner-status-badge offline';
        if (label) label.textContent = 'Camera Blocked';
        if (deviceStatus) deviceStatus.textContent = 'Security Restriction';
        if (prompt) prompt.textContent = ' Camera requires HTTPS or localhost. Please access the site over HTTPS.';
    } else if (status === 'CameraError') {
        badge.className = 'scanner-status-badge offline';
        if (label) label.textContent = 'Camera Error';
        if (deviceStatus) deviceStatus.textContent = 'Error';
        if (prompt) prompt.textContent = ' Camera failed to start. Check permissions and try again.';
    } else if (status === 'Scanning') {
        badge.className = 'scanner-status-badge online';
        if (label) label.textContent = 'Scanning';
        if (deviceStatus) deviceStatus.textContent = 'Camera Active';
        if (prompt) prompt.textContent = ' Scanning QR codes...';
    }
}

function showScanMessage(type, message) {
    var alert = document.getElementById('scanMessage');
    if (!alert) return;
    
    var icon = document.getElementById('scanMessageIcon');
    var text = document.getElementById('scanMessageText');
    
    alert.className = 'alert d-none py-1 px-2';
    alert.classList.remove('alert-success', 'alert-danger', 'alert-warning', 'alert-info');
    
    if (!message) {
        alert.classList.add('d-none');
        return;
    }
    
    var icons = {
        'success': 'bi-check-circle-fill',
        'danger': 'bi-exclamation-triangle-fill',
        'warning': 'bi-exclamation-triangle-fill',
        'info': 'bi-info-circle-fill'
    };
    if (icon) icon.className = 'bi me-1 ' + (icons[type] || 'bi-info-circle-fill');
    
    alert.className = 'alert alert-' + type + ' py-1 px-2';
    if (text) text.textContent = message;
    alert.classList.remove('d-none');
    
    clearTimeout(window.scanMessageTimeout);
    window.scanMessageTimeout = setTimeout(function() {
        alert.classList.add('d-none');
    }, 5000);
}

// ============================================
// SCAN RESULT OVERLAY (Primary Feedback - Inside Scanner)
// Mobile-first, no scroll required
// ============================================

function showScanResultOverlay(type, title, name, details, sub) {
    var overlay = document.getElementById('scanResultOverlay');
    var iconEl = document.getElementById('scanResultOverlayIcon');
    var titleEl = document.getElementById('scanResultOverlayTitle');
    var nameEl = document.getElementById('scanResultOverlayName');
    var detailsEl = document.getElementById('scanResultOverlayDetails');
    var subEl = document.getElementById('scanResultOverlaySub');
    if (!overlay) return;
    
    var icons = {
        'success': '',
        'warning': '',
        'danger': '',
        'info': ''
    };
    // Map type to overlay class
    overlay.className = 'scan-result-overlay type-' + (type || 'info');
    if (iconEl) iconEl.textContent = icons[type] || '';
    if (titleEl) titleEl.textContent = title || '';
    if (nameEl) {
        nameEl.textContent = name || '';
        nameEl.style.display = name ? 'block' : 'none';
    }
    if (detailsEl) {
        detailsEl.textContent = details || '';
        detailsEl.style.display = details ? 'block' : 'none';
    }
    if (subEl) {
        subEl.textContent = sub || '';
        subEl.style.display = sub ? 'block' : 'none';
    }
    
    overlay.classList.remove('d-none');
    // Trigger reflow then show for animation
    void overlay.offsetWidth;
    overlay.classList.add('show');
    
    // Auto-hide after reasonable duration (success 5s, warning/error 7s)
    clearTimeout(window.scanResultOverlayTimeout);
    var duration = (type === 'success') ? 5500 : 7000;
    window.scanResultOverlayTimeout = setTimeout(function() {
        hideScanResultOverlay();
    }, duration);
}

function hideScanResultOverlay() {
    var overlay = document.getElementById('scanResultOverlay');
    if (!overlay) return;
    overlay.classList.remove('show');
    clearTimeout(window.scanResultOverlayTimeout);
    setTimeout(function() {
        // Only hide if not shown again in the meantime
        if (!overlay.classList.contains('show')) {
            overlay.classList.add('d-none');
        }
    }, 350);
}

// Close button handler (delegated, bound once)
(function() {
    if (window._scanOverlayCloseBound) return;
    window._scanOverlayCloseBound = true;
    document.addEventListener('click', function(e) {
        if (e.target && e.target.id === 'scanResultOverlayClose') {
            hideScanResultOverlay();
        } else if (e.target && e.target.closest && e.target.closest('#scanResultOverlay')) {
            // Tap overlay to dismiss
            // hideScanResultOverlay();
        }
    });
})();

function startScannerAutoRefresh() {
    if (AttendSync.Attendance.scanner.state.autoRefreshInterval) {
        clearInterval(AttendSync.Attendance.scanner.state.autoRefreshInterval);
    }
    
    AttendSync.Attendance.scanner.state.autoRefreshInterval = setInterval(function() {
        if (document.hidden) return; // do not poll while the tab is closed to the user
        if (document.getElementById('attendanceLog')) {
            loadAttendanceLog();
            loadAttendanceStats();
        }
    }, 120000);

    console.log('Auto-refresh started (2 minute interval; hidden tabs do not poll)');
}

function stopScannerAutoRefresh() {
    if (AttendSync.Attendance.scanner.state.autoRefreshInterval) {
        clearInterval(AttendSync.Attendance.scanner.state.autoRefreshInterval);
        AttendSync.Attendance.scanner.state.autoRefreshInterval = null;
        console.log('Scanner auto-refresh stopped');
    }
}

function refreshLog() {
    loadAttendanceLog();
    loadAttendanceStats();
    showScanMessage('info', 'Attendance log refreshed');
}

function playBeep(success) {
    try {
        var audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        var oscillator = audioCtx.createOscillator();
        var gainNode = audioCtx.createGain();
        
        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        
        if (success) {
            oscillator.frequency.value = 880;
            gainNode.gain.value = 0.3;
            oscillator.start();
            setTimeout(function() {
                oscillator.stop();
                audioCtx.close();
            }, 150);
        } else {
            oscillator.frequency.value = 440;
            gainNode.gain.value = 0.3;
            oscillator.start();
            setTimeout(function() {
                oscillator.stop();
                audioCtx.close();
            }, 300);
        }
    } catch (e) {}
}

function renderAttendanceLog(records) {
    var tbody = document.getElementById('attendanceLog');
    
    // SPA LIFECYCLE: stale async callback after the page was left  skip.
    if (!tbody) return;
    
    var headers = document.querySelectorAll('table thead th');
    var isTeacher = false;
    
    if (headers.length > 0) {
        var lastHeader = headers[headers.length - 1];
        if (lastHeader && lastHeader.textContent.trim() !== 'Source') {
            isTeacher = true;
        }
    }
    
    if (!isTeacher) {
        var pageContent = document.getElementById('page-content');
        if (pageContent) {
            var hasTeacherElements = pageContent.querySelector('#teacherGradeDisplay') || 
                                     pageContent.querySelector('.teacher-banner') ||
                                     pageContent.innerHTML.includes('teacher-qr-scanner');
            if (hasTeacherElements) {
                isTeacher = true;
            }
        }
    }
    
    var colspan = isTeacher ? 6 : 7;
    
    if (!records || records.length === 0) {
        tbody.innerHTML = `
            <tr class="attendance-empty-row">
                <td colspan="${colspan}" class="p-0 border-0">
                    <div class="attendance-empty-state">
                        <div class="empty-state-icon"><i class="bi bi-inbox"></i></div>
                        <div class="empty-state-title">No attendance records</div>
                        <div class="empty-state-desc">No students have scanned in for this period</div>
                    </div>
                </td>
            </tr>
        `;
        return;
    }
    
    var html = '';
    records.forEach(function(record, index) {
        var initials = getInitialsFromName(record.student_name);
        var photoHTML = getStudentPhotoHTML(record);
        
        // ============================================
        // MORNING SESSION - WITH HALF-DAY SUPPORT
        // ============================================
        var morning = record.morning || {};
        var morningTimeIn = morning.time_in ? formatTimeDisplay(morning.time_in) : '';
        var morningTimeOut = morning.time_out ? formatTimeDisplay(morning.time_out) : '';
        var morningStatus = morning.status || 'Absent';
        
        var morningBadgeColor = 'status-absent';
        var morningDotColor = 'absent';
        if (morningStatus === 'Present') {
            morningBadgeColor = 'status-present';
            morningDotColor = 'present';
        } else if (morningStatus === 'Late') {
            morningBadgeColor = 'status-late';
            morningDotColor = 'late';
        } else if (morningStatus === 'Half-Day') {
            morningBadgeColor = 'status-halfday';
            morningDotColor = 'halfday';
        } else if (morningStatus === 'Missing Time Out') {
            morningBadgeColor = 'status-missing';
            morningDotColor = 'missing';
        }
        
        if (morningStatus === 'Absent' || !morningTimeIn || morningTimeIn === '') {
            morningTimeIn = '';
            morningTimeOut = '';
        }
        
        var morningDisplay = `
            <div class="session-cell">
                <div class="session-time">
                    <span class="status-dot-small ${morningDotColor}"></span>
                    <span class="time-in">${morningTimeIn}</span>
                    <span class="time-arrow"></span>
                    <span class="time-out">${morningTimeOut}</span>
                </div>
                <span class="badge ${morningBadgeColor}">${morningStatus}</span>
            </div>
        `;
        
        // ============================================
        // AFTERNOON SESSION - WITH HALF-DAY SUPPORT
        // ============================================
        var afternoon = record.afternoon || {};
        var afternoonTimeIn = afternoon.time_in ? formatTimeDisplay(afternoon.time_in) : '';
        var afternoonTimeOut = afternoon.time_out ? formatTimeDisplay(afternoon.time_out) : '';
        var afternoonStatus = afternoon.status || 'Absent';
        
        var afternoonBadgeColor = 'status-absent';
        var afternoonDotColor = 'absent';
        if (afternoonStatus === 'Present') {
            afternoonBadgeColor = 'status-present';
            afternoonDotColor = 'present';
        } else if (afternoonStatus === 'Late') {
            afternoonBadgeColor = 'status-late';
            afternoonDotColor = 'late';
        } else if (afternoonStatus === 'Half-Day') {
            afternoonBadgeColor = 'status-halfday';
            afternoonDotColor = 'halfday';
        } else if (afternoonStatus === 'Missing Time Out') {
            afternoonBadgeColor = 'status-missing';
            afternoonDotColor = 'missing';
        }
        
        if (afternoonStatus === 'Absent' || !afternoonTimeIn || afternoonTimeIn === '') {
            afternoonTimeIn = '';
            afternoonTimeOut = '';
        }
        
        var afternoonDisplay = `
            <div class="session-cell">
                <div class="session-time">
                    <span class="status-dot-small ${afternoonDotColor}"></span>
                    <span class="time-in">${afternoonTimeIn}</span>
                    <span class="time-arrow"></span>
                    <span class="time-out">${afternoonTimeOut}</span>
                </div>
                <span class="badge ${afternoonBadgeColor}">${afternoonStatus}</span>
            </div>
        `;
        
        // ============================================
        // DAILY STATUS - WITH HALF-DAY SUPPORT
        // ============================================
        var dailyStatus = record.daily_status || 'Absent';
        var dailyBadgeColor = 'status-daily-absent';
        var dailyIcon = '';
        
        if (dailyStatus === 'Complete') {
            dailyBadgeColor = 'status-daily-complete';
            dailyIcon = '';
        } else if (dailyStatus === 'Morning Only') {
            dailyBadgeColor = 'status-daily-morning';
            dailyIcon = '';
        } else if (dailyStatus === 'Afternoon Only') {
            dailyBadgeColor = 'status-daily-afternoon';
            dailyIcon = '';
        } else if (dailyStatus === 'Half-Day') {
            dailyBadgeColor = 'status-daily-halfday';
            dailyIcon = '';
        } else if (dailyStatus === 'Morning Missing Time Out' || dailyStatus === 'Afternoon Missing Time Out' || dailyStatus === 'Both Missing Time Out') {
            dailyBadgeColor = 'status-daily-missing';
            dailyIcon = '';
        } else if (dailyStatus === 'Incomplete') {
            dailyBadgeColor = 'status-daily-incomplete';
            dailyIcon = '';
        }
        
        // ============================================
        // SOURCE - Only render for Admin (7 columns)
        // ============================================
        var sourceDisplay = '';
        if (!isTeacher) {
            var sourceMap = {
                'laptop': '',
                'usb': '',
                'network': '',
                'ip': '',
                'rtsp': ''
            };
            var sourceIcon = sourceMap[record.scanner_source] || '';
            var sourceLabel = record.scanner_source || 'Unknown';
            sourceDisplay = `<span class="source-badge">${sourceIcon} ${sourceLabel.charAt(0).toUpperCase() + sourceLabel.slice(1)}</span>`;
        }
        
        // ============================================
        // BUILD ROW - Auto-detects 6 or 7 columns
        // ============================================
        var rowClass = index % 2 === 0 ? 'attendance-row-even' : 'attendance-row-odd';
        
        if (isTeacher) {
            // TEACHER: 6 columns - Student, Grade, Section, Morning, Afternoon, Status
            html += `
                <tr class="attendance-row ${rowClass}">
                    <td>
                        <div class="student-cell">
                            ${photoHTML}
                            <div class="student-info">
                                <div class="student-name">${escapeHtml(record.student_name)}</div>
                                <div class="student-id">${escapeHtml(record.student_id || 'N/A')}</div>
                            </div>
                        </div>
                    </td>
                    <td>
                        <span class="grade-badge">${escapeHtml(record.grade || '')}</span>
                    </td>
                    <td>
                        <span class="section-badge">${escapeHtml(record.section || '')}</span>
                    </td>
                    <td>${morningDisplay}</td>
                    <td>${afternoonDisplay}</td>
                    <td>
                        <span class="badge ${dailyBadgeColor} daily-status-badge">
                            ${dailyIcon} ${dailyStatus}
                        </span>
                    </td>
                </tr>
            `;
        } else {
            // ADMIN: 7 columns - Student, Grade, Section, Morning, Afternoon, Status, Source
            html += `
                <tr class="attendance-row ${rowClass}">
                    <td>
                        <div class="student-cell">
                            ${photoHTML}
                            <div class="student-info">
                                <div class="student-name">${escapeHtml(record.student_name)}</div>
                                <div class="student-id">${escapeHtml(record.student_id || 'N/A')}</div>
                            </div>
                        </div>
                    </td>
                    <td>
                        <span class="grade-badge">${escapeHtml(record.grade || '')}</span>
                    </td>
                    <td>
                        <span class="section-badge">${escapeHtml(record.section || '')}</span>
                    </td>
                    <td>${morningDisplay}</td>
                    <td>${afternoonDisplay}</td>
                    <td>
                        <span class="badge ${dailyBadgeColor} daily-status-badge">
                            ${dailyIcon} ${dailyStatus}
                        </span>
                    </td>
                    <td>${sourceDisplay}</td>
                </tr>
            `;
        }
    });
    
    tbody.innerHTML = html;
    
    var countEl = document.getElementById('recordCount');
    if (countEl) {
        var count = records ? records.length : 0;
        countEl.textContent = count + ' student' + (count !== 1 ? 's' : '');
    }
    
    //  CRITICAL FIX: Re-sync active state after render
    // Get current period from the active button or logDate
    const activeBtn = document.querySelector('.period-filter.active');
    if (typeof window.syncPeriodFilterActiveState === 'function') {
        if (activeBtn) {
            window.syncPeriodFilterActiveState(activeBtn.dataset.period);
        } else {
            window.syncPeriodFilterActiveState('today');
        }
    }
}


window.startScannerAutoRefresh = startScannerAutoRefresh;
window.stopScannerAutoRefresh = stopScannerAutoRefresh;

// ---- Live attendance schedule/status (authoritative Admin Settings, Asia/Manila) ----
(function initAttendanceScheduleStatus(){
  var _schedTimer = null;
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function fmtTime(hhmm){
    if(!hhmm) return '';
    var m=/^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(hhmm));
    if(!m) return String(hhmm);
    var h=parseInt(m[1],10), ap=h>=12?'PM':'AM'; h=h%12||12;
    return h+':'+m[2]+' '+ap;
  }
  function badgeClass(label, schoolDay){
    if(!schoolDay) return 'bg-secondary';
    if(label==='TIME IN OPEN' || label==='TIME OUT OPEN') return 'bg-success';
    if(label==='NOT YET OPEN') return 'bg-info text-dark';
    if(label==='SESSION CLOSED') return 'bg-dark';
    return 'bg-warning text-dark';
  }
  function renderSchedule(d){
    var el=document.getElementById('attendanceScheduleStatus'); if(!el||!d) return;
    var w=d.windows||{}, m=w.morning||{}, a=w.afternoon||{};
    var amOn = (a.enabled===true || a.enabled===1 || a.enabled==='1');
    var parts=[];
    parts.push('<div class="border rounded p-2 bg-light small">');
    parts.push('<div class="d-flex flex-wrap align-items-center gap-2 mb-1">');
    parts.push('<span class="badge '+badgeClass(d.status_label,d.school_day)+'">'+esc(d.status_label||'')+'</span>');
    parts.push('<span class="text-muted">Asia/Manila '+esc(d.date||'')+' '+esc(d.time||'')+'</span>');
    parts.push('</div>');
    if(d.message) parts.push('<div class="fw-semibold">'+esc(d.message)+'</div>');
    if(d.next_activity && d.next_activity.opens_at) parts.push('<div class="text-muted">Next: '+esc(d.next_activity.activity||'Next activity')+' at '+esc(fmtTime(d.next_activity.opens_at))+'.</div>');
    if(!d.school_day){
      parts.push('<div class="text-danger mt-1"><i class="bi bi-exclamation-triangle me-1"></i>Attendance scanning is not authorized on a non-school day (backend enforced).</div>');
    } else {
      parts.push('<div class="mt-1"><strong>Morning:</strong> In '+esc(fmtTime(m.time_in_start))+'–'+esc(fmtTime(m.time_in_end))+' (Late '+esc(fmtTime(m.late_threshold))+') · Out '+esc(fmtTime(m.time_out_start))+'–'+esc(fmtTime(m.time_out_end))+'</div>');
      if(amOn){
        parts.push('<div><strong>Afternoon:</strong> In '+esc(fmtTime(a.time_in_start))+'–'+esc(fmtTime(a.time_in_end))+' (Late '+esc(fmtTime(a.late_threshold))+') · Out '+esc(fmtTime(a.time_out_start))+'–'+esc(fmtTime(a.time_out_end))+'</div>');
      } else {
        parts.push('<div class="text-muted"><strong>Afternoon:</strong> Disabled (Admin Settings).</div>');
      }
    }
    parts.push('<div class="text-muted mt-1" style="font-size:.78rem">Schedule/status shown from Admin Settings (authoritative). The server enforces attendance acceptance.</div>');
    parts.push('</div>');
    el.innerHTML = parts.join('');
  }
  async function refreshSchedule(){
    var el=document.getElementById('attendanceScheduleStatus'); if(!el) return;
    try {
      var r = await fetch('api/attendance/schedule', {credentials:'same-origin', cache:'no-store', headers:{'Accept':'application/json'}});
      var j = await r.json().catch(function(){return null;});
      if(r.ok && j && j.success && j.data) renderSchedule(j.data);
      else if(j && j.message) el.innerHTML='<div class="small text-warning">'+esc(j.message)+'</div>';
    } catch(e){ /* keep last status; avoid breaking scanner */ }
  }
  function startSchedule(){
    var el=document.getElementById('attendanceScheduleStatus'); if(!el) return;
    if(_schedTimer) clearInterval(_schedTimer);
    refreshSchedule();
    _schedTimer = setInterval(refreshSchedule, 45000);
  }
  window.refreshAttendanceScheduleStatus = refreshSchedule;
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', startSchedule); else startSchedule();
  document.addEventListener('click', function(e){ if(e.target && e.target.closest && e.target.closest('[data-page],[href*="fingerprint"],[href*="teacher-qr"]')) setTimeout(startSchedule, 450); });
  setTimeout(startSchedule, 900);
})();
