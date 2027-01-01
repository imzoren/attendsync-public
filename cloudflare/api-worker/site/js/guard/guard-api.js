// guard-api.js

function processGuardScan(studentId, source) {
    var now = Date.now();
    
    // ============================================
    // ENHANCED DUPLICATE DETECTION
    // ============================================
    if (AttendSync.Guard.scanner.state.scanHistory[studentId]) {
        var lastScanTime = AttendSync.Guard.scanner.state.scanHistory[studentId];
        if ((now - lastScanTime) < GUARD_DUPLICATE_DELAY) {
            var remaining = Math.ceil((GUARD_DUPLICATE_DELAY - (now - lastScanTime)) / 1000);
            console.log(' Duplicate scan ignored for student:', studentId);
            showGuardNotification(' Please wait ' + remaining + 's before scanning again.', 'warning');
            return;
        }
    }
    
    if (AttendSync.Guard.scanner.state.isProcessingScan) {
        console.log('Already processing...');
        return;
    }
    
    // Update scan history
    AttendSync.Guard.scanner.state.scanHistory[studentId] = now;
    
    // Clean up old history entries
    var keys = Object.keys(AttendSync.Guard.scanner.state.scanHistory);
    if (keys.length > GUARD_SCAN_HISTORY_LIMIT) {
        var sortedKeys = keys.sort(function(a, b) {
            return AttendSync.Guard.scanner.state.scanHistory[a] - AttendSync.Guard.scanner.state.scanHistory[b];
        });
        var toRemove = sortedKeys.slice(0, keys.length - GUARD_SCAN_HISTORY_LIMIT);
        toRemove.forEach(function(key) {
            delete AttendSync.Guard.scanner.state.scanHistory[key];
        });
    }
    
    AttendSync.Guard.scanner.state.lastScannedId = studentId;
    AttendSync.Guard.scanner.state.lastScanTime = now;
    
    console.log(' Processing scan for student:', studentId);
    AttendSync.Guard.scanner.state.isProcessingScan = true;
    
    var statusText = document.getElementById('cameraStatusText');
    if (statusText) {
        statusText.textContent = 'Scanning...';
    }
    
    var scannerSource = source || 'guard_camera';
    
    fetch(APP.BACKEND + 'attendance_api.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ 
            student_id: studentId,
            scanner_source: scannerSource 
        })
    })
    .then(function(response) { return response.json(); })
    .then(function(data) {
        if (statusText && AttendSync.Guard.scanner.state.isCameraStarted) {
            statusText.textContent = 'Online';
        }
        
        if (data.success) {
            try { window.dispatchEvent(new CustomEvent('attendance:changed')); } catch (e) { /* ignore */ }
            if (data.data) {
                if (data.type === 'time_out') {
                    if (!data.data.time_out && data.data.time_out_display) {
                        data.data.time_out = data.data.time_out_display;
                    }
                }
                
                if (data.data.time_in && (data.data.time_in === 'Invalid Date' || data.data.time_in === '--:--')) {
                    var nowTime = new Date();
                    data.data.time_in = nowTime.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
                }
                if (data.data.time_out && (data.data.time_out === 'Invalid Date' || data.data.time_out === '--:--')) {
                    data.data.time_out = null;
                }
            }
            
            showGuardStudentInfo(data.data, data.type);

            var studentName = (data.data && data.data.student_name) ? data.data.student_name : studentId;
            var timeDisplay = (data.data && (data.data.time_display || data.data.time || data.data.time_in)) ? (data.data.time_display || data.data.time || data.data.time_in) : new Date().toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit', hour12: true});
            var statusLabel = (data.data && data.data.status) ? data.data.status : '';
            var sessionLabel = (data.session || (data.data && data.data.session) || 'Session');

            if (typeof showGuardScanResultOverlay === 'function') {
                if (statusLabel === 'Late') {
                    showGuardScanResultOverlay('warning', 'TIME IN \u2014 LATE', studentName, timeDisplay + ' \u2022 ' + sessionLabel, '');
                } else if (data.type === 'time_in') {
                    showGuardScanResultOverlay('success', 'TIME IN RECORDED', studentName, timeDisplay + ' \u2022 ' + (statusLabel || 'Present') + ' \u2022 ' + sessionLabel, '');
                } else if (data.type === 'time_out') {
                    showGuardScanResultOverlay('success', 'TIME OUT RECORDED', studentName, timeDisplay + ' \u2022 ' + sessionLabel, '');
                } else {
                    showGuardScanResultOverlay('success', 'SCAN RECORDED', studentName, timeDisplay + (statusLabel ? ' \u2022 ' + statusLabel : ''), '');
                }
            }
            
            // Toast suppressed for success  the modal already communicates the result clearly
            
            loadGuardStats();
            loadGuardScans();
            
        } else {
            var errorMsg = data.message || 'Scan failed';
            var type = data.type || '';
            // Single presentation: attendance-unavailable uses ONLY the polished dark overlay.
            var isAttendanceUnavailable = errorMsg.toLowerCase().indexOf('no active') !== -1 ||
                errorMsg.toLowerCase().indexOf('not available') !== -1 ||
                errorMsg.toLowerCase().indexOf('period has ended') !== -1;

            if (typeof showGuardScanResultOverlay === 'function') {
                if (errorMsg.toLowerCase().indexOf('has not started yet') !== -1 || errorMsg.toLowerCase().indexOf('not started') !== -1 || type === 'not_started') {
                    showGuardScanResultOverlay('warning', 'TIME IN NOT STARTED YET', '', errorMsg, 'Please wait until the scheduled time.');
                } else if (errorMsg.toLowerCase().indexOf('already recorded') !== -1 || errorMsg.toLowerCase().indexOf('already completed') !== -1 || errorMsg.toLowerCase().indexOf('already') !== -1) {
                    var alreadyType = errorMsg.toLowerCase().indexOf('time out') !== -1 ? 'ALREADY TIMED OUT' : 'ALREADY TIMED IN';
                    var alreadyName = (data.data && data.data.student_name) ? data.data.student_name : studentId;
                    showGuardScanResultOverlay('warning', alreadyType, alreadyName, errorMsg, '');
                } else if (errorMsg.toLowerCase().indexOf('student not found') !== -1) {
                    showGuardScanResultOverlay('danger', 'STUDENT NOT FOUND', '', 'No registered student matches this QR code.', errorMsg);
                } else if (errorMsg.toLowerCase().indexOf('qr') !== -1 && errorMsg.toLowerCase().indexOf('invalid') !== -1) {
                    showGuardScanResultOverlay('danger', 'INVALID QR CODE', '', 'This QR code is not recognized by AttendSync.', errorMsg);
                } else if (errorMsg.toLowerCase().indexOf('inactive') !== -1) {
                    showGuardScanResultOverlay('danger', 'STUDENT INACTIVE', '', errorMsg, '');
                } else if (isAttendanceUnavailable) {
                    showGuardScanResultOverlay('warning', 'ATTENDANCE NOT AVAILABLE', '', errorMsg, '');
                } else if (type === 'missing_time_out') {
                    showGuardScanResultOverlay('warning', 'MISSING TIME OUT', '', errorMsg, '');
                } else {
                    showGuardScanResultOverlay('danger', 'SCAN FAILED', '', errorMsg, '');
                }
            }

            if (!isAttendanceUnavailable) {
                showGuardNotification(' ' + errorMsg, 'error');
            }
            if (statusText && AttendSync.Guard.scanner.state.isCameraStarted) {
                statusText.textContent = 'Scan Failed';
                setTimeout(function() {
                    if (AttendSync.Guard.scanner.state.isCameraStarted) {
                        statusText.textContent = 'Online';
                    }
                }, 2000);
            }
        }
    })
    .catch(function(error) {
        console.error('Error:', error);
        if (statusText && AttendSync.Guard.scanner.state.isCameraStarted) {
            statusText.textContent = 'Connection Error';
            setTimeout(function() {
                if (AttendSync.Guard.scanner.state.isCameraStarted) {
                    statusText.textContent = 'Online';
                }
            }, 2000);
        }
        if (typeof showGuardScanResultOverlay === 'function') {
            var isNetworkError = error.message && (error.message.indexOf('Failed to fetch') !== -1 || error.message.indexOf('NetworkError') !== -1);
            if (isNetworkError) {
                showGuardScanResultOverlay('danger', 'CONNECTION ERROR', '', 'Unable to contact attendance server.', 'Check network connection and try again.');
            } else {
                showGuardScanResultOverlay('danger', 'CONNECTION ERROR', '', error.message || 'Unknown error', '');
            }
        }
        showGuardNotification(' Connection error. Please try again.', 'error');
    })
    .finally(function() {
        AttendSync.Guard.scanner.state.isProcessingScan = false;
    });
}

function loadGuardStats() {
    fetch(APP.BACKEND + 'attendance_log.php?action=stats', { credentials: 'include' })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                var stats = data.data;
                document.getElementById('statPresent').textContent = stats.present || 0;
                document.getElementById('statLate').textContent = stats.late || 0;
                document.getElementById('statAbsent').textContent = stats.absent || 0;
                document.getElementById('statTotal').textContent = stats.total_scans || 0;
            }
        })
        .catch(function(error) {
            console.error('Error loading stats:', error);
        });
}

function loadGuardScans() {
    fetch(APP.BACKEND + 'attendance_log.php', { credentials: 'include' })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                renderGuardScans(data.data);
                var countEl = document.getElementById('scanCount');
                if (countEl) {
                    countEl.textContent = data.data.length + ' today';
                }
            } else {
                renderGuardScans([]);
            }
        })
        .catch(function(error) {
            console.error('Error loading scans:', error);
            renderGuardScans([]);
        });
}

