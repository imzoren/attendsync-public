// scanner-camera.js  QR Scanner Camera Module v3.0
// Upgraded: higher resolution, focused scan region, canvas preprocessing,
// native BarcodeDetector primary + html5-qrcode fallback, faster detection

// ============================================
// SECURE CONTEXT DETECTION
// ============================================

function isInsecureContext() {
    return !window.isSecureContext;
}

// ============================================
// CAMERA FACING (front/back) PREFERENCE + SWITCH
// ============================================

function getPreferredFacingMode() {
    try {
        var s = window.AttendSync && window.AttendSync.Attendance && window.AttendSync.Attendance.scanner && window.AttendSync.Attendance.scanner.state;
        if (s && (s.facingMode === 'user' || s.facingMode === 'environment')) return s.facingMode;
    } catch (e) {}
    return 'environment';
}

function setPreferredFacingMode(mode) {
    try {
        var s = window.AttendSync && window.AttendSync.Attendance && window.AttendSync.Attendance.scanner && window.AttendSync.Attendance.scanner.state;
        if (s) s.facingMode = (mode === 'user') ? 'user' : 'environment';
    } catch (e) {}
}

function updateSwitchCameraUI() {
    var btn = document.getElementById('switchCameraBtn');
    if (!btn) return;
    var facing = getPreferredFacingMode();
    var currentText = facing === 'user' ? 'Front Camera' : 'Back Camera';
    var nextText = facing === 'user' ? 'back' : 'front';
    var label = document.getElementById('switchCameraLabel');
    if (label) label.textContent = currentText;
    btn.title = 'Switch to ' + nextText + ' camera';
    btn.setAttribute('aria-label', 'Switch to ' + nextText + ' camera');
    btn.setAttribute('data-facing', facing);
}

function syncFacingModeFromStream(stream) {
    try {
        if (!stream || !stream.getVideoTracks) return;
        var track = stream.getVideoTracks()[0];
        if (!track || !track.getSettings) return;
        var settings = track.getSettings();
        if (settings.facingMode === 'user' || settings.facingMode === 'environment') {
            setPreferredFacingMode(settings.facingMode);
        }
    } catch (e) {}
    updateSwitchCameraUI();
}

async function switchCameraFacing() {
    var state = AttendSync.Attendance.scanner.state;
    if (state._isSwitchingFacing) {
        console.log(' Camera switch already in progress');
        return;
    }
    state._isSwitchingFacing = true;
    var prev = getPreferredFacingMode();
    var next = prev === 'user' ? 'environment' : 'user';
    var wasRunning = !!(state.isCameraStarted && !state.isScannerDestroyed);

    try {
        if (!wasRunning) {
            setPreferredFacingMode(next);
            updateSwitchCameraUI();
            return;
        }

        // Prefer facingMode over a previously pinned deviceId so the flip actually changes camera
        var deviceSelect = document.getElementById('cameraDeviceSelect');
        if (deviceSelect && deviceSelect.value && deviceSelect.value !== 'default') {
            deviceSelect.value = 'default';
            state.selectedDeviceId = null;
            try { localStorage.removeItem('selectedCameraDevice'); } catch (e) {}
        }

        await destroyScanner();
        setPreferredFacingMode(next);
        updateSwitchCameraUI();

        await startScanner();

        var failed = state.isScannerDestroyed || !state.isCameraStarted;
        if (failed) {
            console.warn(' Switch to ' + next + ' failed  restoring ' + prev);
            setPreferredFacingMode(prev);
            updateSwitchCameraUI();
            await destroyScanner();
            await startScanner();
            if (typeof showScanMessage === 'function') {
                showScanMessage('warning', ' Requested camera unavailable  kept ' + (prev === 'user' ? 'front' : 'back') + ' camera.');
            }
        } else {
            if (state.mediaStream) syncFacingModeFromStream(state.mediaStream);
            else {
                var videoEl = document.querySelector('#cameraPreview video');
                if (videoEl && videoEl.srcObject) syncFacingModeFromStream(videoEl.srcObject);
                else updateSwitchCameraUI();
            }
            if (typeof showScanMessage === 'function') {
                showScanMessage('info', ' Switched to ' + (getPreferredFacingMode() === 'user' ? 'front' : 'back') + ' camera.');
            }
        }
    } catch (e) {
        console.error(' Camera switch failed:', e);
        setPreferredFacingMode(prev);
        updateSwitchCameraUI();
        try {
            await destroyScanner();
            await startScanner();
        } catch (e2) {}
        if (typeof showScanMessage === 'function') {
            showScanMessage('warning', ' Camera switch failed  previous camera restored.');
        }
    } finally {
        state._isSwitchingFacing = false;
    }
}

// ============================================
// COMPREHENSIVE VIDEO CHAIN TRACER
// ============================================

function traceVideoChain(label) {
    label = label || 'trace';
    console.log('');
    console.log('');
    console.log(' [VIDEO-TRACE] ' + label + '  FULL CHAIN DIAGNOSTIC');
    console.log('');

    // STEP 1: Find ALL video elements
    var allVideos = document.querySelectorAll('video');
    console.log(' Total <video> elements in DOM: ' + allVideos.length);
    allVideos.forEach(function(v, i) {
        var s = v.srcObject;
        var t = s ? s.getVideoTracks() : [];
        console.log('   video[' + i + ']:', {
            id: v.id || '(none)',
            className: v.className || '(none)',
            parentId: v.parentElement ? v.parentElement.id : '(none)',
            parentClass: v.parentElement ? v.parentElement.className : '(none)',
            srcObject: !!s,
            streamActive: s ? s.active : false,
            videoTracks: t.length,
            trackReadyState: t.length > 0 ? t[0].readyState : 'none',
            trackLabel: t.length > 0 ? t[0].label : 'none',
            videoWidth: v.videoWidth,
            videoHeight: v.videoHeight,
            readyState: v.readyState,
            paused: v.paused,
            currentTime: v.currentTime,
            clientWidth: v.clientWidth,
            clientHeight: v.clientHeight,
            display: getComputedStyle(v).display,
            visibility: getComputedStyle(v).visibility,
            opacity: getComputedStyle(v).opacity,
            position: getComputedStyle(v).position,
            cssWidth: getComputedStyle(v).width,
            cssHeight: getComputedStyle(v).height
        });
    });

    // STEP 2: Find the scanner's video element
    var scannerVideo = document.querySelector('#cameraPreview video');
    console.log('');
    console.log(' #cameraPreview video:', scannerVideo ? 'FOUND' : 'NOT FOUND');

    if (scannerVideo) {
        var stream = scannerVideo.srcObject;
        var tracks = stream ? stream.getVideoTracks() : [];
        var track = tracks[0];
        var settings = track ? track.getSettings() : {};

        console.log('   srcObject:', !!stream);
        console.log('   stream.active:', stream ? stream.active : 'N/A');
        console.log('   videoTracks.length:', tracks.length);
        if (track) {
            console.log('   track.readyState:', track.readyState);
            console.log('   track.enabled:', track.enabled);
            console.log('   track.muted:', track.muted);
            console.log('   track.label:', track.label);
            console.log('   track.getSettings():', JSON.stringify(settings));
        }
        console.log('   video.videoWidth:', scannerVideo.videoWidth);
        console.log('   video.videoHeight:', scannerVideo.videoHeight);
        console.log('   video.readyState:', scannerVideo.readyState, '(' + ['HAVE_NOTHING','HAVE_METADATA','HAVE_CURRENT_DATA','HAVE_FUTURE_DATA','HAVE_ENOUGH_DATA'][scannerVideo.readyState] + ')');
        console.log('   video.paused:', scannerVideo.paused);
        console.log('   video.currentTime:', scannerVideo.currentTime);
        console.log('   video.autoplay:', scannerVideo.autoplay);
        console.log('   video.muted:', scannerVideo.muted);
        console.log('   video.playsInline:', scannerVideo.playsInline);
        console.log('   video.clientWidth:', scannerVideo.clientWidth);
        console.log('   video.clientHeight:', scannerVideo.clientHeight);
        console.log('   video.offsetWidth:', scannerVideo.offsetWidth);
        console.log('   video.offsetHeight:', scannerVideo.offsetHeight);

        // CSS
        var cs = getComputedStyle(scannerVideo);
        console.log('   CSS display:', cs.display);
        console.log('   CSS visibility:', cs.visibility);
        console.log('   CSS opacity:', cs.opacity);
        console.log('   CSS position:', cs.position);
        console.log('   CSS width:', cs.width);
        console.log('   CSS height:', cs.height);
        console.log('   CSS zIndex:', cs.zIndex);
        console.log('   CSS objectFit:', cs.objectFit);
        console.log('   CSS top:', cs.top, 'left:', cs.left);

        // Attempt play() if paused
        if (scannerVideo.paused && stream && stream.active && track && track.readyState === 'live') {
            console.log('    Video is PAUSED but stream is LIVE  attempting play()...');
            scannerVideo.play().then(function() {
                console.log('    play() resolved');
            }).catch(function(e) {
                console.error('    play() rejected:', e.name, e.message);
            });
        }

        // Try to get frame data to force decode
        if (stream && stream.active && track && track.readyState === 'live' && scannerVideo.videoWidth === 0) {
            console.log('    Track is LIVE but videoWidth=0  attempting to force frame decode...');
            try {
                var testCanvas = document.createElement('canvas');
                testCanvas.width = 640;
                testCanvas.height = 480;
                var testCtx = testCanvas.getContext('2d');
                testCtx.drawImage(scannerVideo, 0, 0, 640, 480);
                var imageData = testCtx.getImageData(0, 0, 640, 480);
                var nonBlack = 0;
                for (var p = 0; p < imageData.data.length; p += 4) {
                    if (imageData.data[p] > 10 || imageData.data[p+1] > 10 || imageData.data[p+2] > 10) {
                        nonBlack++;
                    }
                }
                console.log('   Canvas drawImage result: non-black pixels = ' + nonBlack + ' / ' + (640*480));
                console.log('   After drawImage  videoWidth:', scannerVideo.videoWidth, 'videoHeight:', scannerVideo.videoHeight);
            } catch (e) {
                console.error('   Canvas drawImage failed:', e.message);
            }
        }
    }

    // STEP 3: Check containers
    console.log('');
    console.log(' Container states:');
    ['cameraContainer', 'cameraPreview', 'placeholderContainer', 'scanArea'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) {
            var s = getComputedStyle(el);
            console.log('   #' + id + ': display=' + s.display + ' visibility=' + s.visibility + ' opacity=' + s.opacity + ' w=' + s.width + ' h=' + s.height + ' position=' + s.position + ' overflow=' + s.overflow);
        } else {
            console.log('   #' + id + ': NOT FOUND');
        }
    });

    // STEP 4: Check scanner state
    console.log('');
    console.log(' Scanner state:');
    var state = window.AttendSync && window.AttendSync.Attendance && window.AttendSync.Attendance.scanner && window.AttendSync.Attendance.scanner.state;
    if (state) {
        console.log('   isCameraStarted:', state.isCameraStarted);
        console.log('   isCameraStreamActive:', state.isCameraStreamActive);
        console.log('   isScanning:', state.isScanning);
        console.log('   isScannerDestroyed:', state.isScannerDestroyed);
        console.log('   scanMode:', state.scanMode);
        console.log('   mediaStream:', !!state.mediaStream);
        console.log('   html5QrCode:', !!state.html5QrCode);
        console.log('   mode:', state.mode);
    }

    // STEP 5: html5-qrcode internal state
    if (state && state.html5QrCode) {
        console.log('');
        console.log(' html5-qrcode state:');
        try {
            var h5State = state.html5QrCode.getState ? state.html5QrCode.getState() : 'no getState()';
            console.log('   getState():', h5State);
        } catch (e) {
            console.log('   getState() error:', e.message);
        }
    }

    console.log('');
    console.log('');
}

function verifyVideoStream(label) {
    label = label || 'unknown';
    var result = { ok: false, reason: '' };

    var video = document.querySelector('#cameraPreview video');
    if (!video) {
        result.reason = 'NO VIDEO ELEMENT in #cameraPreview';
        console.log(' [VIDEO-VERIFY] ' + label + ': ' + result.reason);
        traceVideoChain(label);
        return result;
    }

    var stream = video.srcObject;
    var tracks = stream ? stream.getVideoTracks() : [];
    var track = tracks[0];
    var trackSettings = track ? track.getSettings() : {};

    if (!stream) {
        result.reason = 'no srcObject on video element';
    } else if (!stream.active) {
        result.reason = 'MediaStream exists but stream.active=false';
    } else if (tracks.length === 0) {
        result.reason = 'MediaStream has NO video tracks';
    } else if (!track || track.readyState !== 'live') {
        result.reason = 'video track.readyState=' + (track ? track.readyState : 'null');
    } else if (video.videoWidth === 0 || video.videoHeight === 0) {
        result.reason = 'track is LIVE (settings: ' + trackSettings.width + 'x' + trackSettings.height + ') but video.videoWidth=' + video.videoWidth + ' videoHeight=' + video.videoHeight + ' readyState=' + video.readyState + ' paused=' + video.paused;
    } else if (video.readyState < 2) {
        result.reason = 'video.readyState=' + video.readyState + ' (need >= 2)';
    } else {
        result.ok = true;
        result.reason = 'PASS: ' + video.videoWidth + 'x' + video.videoHeight + ' readyState=' + video.readyState + ' track=' + track.readyState;
    }

    console.log((result.ok ? '' : '') + ' [VIDEO-VERIFY] ' + label + ': ' + result.reason);
    if (!result.ok) {
        traceVideoChain(label);
    }
    return result;
}

// ============================================
// DEVICE ENUMERATION
// ============================================

async function enumerateDevices() {
    console.log(' [SCANNER-DIAG] enumerateDevices() called');
    console.log('   URL:', window.location.href);
    console.log('   isSecureContext:', window.isSecureContext);
    console.log('   navigator.mediaDevices:', !!navigator.mediaDevices);
    console.log('   navigator.mediaDevices.enumerateDevices:', !!(navigator.mediaDevices && navigator.mediaDevices.enumerateDevices));
    console.log('   navigator.mediaDevices.getUserMedia:', !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia));
    
    var deviceSelect = document.getElementById('cameraDeviceSelect');
    
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        var reason = isInsecureContext()
            ? 'Camera API blocked: page must be served over HTTPS or localhost.'
            : 'navigator.mediaDevices not available in this browser.';
        console.warn(' ' + reason);
        if (deviceSelect) {
            deviceSelect.innerHTML = '<option value="default">Default Camera</option>';
        }
        if (isInsecureContext()) {
            showScanMessage('danger', ' Camera unavailable: this page must be accessed over HTTPS (or localhost) to use the camera.');
        } else {
            showScanMessage('warning', ' Camera API not available. Please use HTTPS or localhost.');
        }
        return [];
    }
    
    try {
        var devices = await navigator.mediaDevices.enumerateDevices();
        var videoDevices = devices.filter(function(device) { return device.kind === 'videoinput'; });
        
        console.log(' Found ' + videoDevices.length + ' video devices');
        
        if (!deviceSelect) return videoDevices;
        
        AttendSync.Attendance.scanner.state.availableDevices = videoDevices;
        deviceSelect.innerHTML = '';
        
        if (videoDevices.length === 0) {
            deviceSelect.innerHTML = '<option value="default">Default Camera</option>';
            showScanMessage('warning', ' No cameras detected. Please connect a camera.');
            return videoDevices;
        }
        
        // Sort: prefer rear/environment cameras first
        var sortedDevices = videoDevices.slice().sort(function(a, b) {
            var aRear = /back|rear|environment|world/i.test(a.label) ? 0 : 1;
            var bRear = /back|rear|environment|world/i.test(b.label) ? 0 : 1;
            return aRear - bRear;
        });
        
        sortedDevices.forEach(function(device, index) {
            var option = document.createElement('option');
            option.value = device.deviceId;
            var label = device.label || ('Camera ' + (index + 1));
            if (/back|rear|environment|world/i.test(label)) {
                label += ' (Rear)';
            } else if (/front|user|face/i.test(label)) {
                label += ' (Front)';
            }
            option.textContent = label;
            deviceSelect.appendChild(option);
        });
        
        var storedDeviceId = localStorage.getItem('selectedCameraDevice');
        if (storedDeviceId) {
            var found = false;
            var options = deviceSelect.querySelectorAll('option');
            for (var i = 0; i < options.length; i++) {
                if (options[i].value === storedDeviceId) {
                    options[i].selected = true;
                    AttendSync.Attendance.scanner.state.selectedDeviceId = storedDeviceId;
                    found = true;
                    break;
                }
            }
            if (!found && sortedDevices.length > 0) {
                deviceSelect.value = sortedDevices[0].deviceId;
                AttendSync.Attendance.scanner.state.selectedDeviceId = sortedDevices[0].deviceId;
            }
        } else if (sortedDevices.length > 0) {
            deviceSelect.value = sortedDevices[0].deviceId;
            AttendSync.Attendance.scanner.state.selectedDeviceId = sortedDevices[0].deviceId;
        }
        
        return sortedDevices;
        
    } catch (error) {
        console.warn(' Could not enumerate devices:', error);
        if (deviceSelect) {
            deviceSelect.innerHTML = '<option value="default">Default Camera</option>';
        }
        showScanMessage('warning', ' Could not list cameras: ' + error.message + '. Will try default camera on start.');
        return [];
    }
}

function getSelectedDeviceId() {
    var deviceSelect = document.getElementById('cameraDeviceSelect');
    return deviceSelect ? deviceSelect.value : null;
}

// ============================================
// CAMERA CAPABILITY DETECTION
// ============================================

async function detectCameraCapabilities(stream) {
    var capabilities = {
        torch: false,
        zoom: { supported: false, min: 1, max: 1, step: 1, current: 1 },
        focusMode: 'continuous',
        facing: 'unknown',
        maxWidth: 640,
        maxHeight: 480
    };
    
    try {
        var track = stream.getVideoTracks()[0];
        if (!track) return capabilities;
        
        var settings = track.getSettings();
        var caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
        
        // Resolution
        capabilities.maxWidth = settings.width || 640;
        capabilities.maxHeight = settings.height || 480;
        
        // Torch
        if (caps.torch) {
            capabilities.torch = true;
        }
        
        // Zoom
        if (caps.zoom) {
            capabilities.zoom.supported = true;
            capabilities.zoom.min = caps.zoom.min || 1;
            capabilities.zoom.max = caps.zoom.max || 1;
            capabilities.zoom.step = caps.zoom.step || 1;
            capabilities.zoom.current = settings.zoom || 1;
        }
        
        // Focus mode
        if (caps.focusMode && caps.focusMode.length > 0) {
            if (caps.focusMode.indexOf('continuous') !== -1) {
                capabilities.focusMode = 'continuous';
            } else if (caps.focusMode.indexOf('auto') !== -1) {
                capabilities.focusMode = 'auto';
            }
        }
        
        // Facing
        if (settings.facingMode) {
            capabilities.facing = settings.facingMode;
        } else if (/back|rear|environment|world/i.test(track.label)) {
            capabilities.facing = 'environment';
        } else if (/front|user|face/i.test(track.label)) {
            capabilities.facing = 'user';
        }
        
        console.log(' Camera capabilities:', capabilities);
        console.log('  Resolution:', settings.width + 'x' + settings.height);
        console.log('  Torch:', capabilities.torch);
        console.log('  Zoom:', capabilities.zoom.supported ? capabilities.zoom.min + '-' + capabilities.zoom.max : 'N/A');
        console.log('  Focus:', capabilities.focusMode);
        console.log('  Facing:', capabilities.facing);
        
    } catch (e) {
        console.warn('Could not detect camera capabilities:', e);
    }
    
    return capabilities;
}

// ============================================
// TORCH CONTROL
// ============================================

var _torchStream = null;

async function setTorch(enabled) {
    try {
        var stream = _torchStream || AttendSync.Attendance.scanner.state.mediaStream;
        if (!stream) return false;
        
        var track = stream.getVideoTracks()[0];
        if (!track) return false;
        
        var caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
        if (!caps.torch) {
            console.warn(' Torch not supported on this camera');
            return false;
        }
        
        await track.applyConstraints({
            advanced: [{ torch: enabled }]
        });
        
        console.log(' Torch:', enabled ? 'ON' : 'OFF');
        return true;
    } catch (e) {
        console.warn('Torch control failed:', e);
        return false;
    }
}

async function toggleTorch() {
    var btn = document.getElementById('torchToggle');
    var isOn = btn && btn.classList.contains('active');
    var result = await setTorch(!isOn);
    if (result && btn) {
        btn.classList.toggle('active');
    }
    return result;
}

// ============================================
// ZOOM CONTROL
// ============================================

async function setZoom(level) {
    try {
        var stream = AttendSync.Attendance.scanner.state.mediaStream;
        if (!stream) return false;
        
        var track = stream.getVideoTracks()[0];
        if (!track) return false;
        
        var caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
        if (!caps.zoom) {
            console.warn(' Zoom not supported on this camera');
            return false;
        }
        
        var min = caps.zoom.min || 1;
        var max = caps.zoom.max || 1;
        level = Math.max(min, Math.min(max, level));
        
        await track.applyConstraints({
            advanced: [{ zoom: level }]
        });
        
        console.log(' Zoom level:', level);
        
        var zoomSlider = document.getElementById('zoomSlider');
        if (zoomSlider) zoomSlider.value = level;
        
        var zoomLabel = document.getElementById('zoomLabel');
        if (zoomLabel) zoomLabel.textContent = level.toFixed(1) + 'x';
        
        return true;
    } catch (e) {
        console.warn('Zoom control failed:', e);
        return false;
    }
}

// ============================================
// CAMERA CONSTRAINTS BUILDER (v3.0  higher resolution)
// ============================================

function buildCameraConstraints(deviceId) {
    var baseConstraints = {
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 }
    };
    
    // Focus: request continuous autofocus if supported
    baseConstraints.focusMode = 'continuous';
    
    if (deviceId && deviceId !== 'default' && deviceId !== '') {
        return {
            video: Object.assign({}, baseConstraints, { deviceId: { exact: deviceId } }),
            audio: false
        };
    }

    return {
        video: Object.assign({}, baseConstraints, { facingMode: { ideal: getPreferredFacingMode() } }),
        audio: false
    };
}

// ============================================
// CAMERA STARTUP WITH PROGRESSIVE FALLBACK (v3.0  higher resolution)
// ============================================

async function acquireCameraStream(deviceId) {
    console.log(' [SCANNER-DIAG] acquireCameraStream() called, deviceId:', deviceId);
    var attempts = [];
    var preferredFacing = getPreferredFacingMode();
    var oppositeFacing = preferredFacing === 'user' ? 'environment' : 'user';

    // Attempt 1: specific device ID  ideal resolution only (no min)
    if (deviceId && deviceId !== 'default' && deviceId !== '') {
        attempts.push({
            label: 'specific device ' + deviceId,
            constraints: { video: { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false }
        });
    }

    // Attempt 2: preferred facing (back/environment by default on mobile/tablet)
    attempts.push({
        label: preferredFacing + ' camera (preferred)',
        constraints: { video: { facingMode: { ideal: preferredFacing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }
    });

    // Attempt 3: opposite facing as fallback
    attempts.push({
        label: oppositeFacing + ' camera (fallback)',
        constraints: { video: { facingMode: { ideal: oppositeFacing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }
    });

    // Attempt 4: any camera (minimal constraints)
    attempts.push({
        label: 'any camera',
        constraints: { video: true, audio: false }
    });
    
    var lastError = null;
    
    for (var i = 0; i < attempts.length; i++) {
        var attempt = attempts[i];
        console.log(' [SCANNER-DIAG] Attempt ' + (i+1) + '/' + attempts.length + ': ' + attempt.label);
        console.log('   Constraints:', JSON.stringify(attempt.constraints));
        
        try {
            var stream = await navigator.mediaDevices.getUserMedia(attempt.constraints);
            var track = stream.getVideoTracks()[0];
            var settings = track ? track.getSettings() : {};
            console.log(' [SCANNER-DIAG] Camera acquired via ' + attempt.label);
            console.log('   Track label:', track ? track.label : 'N/A');
            console.log('   Resolution:', settings.width + 'x' + settings.height);
            console.log('   Frame rate:', settings.frameRate || 'unknown');
            console.log('   Facing mode:', settings.facingMode || 'unknown');
            
            await applyStreamEnhancements(stream);
            
            return stream;
        } catch (e) {
            console.warn(' [SCANNER-DIAG] ' + attempt.label + ' FAILED:', e.name, e.message);
            lastError = e;
            
            if (e.name === 'NotAllowedError') {
                console.error(' Camera permission denied by browser for this origin');
                console.error('   Origin:', window.location.origin);
                console.error('   Protocol:', window.location.protocol);
                break;
            }
        }
    }
    
    console.error(' [SCANNER-DIAG] ALL camera attempts failed. Last error:', lastError ? lastError.name : 'unknown');
    throw lastError || new Error('No camera available');
}

async function applyStreamEnhancements(stream) {
    try {
        var track = stream.getVideoTracks()[0];
        if (!track) return;
        
        var caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
        var settings = track.getSettings();
        
        // Request continuous autofocus if supported
        if (caps.focusMode && caps.focusMode.indexOf('continuous') !== -1) {
            try {
                await track.applyConstraints({
                    advanced: [{ focusMode: 'continuous' }]
                });
                console.log(' Continuous autofocus enabled');
            } catch (e) {
                console.warn('Could not set autofocus:', e);
            }
        }
        
        // Log actual resolution
        console.log(' Actual resolution:', settings.width + 'x' + settings.height);
        console.log(' Frame rate:', settings.frameRate);
        
    } catch (e) {
        console.warn('Stream enhancement failed:', e);
    }
}

// ============================================
// CANVAS PREPROCESSING (v3.0  for phone screens and low contrast)
// ============================================

/**
 * Preprocess a video frame for better QR detection.
 * Applies grayscale conversion and optional contrast enhancement.
 * Only used when native BarcodeDetector is not available.
 *
 * @param {HTMLVideoElement} video
 * @param {HTMLCanvasElement} canvas
 * @param {number} sx - source x (scan region left)
 * @param {number} sy - source y (scan region top)
 * @param {number} sw - source width
 * @param {number} sh - source height
 * @returns {ImageData} preprocessed image data
 */
function preprocessFrame(video, canvas, sx, sy, sw, sh) {
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    canvas.width = sw;
    canvas.height = sh;
    
    // Draw the scan region
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
    
    var imageData = ctx.getImageData(0, 0, sw, sh);
    var data = imageData.data;
    
    // Convert to grayscale + slight contrast boost
    for (var i = 0; i < data.length; i += 4) {
        var gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        // Simple contrast enhancement: stretch around 128
        gray = ((gray - 128) * 1.3) + 128;
        gray = Math.max(0, Math.min(255, gray));
        data[i] = gray;
        data[i + 1] = gray;
        data[i + 2] = gray;
    }
    
    return imageData;
}

// ============================================
// NATIVE BARCODEDETECTOR (v3.0  primary decoder when available)
// ============================================

var _nativeDetector = null;
var _nativeDetectorSupported = null;

function isNativeBarcodeDetectorSupported() {
    if (_nativeDetectorSupported !== null) return _nativeDetectorSupported;
    _nativeDetectorSupported = typeof BarcodeDetector !== 'undefined';
    if (_nativeDetectorSupported) {
        console.log(' Native BarcodeDetector API available');
    } else {
        console.log(' Native BarcodeDetector not available, using html5-qrcode');
    }
    return _nativeDetectorSupported;
}

async function getNativeDetector() {
    console.log(' [SCANNER-DIAG] getNativeDetector() called');
    if (_nativeDetector) { console.log(' [SCANNER-DIAG] Returning cached detector'); return _nativeDetector; }
    var supported = isNativeBarcodeDetectorSupported();
    console.log(' [SCANNER-DIAG] isNativeBarcodeDetectorSupported:', supported);
    if (!supported) return null;
    
    try {
        var supported = await BarcodeDetector.getSupportedFormats();
        if (supported.indexOf('qr_code') === -1) {
            console.log(' BarcodeDetector does not support QR codes');
            return null;
        }
        _nativeDetector = new BarcodeDetector({ formats: ['qr_code'] });
        console.log(' Native BarcodeDetector initialized');
        return _nativeDetector;
    } catch (e) {
        console.warn('Failed to create BarcodeDetector:', e);
        return null;
    }
}

// ============================================
// DESTROY SCANNER
// ============================================

async function destroyScanner() {
    console.log(' Destroying scanner instance...');
    
    // Stop torch first
    try { await setTorch(false); } catch (e) {}
    
    // Stop any native detection loop
    if (AttendSync.Attendance.scanner.state._nativeScanRaf) {
        cancelAnimationFrame(AttendSync.Attendance.scanner.state._nativeScanRaf);
        AttendSync.Attendance.scanner.state._nativeScanRaf = null;
    }
    
    if (AttendSync.Attendance.scanner.state.html5QrCode) {
        try {
            await AttendSync.Attendance.scanner.state.html5QrCode.stop();
            console.log(' Html5Qrcode stopped');
        } catch (e) {
            console.warn('Error stopping Html5Qrcode:', e);
        }
        try {
            await AttendSync.Attendance.scanner.state.html5QrCode.clear();
            console.log(' Html5Qrcode cleared');
        } catch (e) {
            console.warn('Error clearing Html5Qrcode:', e);
        }
        AttendSync.Attendance.scanner.state.html5QrCode = null;
        console.log(' Html5Qrcode instance destroyed');
    }
    
    if (AttendSync.Attendance.scanner.state.mediaStream) {
        try {
            var tracks = AttendSync.Attendance.scanner.state.mediaStream.getTracks();
            tracks.forEach(function(track) {
                track.stop();
                console.log(' Track stopped:', track.kind);
            });
            AttendSync.Attendance.scanner.state.mediaStream = null;
            console.log(' MediaStream released');
        } catch (e) {
            console.warn('Error releasing MediaStream:', e);
            AttendSync.Attendance.scanner.state.mediaStream = null;
        }
    }
    
    try {
        var videoElement = document.querySelector('#cameraPreview video');
        if (videoElement) {
            if (videoElement.srcObject) {
                var stream = videoElement.srcObject;
                if (stream) {
                    var tracks = stream.getTracks();
                    tracks.forEach(function(track) {
                        track.stop();
                    });
                }
                videoElement.srcObject = null;
                console.log(' Video element stream released');
            }
        }
    } catch (e) {
        console.warn('Could not release video element stream:', e);
    }
    
    try {
        var cameraPreview = document.getElementById('cameraPreview');
        if (cameraPreview) {
            cameraPreview.innerHTML = '';
            console.log(' Camera preview cleared');
        }
    } catch (e) {
        console.warn('Could not clear camera preview:', e);
    }
    
    AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
    AttendSync.Attendance.scanner.state.isCameraStarted = false;
    AttendSync.Attendance.scanner.state.isScanning = false;
    AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
    
    var scanArea = document.getElementById('scanArea');
    if (scanArea) scanArea.classList.remove('scanning');
    
    if (AttendSync.Attendance.scanner.state.scannerInterval) {
        clearInterval(AttendSync.Attendance.scanner.state.scannerInterval);
        AttendSync.Attendance.scanner.state.scannerInterval = null;
    }
    
    console.log(' Scanner completely destroyed - ready for new instance');
}

async function stopCameraStream() {
    console.log(' Stopping camera stream...');
    await destroyScanner();
}

function cleanupScanner() {
    if (typeof stopScannerAutoRefresh === "function") { stopScannerAutoRefresh(); }
    console.log(' Cleaning up scanner resources...');
    destroyScanner();
    
    if (AttendSync.Attendance.scanner.state.autoRefreshInterval) {
        clearInterval(AttendSync.Attendance.scanner.state.autoRefreshInterval);
        AttendSync.Attendance.scanner.state.autoRefreshInterval = null;
    }
    
    AttendSync.Attendance.scanner.state.isTabInitialized = false;
    AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
    AttendSync.Attendance.scanner.state.isInitialized = false;
    
    try {
        localStorage.removeItem('scannerActiveTab');
    } catch (e) {
        console.warn('Could not clear tab state:', e);
    }
    
    console.log(' Scanner cleanup complete - all resources released');
}

function updateDeviceInfo() {
    var deviceNameEl = document.getElementById('scannerDevice');
    var deviceSelect = document.getElementById('cameraDeviceSelect');
    
    if (!deviceNameEl) return;
    
    if (isInsecureContext()) {
        deviceNameEl.textContent = 'Camera blocked (use localhost)';
        document.getElementById('scannerResolution').textContent = '--';
        return;
    }
    
    var deviceLabel = deviceSelect ? deviceSelect.options[deviceSelect.selectedIndex]?.text : 'No camera';
    deviceNameEl.textContent = deviceLabel || 'No camera';
    
    document.getElementById('scannerResolution').textContent = '--';
}

// ============================================
// START SCANNER (ENTRY POINT)
// ============================================

async function startScanner() {
    console.log(' [SCANNER-DIAG] startScanner() called');
    console.log('   URL:', window.location.href);
    console.log('   Protocol:', window.location.protocol);
    console.log('   Origin:', window.location.origin);
    console.log('   isSecureContext:', window.isSecureContext);
    console.log('   navigator.mediaDevices:', !!navigator.mediaDevices);
    console.log('   mode:', AttendSync.Attendance.scanner.state.mode);
    console.log('   isScannerDestroyed:', AttendSync.Attendance.scanner.state.isScannerDestroyed);
    console.log('   html5QrCode:', !!AttendSync.Attendance.scanner.state.html5QrCode);
    console.log('   mediaStream:', !!AttendSync.Attendance.scanner.state.mediaStream);
    
    // Check permission state early
    if (navigator.permissions && navigator.permissions.query) {
        try {
            var camPerm = await navigator.permissions.query({ name: 'camera' });
            console.log(' [SCANNER-DIAG] Camera permission state:', camPerm.state);
            console.log('   (granted=prompt=will_ask, denied=blocked, prompt=asking_now)');
        } catch (permErr) {
            console.log(' [SCANNER-DIAG] Permissions API check failed:', permErr.message);
        }
    }
    
    if (!AttendSync.Attendance.scanner.state.isScannerDestroyed || AttendSync.Attendance.scanner.state.html5QrCode || AttendSync.Attendance.scanner.state.mediaStream) {
        console.log(' Destroying existing scanner before starting new...');
        await destroyScanner();
    }
    
    AttendSync.Attendance.scanner.state.isScannerDestroyed = false;
    AttendSync.Attendance.scanner.state.lastScannedId = null;
    AttendSync.Attendance.scanner.state.lastScanTime = 0;
    
    AttendSync.Attendance.scanner.state.currentScannerSource = 'laptop';
    
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (isInsecureContext()) {
            console.error(' Camera API blocked by insecure context (HTTP non-localhost). isSecureContext=false');
            showScanMessage('danger', ' Camera blocked: page must be served over HTTPS or localhost to use camera scanning. Please access the site over HTTPS instead of the current URL.');
        } else {
            console.error(' getUserMedia not supported');
            showScanMessage('warning', ' Camera not supported in this browser.');
        }
        updateScannerStatus('CameraBlocked');
        return;
    }
    
    try {
        var deviceId = getSelectedDeviceId();
        console.log(' Selected device ID: ' + deviceId);
        
        var stream = await acquireCameraStream(deviceId);
        AttendSync.Attendance.scanner.state.mediaStream = stream;
        AttendSync.Attendance.scanner.state.isCameraStreamActive = true;
        syncFacingModeFromStream(stream);
        updateSwitchCameraUI();

        // Detect and store camera capabilities
        var caps = await detectCameraCapabilities(stream);
        AttendSync.Attendance.scanner.state.cameraCapabilities = caps;
        
        // Setup zoom UI if supported
        setupZoomUI(caps);
        
        // Setup torch UI if supported
        setupTorchUI(caps);
        
        console.log(' Camera stream obtained!');
        
        // v3.0: Try native BarcodeDetector first for faster detection
        console.log(' [SCANNER-DIAG] Checking native BarcodeDetector...');
        var nativeDetector = await getNativeDetector();
        console.log(' [SCANNER-DIAG] nativeDetector:', !!nativeDetector);
        if (nativeDetector) {
            console.log(' [SCANNER-DIAG] Using native BarcodeDetector path');
            await startNativeScanner(stream, nativeDetector);
        } else {
            console.log(' [SCANNER-DIAG] No native detector  falling back to html5-qrcode via startCameraScanner()');
            // Release the pre-acquired stream before html5-qrcode acquires its own
            if (AttendSync.Attendance.scanner.state.mediaStream) {
                try {
                    AttendSync.Attendance.scanner.state.mediaStream.getTracks().forEach(function(t) { t.stop(); });
                } catch (e) {}
                AttendSync.Attendance.scanner.state.mediaStream = null;
                AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
            }
            await startCameraScanner();
        }
        
    } catch (error) {
        console.error(' [SCANNER-DIAG] Camera access FAILED:', error.name, error.message, error);
        console.error('   Full error object:', JSON.stringify({name: error.name, message: error.message, constraint: error.constraint}));
        
        var userMessage = '';
        var overlayTitle = 'CAMERA UNAVAILABLE';
        var overlayType = 'danger';
        if (isInsecureContext()) {
            userMessage = ' Camera blocked by insecure context. This page must be served over HTTPS or localhost.';
            overlayTitle = 'CAMERA BLOCKED';
        } else if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
            userMessage = ' Camera access denied by browser. Click the camera icon in the address bar to allow, or check browser Settings > Privacy > Camera.';
            overlayTitle = 'CAMERA PERMISSION DENIED';
        } else if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
            userMessage = ' No camera device found. Please connect a camera and try again.';
            overlayTitle = 'NO CAMERA FOUND';
        } else if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
            userMessage = ' Camera is in use by another app (e.g. OBS Studio). Please close other camera apps and try again.';
            overlayTitle = 'CAMERA IN USE';
        } else if (error.name === 'OverconstrainedError') {
            userMessage = ' Camera does not support requested settings (' + (error.constraint || 'unknown') + ').';
            overlayTitle = 'CAMERA ERROR';
        } else {
            userMessage = ' Camera error [' + error.name + ']: ' + error.message;
            overlayTitle = 'CAMERA ERROR';
        }
        
        if (typeof showScanResultOverlay === 'function') {
            showScanResultOverlay(overlayType, overlayTitle, '', userMessage, 'Please allow camera access or select another camera.');
        }
        showScanMessage('danger', userMessage);
        
        AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
        
        if (AttendSync.Attendance.scanner.state.mediaStream) {
            try {
                var tracks = AttendSync.Attendance.scanner.state.mediaStream.getTracks();
                tracks.forEach(function(track) { track.stop(); });
                AttendSync.Attendance.scanner.state.mediaStream = null;
            } catch (e) {}
        }
        AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
        
        updateScannerStatus('CameraError');
        
        var prompt = document.getElementById('scanPrompt');
        if (prompt) prompt.textContent = userMessage;
    }
}

// ============================================
// NATIVE SCANNER (v3.0  uses BarcodeDetector + requestAnimationFrame)
// ============================================

async function startNativeScanner(stream, detector) {
    console.log(' [SCANNER-DIAG] startNativeScanner() called');
    console.log('   stream:', !!stream, 'tracks:', stream ? stream.getTracks().length : 0);
    console.log('   detector:', !!detector);
    
    var cameraPreview = document.getElementById('cameraPreview');
    console.log('   cameraPreview:', !!cameraPreview);
    if (!cameraPreview) {
        console.log(' Camera preview not ready, waiting...');
        setTimeout(function() { startNativeScanner(stream, detector); }, 300);
        return;
    }
    
    // Show camera container
    var cameraContainer = document.getElementById('cameraContainer');
    var placeholderContainer = document.getElementById('placeholderContainer');
    var scanArea = document.getElementById('scanArea');
    
    if (cameraContainer) {
        cameraContainer.style.display = 'block';
        cameraContainer.style.visibility = 'visible';
        cameraContainer.style.opacity = '1';
        cameraContainer.style.height = 'auto';
        cameraContainer.style.width = '100%';
        cameraContainer.style.position = 'relative';
        cameraContainer.style.minHeight = '';
    }
    if (placeholderContainer) {
        placeholderContainer.style.display = 'none';
        placeholderContainer.style.visibility = 'hidden';
        placeholderContainer.style.opacity = '0';
        placeholderContainer.style.height = '0';
        placeholderContainer.style.overflow = 'hidden';
        placeholderContainer.style.position = 'absolute';
        placeholderContainer.style.pointerEvents = 'none';
    }
    if (scanArea) {
        scanArea.classList.add('scanning');
        scanArea.style.padding = '0';
        scanArea.style.border = '2px solid var(--school-gold)';
    }
    
    cameraPreview.innerHTML = '';
    cameraPreview.style.display = 'block';
    cameraPreview.style.width = '100%';
    cameraPreview.style.minHeight = '';
    cameraPreview.style.background = '#111';
    cameraPreview.style.borderRadius = '8px';
    cameraPreview.style.overflow = 'hidden';
    cameraPreview.style.position = 'relative';
    
    // Create video element
    var video = document.createElement('video');
    video.setAttribute('playsinline', 'true');
    video.setAttribute('autoplay', 'true');
    video.muted = true;
    video.srcObject = stream;
    video.style.width = '100%';
    video.style.height = 'auto';
    video.style.objectFit = 'cover';
    video.style.borderRadius = '8px';
    video.style.display = 'block';
    cameraPreview.appendChild(video);
    
    console.log(' [SCANNER-DIAG] Native video element created, srcObject set:', !!video.srcObject);
    
    try {
        var playResult = await video.play();
        console.log(' [SCANNER-DIAG] Native video.play() resolved:', playResult);
    } catch (e) {
        console.error(' [SCANNER-DIAG] Native video.play() REJECTED:', e.name, e.message);
    }
    
    // Create hidden canvas for preprocessing
    var scanCanvas = document.createElement('canvas');
    scanCanvas.style.display = 'none';
    cameraPreview.appendChild(scanCanvas);
    
    AttendSync.Attendance.scanner.state.isScanning = true;
    AttendSync.Attendance.scanner.state.isCameraStarted = true;
    AttendSync.Attendance.scanner.state.isScannerDestroyed = false;
    AttendSync.Attendance.scanner.state.scanMode = 'native';
    
    // Verify the video stream is actually live
    var verifyResult = verifyVideoStream('native-after-start');
    if (!verifyResult.ok) {
        console.error(' [SCANNER-DIAG] Native scanner video verification FAILED:', verifyResult.reason);
        console.log(' [SCANNER-DIAG] Deferring status to "Camera Active"  will re-verify in 1s, 2s, 3s...');
        var statusLabelP = document.getElementById('scannerStatusLabel');
        if (statusLabelP) statusLabelP.textContent = 'Starting Camera...';
        var deviceStatusP = document.getElementById('scannerDeviceStatus');
        if (deviceStatusP) deviceStatusP.textContent = 'Initializing Camera...';
    } else {
        var deviceStatusOK = document.getElementById('scannerDeviceStatus');
        if (deviceStatusOK) deviceStatusOK.textContent = 'Camera Active (Fast)';
    }
    
    // Delayed re-verification
    [1000, 2000, 3000].forEach(function(delayMs) {
        setTimeout(function() {
            var recheck = verifyVideoStream('native-' + delayMs + 'ms');
            if (recheck.ok) {
                console.log(' [SCANNER-DIAG] Native video verified after ' + delayMs + 'ms delay');
                var statusLabel2 = document.getElementById('scannerStatusLabel');
                if (statusLabel2) statusLabel2.textContent = 'Scanning';
                var deviceStatus2 = document.getElementById('scannerDeviceStatus');
                if (deviceStatus2) deviceStatus2.textContent = 'Camera Active (Fast)';
                var scannerLine2 = document.getElementById('scannerLine');
                if (scannerLine2) scannerLine2.style.display = 'block';
            } else {
                console.log(' [SCANNER-DIAG] Native video still not verified after ' + delayMs + 'ms: ' + recheck.reason);
            }
        }, delayMs);
    });
    
    // Show detection mode
    var qualityEl = document.getElementById('detectionQuality');
    if (qualityEl) {
        qualityEl.textContent = 'FAST';
        qualityEl.className = 'detection-quality visible native';
        setTimeout(function() { qualityEl.classList.remove('visible'); }, 3000);
    }
    
    saveScannerState();
    
    // Update UI
    updateScannerStatus('Online');
    var statusLabel = document.getElementById('scannerStatusLabel');
    if (statusLabel) statusLabel.textContent = 'Scanning';
    var statusBadge = document.getElementById('scannerStatusBadge');
    if (statusBadge) statusBadge.className = 'scanner-status-badge online';
    var deviceStatus = document.getElementById('scannerDeviceStatus');
    if (deviceStatus) deviceStatus.textContent = 'Camera Active (Fast)';
    
    var scannerLine = document.getElementById('scannerLine');
    if (scannerLine) scannerLine.style.display = 'block';
    
    showScanMessage('success', ' Camera started. Scan QR code to record attendance.');
    var scanPrompt = document.getElementById('scanPrompt');
    if (scanPrompt) scanPrompt.textContent = ' Scanning QR codes...';
    
    updateCameraInfo();
    
    // Scan loop using requestAnimationFrame for efficiency
    var scanning = true;
    var scanCount = 0;
    
    function scanFrame() {
        if (!scanning || AttendSync.Attendance.scanner.state.isScannerDestroyed) return;
        
        if (video.readyState >= 2) {
            // Calculate scan region (centered 60% of frame)
            var vw = video.videoWidth || 640;
            var vh = video.videoHeight || 480;
            var rw = Math.floor(vw * 0.6);
            var rh = Math.floor(vh * 0.6);
            var rx = Math.floor((vw - rw) / 2);
            var ry = Math.floor((vh - rh) / 2);
            
            detector.detect(video).then(function(barcodes) {
                if (barcodes && barcodes.length > 0) {
                    for (var i = 0; i < barcodes.length; i++) {
                        var rawValue = barcodes[i].rawValue;
                        if (rawValue && rawValue.trim().length > 0) {
                            onScanSuccess(rawValue, null);
                            break;
                        }
                    }
                }
            }).catch(function(err) {
                // Ignore detection errors - called for every frame
            });
        }
        
        scanCount++;
        AttendSync.Attendance.scanner.state._nativeScanRaf = requestAnimationFrame(scanFrame);
    }
    
    // Start scanning after video is ready
    video.onloadeddata = function() {
        console.log(' Video ready, starting scan loop');
        scanFrame();
    };
    
    // If video is already playing
    if (video.readyState >= 2) {
        scanFrame();
    }
}

// ============================================
// START CAMERA SCANNER (html5-qrcode fallback  v3.0 with qrbox)
// ============================================

async function startCameraScanner() {
    console.log(' [SCANNER-DIAG] startCameraScanner() called');
    console.log('   isCameraStarted:', AttendSync.Attendance.scanner.state.isCameraStarted);
    console.log('   isScannerDestroyed:', AttendSync.Attendance.scanner.state.isScannerDestroyed);
    
    if (AttendSync.Attendance.scanner.state.isCameraStarted && !AttendSync.Attendance.scanner.state.isScannerDestroyed) {
        console.log('Camera already started');
        return;
    }
    
    if (AttendSync.Attendance.scanner.state.html5QrCode) {
        console.log(' Destroying existing Html5Qrcode instance...');
        try {
            await AttendSync.Attendance.scanner.state.html5QrCode.stop();
            await AttendSync.Attendance.scanner.state.html5QrCode.clear();
        } catch (e) {
            console.warn('Error clearing existing instance:', e);
        }
        AttendSync.Attendance.scanner.state.html5QrCode = null;
    }
    
    var cameraPreview = document.getElementById('cameraPreview');
    if (!cameraPreview) {
        console.log(' Camera preview not ready, waiting...');
        setTimeout(startCameraScanner, 300);
        return;
    }
    
    if (!AttendSync.Attendance.scanner.state.isPageLoaded) {
        console.log(' Page not fully loaded, waiting...');
        setTimeout(startCameraScanner, 300);
        return;
    }
    
    if (typeof Html5Qrcode === 'undefined') {
        console.error(' Html5Qrcode library not loaded!');
        showScanMessage('danger', ' QR library not loaded. Please refresh the page.');
        try {
            var script = document.createElement('script');
            script.src = 'js/vendor/html5-qrcode.min.js?v=2.3.8';
            document.head.appendChild(script);
            await new Promise(function(resolve) {
                script.onload = resolve;
                setTimeout(resolve, 5000);
            });
            console.log(' Html5Qrcode library loaded dynamically');
        } catch (e) {
            console.error('Failed to load Html5Qrcode:', e);
            showScanMessage('danger', ' Failed to load QR library. Please refresh the page.');
            return;
        }
    }
    
    var scanArea = document.getElementById('scanArea');
    var cameraContainer = document.getElementById('cameraContainer');
    var placeholderContainer = document.getElementById('placeholderContainer');
    
    console.log(' Showing camera container...');
    
    if (cameraContainer) {
        cameraContainer.style.display = 'block';
        cameraContainer.style.visibility = 'visible';
        cameraContainer.style.opacity = '1';
        cameraContainer.style.height = 'auto';
        cameraContainer.style.width = '100%';
        cameraContainer.style.position = 'relative';
        cameraContainer.style.minHeight = '';
    }
    
    if (placeholderContainer) {
        placeholderContainer.style.display = 'none';
        placeholderContainer.style.visibility = 'hidden';
        placeholderContainer.style.opacity = '0';
        placeholderContainer.style.height = '0';
        placeholderContainer.style.overflow = 'hidden';
        placeholderContainer.style.position = 'absolute';
        placeholderContainer.style.pointerEvents = 'none';
    }
    
    if (scanArea) {
        scanArea.classList.add('scanning');
        scanArea.style.padding = '0';
        scanArea.style.border = '2px solid var(--school-gold)';
    }
    
    cameraPreview.innerHTML = '';
    cameraPreview.style.display = 'block';
    cameraPreview.style.width = '100%';
    cameraPreview.style.minHeight = '';
    cameraPreview.style.background = '#111';
    cameraPreview.style.borderRadius = '8px';
    cameraPreview.style.overflow = 'hidden';
    cameraPreview.style.position = 'relative';
    
    AttendSync.Attendance.scanner.state.isScanning = true;
    AttendSync.Attendance.scanner.state.isCameraStarted = true;
    AttendSync.Attendance.scanner.state.isScannerDestroyed = false;
    AttendSync.Attendance.scanner.state.scanMode = 'html5qr';
    
    updateScannerStatus('Online');
    document.getElementById('scannerStatusLabel').textContent = 'Starting...';
    document.getElementById('scannerStatusBadge').className = 'scanner-status-badge online';
    document.getElementById('scannerDeviceStatus').textContent = 'Initializing Camera...';
    
    // Show detection mode
    var qualityEl = document.getElementById('detectionQuality');
    if (qualityEl) {
        qualityEl.textContent = 'STD';
        qualityEl.className = 'detection-quality visible fallback';
        setTimeout(function() { qualityEl.classList.remove('visible'); }, 3000);
    }
    
    saveScannerState();
    
    try {
        // Use reasonable defaults for qrbox since html5-qrcode will acquire its own stream
        var camWidth = 1280;
        var camHeight = 720;
        
        console.log(' Using default resolution for qrbox: ' + camWidth + 'x' + camHeight);
        
        // v3.0: Use qrbox to focus detection on center region
        // This improves speed and reliability by ignoring peripheral noise
        var scanRegionSize = Math.min(camWidth, camHeight);
        var qrboxW = Math.floor(scanRegionSize * 0.6);
        var qrboxH = Math.floor(scanRegionSize * 0.6);
        
        // Ensure minimum size for small QR codes
        qrboxW = Math.max(qrboxW, 250);
        qrboxH = Math.max(qrboxH, 250);
        
        var config = {
            fps: 20,
            qrbox: { width: qrboxW, height: qrboxH },
            aspectRatio: camWidth / camHeight,
            experimentalFeatures: {
                useBarCodeDetectorIfSupported: true
            },
            formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
            verbose: false
        };
        
        console.log(' Scanner config:', config);
        console.log(' Scan region:', qrboxW + 'x' + qrboxH);
        
        var cameraConfig;
        var deviceId = getSelectedDeviceId();

        if (deviceId && deviceId !== 'default' && deviceId !== '') {
            console.log(' Using specific device ID: ' + deviceId);
            cameraConfig = deviceId;
        } else {
            // Let html5-qrcode acquire its own stream via facingMode
            // NOTE: html5-qrcode accepts { facingMode: "string" } (ideal) or { facingMode: { exact: ... } }
            // Using plain string so getUserMedia treats it as ideal 
            // avoids OverconstrainedError on desktop webcams without rear camera.
            var preferredFacing = getPreferredFacingMode();
            console.log(' Using facingMode ' + preferredFacing + ' camera (ideal)');
            cameraConfig = { facingMode: preferredFacing };
        }
        
        AttendSync.Attendance.scanner.state.html5QrCode = new Html5Qrcode("cameraPreview");
        console.log(' Brand new Html5Qrcode instance created');
        console.log(' [SCANNER-DIAG] html5QrCode.start() cameraConfig:', JSON.stringify(cameraConfig));
        
        await AttendSync.Attendance.scanner.state.html5QrCode.start(
            cameraConfig,
            config,
            function(decodedText, decodedResult) {
                onScanSuccess(decodedText, decodedResult);
            },
            function(error) {
                // Ignore scan failures  called for every frame without QR
            }
        );
        
        console.log(' Camera scanner started successfully');
        
        var videoElement = document.querySelector('#cameraPreview video');
        if (videoElement) {
            videoElement.setAttribute('playsinline', 'true');
            videoElement.setAttribute('autoplay', 'true');
            videoElement.style.width = '100%';
            videoElement.style.height = 'auto';
            videoElement.style.objectFit = 'cover';
            videoElement.style.borderRadius = '8px';
            if (videoElement.srcObject) syncFacingModeFromStream(videoElement.srcObject);
            else updateSwitchCameraUI();
        } else {
            updateSwitchCameraUI();
        }

        // Verify the video stream is actually live
        var verifyResult = verifyVideoStream('html5qr-after-start');
        if (!verifyResult.ok) {
            console.error(' [SCANNER-DIAG] html5-qrcode video verification FAILED:', verifyResult.reason);
            console.log(' [SCANNER-DIAG] Deferring status to "Camera Active"  will re-verify in 1s, 2s, 3s...');
            document.getElementById('scannerStatusLabel').textContent = 'Starting Camera...';
            document.getElementById('scannerDeviceStatus').textContent = 'Initializing Camera...';
        } else {
            document.getElementById('scannerDeviceStatus').textContent = 'Camera Active';
        }
        
        // Delayed re-verification: videoWidth may not be > 0 until frames decode
        [1000, 2000, 3000].forEach(function(delayMs) {
            setTimeout(function() {
                var recheck = verifyVideoStream('html5qr-' + delayMs + 'ms');
                if (recheck.ok) {
                    console.log(' [SCANNER-DIAG] Video verified after ' + delayMs + 'ms delay');
                    document.getElementById('scannerStatusLabel').textContent = 'Scanning';
                    document.getElementById('scannerDeviceStatus').textContent = 'Camera Active';
                    var scannerLine2 = document.getElementById('scannerLine');
                    if (scannerLine2) scannerLine2.style.display = 'block';
                    var scanPrompt2 = document.getElementById('scanPrompt');
                    if (scanPrompt2) scanPrompt2.textContent = ' Scanning QR codes...';
                } else {
                    console.log(' [SCANNER-DIAG] Video still not verified after ' + delayMs + 'ms: ' + recheck.reason);
                }
            }, delayMs);
        });
        
        document.getElementById('scannerStatusLabel').textContent = 'Scanning';
        
        var deviceSelect = document.getElementById('cameraDeviceSelect');
        if (deviceSelect) {
            var selectedOption = deviceSelect.options[deviceSelect.selectedIndex];
            if (selectedOption) {
                document.getElementById('scannerDevice').textContent = selectedOption.text;
            }
        }
        
        updateCameraInfo();
        
        showScanMessage('success', ' Camera started. Scan QR code to record attendance.');
        document.getElementById('scanPrompt').textContent = ' Scanning QR codes...';
        
    } catch (error) {
        console.error(' Error starting camera scanner:', error);
        
        AttendSync.Attendance.scanner.state.isCameraStarted = false;
        AttendSync.Attendance.scanner.state.isScanning = false;
        AttendSync.Attendance.scanner.state.isScannerDestroyed = true;
        clearScannerState();
        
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
        
        var errorMessage = error.message || String(error) || 'Unknown error';
        if (errorMessage.includes('NotAllowedError') || errorMessage.includes('Permission denied') || errorMessage.includes('Permission denied')) {
            showScanMessage('danger', ' Camera access denied. Please allow camera access in browser settings and try again.');
        } else if (errorMessage.includes('NotFoundError') || errorMessage.includes('No camera') || errorMessage.includes('DevicesNotFoundError')) {
            showScanMessage('danger', ' No camera found. Please connect a camera and try again.');
        } else if (errorMessage.includes('NotReadableError') || errorMessage.includes('Could not start video source')) {
            showScanMessage('danger', ' Camera is in use by another application. Please close it and try again.');
        } else {
            showScanMessage('danger', ' Failed to start camera: ' + errorMessage);
        }
        
        updateScannerStatus('CameraError');
        
        if (AttendSync.Attendance.scanner.state.mediaStream) {
            try {
                var tracks = AttendSync.Attendance.scanner.state.mediaStream.getTracks();
                tracks.forEach(function(track) { track.stop(); });
                AttendSync.Attendance.scanner.state.mediaStream = null;
            } catch (e) {}
        }
        AttendSync.Attendance.scanner.state.isCameraStreamActive = false;
        
        if (AttendSync.Attendance.scanner.state.html5QrCode) {
            try {
                await AttendSync.Attendance.scanner.state.html5QrCode.clear();
            } catch (e) {}
            AttendSync.Attendance.scanner.state.html5QrCode = null;
        }
        
        updateScannerStatus('CameraError');
    }
}

// ============================================
// TORCH / ZOOM UI SETUP
// ============================================

function setupTorchUI(caps) {
    var torchBtn = document.getElementById('torchToggle');
    if (!torchBtn) return;
    
    if (caps.torch) {
        torchBtn.style.display = 'inline-flex';
        torchBtn.onclick = function(e) {
            e.preventDefault();
            toggleTorch();
        };
    } else {
        torchBtn.style.display = 'none';
    }
}

function setupZoomUI(caps) {
    var zoomContainer = document.getElementById('zoomControls');
    if (!zoomContainer) return;
    
    if (caps.zoom.supported && caps.zoom.max > caps.zoom.min) {
        zoomContainer.style.display = 'flex';
        
        var slider = document.getElementById('zoomSlider');
        var label = document.getElementById('zoomLabel');
        
        if (slider) {
            slider.min = caps.zoom.min;
            slider.max = caps.zoom.max;
            slider.step = caps.zoom.step;
            slider.value = caps.zoom.current;
            
            slider.oninput = function() {
                setZoom(parseFloat(this.value));
            };
        }
        
        if (label) {
            label.textContent = caps.zoom.current.toFixed(1) + 'x';
        }
    } else {
        zoomContainer.style.display = 'none';
    }
}

// ============================================
// CAMERA INFO UPDATE
// ============================================

function updateCameraInfo() {
    var deviceSelect = document.getElementById('cameraDeviceSelect');
    var selectedDevice = deviceSelect ? deviceSelect.options[deviceSelect.selectedIndex] : null;
    
    if (selectedDevice) {
        document.getElementById('scannerDevice').textContent = selectedDevice.text;
    }
    
    if (AttendSync.Attendance.scanner.state.html5QrCode) {
        try {
            var videoElement = document.querySelector('#cameraPreview video');
            if (videoElement) {
                var track = videoElement.srcObject?.getVideoTracks()[0];
                if (track) {
                    var settings = track.getSettings();
                    document.getElementById('scannerResolution').textContent = 
                        settings.width && settings.height ? settings.width + 'x' + settings.height : '--';
                }
            }
        } catch (e) {
            console.warn('Could not get camera info:', e);
        }
    }
}

// ============================================
// STOP SCANNER
// ============================================

async function stopScanner() {
    console.log(' Stopping scanner...');
    await destroyScanner();
    showScanMessage('info', 'Scanner stopped. Camera released.');
    console.log(' Scanner stopped completely - all resources released');
}

// ============================================
// QR PAYLOAD VALIDATION (v3.0)
// ============================================

/**
 * Validate that a decoded QR payload matches the AttendSync student ID format.
 * Student IDs are alphanumeric, 2-50 characters.
 * Rejects URLs, HTML, code snippets, and other non-ID payloads.
 *
 * @param {string} text - decoded QR text
 * @returns {object|null} { valid: bool, studentId: string, reason: string }
 */
function validateQRPayload(text) {
    if (!text || typeof text !== 'string') {
        return { valid: false, studentId: '', reason: 'empty' };
    }
    
    var trimmed = text.trim();
    if (trimmed.length === 0) {
        return { valid: false, studentId: '', reason: 'empty' };
    }

    // --- Try JSON payload first: {"student_id":"STU-...","type":"attendance"} ---
    // Real AttendSync QRs are plain IDs (STU-...), but generateStudentQR() creates JSON.
    // We support BOTH to stay compatible with any QR generated by the system.
    if (trimmed.charAt(0) === '{' && trimmed.charAt(trimmed.length - 1) === '}') {
        try {
            var obj = JSON.parse(trimmed);
            // Support both snake_case and camelCase
            var sid = obj.student_id || obj.studentId || obj.id || obj.lrn || '';
            if (typeof sid === 'string') sid = sid.trim();
            if (sid && sid.length >= 2 && sid.length <= 100 && /^[a-zA-Z0-9\-_.]+$/.test(sid)) {
                return { valid: true, studentId: sid, reason: 'json' };
            }
            // If JSON but no valid student_id, check if it's a guardian Telegram link object
            if (obj.type === 'attendance' && sid) {
                return { valid: true, studentId: sid, reason: 'json_attendance' };
            }
        } catch (e) {
            // Not valid JSON  fall through to plain ID checks
        }
    }

    // Length check for plain ID (allow up to 100 for long IDs)
    if (trimmed.length < 2 || trimmed.length > 100) {
        return { valid: false, studentId: trimmed, reason: 'length' };
    }
    
    // Reject guardian Telegram QR (https://t.me/...)  not a student attendance QR
    if (/^https?:\/\/t\.me\//i.test(trimmed) || /^https?:\/\/telegram/i.test(trimmed)) {
        return { valid: false, studentId: trimmed, reason: 'guardian_qr' };
    }
    // Reject other URLs / code
    if (/^(https?:|www\.|data:|blob:|file:)/i.test(trimmed)) {
        return { valid: false, studentId: trimmed, reason: 'url' };
    }
    if (/^(<|function|var |const |let )/.test(trimmed)) {
        return { valid: false, studentId: trimmed, reason: 'code' };
    }
    
    // Reject if contains spaces (student IDs don't have spaces)
    if (/\s/.test(trimmed)) {
        return { valid: false, studentId: trimmed, reason: 'contains_spaces' };
    }
    
    // Accept alphanumeric, hyphens, underscores, dots (common ID formats: STU-2026-000995)
    if (!/^[a-zA-Z0-9\-_.]+$/.test(trimmed)) {
        return { valid: false, studentId: trimmed, reason: 'invalid_chars' };
    }
    
    return { valid: true, studentId: trimmed, reason: 'plain' };
}

// ============================================
// QR SCAN SUCCESS CALLBACK (v3.0  with validation + fast lock)
// ============================================

function onScanSuccess(decodedText, decodedResult) {
    // Lock: prevent processing while a scan is in-flight
    if (AttendSync.Attendance.scanner.state.isProcessingScan) {
        console.log(' [QR-TRACE] Scan ignored  already processing');
        return;
    }
    
    // Note: Duplicate protection is ID-specific and handled in processScan (silent, no UI).
    // We intentionally do NOT block here for any QR, to allow immediate scan of next different student
    // even while overlay of previous is visible. Same QR held will be silently ignored in processScan.
    var now = Date.now();
    
    console.log(' [QR-TRACE] QR detected');
    console.log('    Decoded value:', decodedText);
    console.log('    Length:', decodedText ? decodedText.length : 0, '| First 100 chars:', decodedText ? decodedText.substring(0, 100) : '(empty)');
    console.log('    Sending attendance request...');
    
    // Show detection quality indicator
    var qualityEl = document.getElementById('detectionQuality');
    if (qualityEl) {
        var mode = AttendSync.Attendance.scanner.state.scanMode || 'html5qr';
        qualityEl.textContent = mode === 'native' ? 'FAST' : 'STD';
        qualityEl.className = 'detection-quality visible ' + (mode === 'native' ? 'native' : 'fallback');
        setTimeout(function() { qualityEl.classList.remove('visible'); }, 2000);
    }
    
    // Flash effect on scan area
    var scanArea = document.getElementById('scanArea');
    if (scanArea) {
        scanArea.classList.remove('scan-success');
        void scanArea.offsetWidth; // force reflow
        scanArea.classList.add('scan-success');
        setTimeout(function() { scanArea.classList.remove('scan-success'); }, 500);
    }
    
    // Validate the QR payload
    var validation = validateQRPayload(decodedText);
    if (!validation.valid) {
        // Silent debounce for same invalid QR held in front of camera (no spam)
        var nowInvalid = Date.now();
        // Use a short silent cooldown for invalid QRs (same raw text)
        var lastInvalid = AttendSync.Attendance.scanner.state._lastInvalidQr || '';
        var lastInvalidTime = AttendSync.Attendance.scanner.state._lastInvalidTime || 0;
        if (decodedText === lastInvalid && (nowInvalid - lastInvalidTime) < 3000) {
            console.log(' [QR-TRACE] Silent invalid duplicate ignored');
            return;
        }
        AttendSync.Attendance.scanner.state._lastInvalidQr = decodedText;
        AttendSync.Attendance.scanner.state._lastInvalidTime = nowInvalid;
        console.warn(' Invalid QR payload (' + validation.reason + '):', (validation.studentId || decodedText).substring(0, 50));
        var msg = 'Please scan an AttendSync student QR.';
        var title = 'INVALID QR CODE';
        if (validation.reason === 'guardian_qr') {
            msg = 'This is a Guardian Telegram QR, not a student attendance QR.';
            title = 'WRONG QR TYPE';
        } else if (validation.reason === 'length') {
            msg = 'QR code length invalid.';
        }
        if (typeof showScanResultOverlay === 'function') {
            showScanResultOverlay('danger', title, '', 'This QR code is not recognized by AttendSync.', msg);
        }
        showScanMessage('warning', ' Invalid QR code. ' + msg);
        if (navigator.vibrate) navigator.vibrate(100);
        return;
    }
    
    var studentId = validation.studentId;
    
    // Do NOT vibrate here  let processScan handle single vibration after duplicate check
    // This prevents repeated vibration when same QR remains in camera
    processScan(studentId);
}

function onScanError(error) {
    // Ignore - called for every frame without a detected QR
}

window.getPreferredFacingMode = getPreferredFacingMode;
window.setPreferredFacingMode = setPreferredFacingMode;
window.updateSwitchCameraUI = updateSwitchCameraUI;
window.switchCameraFacing = switchCameraFacing;

// Ensure camera tracks are released when leaving/navigating away/closing the scanner.
(function registerScannerLifecycleCleanup() {
    if (window.__attendsyncScannerLifecycleCleanup) return;
    window.__attendsyncScannerLifecycleCleanup = true;
    function stopTracksNow() {
        try {
            var root = window.AttendSync && AttendSync.Attendance && AttendSync.Attendance.scanner;
            var state = root && root.state;
            if (state && state._nativeScanRaf) { try { cancelAnimationFrame(state._nativeScanRaf); } catch (e) {} state._nativeScanRaf = null; }
            if (state && state.mediaStream && state.mediaStream.getTracks) {
                state.mediaStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
                state.mediaStream = null;
            }
            var v = document.querySelector('#cameraPreview video');
            if (v && v.srcObject && v.srcObject.getTracks) {
                v.srcObject.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
                v.srcObject = null;
            }
            if (state && state.html5QrCode && typeof state.html5QrCode.stop === 'function') {
                try { state.html5QrCode.stop().catch(function () {}); } catch (e) {}
            }
            if (state) { state.isCameraStreamActive = false; state.isCameraStarted = false; state.isScanning = false; }
        } catch (e) {}
    }
    window.addEventListener('pagehide', function () { stopTracksNow(); try { if (typeof destroyScanner === 'function') destroyScanner(); } catch (e) {} }, { capture: true });
    window.addEventListener('beforeunload', function () { stopTracksNow(); }, { capture: true });
    // SPA/tab navigation: if scanner UI is removed or explicitly hidden, release camera.
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
            try {
                var scanSection = document.getElementById('scannerSection') || document.getElementById('qrScanner') || document.getElementById('attendanceScanner');
                if (scanSection && scanSection.offsetParent === null) stopTracksNow();
            } catch (e) {}
        }
    });
})();
