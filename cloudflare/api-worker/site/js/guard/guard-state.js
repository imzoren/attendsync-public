// js/guard/guard-state.js

window.AttendSync = window.AttendSync || {};
window.AttendSync.Guard = window.AttendSync.Guard || {};
window.AttendSync.Guard.scanner = window.AttendSync.Guard.scanner || {};

window.AttendSync.Guard.scanner.state = {
    scannerInterval: null,
    isScanning: false,
    autoRefreshInterval: null,
    html5QrCode: null,
    isCameraStarted: false,
    isProcessingScan: false,
    selectedDeviceId: null,
    availableDevices: [],
    isPageLoaded: false,
    isInitialized: false,
    lastScannedId: null,
    lastScanTime: 0,
    scanHistory: {},
    lastNotificationTime: 0,
    lastNotificationMessage: '',
    GUARD_NOTIFICATION_COOLDOWN: 2000,
    DUPLICATE_DELAY: 3000,
    facingMode: 'environment', // preferred camera: environment (back) | user (front)
    _isSwitchingFacing: false,
    _switchPrevFacing: null
};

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
            localStorage.removeItem('guardScannerState');
            return null;
        }
        return state;
    } catch (e) {
        return null;
    }
}

function clearGuardScannerState() {
    localStorage.removeItem('guardScannerState');
    console.log(' Guard scanner state cleared');
}

function restoreGuardScannerState() {
    const state = loadGuardScannerState();
    if (state) {
        AttendSync.Guard.scanner.state.isScanning = state.isScanning || false;
        AttendSync.Guard.scanner.state.isCameraStarted = state.isCameraStarted || false;
        AttendSync.Guard.scanner.state.selectedDeviceId = state.selectedDeviceId || null;
        console.log(' Guard scanner state restored');
    }
}

window.saveGuardScannerState = saveGuardScannerState;
window.loadGuardScannerState = loadGuardScannerState;
window.clearGuardScannerState = clearGuardScannerState;
window.restoreGuardScannerState = restoreGuardScannerState;
