// scanner-usb.js

function startUsbMode() {
    var qrInput = document.getElementById('qrInput');
    var scanArea = document.getElementById('scanArea');
    var placeholderContainer = document.getElementById('placeholderContainer');
    var cameraContainer = document.getElementById('cameraContainer');
    
    if (AttendSync.Attendance.scanner.state.isCameraStreamActive || AttendSync.Attendance.scanner.state.isCameraStarted) {
        console.log(' Stopping lingering stream before USB mode...');
        destroyScanner();
    }
    
    if (cameraContainer) {
        cameraContainer.style.display = 'none';
    }
    if (placeholderContainer) {
        placeholderContainer.style.display = 'flex';
        placeholderContainer.style.visibility = 'visible';
        placeholderContainer.style.opacity = '1';
    }
    if (scanArea) {
        scanArea.classList.remove('scanning');
        scanArea.style.padding = '20px';
        scanArea.style.border = '2px dashed #dee2e6';
    }
    
    AttendSync.Attendance.scanner.state.isScanning = true;
    AttendSync.Attendance.scanner.state.isCameraStarted = false;
    AttendSync.Attendance.scanner.state.isScannerDestroyed = false;
    
    AttendSync.Attendance.scanner.state.lastScannedId = null;
    AttendSync.Attendance.scanner.state.lastScanTime = 0;
    
    saveScannerState();
    
    updateScannerStatus('Online');
    document.getElementById('scannerStatusLabel').textContent = 'Online (USB)';
    document.getElementById('scannerStatusBadge').className = 'scanner-status-badge online';
    document.getElementById('scannerDeviceStatus').textContent = 'USB Active';
    
    document.getElementById('scannerDevice').textContent = ' USB Scanner';
    document.getElementById('scannerResolution').textContent = 'N/A';
    
    if (qrInput) {
        qrInput.focus();
    }
    
    document.getElementById('scanPrompt').textContent = ' USB Scanner ready. Scan QR code.';
    showScanMessage('info', ' USB Scanner mode activated.');
}

