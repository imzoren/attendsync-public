// guard.js

function initGuardDashboard() {
    console.log(' [GUARD-DIAG] initGuardDashboard() called');
    console.log('   URL:', window.location.href);
    console.log('   isSecureContext:', window.isSecureContext);
    console.log('   navigator.mediaDevices:', !!navigator.mediaDevices);
    
    // Reset scan history on init
    resetGuardScanHistory();
    
    if (AttendSync.Guard.scanner.state.isInitialized) {
        console.log(' Already initialized, checking state...');
        const savedState = loadGuardScannerState();
        if (savedState && savedState.isCameraStarted && savedState.isScanning && !AttendSync.Guard.scanner.state.isCameraStarted) {
            console.log(' Camera should be running but isn\'t - restarting...');
            setTimeout(function() {
                startGuardCameraScanner();
            }, 500);
        }
        return;
    }
    
    const user = getCurrentUser();
    if (!user) {
        window.location.href = '../login.html';
        return;
    }
    
    // Display user info
    const nameEl = document.getElementById('guardFullName');
    if (nameEl) {
        const displayName = generateDisplayName(user.first_name, user.middle_name, user.last_name, user.suffix);
        nameEl.textContent = displayName || user.username || 'Guard';
    }
    
    // Update clock (track handle so logout can clear it)
    updateGuardClock();
    if (window._guardClockInterval) clearInterval(window._guardClockInterval);
    window._guardClockInterval = setInterval(updateGuardClock, 1000);
    
    // Enumerate devices first
    enumerateGuardDevices().then(function() {
        setupGuardCamera();
    });
    
    // Load stats and scans
    loadGuardStats();
    loadGuardScans();
    startGuardAutoRefresh();

    // Notifications bell (stabilization 2026-12-15): backend already serves
    // Guard notifications; the Guard page now binds the shared poller.
    if (typeof window.initNotifications === 'function') {
        try { window.initNotifications(); } catch (e) { console.warn('Guard notifications init failed:', e); }
    }
    initGuardManualScan();
    
    // Setup refresh button
    const refreshBtn = document.getElementById('refreshScansBtn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', function() {
            loadGuardScans();
            loadGuardStats();
        });
    }
    
    // Restore scanner state
    const savedState = loadGuardScannerState();
    if (savedState && savedState.isCameraStarted && savedState.isScanning) {
        console.log(' Restoring camera from saved state...');
        AttendSync.Guard.scanner.state.isScanning = savedState.isScanning;
        AttendSync.Guard.scanner.state.isCameraStarted = savedState.isCameraStarted;
        AttendSync.Guard.scanner.state.selectedDeviceId = savedState.selectedDeviceId || null;
        
        setTimeout(function() {
            console.log(' Restarting guard camera...');
            startGuardCameraScanner();
        }, 300);
    }
    
    AttendSync.Guard.scanner.state.isPageLoaded = true;
    AttendSync.Guard.scanner.state.isInitialized = true;
    
    console.log(' Guard Dashboard initialized');
    console.log('    guardIsScanning:', AttendSync.Guard.scanner.state.isScanning);
    console.log('    guardIsCameraStarted:', AttendSync.Guard.scanner.state.isCameraStarted);
}

function resetGuardScanHistory() {
    AttendSync.Guard.scanner.state.scanHistory = {};
    AttendSync.Guard.scanner.state.lastScannedId = null;
    AttendSync.Guard.scanner.state.lastScanTime = 0;
    console.log(' Guard scan history reset');
}

function handleGuardLogout() {
    showGuardLogoutModal();
}

function showGuardLogoutModal() {
    var existing = document.getElementById('logoutModalOverlay');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay show';
    overlay.id = 'logoutModalOverlay';

    overlay.innerHTML = '<div class="modal-container">' +
        '<div class="modal-header">' +
            '<h4 style="color: #1e293b;">' +
                '<i class="bi bi-box-arrow-right" style="color: #dc2626;"></i> Logout Confirmation' +
            '</h4>' +
            '<button class="modal-close" onclick="closeGuardLogoutModal()">&times;</button>' +
        '</div>' +
        '<div class="modal-body text-center">' +
            '<div class="logout-icon-wrapper">' +
                '<i class="bi bi-box-arrow-right"></i>' +
            '</div>' +
            '<h5 style="font-weight: 600; margin-bottom: 4px;">Are you sure?</h5>' +
            '<p style="color: #64748b; font-size: 0.9rem; margin: 0;">' +
                'You will need to log in again to access your account.' +
            '</p>' +
            '<div class="logout-session-pill">' +
                '<div><small class="text-muted">User</small><div style="font-weight: 600; font-size: 0.9rem;" id="guardLogoutUserInfo">User</div></div>' +
                '<div><small class="text-muted">Session</small><div style="font-weight: 600; font-size: 0.9rem;" id="guardLogoutSessionTime">Active</div></div>' +
            '</div>' +
        '</div>' +
        '<div class="modal-actions">' +
            '<button class="btn btn-secondary" onclick="closeGuardLogoutModal()">Cancel</button>' +
            '<button class="btn btn-danger" onclick="confirmGuardLogout()">' +
                '<i class="bi bi-box-arrow-right me-1"></i> Logout' +
            '</button>' +
        '</div>' +
    '</div>';

    document.body.appendChild(overlay);

    var userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            var user = JSON.parse(userData);
            document.getElementById('guardLogoutUserInfo').textContent = user.full_name || user.username || 'User';
            var now = new Date();
            var timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            document.getElementById('guardLogoutSessionTime').textContent = 'Active since ' + timeStr;
        } catch (e) {}
    }

    document.addEventListener('keydown', guardLogoutEscapeHandler);
}

function closeGuardLogoutModal() {
    var overlay = document.getElementById('logoutModalOverlay');
    if (overlay) overlay.remove();
    document.removeEventListener('keydown', guardLogoutEscapeHandler);
}

function guardLogoutEscapeHandler(e) {
    if (e.key === 'Escape') closeGuardLogoutModal();
}

function confirmGuardLogout() {
    var confirmBtn = document.querySelector('#logoutModalOverlay .btn-danger');
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Logging out...';
    }

    // Destroy the server-side session so the old cookie stops authenticating
    var doGuardLogout = function() {
        if (AttendSync.Guard.scanner.state.isCameraStarted) {
            stopGuardCameraScanner();
        }

        if (AttendSync.Guard.scanner.state.autoRefreshInterval) {
            clearInterval(AttendSync.Guard.scanner.state.autoRefreshInterval);
            AttendSync.Guard.scanner.state.autoRefreshInterval = null;
        }

        if (window._guardClockInterval) {
            clearInterval(window._guardClockInterval);
            window._guardClockInterval = null;
        }

        clearGuardScannerState();
        resetGuardScanHistory();

        closeGuardLogoutModal();
        sessionStorage.clear();
        try { localStorage.setItem('attendsync:auth:logout', String(Date.now())); } catch (e) {}
        window.location.replace('../login.html');
    };

    fetch(APP.BACKEND + 'logout.php', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': sessionStorage.getItem('csrfToken') || '' }
    })
    .catch(function() {}) // best-effort: still clear client state on network errors
    .then(doGuardLogout);
}

function startGuardAutoRefresh() {
    if (AttendSync.Guard.scanner.state.autoRefreshInterval) {
        clearInterval(AttendSync.Guard.scanner.state.autoRefreshInterval);
    }
    
    AttendSync.Guard.scanner.state.autoRefreshInterval = setInterval(function() {
        if (document.hidden) return; // do not poll while the tab is closed to the user
        if (document.getElementById('scanList')) {
            loadGuardScans();
            loadGuardStats();
        }
    }, 120000);

    console.log(' Guard auto-refresh started (2 minute interval; hidden tabs do not poll)');
}

function getCurrentUser() {
    var userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            return JSON.parse(userData);
        } catch (e) {
            return null;
        }
    }
    return null;
}


// --- REMAINING ORCHESTRATOR CODE ---
// ============================================
// GUARD DASHBOARD - QR Scanner Module
// Version 2.0 - Full QR Scanning with Cooldown
// ============================================


// ============================================
// DUPLICATE DETECTION & COOLDOWN
// ============================================
const GUARD_DUPLICATE_DELAY = 5000; // 5 seconds between same student scans
const GUARD_SCAN_HISTORY_LIMIT = 20; // Keep track of last 20 scans

// ============================================
// NOTIFICATION COOLDOWN
// ============================================

// ============================================
// STATE PERSISTENCE
// ============================================

function saveGuardScannerState() {
    try {
        const state = {
            isScanning: AttendSync.Guard.scanner.state.isScanning,
            isCameraStarted: AttendSync.Guard.scanner.state.isCameraStarted,
            selectedDeviceId: AttendSync.Guard.scanner.state.selectedDeviceId,
            timestamp: Date.now()
        };
        localStorage.setItem('guardScannerState', JSON.stringify(state));
        console.log(' Guard scanner state saved');
        return true;
    } catch (e) {
        console.warn('Could not save guard scanner state:', e);
        return false;
    }
}

function loadGuardScannerState() {
    try {
        const saved = localStorage.getItem('guardScannerState');
        if (!saved) return null;
        
        const state = JSON.parse(saved);
        if (Date.now() - state.timestamp > 300000) {
            console.log(' Guard scanner state expired (5 minutes)');
            localStorage.removeItem('guardScannerState');
            return null;
        }
        console.log(' Guard scanner state loaded');
        return state;
    } catch (e) {
        console.warn('Could not load guard scanner state:', e);
        return null;
    }
}

function clearGuardScannerState() {
    localStorage.removeItem('guardScannerState');
    console.log(' Guard scanner state cleared');
}

function restoreGuardScannerState() {
    const state = loadGuardScannerState();
    if (!state) return false;
    
    console.log(' Restoring guard scanner state...');
    AttendSync.Guard.scanner.state.isScanning = state.isScanning || false;
    AttendSync.Guard.scanner.state.isCameraStarted = state.isCameraStarted || false;
    AttendSync.Guard.scanner.state.selectedDeviceId = state.selectedDeviceId || null;
    
    if (AttendSync.Guard.scanner.state.isCameraStarted && AttendSync.Guard.scanner.state.isScanning) {
        console.log(' Restarting camera from saved state...');
        setTimeout(startGuardCameraScanner, 600);
        return true;
    }
    return false;
}

// ============================================
// DEVICE MANAGEMENT
// ============================================



// ============================================
// INITIALIZATION
// ============================================



// ============================================
// CLOCK
// ============================================



// ============================================
// LOAD STATS
// ============================================



// ============================================
// LOAD RECENT SCANS
// ============================================





// ============================================
// CAMERA SETUP
// ============================================



// ============================================
// START CAMERA SCANNER
// ============================================





// ============================================
// STOP CAMERA SCANNER
// ============================================



// ============================================
// QR SCAN SUCCESS CALLBACK
// ============================================





// ============================================
// PROCESS SCAN - WITH ENHANCED DUPLICATE DETECTION
// ============================================



// ============================================
// SHOW STUDENT INFO - FULL CARD DISPLAY
// ============================================



// ============================================
// UPDATED NOTIFICATION FUNCTION WITH COOLDOWN
// ============================================



// ============================================
// RESET SCAN HISTORY
// ============================================



// ============================================
// GUARD LOGOUT
// ============================================



// ============================================
// AUTO REFRESH
// ============================================



// ============================================
// HELPERS
// ============================================









// ============================================
// EXPOSE GLOBALLY
// ============================================

window.initGuardDashboard = initGuardDashboard;
window.handleGuardLogout = handleGuardLogout;
window.showGuardLogoutModal = showGuardLogoutModal;
window.closeGuardLogoutModal = closeGuardLogoutModal;
window.confirmGuardLogout = confirmGuardLogout;
window.loadGuardStats = loadGuardStats;
window.loadGuardScans = loadGuardScans;
window.startGuardCameraScanner = startGuardCameraScanner;
window.stopGuardCameraScanner = stopGuardCameraScanner;
window.processGuardScan = processGuardScan;
window.enumerateGuardDevices = enumerateGuardDevices;
window.saveGuardScannerState = saveGuardScannerState;
window.loadGuardScannerState = loadGuardScannerState;
window.clearGuardScannerState = clearGuardScannerState;
window.restoreGuardScannerState = restoreGuardScannerState;
window.resetGuardScanHistory = resetGuardScanHistory;

// Expose variables
window.guardIsScanning = AttendSync.Guard.scanner.state.isScanning;
window.guardIsCameraStarted = AttendSync.Guard.scanner.state.isCameraStarted;
window.guardIsInitialized = AttendSync.Guard.scanner.state.isInitialized;

console.log(' guard.js loaded successfully - Full QR Scanner Module v2.0 with Cooldown');

// Auto-initialize when page loads
if (document.getElementById('guardFullName')) {
    document.addEventListener('DOMContentLoaded', function() {
        setTimeout(initGuardDashboard, 200);
    });
}

// ============================================
// AUTH LIFECYCLE GUARD (logout, BFCache, multi-tab)
// ============================================
// The Guard dashboard is a standalone page, so it needs the same protection as
// the SPA: a back/forward-cache restore must revalidate before the page is used.
function guardForceLogin() {
    try { sessionStorage.clear(); } catch (e) {}
    try { document.body.innerHTML = ''; } catch (e) {}
    try { document.documentElement.style.visibility = ''; } catch (e) {}
    window.location.replace('../login.html');
}

function guardRevalidate() {
    try { document.documentElement.style.visibility = 'hidden'; } catch (e) {}
    let stored = null;
    try { stored = JSON.parse(sessionStorage.getItem('currentUser') || 'null'); } catch (e) { stored = null; }
    fetch('/api/session', { credentials: 'include', cache: 'no-store' })
        .then(function(res) {
            if (!res.ok) { guardForceLogin(); return null; }
            return res.json().then(function(d) {
                if (!(d && d.success && d.data && d.data.user)) { guardForceLogin(); return; }
                var user = d.data.user;
                // Different user than the cached DOM belongs to -> fail closed.
                if (stored && (String(stored.id) !== String(user.id) || String(stored.role || '') !== String(user.role || ''))) { guardForceLogin(); return; }
                sessionStorage.setItem('currentUser', JSON.stringify(user));
                if (d.data.csrf_token) sessionStorage.setItem('csrfToken', d.data.csrf_token);
                try { document.documentElement.style.visibility = ''; } catch (e) {}
            });
        })
        .catch(function() { guardForceLogin(); });
}

window.addEventListener('pageshow', function(event) {
    if (!event.persisted) return;
    if (!sessionStorage.getItem('currentUser')) { guardForceLogin(); return; }
    guardRevalidate();
});

window.addEventListener('storage', function(event) {
    if (event.key !== 'attendsync:auth:logout') return;
    if (!sessionStorage.getItem('currentUser')) { guardForceLogin(); return; }
    guardRevalidate();
});