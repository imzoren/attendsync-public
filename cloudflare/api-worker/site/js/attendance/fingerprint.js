// fingerprint.js

function initFingerprintModule(options = {}) {
    console.log(' [SCANNER-DIAG] initFingerprintModule() called');
    console.log('   URL:', window.location.href);
    console.log('   options:', JSON.stringify(options));
    console.log('   isSecureContext:', window.isSecureContext);
    console.log('   navigator.mediaDevices:', !!navigator.mediaDevices);
    
    if (options.mode) {
        AttendSync.Attendance.scanner.state.mode = options.mode;
        console.log('Mode set to:', options.mode);
    }
    console.log(' Initializing QR Scanner Module v7.1...');
    
    console.log(' Loading attendance data...');
    loadAttendanceLog();
    loadAttendanceStats();
    
    console.log(' Re-initializing tabs with fresh listeners...');
    setTimeout(function() {
        initScannerTabs();
    }, 150);
    
    // SPA LIFECYCLE FIX: the router replaces the page DOM on EVERY visit,
    // so this function must fully rebind listeners each time. The previous
    // early-return when already initialized left the fresh DOM without any
    // listeners (dead Start/Stop buttons / camera) until a browser refresh.
    if (AttendSync.Attendance.scanner.state.isInitialized) {
        if (AttendSync.Attendance.scanner.state.isCameraStarted || AttendSync.Attendance.scanner.state.isCameraStreamActive || AttendSync.Attendance.scanner.state.html5QrCode) {
            destroyScanner();
        }
    }
    
    var scanArea = document.getElementById('scanArea');
    var startBtn = document.getElementById('startScannerBtn');
    var stopBtn = document.getElementById('stopScannerBtn');
    var refreshBtn = document.getElementById('refreshLogBtn');
    var qrInput = document.getElementById('qrInput');
    var deviceSelect = document.getElementById('cameraDeviceSelect');

    var logDate = document.getElementById('logDate');
    if (logDate) {
        logDate.textContent = new Date().toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' });
    }

    var savedDevice = localStorage.getItem('selectedCameraDevice');

    enumerateDevices().then(function() {
        if (savedDevice && deviceSelect) {
            var options = deviceSelect.querySelectorAll('option');
            for (var i = 0; i < options.length; i++) {
                if (options[i].value === savedDevice) {
                    options[i].selected = true;
                    AttendSync.Attendance.scanner.state.selectedDeviceId = savedDevice;
                    break;
                }
            }
        }
        updateDeviceInfo();
        
        AttendSync.Attendance.scanner.state.isScanning = false;
        AttendSync.Attendance.scanner.state.isCameraStarted = false;
        AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
        AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
        
        // If camera API is blocked by insecure context, show specific status
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            updateScannerStatus('InsecureContext');
        } else {
            updateScannerStatus('Ready');
            var scanPrompt = document.getElementById('scanPrompt');
            if (scanPrompt) scanPrompt.textContent = 'Click Start Scanner to begin';
        }
    });

    if (deviceSelect) {
        deviceSelect.addEventListener('change', function() {
            AttendSync.Attendance.scanner.state.selectedDeviceId = this.value;
            localStorage.setItem('selectedCameraDevice', this.value);
            console.log(' Device changed to: ' + AttendSync.Attendance.scanner.state.selectedDeviceId);
            if (AttendSync.Attendance.scanner.state.isScanning && !AttendSync.Attendance.scanner.state.isScannerDestroyed) {
                destroyScanner().then(function() {
                    startScanner();
                });
            } else {
                updateDeviceInfo();
            }
        });
    }

    if (startBtn) {
        var newStartBtn = startBtn.cloneNode(true);
        startBtn.parentNode.replaceChild(newStartBtn, startBtn);
        newStartBtn.addEventListener('click', function() {
            console.log(' Start Scanner button clicked');
            if (!AttendSync.Attendance.scanner.state.isScannerDestroyed || AttendSync.Attendance.scanner.state.html5QrCode || AttendSync.Attendance.scanner.state.mediaStream) {
                console.log(' Destroying existing scanner before starting new...');
                destroyScanner().then(function() {
                    startScanner();
                });
            } else {
                startScanner();
            }
        });
    }
    
    if (stopBtn) {
        var newStopBtn = stopBtn.cloneNode(true);
        stopBtn.parentNode.replaceChild(newStopBtn, stopBtn);
        newStopBtn.addEventListener('click', function() {
            console.log(' Stop Scanner button clicked');
            destroyScanner();
            clearScannerState();

            var scanArea = document.getElementById('scanArea');
            if (scanArea) scanArea.classList.remove('scanning');

            var cameraContainer = document.getElementById('cameraContainer');
            if (cameraContainer) {
                cameraContainer.style.display = 'none';
            }
            
            var placeholderContainer = document.getElementById('placeholderContainer');
            if (placeholderContainer) {
                placeholderContainer.style.display = '';
                placeholderContainer.style.visibility = '';
                placeholderContainer.style.opacity = '';
                placeholderContainer.style.height = '';
                placeholderContainer.style.overflow = '';
                placeholderContainer.style.position = '';
                placeholderContainer.style.pointerEvents = '';
            }
            
            updateScannerStatus('Offline');
            document.getElementById('scannerStatusLabel').textContent = 'Offline';
            document.getElementById('scannerStatusBadge').className = 'scanner-status-badge offline';
            document.getElementById('scannerDeviceStatus').textContent = 'Inactive';
            document.getElementById('scannerResolution').textContent = '--';
            var scanPrompt = document.getElementById('scanPrompt');
            if (scanPrompt) scanPrompt.textContent = 'Scanner stopped. Click Start to enable.';
            showScanMessage('info', 'Scanner stopped. Camera released.');
        });
    }

    var switchBtn = document.getElementById('switchCameraBtn');
    if (switchBtn) {
        var newSwitchBtn = switchBtn.cloneNode(true);
        switchBtn.parentNode.replaceChild(newSwitchBtn, switchBtn);
        newSwitchBtn.addEventListener('click', function(e) {
            e.preventDefault();
            console.log(' Switch camera facing clicked');
            if (typeof switchCameraFacing === 'function') {
                switchCameraFacing();
            }
        });
    }
    if (typeof updateSwitchCameraUI === 'function') {
        updateSwitchCameraUI();
    }

    if (refreshBtn) {
        var newRefreshBtn = refreshBtn.cloneNode(true);
        refreshBtn.parentNode.replaceChild(newRefreshBtn, refreshBtn);
        newRefreshBtn.addEventListener('click', function() {
            loadAttendanceLog();
            loadAttendanceStats();
            showScanMessage('info', 'Attendance log refreshed');
        });
    }

    if (qrInput) {
        qrInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                var rawValue = this.value.trim();
                if (!rawValue) return;
                // Use same validation as camera scanner: extract studentId from JSON if needed
                var validation = (typeof validateQRPayload === 'function') ? validateQRPayload(rawValue) : { valid: !!rawValue, studentId: rawValue };
                if (!validation.valid) {
                    console.warn(' Invalid USB QR payload (' + validation.reason + '):', rawValue.substring(0, 50));
                    showScanMessage('warning', ' Invalid QR code. Please scan an AttendSync student QR.');
                    this.value = '';
                    if (navigator.vibrate) navigator.vibrate(100);
                    return;
                }
                var studentId = validation.studentId;
                if (studentId && !AttendSync.Attendance.scanner.state.isProcessingScan) {
                    console.log(' [QR-TRACE] USB QR detected:', rawValue, ' studentId:', studentId);
                    processScan(studentId);
                    this.value = '';
                }
            }
        });
        
        // SPA LIFECYCLE: document-level listener must be bound ONCE across
        // visits, otherwise each re-entry adds another copy.
        if (!AttendSync.Attendance.scanner.state.globalClickFocusBound) {
            AttendSync.Attendance.scanner.state.globalClickFocusBound = true;
            document.addEventListener('click', function() {
                var input = document.getElementById('qrInput');
                if (AttendSync.Attendance.scanner.state.isScanning && input && !AttendSync.Attendance.scanner.state.isCameraStarted) {
                    input.focus();
                }
            });
        }
    }

    // SPA LIFECYCLE: same once-only rule for the beforeunload handler.
    if (!AttendSync.Attendance.scanner.state.beforeUnloadBound) {
        AttendSync.Attendance.scanner.state.beforeUnloadBound = true;
        window.addEventListener('beforeunload', function() {
            if (AttendSync.Attendance.scanner.state.isCameraStarted || AttendSync.Attendance.scanner.state.isCameraStreamActive || AttendSync.Attendance.scanner.state.html5QrCode) {
                destroyScanner();
            }
            if (AttendSync.Attendance.scanner.state.isScanning || AttendSync.Attendance.scanner.state.isCameraStarted) {
                saveScannerState();
            }
        });
    }

    if (typeof startScannerAutoRefresh === "function") {


        startScannerAutoRefresh();


    }
    updateDeviceInfo();
    
    AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
    AttendSync.Attendance.scanner.state.isScanning = false;
    AttendSync.Attendance.scanner.state.isCameraStarted = false;
    AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
    
    if (!AttendSync.Attendance.scanner.state.isScanning) {
        updateScannerStatus('Ready');
        var scanPrompt = document.getElementById('scanPrompt');
        if (scanPrompt) scanPrompt.textContent = 'Click Start Scanner to begin';
    }
    
    if (!AttendSync.Attendance.scanner.state.isCameraStarted) {
        var cameraContainer = document.getElementById('cameraContainer');
        var placeholderContainer = document.getElementById('placeholderContainer');
        if (cameraContainer) {
            cameraContainer.style.display = 'none';
            cameraContainer.style.visibility = 'hidden';
        }
        if (placeholderContainer) {
            placeholderContainer.style.display = 'flex';
            placeholderContainer.style.visibility = 'visible';
            placeholderContainer.style.opacity = '1';
        }
    }
    
    AttendSync.Attendance.scanner.state.isPageLoaded = true;
    AttendSync.Attendance.scanner.state.isInitialized = true;
    
    console.log(' QR Scanner Module v7.1 initialized');
    console.log('    isScanning:', AttendSync.Attendance.scanner.state.isScanning);
    console.log('    isCameraStarted:', AttendSync.Attendance.scanner.state.isCameraStarted);
    console.log('    isScannerDestroyed:', AttendSync.Attendance.scanner.state.isScannerDestroyed);
    console.log('    Camera will NOT auto-start - waiting for user');
    console.log('    Default tab: Attendance Monitoring');
    
    setTimeout(function() {
        initEmergencyScannerToggle();
        initPeriodFilters();
    }, 200);
}


// --- REMAINING ORCHESTRATOR CODE ---
// js/attendance/fingerprint.js - QR Scanner Module with Live Camera Support
// Version 7.1 - Added Half-Day Support


// ============================================
// DUPLICATE DETECTION
// ============================================

// ============================================
// HALF-DAY BADGE SUPPORT
// ============================================





// ============================================
// STATE PERSISTENCE - ONLY FOR CAMERA STATE, NOT TAB STATE
// ============================================

function saveScannerState() {
    try {
        const state = {
            isScanning: AttendSync.Attendance.scanner.state.isScanning,
            isCameraStarted: AttendSync.Attendance.scanner.state.isCameraStarted,
            currentScannerSource: AttendSync.Attendance.scanner.state.currentScannerSource,
            selectedDeviceId: AttendSync.Attendance.scanner.state.selectedDeviceId,
            timestamp: Date.now()
        };
        localStorage.setItem('scannerState', JSON.stringify(state));
        console.log(' Scanner state saved');
        return true;
    } catch (e) {
        console.warn('Could not save scanner state:', e);
        return false;
    }
}

function loadScannerState() {
    try {
        const saved = localStorage.getItem('scannerState');
        if (!saved) return null;
        
        const state = JSON.parse(saved);
        if (Date.now() - state.timestamp > 300000) {
            console.log(' Scanner state expired (5 minutes)');
            localStorage.removeItem('scannerState');
            return null;
        }
        console.log(' Scanner state loaded');
        return state;
    } catch (e) {
        console.warn('Could not load scanner state:', e);
        return null;
    }
}

function clearScannerState() {
    localStorage.removeItem('scannerState');
    console.log(' Scanner state cleared');
}

function restoreScannerState() {
    const state = loadScannerState();
    if (!state) return false;
    
    console.log(' Restoring scanner state...');
    AttendSync.Attendance.scanner.state.isScanning = state.isScanning || false;
    AttendSync.Attendance.scanner.state.isCameraStarted = state.isCameraStarted || false;
    AttendSync.Attendance.scanner.state.currentScannerSource = state.currentScannerSource || 'laptop';
    AttendSync.Attendance.scanner.state.selectedDeviceId = state.selectedDeviceId || null;
    
    var deviceSelect = document.getElementById('cameraDeviceSelect');
    if (deviceSelect && AttendSync.Attendance.scanner.state.selectedDeviceId) deviceSelect.value = AttendSync.Attendance.scanner.state.selectedDeviceId;
    
    updateDeviceInfo();
    
    if (AttendSync.Attendance.scanner.state.isCameraStarted && AttendSync.Attendance.scanner.state.isScanning) {
        console.log(' Restarting camera from saved state...');
        setTimeout(startCameraScanner, 600);
        return true;
    } else if (AttendSync.Attendance.scanner.state.isScanning && !AttendSync.Attendance.scanner.state.isCameraStarted) {
        console.log(' Scanner was scanning but camera not started  ready to start camera');
        updateScannerStatus('Ready');
        return false;
    }
    return false;
}

// ============================================
// DEVICE MANAGEMENT
// ============================================





// ============================================
// CAMERA RESOURCE MANAGEMENT - COMPLETE DESTROY
// ============================================



// ============================================
// STOP CAMERA STREAM - Alias for destroyScanner
// ============================================



// ============================================
// SCANNER TAB CONTROLLER - FIXED for SPA Navigation
// ============================================





// ============================================
// INITIALIZATION - FIXED for SPA Navigation
// ============================================



// ============================================
// CLEANUP FUNCTION - Call when leaving the page
// ============================================



// ============================================
// UPDATE DEVICE INFO DISPLAY
// ============================================



// ============================================
// START SCANNER - Creates NEW instance every time
// ============================================



// ============================================
// START CAMERA SCANNER - Creates NEW Html5Qrcode
// ============================================



// ============================================
// UPDATE CAMERA INFO
// ============================================



// ============================================
// START USB MODE
// ============================================



// ============================================
// STOP SCANNER - Complete Resource Cleanup
// ============================================



// ============================================
// QR SCAN SUCCESS CALLBACK
// ============================================





// ============================================
// PROCESS SCAN - WITH SESSION SUPPORT
// ============================================



// ============================================
// LOAD ATTENDANCE STATISTICS
// ============================================



// ============================================
// LOAD ATTENDANCE LOG - WITH TEACHER FILTERING
// ============================================



// ============================================
// LOAD ATTENDANCE STATISTICS - WITH TEACHER FILTERING
// ============================================

var originalLoadStats = loadAttendanceStats;
loadAttendanceStats = function() {
    var teacherGrade = '';
    var teacherSection = '';
    try {
        var userData = sessionStorage.getItem('currentUser');
        if (userData) {
            var user = JSON.parse(userData);
            if (user.role === 'Teacher') {
                teacherGrade = user.grade || '';
                teacherSection = user.section || '';
            }
        }
    } catch (e) {
        console.warn('Could not get teacher data:', e);
    }
    
    var url = APP.BACKEND + 'attendance_log.php?action=stats';
    
    // Detect active period filter from DOM to respect user's selected period
    var activeBtn = document.querySelector('.period-filter.active');
    var activePeriod = activeBtn ? activeBtn.dataset.period : 'today';
    url += '&period=' + encodeURIComponent(activePeriod);
    
    if (teacherGrade && teacherSection) {
        url += '&grade=' + encodeURIComponent(teacherGrade) + '&section=' + encodeURIComponent(teacherSection);
    }
    
    fetch(url)
        .then(function(response) { return response.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                var stats = data.data;
                // SPA LIFECYCLE: this response may arrive after the scanner
                // page was left; never write into a replaced DOM.
                var el = document.getElementById('statPresent');
                if (!el) return;
                el.textContent = stats.present || 0;
                document.getElementById('statLate').textContent = stats.late || 0;
                document.getElementById('statTimeOut').textContent = stats.time_out || 0;
                document.getElementById('statAbsent').textContent = stats.absent || 0;
                document.getElementById('statTotalScans').textContent = stats.total_scans || 0;
                console.log(' Stats loaded:', stats);
                if (data.filter) {
                    console.log(' Filter: ' + data.filter);
                }
            }
        })
        .catch(function(error) {
            console.error('Error loading stats:', error);
        });
};

// ============================================
// RENDER ATTENDANCE LOG - WITH HALF-DAY SUPPORT
// ============================================



// ============================================
// GET STUDENT PHOTO HTML
// ============================================



// ============================================
// SHOW STUDENT INFO - WITH SESSION DISPLAY
// ============================================



// ============================================
// HELPER FUNCTIONS
// ============================================









// ============================================
// FORMAT TIME DISPLAY
// ============================================









// ============================================================
// ADMIN ATTENDANCE DASHBOARD - UX REFACTOR
// Emergency Scanner Toggle + Period Filters
// ============================================================

(function() {
    'use strict';

    let isScannerVisible = false;
    let currentPeriod = 'today';
    const SCANNER_STATE_KEY = 'emergencyScannerVisible';

    function initEmergencyScannerToggle() {
        const toggleBtn = document.getElementById('emergencyScannerToggle');
        const scannerWrapper = document.getElementById('scannerWrapper');
        const toggleLabel = document.getElementById('scannerToggleLabel');

        if (!toggleBtn || !scannerWrapper) {
            console.log(' Scanner toggle elements not found (not admin page)');
            return;
        }

        try {
            const saved = localStorage.getItem(SCANNER_STATE_KEY);
            isScannerVisible = saved === 'true';
        } catch (e) {
            isScannerVisible = false;
        }

        applyScannerState(isScannerVisible);

        toggleBtn.addEventListener('click', function(e) {
            e.preventDefault();
            isScannerVisible = !isScannerVisible;
            applyScannerState(isScannerVisible);

            try {
                localStorage.setItem(SCANNER_STATE_KEY, String(isScannerVisible));
            } catch (e) {
                console.warn('Could not save scanner state:', e);
            }
        });

        console.log(' Emergency Scanner Toggle initialized (visible: ' + isScannerVisible + ')');
    }

    function applyScannerState(visible) {
        const toggleBtn = document.getElementById('emergencyScannerToggle');
        const scannerWrapper = document.getElementById('scannerWrapper');
        const toggleLabel = document.getElementById('scannerToggleLabel');

        if (!toggleBtn || !scannerWrapper) return;

        if (visible) {
            scannerWrapper.style.display = 'block';
            toggleLabel.textContent = 'Hide Emergency Scanner';
            toggleBtn.classList.add('active');

            if (!AttendSync.Attendance.scanner.state.isCameraStarted &&
                !AttendSync.Attendance.scanner.state.isScanning) {
                console.log(' Emergency Scanner shown - waiting for user to click Start');
            }

            if (typeof window.showScanMessage === 'function') {
                window.showScanMessage('info', ' Emergency Scanner activated - Click Start to begin');
            }

        } else {
            scannerWrapper.style.display = 'none';
            toggleLabel.textContent = 'Show Emergency Scanner';
            toggleBtn.classList.remove('active');

            if (typeof window.isCameraStarted !== 'undefined' && window.isCameraStarted) {
                if (typeof window.stopScanner === 'function') {
                    window.stopScanner();
                }
            }

            if (typeof window.showScanMessage === 'function') {
                window.showScanMessage('info', ' Dashboard view restored');
            }
        }

        setTimeout(function() {
            if (typeof window.loadAttendanceStats === 'function') {
                window.loadAttendanceStats();
            }
        }, 100);
    }

    function initPeriodFilters() {
        const filterButtons = document.querySelectorAll('.period-filter');
        const customDateRange = document.getElementById('customDateRange');
        const dateFrom = document.getElementById('dateFrom');
        const dateTo = document.getElementById('dateTo');
        const applyCustom = document.getElementById('applyCustomDate');

        if (!filterButtons.length) {
            console.log(' Period filters not found');
            return;
        }

        if (dateFrom) {
            const today = new Date();
            const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
            dateFrom.value = firstDay.toISOString().split('T')[0];
            dateTo.value = today.toISOString().split('T')[0];
        }

        filterButtons.forEach(function(btn) {
            btn.addEventListener('click', function() {
                filterButtons.forEach(function(b) { b.classList.remove('active'); });
                this.classList.add('active');

                const period = this.dataset.period;
                currentPeriod = period;

                if (period === 'custom') {
                    if (customDateRange) customDateRange.style.display = 'block';
                } else {
                    if (customDateRange) customDateRange.style.display = 'none';
                }

                loadAttendanceByPeriod(period);
            });
        });

        if (applyCustom && dateFrom && dateTo) {
            applyCustom.addEventListener('click', function() {
                const from = dateFrom.value;
                const to = dateTo.value;

                if (!from || !to) {
                    if (typeof window.showScanMessage === 'function') {
                        window.showScanMessage('warning', ' Please select both dates');
                    }
                    return;
                }

                if (from > to) {
                    if (typeof window.showScanMessage === 'function') {
                        window.showScanMessage('warning', ' Start date cannot be after end date');
                    }
                    return;
                }

                loadAttendanceByPeriod('custom', from, to);
            });
        }

        console.log(' Period filters initialized');
    }

    /**
     * Sync the active state of period filter buttons based on current period
     * Call this after any data load or render
     */
    function syncPeriodFilterActiveState(activePeriod) {
        if (!activePeriod) {
            // Try to get from the logDate display or default to 'today'
            const logDate = document.getElementById('logDate');
            if (logDate) {
                const labelMap = {
                    'Today': 'today',
                    'This Week': 'week',
                    'This Month': 'month',
                    'Custom Range': 'custom'
                };
                const label = logDate.textContent.trim();
                activePeriod = labelMap[label] || 'today';
            } else {
                activePeriod = 'today';
            }
        }
        
        document.querySelectorAll('.period-filter').forEach(btn => {
            btn.classList.remove('active');
            if (btn.dataset.period === activePeriod) {
                btn.classList.add('active');
            }
        });
        
        // Handle Custom Date visibility
        const customDateRange = document.getElementById('customDateRange');
        if (customDateRange) {
            customDateRange.style.display = (activePeriod === 'custom') ? 'flex' : 'none';
        }
    }

    // Track last good data and request sequence to prevent failed refresh from erasing valid data (race condition)
    var _lastGoodLogData = null;
    var _logRequestId = 0;
    var _currentLogPeriod = 'today';
    var _currentLogFrom = null;
    var _currentLogTo = null;

    function loadAttendanceByPeriod(period, from, to) {
        // Persist current period for auto-refresh
        _currentLogPeriod = period || _currentLogPeriod;
        _currentLogFrom = from || _currentLogFrom;
        _currentLogTo = to || _currentLogTo;
        var thisRequestId = ++_logRequestId;
        var isBackgroundRefresh = from === undefined && to === undefined && document.getElementById('attendanceLog') && document.getElementById('attendanceLog').children.length > 0 && document.getElementById('attendanceLog').innerHTML.indexOf('spinner-border') === -1;
        console.log(' Loading attendance for period:', period, from, to, isBackgroundRefresh ? '(background refresh)' : '(user action)');
        
        // Update active state IMMEDIATELY
        syncPeriodFilterActiveState(period);

        const logDate = document.getElementById('logDate');
        if (logDate) {
            const labels = {
                'today': 'Today',
                'week': 'This Week',
                'month': 'This Month',
                'custom': 'Custom Range'
            };
            logDate.textContent = labels[period] || period;
        }
        
        // Handle Custom Date visibility
        const customDateRange = document.getElementById('customDateRange');
        if (customDateRange) {
            customDateRange.style.display = (period === 'custom') ? 'flex' : 'none';
        }

        let url = APP.BACKEND + 'attendance_log.php?action=log&period=' + period;

        if (period === 'custom' && from && to) {
            url += '&from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
        }

        // Detect teacher scope and append grade/section params for defense-in-depth
        try {
            var userData = sessionStorage.getItem('currentUser');
            if (userData) {
                var user = JSON.parse(userData);
                if (user.role === 'Teacher' && user.grade && user.section) {
                    url += '&grade=' + encodeURIComponent(user.grade) + '&section=' + encodeURIComponent(user.section);
                }
            }
        } catch (e) { /* ignore */ }

        // Detect teacher mode for colspan
        var isTeacherMode = false;
        try {
            var _u = sessionStorage.getItem('currentUser');
            if (_u) { var _uo = JSON.parse(_u); isTeacherMode = _uo.role === 'Teacher'; }
        } catch (e) {}
        var colspan = isTeacherMode ? 6 : 7;

        const tbody = document.getElementById('attendanceLog');
        // Only show spinner for user-initiated loads, not background refresh (to avoid flicker)
        if (tbody && !isBackgroundRefresh) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="${colspan}" class="text-center py-3">
                        <div class="spinner-border spinner-border-sm text-primary" role="status">
                            <span class="visually-hidden">Loading...</span>
                        </div>
                        <span class="ms-2 text-muted">Loading attendance records...</span>
                    </td>
                </tr>
            `;
        }

        fetch(url, { credentials: 'include' })
            .then(function(response) {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.text().then(function(text){
                    try { return JSON.parse(text); } catch(e){ console.error('Invalid JSON from log API:', text.substring(0,500)); throw new Error('Invalid server response'); }
                });
            })
            .then(function(data) {
                // Race check: only latest request should update UI
                if (thisRequestId !== _logRequestId) {
                    console.log(' Stale log response ignored (request', thisRequestId, 'vs current', _logRequestId, ')');
                    return;
                }
                if (data.success) {
                    _lastGoodLogData = data.data;
                    renderAttendanceLog(data.data);
                    
                    const countEl = document.getElementById('recordCount');
                    if (countEl) {
                        const count = data.data ? data.data.length : 0;
                        countEl.textContent = count + ' record' + (count !== 1 ? 's' : '');
                    }

                    loadAttendanceStats();
                    console.log(' Attendance log loaded for period:', period, 'records:', data.data ? data.data.length : 0);
                    
                    // Re-sync active state after data loads
                    syncPeriodFilterActiveState(period);
                } else {
                    console.warn(' Log API returned success:false for period', period, ':', data.message, ' keeping last good data');
                    // KEEP last good data, do not clear table
                    if (_lastGoodLogData) {
                        renderAttendanceLog(_lastGoodLogData);
                    }
                    // Subtle non-destructive warning (not full table clear)
                    if (typeof window.showScanMessage === 'function' && !isBackgroundRefresh) {
                        window.showScanMessage('warning', ' Could not refresh attendance: ' + data.message);
                    }
                }
            })
            .catch(function(error) {
                console.error(' Error loading attendance for period', period, ':', error);
                // Race check
                if (thisRequestId !== _logRequestId) {
                    console.log(' Stale error ignored');
                    return;
                }
                // KEEP last good data on failure  do not clear table
                if (_lastGoodLogData) {
                    console.log(' Keeping last good data (' + _lastGoodLogData.length + ' records) after failed refresh');
                    renderAttendanceLog(_lastGoodLogData);
                }
                // Only show prominent error for user-initiated loads, background refresh gets subtle indicator
                if (!isBackgroundRefresh && typeof window.showScanMessage === 'function') {
                    window.showScanMessage('danger', ' Connection error loading attendance. Showing last updated data.');
                } else {
                    console.warn('Background refresh failed, kept last good data');
                    // Subtle indicator for background failure (optional)
                    var countEl = document.getElementById('recordCount');
                    if (countEl && _lastGoodLogData) {
                        countEl.textContent = _lastGoodLogData.length + ' records  offline';
                        countEl.title = 'Unable to refresh: ' + error.message;
                    }
                }
            });
    }

    window.initEmergencyScannerToggle = initEmergencyScannerToggle;
    window.applyScannerState = applyScannerState;
    window.initPeriodFilters = initPeriodFilters;
    window.loadAttendanceByPeriod = loadAttendanceByPeriod;
    window.syncPeriodFilterActiveState = syncPeriodFilterActiveState;
    window.isScannerVisible = isScannerVisible;

    console.log(' Admin Attendance Dashboard module loaded');

})();

// ============================================
// EXPOSE FUNCTIONS
// ============================================

window.initFingerprintModule = initFingerprintModule;
window.refreshLog = refreshLog;
window.startScanner = startScanner;
window.stopScanner = stopScanner;
window.destroyScanner = destroyScanner;
window.stopCameraStream = stopCameraStream;
window.loadAttendanceLog = loadAttendanceLog;
window.loadAttendanceStats = loadAttendanceStats;
window.processScan = processScan;
window.enumerateDevices = enumerateDevices;
window.updateDeviceInfo = updateDeviceInfo;
window.getSelectedDeviceId = getSelectedDeviceId;
window.startCameraScanner = startCameraScanner;
window.verifyVideoStream = verifyVideoStream;
window.traceVideoChain = traceVideoChain;
window.startUsbMode = startUsbMode;
window.saveScannerState = saveScannerState;
window.loadScannerState = loadScannerState;
window.clearScannerState = clearScannerState;
window.restoreScannerState = restoreScannerState;
window.showStudentInfo = showStudentInfo;
window.renderAttendanceLog = renderAttendanceLog;
window.initScannerTabs = initScannerTabs;
window.switchScannerTab = switchScannerTab;
window.cleanupScanner = cleanupScanner;
window.getHalfDayBadge = getHalfDayBadge;
window.getHalfDayBadgeColor = getHalfDayBadgeColor;
window.currentTab = 'dashboard';
window.isTabSwitching = false;
// SPA LIFECYCLE: expose LIVE state views (not one-time snapshots).
// The previous plain assignments captured values at script-load time, so
// window.isInitialized stayed false forever and other gates misread state.
Object.defineProperties(window, {
    isCameraStreamActive: { get: () => AttendSync.Attendance.scanner.state.isCameraStreamActive },
    isScannerDestroyed: { get: () => AttendSync.Attendance.scanner.state.isScannerDestroyed },
    isScanning: { get: () => AttendSync.Attendance.scanner.state.isScanning },
    isCameraStarted: { get: () => AttendSync.Attendance.scanner.state.isCameraStarted },
    currentScannerSource: { get: () => AttendSync.Attendance.scanner.state.currentScannerSource },
    selectedDeviceId: { get: () => AttendSync.Attendance.scanner.state.selectedDeviceId },
    isInitialized: { get: () => AttendSync.Attendance.scanner.state.isInitialized }
});

console.log(' fingerprint.js loaded successfully (v7.1 - Half-Day Support)');

