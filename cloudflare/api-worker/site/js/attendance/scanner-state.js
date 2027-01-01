// js/attendance/scanner-state.js  v3.0

window.AttendSync = window.AttendSync || {};
window.AttendSync.Attendance = window.AttendSync.Attendance || {};
window.AttendSync.Attendance.scanner = window.AttendSync.Attendance.scanner || {};

window.AttendSync.Attendance.scanner.state = {
    scannerInterval: null,
    isScanning: false,
    autoRefreshInterval: null,
    studentDataCache: [],
    html5QrCode: null,
    isCameraStarted: false,
    isProcessingScan: false,
    selectedDeviceId: null,
    availableDevices: [],
    currentScannerSource: 'laptop',
    isSwitchingSource: false,
    isPageLoaded: false,
    hasCameraPermission: false,
    isInitialized: false,
    isTabInitialized: false,
    isCameraStreamActive: false,
    mediaStream: null,
    isScannerDestroyed: true,
    lastScannedId: null,
    lastScanTime: 0,
    currentTab: 'dashboard',
    isTabSwitching: false,
    DUPLICATE_DELAY: 5000,  // Increased to prevent spam while same QR held continuously; different student still immediate
    mode: 'fingerprint',
    scanMode: null,         // v3.0: 'native' or 'html5qr'
    _nativeScanRaf: null,   // v3.0: requestAnimationFrame handle for native scanner
    cameraCapabilities: null, // v3.0: stored camera capabilities
    facingMode: 'environment', // preferred camera: environment (back) | user (front)
    _isSwitchingFacing: false
};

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
    if (state) {
        AttendSync.Attendance.scanner.state.isScanning = state.isScanning || false;
        AttendSync.Attendance.scanner.state.isCameraStarted = state.isCameraStarted || false;
        AttendSync.Attendance.scanner.state.currentScannerSource = state.currentScannerSource || 'laptop';
        AttendSync.Attendance.scanner.state.selectedDeviceId = state.selectedDeviceId || null;
        console.log(' Scanner state restored from storage');
    }
}

window.saveScannerState = saveScannerState;
window.loadScannerState = loadScannerState;
window.clearScannerState = clearScannerState;
window.restoreScannerState = restoreScannerState;
