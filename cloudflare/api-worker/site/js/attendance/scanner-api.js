// scanner-api.js

function processScan(studentId) {
    var now = Date.now();
    // SILENT camera duplicate protection  no user-facing message
    // Same QR held in front of camera will be detected every frame (~30fps).
    // We must ensure ONE API request per presentation, ZERO duplicate toasts.
    // Real attendance duplicate (backend says already timed in) IS shown via overlay  that's not this code path.
    var overlay = document.getElementById('scanResultOverlay');
    var overlayVisible = overlay && overlay.classList.contains('show') && !overlay.classList.contains('d-none');
    var effectiveDelay = overlayVisible ? 8000 : AttendSync.Attendance.scanner.state.DUPLICATE_DELAY;
    if (studentId === AttendSync.Attendance.scanner.state.lastScannedId && (now - AttendSync.Attendance.scanner.state.lastScanTime) < effectiveDelay) {
        // Silent  no UI, only console for debugging. Holds same QR visible  one API request only.
        console.log(' [QR-TRACE] Silent camera duplicate ignored for', studentId, '| cooldown', effectiveDelay + 'ms', overlayVisible ? '(overlay visible)' : '');
        return;
    }
    
    if (AttendSync.Attendance.scanner.state.isProcessingScan) {
        console.log(' Already processing a scan, ignoring', studentId);
        return;
    }
    
    // Lock scanner immediately  before fetch  to prevent duplicate API requests while QR remains visible
    AttendSync.Attendance.scanner.state.isProcessingScan = true;
    AttendSync.Attendance.scanner.state.lastScannedId = studentId;
    AttendSync.Attendance.scanner.state.lastScanTime = now;
    
    console.log(' [SCANNER] Locked');
    console.log(' [QR-TRACE] Processing scan for student:', studentId);
    console.log('    Decoded value:', studentId, '| Length:', studentId.length);
    console.log('    Sending attendance request to:', APP.BACKEND + 'attendance_api.php');
    console.log('[QR] Processing');
    // Single vibration for this legitimate scan
    if (navigator.vibrate) navigator.vibrate(50);
    console.log('[API] Request sent');
    
    var scanSpinner = document.getElementById('scanSpinner');
    var scanPrompt = document.getElementById('scanPrompt');
    if (scanSpinner) {
        scanSpinner.classList.remove('d-none');
        scanSpinner.className = 'spinner-border text-primary';
    }
    if (scanPrompt) scanPrompt.textContent = ' Processing ' + studentId + '...';
    
    var qrInput = document.getElementById('qrInput');
    if (qrInput) qrInput.disabled = true;
    
    var scannerSource = 'laptop';
    // Detect if scanner was started via camera vs USB to tag source correctly
    if (AttendSync.Attendance.scanner.state.isCameraStarted) {
        scannerSource = 'laptop';
    } else if (AttendSync.Attendance.scanner.state.currentScannerSource) {
        scannerSource = AttendSync.Attendance.scanner.state.currentScannerSource;
    }
    
    console.log(' [QR-TRACE] Fetch POST', APP.BACKEND + 'attendance_api.php', 'payload:', JSON.stringify({ student_id: studentId, scanner_source: scannerSource }));
    
    var _csrf = (typeof getCsrfToken === 'function') ? getCsrfToken() : (sessionStorage.getItem('csrfToken') || '');
    var _headers = { 'Content-Type': 'application/json' };
    if (_csrf) _headers['X-CSRF-Token'] = _csrf;
    fetch(APP.BACKEND + 'attendance_api.php', {
        method: 'POST',
        headers: _headers,
        credentials: 'include',
        body: JSON.stringify({ 
            student_id: studentId,
            scanner_source: scannerSource 
        })
    })
    .then(function(response) {
        console.log(' [QR-TRACE] HTTP', response.status, response.statusText, 'from attendance_api.php');
        if (!response.ok) {
            console.warn(' API returned HTTP error', response.status);
        }
        // Try to parse JSON even on error status (backend returns JSON with success:false)
        return response.text().then(function(text) {
            console.log(' [QR-TRACE] Raw response (first 500 chars):', text.substring(0, 500));
            try {
                return JSON.parse(text);
            } catch (e) {
                console.error(' Failed to parse API JSON:', e, 'raw:', text.substring(0, 1000));
                throw new Error('Invalid server response');
            }
        });
    })
    .then(function(data) {
        console.log(' [QR-TRACE] Parsed API response:', JSON.stringify(data).substring(0, 800));
        if (scanSpinner) {
            scanSpinner.className = 'spinner-border text-primary d-none';
        }
        if (qrInput) qrInput.disabled = false;
        
        if (data.success) {
            // Let an open dashboard invalidate its date-aware attendance cache.
            try { window.dispatchEvent(new CustomEvent('attendance:changed')); } catch (e) { /* ignore */ }
            // Normalize time fields that may be "Invalid Date" from backend edge cases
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
                if (data.data) {
                    data.data.session = data.session || data.data.session || 'morning';
                }
                // Ensure status is available for badge (Late etc.)
                if (!data.data.status && data.status) data.data.status = data.status;
            }
            
            // Prominent success UI: student card + beep + primary overlay inside scanner
            showStudentInfo(data.data, data.type || (data.status === 'Late' ? 'time_in' : 'time_in'));
            
            // Build rich success message based on actual backend data
            var msg = data.message || 'Scan successful';
            var studentName = (data.data && data.data.student_name) ? data.data.student_name : studentId;
            var timeDisplay = (data.data && (data.data.time_display || data.data.time || data.data.time_in)) ? (data.data.time_display || data.data.time || data.data.time_in) : new Date().toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit', hour12: true});
            var statusLabel = (data.data && data.data.status) ? data.data.status : '';
            var sessionLabel = (data.session || (data.data && data.data.session) || 'Session');
            // Tailor overlay for Late vs normal
            if (typeof showScanResultOverlay === 'function') {
                if (statusLabel === 'Late') {
                    showScanResultOverlay('warning', 'TIME IN RECORDED  LATE', studentName, timeDisplay + '  Late  ' + sessionLabel, msg);
                } else if (data.type === 'time_in') {
                    showScanResultOverlay('success', 'TIME IN SUCCESSFUL', studentName, timeDisplay + '  ' + (statusLabel || 'Present') + '  ' + sessionLabel, '');
                } else if (data.type === 'time_out') {
                    showScanResultOverlay('success', 'TIME OUT SUCCESSFUL', studentName, timeDisplay + '  ' + sessionLabel, '');
                } else {
                    showScanResultOverlay('success', 'SCAN SUCCESSFUL', studentName, timeDisplay + (statusLabel ? '  ' + statusLabel : ''), msg);
                }
            }
            // Also keep secondary log message for history (below scanner, not primary)
            if (statusLabel === 'Late') {
                msg = ' Time In Recorded  Late | ' + studentName + ' @ ' + timeDisplay + ' (' + sessionLabel + ')';
                showScanMessage('warning', msg);
            } else if (data.type === 'time_in') {
                msg = ' Time In Successful | ' + studentName + ' @ ' + timeDisplay;
                showScanMessage('success', msg);
            } else if (data.type === 'time_out') {
                msg = ' Time Out Successful | ' + studentName + ' @ ' + timeDisplay;
                showScanMessage('success', msg);
            } else {
                showScanMessage('success', ' ' + msg + ' | ' + studentName);
            }
            
            var nowTime = new Date();
            var lastScanTimeEl = document.getElementById('lastScanTime');
            if (lastScanTimeEl) lastScanTimeEl.textContent = nowTime.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            var lastSyncTimeEl = document.getElementById('lastSyncTime');
            if (lastSyncTimeEl) lastSyncTimeEl.textContent = nowTime.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            
            loadAttendanceLog();
            loadAttendanceStats();
            playBeep(true);
            // Keep scanning paused briefly to let user read success (3s) then resume
            setTimeout(function(){
                AttendSync.Attendance.scanner.state.lastScanTime = Date.now() - 500; // allow next scan after 500ms
            }, 500);
        } else {
            var errorMsg = data.message || 'Scan failed';
            var type = data.type || '';
            // Teacher scope rejection: friendly UI with both class labels
            var scopeDetail = '';
            if (data.error === 'STUDENT_NOT_IN_SCOPE') {
                var tGrade = '';
                var tSection = '';
                try {
                    var cu = JSON.parse(sessionStorage.getItem('currentUser') || 'null');
                    if (cu && cu.role === 'Teacher') {
                        tGrade = cu.grade || '';
                        tSection = cu.section || '';
                    }
                } catch (e) {}
                if (!tGrade || !tSection) {
                    var gEl = document.getElementById('teacherGradeScanDisplay');
                    var sEl = document.getElementById('teacherSectionScanDisplay');
                    if (gEl && !tGrade) tGrade = (gEl.textContent || '').trim();
                    if (sEl && !tSection) tSection = (sEl.textContent || '').trim();
                }
                scopeDetail = 'This student is assigned to Grade ' + (data.student_grade || '?') + ' - ' + (data.student_section || '?') +
                    '. You can only scan students from Grade ' + (tGrade || '?') + ' - ' + (tSection || '?') + '.';
            }
            // Primary overlay (inside scanner) + secondary log message
            var overlayShown = false;
            if (typeof showScanResultOverlay === 'function') {
                if (data.error === 'STUDENT_NOT_IN_SCOPE') {
                    showScanResultOverlay('danger', 'Student Not Belong Here', studentId, scopeDetail, errorMsg);
                    overlayShown = true;
                } else if (errorMsg.toLowerCase().indexOf('has not started yet') !== -1 || errorMsg.toLowerCase().indexOf('not started') !== -1 || type === 'not_started' || errorMsg.toLowerCase().indexOf('not started yet') !== -1) {
                    showScanResultOverlay('warning', 'TIME IN NOT STARTED YET', '', errorMsg, 'Please wait until the scheduled time.');
                    overlayShown = true;
                } else if (errorMsg.toLowerCase().indexOf('already recorded') !== -1 || errorMsg.toLowerCase().indexOf('already completed') !== -1 || errorMsg.toLowerCase().indexOf('already') !== -1) {
                    var alreadyType = errorMsg.toLowerCase().indexOf('time out') !== -1 ? 'ALREADY TIMED OUT' : 'ALREADY TIMED IN';
                    var alreadyName = (data.data && data.data.student_name) ? data.data.student_name : studentId;
                    showScanResultOverlay('warning', alreadyType, alreadyName, errorMsg, '');
                    overlayShown = true;
                    if (data.data) showStudentInfo(data.data, 'already');
                } else if (errorMsg.toLowerCase().indexOf('student not found') !== -1) {
                    showScanResultOverlay('danger', 'STUDENT NOT FOUND', '', 'No registered student matches this QR code.', errorMsg);
                    overlayShown = true;
                } else if (errorMsg.toLowerCase().indexOf('qr') !== -1 && errorMsg.toLowerCase().indexOf('invalid') !== -1) {
                    showScanResultOverlay('danger', 'INVALID QR CODE', '', 'This QR code is not recognized by AttendSync.', errorMsg);
                    overlayShown = true;
                } else if (errorMsg.toLowerCase().indexOf('inactive') !== -1) {
                    showScanResultOverlay('danger', 'STUDENT INACTIVE', '', errorMsg, '');
                    overlayShown = true;
                } else if (errorMsg.toLowerCase().indexOf('no active') !== -1 || errorMsg.toLowerCase().indexOf('not available') !== -1 || errorMsg.toLowerCase().indexOf('period has ended') !== -1 || errorMsg.toLowerCase().indexOf('not a school day') !== -1 || errorMsg.toLowerCase().indexOf('no class') !== -1 || errorMsg.toLowerCase().indexOf('calendar') !== -1) {
                    var naTitle = (errorMsg.toLowerCase().indexOf('not a school day') !== -1 || errorMsg.toLowerCase().indexOf('no class') !== -1) ? 'NOT A SCHOOL DAY' : 'ATTENDANCE NOT AVAILABLE';
                    showScanResultOverlay('warning', naTitle, '', errorMsg, '');
                    overlayShown = true;
                } else if (type === 'missing_time_out') {
                    showScanResultOverlay('warning', 'MISSING TIME OUT', '', errorMsg, '');
                    overlayShown = true;
                } else {
                    showScanResultOverlay('danger', 'SCAN FAILED', '', errorMsg, '');
                    overlayShown = true;
                }
            }
            // Secondary log (below scanner, not primary)
            if (data.error === 'STUDENT_NOT_IN_SCOPE') {
                showScanMessage('danger', ' Student Not Belong Here  ' + scopeDetail);
            } else if (errorMsg.toLowerCase().indexOf('has not started yet') !== -1 || errorMsg.toLowerCase().indexOf('not started') !== -1 || type === 'not_started') {
                showScanMessage('warning', ' Time In Not Started Yet  ' + errorMsg);
            } else if (errorMsg.toLowerCase().indexOf('already recorded') !== -1 || errorMsg.toLowerCase().indexOf('already completed') !== -1 || errorMsg.toLowerCase().indexOf('already') !== -1) {
                var alreadyType2 = errorMsg.toLowerCase().indexOf('time out') !== -1 ? 'Already Timed Out' : 'Already Timed In';
                showScanMessage('warning', ' ' + alreadyType2 + '  ' + errorMsg);
                if (data.data) showStudentInfo(data.data, 'already');
            } else if (errorMsg.toLowerCase().indexOf('student not found') !== -1) {
                showScanMessage('danger', ' Student Not Found  The QR code does not match a registered student.');
            } else if (errorMsg.toLowerCase().indexOf('qr') !== -1 && errorMsg.toLowerCase().indexOf('invalid') !== -1) {
                showScanMessage('danger', ' Invalid QR Code  ' + errorMsg);
            } else if (errorMsg.toLowerCase().indexOf('inactive') !== -1) {
                showScanMessage('danger', ' Student Inactive  ' + errorMsg);
            } else if (errorMsg.toLowerCase().indexOf('no active') !== -1 || errorMsg.toLowerCase().indexOf('not available') !== -1 || errorMsg.toLowerCase().indexOf('not a school day') !== -1 || errorMsg.toLowerCase().indexOf('no class') !== -1) {
                showScanMessage('warning', ' ' + errorMsg);
            } else if (type === 'missing_time_out') {
                showScanMessage('warning', ' ' + errorMsg);
            } else {
                showScanMessage('danger', ' ' + errorMsg);
            }
            if (scanPrompt) scanPrompt.textContent = ' ' + errorMsg;
            playBeep(false);
            if (errorMsg.toLowerCase().indexOf('invalid') !== -1 || errorMsg.toLowerCase().indexOf('not found') !== -1) {
                var studentCard = document.getElementById('studentInfoCard');
                if (studentCard) setTimeout(function(){ studentCard.style.display = 'none'; }, 1500);
            }
        }
    })
    .catch(function(error) {
        console.error(' [QR-TRACE] Fetch error:', error);
        if (scanSpinner) {
            scanSpinner.className = 'spinner-border text-primary d-none';
        }
        if (qrInput) qrInput.disabled = false;
        var isNetworkError = error.message && (error.message.indexOf('Failed to fetch') !== -1 || error.message.indexOf('NetworkError') !== -1);
        if (typeof showScanResultOverlay === 'function') {
            if (isNetworkError) {
                showScanResultOverlay('danger', 'CONNECTION ERROR', '', 'Unable to contact attendance server.', 'Check HTTPS/ngrok connection and try again.');
            } else if (error.message.indexOf('Invalid server response') !== -1) {
                showScanResultOverlay('danger', 'SERVICE UNAVAILABLE', '', 'Attendance service returned an invalid response.', 'Please try again.');
            } else {
                showScanResultOverlay('danger', 'CONNECTION ERROR', '', error.message, '');
            }
        }
        if (isNetworkError) {
            showScanMessage('danger', ' Connection Error  Unable to contact attendance server. Check connection (HTTPS/ngrok) and try again.');
            if (scanPrompt) scanPrompt.textContent = ' Connection Error  check network.';
        } else if (error.message.indexOf('Invalid server response') !== -1) {
            showScanMessage('danger', ' Attendance Service Unavailable  Invalid response. Please try again.');
            if (scanPrompt) scanPrompt.textContent = ' Service unavailable.';
        } else {
            showScanMessage('danger', ' Connection error: ' + error.message);
            if (scanPrompt) scanPrompt.textContent = ' Error. Try again.';
        }
        playBeep(false);
    })
    .finally(function() {
        AttendSync.Attendance.scanner.state.isProcessingScan = false;
        if (qrInput) {
            qrInput.value = '';
            if (AttendSync.Attendance.scanner.state.isScanning && !AttendSync.Attendance.scanner.state.isScannerDestroyed) {
                if (AttendSync.Attendance.scanner.state.isCameraStarted) {
                    qrInput.blur();
                } else {
                    qrInput.focus();
                }
            } else {
                qrInput.blur();
            }
        }
        if (AttendSync.Attendance.scanner.state.isScanning && AttendSync.Attendance.scanner.state.isCameraStarted && !AttendSync.Attendance.scanner.state.isScannerDestroyed) {
            // Keep "Scanning" prompt unless an error message is already showing (will be overwritten next frame)
            var prompt = document.getElementById('scanPrompt');
            if (prompt && prompt.textContent.indexOf('') === -1 && prompt.textContent.indexOf('') === -1) {
                prompt.textContent = ' Scanning QR codes...';
            }
        } else if (AttendSync.Attendance.scanner.state.isScanning && !AttendSync.Attendance.scanner.state.isCameraStarted && !AttendSync.Attendance.scanner.state.isScannerDestroyed) {
            document.getElementById('scanPrompt').textContent = ' USB Scanner ready.';
        } else {
            // Scanner stopped
        }
    });
}

function loadAttendanceStats() {
    var url = APP.BACKEND + 'attendance_log.php?action=stats';
    
    // Detect active period filter from DOM to respect user's selected period
    var activeBtn = document.querySelector('.period-filter.active');
    var activePeriod = activeBtn ? activeBtn.dataset.period : 'today';
    url += '&period=' + encodeURIComponent(activePeriod);
    
    fetch(url, { credentials: 'include' })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            if (data.success && data.data) {
                var stats = data.data;
                document.getElementById('statPresent').textContent = stats.present || 0;
                document.getElementById('statLate').textContent = stats.late || 0;
                document.getElementById('statTimeOut').textContent = stats.time_out || 0;
                document.getElementById('statAbsent').textContent = stats.absent || 0;
                document.getElementById('statTotalScans').textContent = stats.total_scans || 0;
                // Centralized Last Scan: use backend's last_scan (not per-browser local time) so Admin on different device sees same
                if (stats.last_scan && stats.last_scan.time_display) {
                    var lastScanEl = document.getElementById('lastScanTime');
                    if (lastScanEl) {
                        var name = stats.last_scan.student_name || stats.last_scan.lrn || '';
                        lastScanEl.textContent = stats.last_scan.time_display + (name ? '  ' + name : '');
                        lastScanEl.title = 'Last scan: ' + (stats.last_scan.student_name || '') + ' at ' + stats.last_scan.time_display;
                    }
                    var lastSyncEl = document.getElementById('lastSyncTime');
                    if (lastSyncEl) lastSyncEl.textContent = stats.last_scan.time_display;
                } else if (stats.last_scan_time) {
                    var lastScanEl2 = document.getElementById('lastScanTime');
                    if (lastScanEl2) lastScanEl2.textContent = stats.last_scan_time;
                }
            }
        })
        .catch(function(error) {
            console.error('Error loading stats:', error);
        });
}

var _lastGoodScannerLog = null;
var _scannerLogRequestId = 0;

function loadAttendanceLog() {
    var thisRequestId = ++_scannerLogRequestId;
    var isBackground = AttendSync.Attendance.scanner.state.studentDataCache && AttendSync.Attendance.scanner.state.studentDataCache.length > 0;
    console.log('Loading attendance log...' + (isBackground ? ' (background refresh)' : ' (initial)'));
    
    var teacherGrade = '';
    var teacherSection = '';
    try {
        var userData = sessionStorage.getItem('currentUser');
        if (userData) {
            var user = JSON.parse(userData);
            if (user.role === 'Teacher') {
                teacherGrade = user.grade || '';
                teacherSection = user.section || '';
                console.log(' Teacher filtering by: Grade ' + teacherGrade + ' - Section ' + teacherSection);
            } else {
                console.log(' Admin system-wide QR log (no grade/section filter)');
            }
        }
    } catch (e) {
        console.warn('Could not get teacher data:', e);
    }
    
    var url = APP.BACKEND + 'attendance_log.php?action=log';
    
    // Detect active period filter from DOM to respect user's selected period
    var activeBtn = document.querySelector('.period-filter.active');
    var activePeriod = activeBtn ? activeBtn.dataset.period : 'today';
    url += '&period=' + encodeURIComponent(activePeriod);
    
    if (teacherGrade && teacherSection) {
        url += '&grade=' + encodeURIComponent(teacherGrade) + '&section=' + encodeURIComponent(teacherSection);
    }
    
    console.log('[ATTENDANCE DEBUG] loadAttendanceLog period:', activePeriod, 'url:', url);
    
    fetch(url, { credentials: 'include' })
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.text().then(function(text){
                try { return JSON.parse(text); } catch(e){ console.error('Invalid JSON from log API:', text.substring(0,300)); throw new Error('Invalid server response'); }
            });
        })
        .then(function(data) {
            if (thisRequestId !== _scannerLogRequestId) {
                console.log(' Stale scanner log response ignored');
                return;
            }
            if (data.success) {
                _lastGoodScannerLog = data.data;
                AttendSync.Attendance.scanner.state.studentDataCache = data.data || [];
                renderAttendanceLog(data.data);
                console.log(' Attendance log loaded: ' + (data.data ? data.data.length : 0) + ' records (QR-only, centralized)');
                if (data.filter) {
                    console.log(' Filter: ' + data.filter);
                }
            } else {
                console.warn(' Log API returned success:false for scanner log:', data.message, ' keeping last good data');
                if (_lastGoodScannerLog) {
                    renderAttendanceLog(_lastGoodScannerLog);
                } else {
                    // No good data yet, show empty but not as error
                    renderAttendanceLog([]);
                }
            }
        })
        .catch(function(error) {
            console.error(' Error loading attendance log:', error);
            if (thisRequestId !== _scannerLogRequestId) {
                console.log(' Stale error ignored');
                return;
            }
            // KEEP last good data  do not clear table on background failure
            if (_lastGoodScannerLog) {
                console.log(' Keeping last good log data (' + _lastGoodScannerLog.length + ' records) after failed refresh');
                renderAttendanceLog(_lastGoodScannerLog);
                // Subtle indicator, not full table clear
                var countEl = document.getElementById('recordCount');
                if (countEl) {
                    countEl.textContent = _lastGoodScannerLog.length + ' records  offline';
                    countEl.title = 'Unable to refresh: ' + error.message;
                }
            } else {
                // No good data yet, show empty state (initial load failure)
                renderAttendanceLog([]);
            }
        });
}

