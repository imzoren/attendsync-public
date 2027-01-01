// ============================================
// CAMERA STATE PERSISTENCE MODULE (Shimmed in Phase 2G)
// ============================================

window.AttendSync = window.AttendSync || {};
window.AttendSync.Students = window.AttendSync.Students || {};
window.AttendSync.Students.qr = window.AttendSync.Students.qr || {};
window.AttendSync.Students.qr.camera = {
    saveState: () => {
        if (typeof window.saveScannerState === 'function') {
            window.saveScannerState();
        }
    },
    restoreState: () => {
        if (typeof window.restoreScannerState === 'function') {
            window.restoreScannerState();
        }
    },
    clearState: () => {
        if (typeof window.clearScannerState === 'function') {
            window.clearScannerState();
        }
    },
    loadState: () => {
        if (typeof window.loadScannerState === 'function') {
            return window.loadScannerState();
        }
        return null;
    }
};

window.saveCameraState = window.AttendSync.Students.qr.camera.saveState;
window.loadCameraState = window.AttendSync.Students.qr.camera.loadState;
window.clearCameraState = window.AttendSync.Students.qr.camera.clearState;
window.restoreCameraOnQRPage = window.AttendSync.Students.qr.camera.restoreState;
