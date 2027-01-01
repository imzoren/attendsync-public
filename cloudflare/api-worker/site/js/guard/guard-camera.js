// guard-camera.js  v3.0 (matching admin scanner improvements)

function traceGuardVideoChain(label) {
    label = label || 'guard-trace';
    console.log('');
    console.log('');
    console.log(' [GUARD-VIDEO-TRACE] ' + label + '  FULL CHAIN DIAGNOSTIC');
    console.log('');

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
            cssWidth: getComputedStyle(v).width,
            cssHeight: getComputedStyle(v).height
        });
    });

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
        console.log('   video.readyState:', scannerVideo.readyState);
        console.log('   video.paused:', scannerVideo.paused);
        console.log('   video.currentTime:', scannerVideo.currentTime);
        console.log('   video.autoplay:', scannerVideo.autoplay);
        console.log('   video.muted:', scannerVideo.muted);
        console.log('   video.clientWidth:', scannerVideo.clientWidth);
        console.log('   video.clientHeight:', scannerVideo.clientHeight);

        var cs = getComputedStyle(scannerVideo);
        console.log('   CSS display:', cs.display, 'visibility:', cs.visibility, 'opacity:', cs.opacity);
        console.log('   CSS width:', cs.width, 'height:', cs.height);
        console.log('   CSS position:', cs.position, 'zIndex:', cs.zIndex);

        if (scannerVideo.paused && stream && stream.active && track && track.readyState === 'live') {
            console.log('    Video is PAUSED but stream is LIVE  attempting play()...');
            scannerVideo.play().then(function() {
                console.log('    play() resolved');
            }).catch(function(e) {
                console.error('    play() rejected:', e.name, e.message);
            });
        }

        if (stream && stream.active && track && track.readyState === 'live' && scannerVideo.videoWidth === 0) {
            console.log('    Track LIVE but videoWidth=0  attempting canvas drawImage...');
            try {
                var testCanvas = document.createElement('canvas');
                testCanvas.width = 640;
                testCanvas.height = 480;
                var testCtx = testCanvas.getContext('2d');
                testCtx.drawImage(scannerVideo, 0, 0, 640, 480);
                var imageData = testCtx.getImageData(0, 0, 640, 480);
                var nonBlack = 0;
                for (var p = 0; p < imageData.data.length; p += 16) {
                    if (imageData.data[p] > 10 || imageData.data[p+1] > 10 || imageData.data[p+2] > 10) {
                        nonBlack++;
                    }
                }
                console.log('   Canvas drawImage: non-black pixels = ' + nonBlack + ' / ' + (640*480/4));
                console.log('   After drawImage  videoWidth:', scannerVideo.videoWidth, 'videoHeight:', scannerVideo.videoHeight);
            } catch (e) {
                console.error('   Canvas drawImage failed:', e.message);
            }
        }
    }

    console.log('');
    console.log(' Container states:');
    ['cameraPreview', 'cameraPlaceholder'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) {
            var s = getComputedStyle(el);
            console.log('   #' + id + ': display=' + s.display + ' visibility=' + s.visibility + ' opacity=' + s.opacity + ' w=' + s.width + ' h=' + s.height + ' position=' + s.position);
        } else {
            console.log('   #' + id + ': NOT FOUND');
        }
    });

    console.log('');
    console.log(' Guard scanner state:');
    var state = window.AttendSync && window.AttendSync.Guard && window.AttendSync.Guard.scanner && window.AttendSync.Guard.scanner.state;
    if (state) {
        console.log('   isCameraStarted:', state.isCameraStarted);
        console.log('   isScanning:', state.isScanning);
        console.log('   html5QrCode:', !!state.html5QrCode);
        console.log('   mediaStream:', !!state.mediaStream);
    }

    console.log('');
    console.log('');
}

function verifyGuardVideoStream(label) {
    label = label || 'guard';
    var result = { ok: false, reason: '' };
    
    var video = document.querySelector('#cameraPreview video');
    if (!video) {
        result.reason = 'NO VIDEO ELEMENT in #cameraPreview';
        console.log(' [GUARD-VIDEO-VERIFY] ' + label + ': ' + result.reason);
        traceGuardVideoChain(label);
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
    
    console.log((result.ok ? '' : '') + ' [GUARD-VIDEO-VERIFY] ' + label + ': ' + result.reason);
    if (!result.ok) {
        traceGuardVideoChain(label);
    }
    return result;
}

async function enumerateGuardDevices() {
    console.log(' [GUARD-DIAG] enumerateGuardDevices() called');
    console.log('   URL:', window.location.href);
    console.log('   isSecureContext:', window.isSecureContext);
    console.log('   navigator.mediaDevices:', !!navigator.mediaDevices);
    
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        console.warn(' navigator.mediaDevices.enumerateDevices not available.');
        showGuardNotification(' Camera not available. Please use HTTPS or localhost.', 'warning');
        return [];
    }
    
    try {
        var devices = await navigator.mediaDevices.enumerateDevices();
        var videoDevices = devices.filter(function(device) { return device.kind === 'videoinput'; });
        
        console.log(' Found ' + videoDevices.length + ' video devices');
        AttendSync.Guard.scanner.state.availableDevices = videoDevices;
        return videoDevices;
        
    } catch (error) {
        console.warn(' Could not enumerate devices:', error);
        showGuardNotification(' Camera access denied: ' + error.message, 'error');
        return [];
    }
}

function setupGuardCamera() {
    var toggleBtn = document.getElementById('toggleCameraBtn');
    if (toggleBtn) {
        toggleBtn.addEventListener('click', function() {
            if (AttendSync.Guard.scanner.state.isCameraStarted) {
                stopGuardCameraScanner();
            } else {
                startGuardCameraScanner();
            }
        });
    }

    var switchBtn = document.getElementById('switchCameraBtn');
    if (switchBtn && !switchBtn._switchBound) {
        switchBtn._switchBound = true;
        switchBtn.addEventListener('click', function(e) {
            e.preventDefault();
            switchGuardCameraFacing();
        });
    }
    updateGuardSwitchCameraUI();
}

function getGuardPreferredFacingMode() {
    try {
        var s = window.AttendSync && window.AttendSync.Guard && window.AttendSync.Guard.scanner && window.AttendSync.Guard.scanner.state;
        if (s && (s.facingMode === 'user' || s.facingMode === 'environment')) return s.facingMode;
    } catch (e) {}
    return 'environment';
}

function updateGuardSwitchCameraUI() {
    var btn = document.getElementById('switchCameraBtn');
    if (!btn) return;
    var facing = getGuardPreferredFacingMode();
    var currentText = facing === 'user' ? 'Front Camera' : 'Back Camera';
    var nextText = facing === 'user' ? 'back' : 'front';
    var label = document.getElementById('switchCameraLabel');
    if (label) label.textContent = currentText;
    btn.title = 'Switch to ' + nextText + ' camera';
    btn.setAttribute('aria-label', 'Switch to ' + nextText + ' camera');
    btn.setAttribute('data-facing', facing);
}

function stopGuardScannerInstanceOnly() {
    var h5 = AttendSync.Guard.scanner.state.html5QrCode;
    AttendSync.Guard.scanner.state.html5QrCode = null;
    var release = function() {
        try {
            var cameraPreview = document.getElementById('cameraPreview');
            if (cameraPreview) {
                var videoElement = cameraPreview.querySelector('video');
                if (videoElement && videoElement.srcObject) {
                    videoElement.srcObject.getTracks().forEach(function(track) { track.stop(); });
                    videoElement.srcObject = null;
                }
            }
        } catch (e) {
            console.warn('Could not release stream during switch:', e);
        }
    };
    if (!h5) {
        release();
        return Promise.resolve();
    }
    return Promise.resolve()
        .then(function() { return h5.stop(); })
        .catch(function(e) { console.warn('Html5Qrcode.stop during switch:', e); })
        .then(function() { return h5.clear(); })
        .catch(function(e) { console.warn('Html5Qrcode.clear during switch:', e); })
        .then(release);
}

function switchGuardCameraFacing() {
    var state = AttendSync.Guard.scanner.state;
    if (state._isSwitchingFacing) {
        console.log(' Guard camera switch already in progress');
        return Promise.resolve();
    }

    var prev = getGuardPreferredFacingMode();
    var next = prev === 'user' ? 'environment' : 'user';

    if (!state.isCameraStarted) {
        state.facingMode = next;
        updateGuardSwitchCameraUI();
        return Promise.resolve();
    }

    state._isSwitchingFacing = true;
    state._switchPrevFacing = prev;
    console.log(' Switching guard camera:', prev, '', next);

    state.isCameraStarted = false;
    state.isScanning = true;

    return stopGuardScannerInstanceOnly().then(function() {
        state.facingMode = next;
        updateGuardSwitchCameraUI();
        startGuardCameraScanner();
    });
}

function startGuardCameraScanner() {
    console.log(' [GUARD-DIAG] startGuardCameraScanner() called');
    console.log('   isCameraStarted:', AttendSync.Guard.scanner.state.isCameraStarted);
    console.log('   isPageLoaded:', AttendSync.Guard.scanner.state.isPageLoaded);
    console.log('   Html5Qrcode available:', typeof Html5Qrcode !== 'undefined');
    
    if (AttendSync.Guard.scanner.state.isCameraStarted) {
        console.log('Camera already started');
        return;
    }
    
    var cameraPreview = document.getElementById('cameraPreview');
    if (!cameraPreview) {
        console.log(' Camera preview not ready, waiting...');
        setTimeout(startGuardCameraScanner, 300);
        return;
    }
    
    if (!AttendSync.Guard.scanner.state.isPageLoaded) {
        console.log(' Page not fully loaded, waiting...');
        setTimeout(startGuardCameraScanner, 300);
        return;
    }
    
    if (typeof Html5Qrcode === 'undefined') {
        console.error(' Html5Qrcode library not loaded!');
        showGuardNotification(' QR library not loaded. Please refresh the page.', 'error');
        try {
            var script = document.createElement('script');
            script.src = '../js/vendor/html5-qrcode.min.js?v=2.3.8';
            document.head.appendChild(script);
            script.onload = function() {
                console.log(' Html5Qrcode library loaded dynamically');
                startGuardCameraScanner();
            };
        } catch (e) {
            console.error('Failed to load Html5Qrcode:', e);
            showGuardNotification(' Failed to load QR library. Please refresh the page.', 'error');
            return;
        }
        return;
    }
    
    var placeholder = document.getElementById('cameraPlaceholder');
    var toggleBtn = document.getElementById('toggleCameraBtn');
    var statusIndicator = document.getElementById('cameraStatusIndicator');
    var statusText = document.getElementById('cameraStatusText');
    
    console.log(' Showing guard camera...');
    
    if (placeholder) {
        placeholder.style.display = 'none';
    }
    
    cameraPreview.style.display = 'block';
    cameraPreview.style.width = '100%';
    cameraPreview.style.minHeight = '';
    cameraPreview.style.background = '#0a0a12';
    cameraPreview.style.position = 'relative';
    cameraPreview.style.overflow = 'hidden';
    cameraPreview.innerHTML = '';
    var previewStage = document.getElementById('guardPreviewStage');
    if (previewStage) previewStage.classList.add('camera-live');
    
    if (statusIndicator) {
        statusIndicator.className = 'status-dot online';
    }
    if (statusText) {
        statusText.textContent = 'Starting...';
    }
    
    AttendSync.Guard.scanner.state.isScanning = true;
    AttendSync.Guard.scanner.state.isCameraStarted = true;
    
    saveGuardScannerState();
    
    try {
        if (AttendSync.Guard.scanner.state.html5QrCode) {
            var existingH5 = AttendSync.Guard.scanner.state.html5QrCode;
            AttendSync.Guard.scanner.state.html5QrCode = null;
            try {
                var stopResult = existingH5.stop();
                if (stopResult && typeof stopResult.then === 'function') {
                    stopResult.then(function() {
                        try { existingH5.clear(); } catch (e) {}
                    }).catch(function() {});
                } else {
                    existingH5.clear();
                }
            } catch (e) {
                console.warn('Error clearing existing instance:', e);
            }
        }

        AttendSync.Guard.scanner.state.html5QrCode = new Html5Qrcode("cameraPreview");
        console.log(' Html5Qrcode instance created');
        
        // v3.0: Higher fps + qrbox for focused detection
        var config = {
            fps: 20,
            qrbox: { width: 300, height: 300 },
            aspectRatio: 1.0,
            experimentalFeatures: {
                useBarCodeDetectorIfSupported: true
            },
            formatsToSupport: [ Html5QrcodeSupportedFormats.QR_CODE ],
            verbose: false
        };
        
        var cameraConfig = { facingMode: getGuardPreferredFacingMode() };
        
        console.log(' Camera config:', cameraConfig);
        console.log(' Scanner config:', config);
        
        AttendSync.Guard.scanner.state.html5QrCode.start(
            cameraConfig,
            config,
            function(decodedText, decodedResult) {
                onGuardScanSuccess(decodedText, decodedResult);
            },
            function(error) {
                // Ignore for performance
            }
        )
        .then(function() {
            console.log(' Guard camera scanner started successfully');
            
            var videoElement = cameraPreview.querySelector('video');
            if (videoElement) {
                console.log(' Video element found:', videoElement);
                videoElement.setAttribute('playsinline', 'true');
                videoElement.setAttribute('autoplay', 'true');
                videoElement.style.display = 'block';
                videoElement.style.width = '100%';
                videoElement.style.height = '100%';
                videoElement.style.objectFit = 'cover';
                videoElement.style.minHeight = '';
            }
            
            var verifyResult = verifyGuardVideoStream('guard-after-start');
            if (!verifyResult.ok) {
                console.error(' [GUARD-DIAG] Guard video verification FAILED:', verifyResult.reason);
                console.log(' [GUARD-DIAG] Deferring status  will re-verify in 1s, 2s, 3s...');
                if (statusText) statusText.textContent = 'Starting...';
            } else {
                if (statusText) statusText.textContent = 'Online';
            }
            
            // Delayed re-verification
            [1000, 2000, 3000].forEach(function(delayMs) {
                setTimeout(function() {
                    var recheck = verifyGuardVideoStream('guard-' + delayMs + 'ms');
                    if (recheck.ok) {
                        console.log(' [GUARD-DIAG] Video verified after ' + delayMs + 'ms delay');
                        if (statusText) statusText.textContent = 'Online';
                    } else {
                        console.log(' [GUARD-DIAG] Video still not verified after ' + delayMs + 'ms: ' + recheck.reason);
                    }
                }, delayMs);
            });
            
            if (toggleBtn) {
                toggleBtn.innerHTML = '<i class="bi bi-camera-video-off"></i> Stop Camera';
                toggleBtn.style.background = '#ef4444';
                toggleBtn.style.color = 'white';
            }

            if (AttendSync.Guard.scanner.state._isSwitchingFacing) {
                AttendSync.Guard.scanner.state._isSwitchingFacing = false;
                AttendSync.Guard.scanner.state._switchPrevFacing = null;
                showGuardNotification(' Switched to ' + (getGuardPreferredFacingMode() === 'user' ? 'front' : 'back') + ' camera.', 'success');
            } else {
                showGuardNotification(' Camera started. Scan QR code to record attendance.', 'success');
            }
            updateGuardSwitchCameraUI();
        })
        .catch(function(error) {
            console.error(' Error starting QR scanner:', error);
            handleGuardCameraError(error);
        });
        
    } catch (error) {
        console.error(' Error creating QR scanner:', error);
        handleGuardCameraError(error);
    }
}

function handleGuardCameraError(error) {
    console.log(' [GUARD-DIAG] handleGuardCameraError:', error.name, error.message);
    if (error.constraint) console.log('   Failed constraint:', error.constraint);

    var state = AttendSync.Guard.scanner.state;

    // Switch failed: restore previous facing and restart  do not kill a previously working camera UI path
    if (state._isSwitchingFacing) {
        state._isSwitchingFacing = false;
        var prevFacing = state._switchPrevFacing || 'environment';
        state._switchPrevFacing = null;
        state.facingMode = prevFacing;
        updateGuardSwitchCameraUI();
        showGuardNotification(' Requested camera unavailable  kept ' + (prevFacing === 'user' ? 'front' : 'back') + ' camera.', 'warning');
        state.isCameraStarted = false;
        startGuardCameraScanner();
        return;
    }

    state.isCameraStarted = false;
    state.isScanning = false;
    clearGuardScannerState();
    
    var placeholder = document.getElementById('cameraPlaceholder');
    var toggleBtn = document.getElementById('toggleCameraBtn');
    var statusIndicator = document.getElementById('cameraStatusIndicator');
    var statusText = document.getElementById('cameraStatusText');
    var cameraPreview = document.getElementById('cameraPreview');
    
    if (cameraPreview) {
        cameraPreview.style.display = 'none';
        cameraPreview.innerHTML = '';
    }
    var previewStage = document.getElementById('guardPreviewStage');
    if (previewStage) previewStage.classList.remove('camera-live');
    if (placeholder) {
        placeholder.style.display = 'flex';
    }
    
    if (statusIndicator) {
        statusIndicator.className = 'status-dot offline';
    }
    if (statusText) {
        statusText.textContent = 'Offline';
    }
    
    if (toggleBtn) {
        toggleBtn.innerHTML = '<i class="bi bi-camera-video"></i> Start Camera';
        toggleBtn.style.background = '';
        toggleBtn.style.color = '';
    }
    
    var errorMessage = error.message || 'Unknown error';
    if (errorMessage.includes('NotAllowedError') || errorMessage.includes('Permission denied')) {
        showGuardNotification(' Camera access denied. Please allow camera access in browser settings.', 'error');
    } else if (errorMessage.includes('NotFoundError') || errorMessage.includes('No camera')) {
        showGuardNotification(' No camera found. Please connect a camera and refresh.', 'error');
    } else {
        showGuardNotification(' Failed to start camera: ' + errorMessage, 'error');
    }
}

function stopGuardCameraScanner() {
    console.log(' Stopping guard camera scanner...');
    
    AttendSync.Guard.scanner.state.isScanning = false;
    AttendSync.Guard.scanner.state.lastScannedId = null;
    AttendSync.Guard.scanner.state.lastScanTime = 0;
    
    clearGuardScannerState();
    
    var stopH5 = AttendSync.Guard.scanner.state.html5QrCode;
    if (stopH5 && AttendSync.Guard.scanner.state.isCameraStarted) {
        AttendSync.Guard.scanner.state.html5QrCode = null;
        try {
            Promise.resolve(stopH5.stop())
                .then(function() { try { return stopH5.clear(); } catch (e) {} })
                .catch(function(error) { console.warn('Error stopping Html5Qrcode:', error); })
                .then(function() {
                    // Clear only after html5-qrcode owns completion, so its own
                    // child removal does not race with an emptied container.
                    var cp = document.getElementById('cameraPreview');
                    if (cp && !AttendSync.Guard.scanner.state.isCameraStarted) cp.innerHTML = '';
                });
            console.log(' Html5Qrcode stopped');
        } catch (error) {
            console.warn('Error stopping Html5Qrcode:', error);
        }
    } else if (stopH5) {
        AttendSync.Guard.scanner.state.html5QrCode = null;
    }
    
    try {
        var cameraPreview = document.getElementById('cameraPreview');
        if (cameraPreview) {
            var videoElement = cameraPreview.querySelector('video');
            if (videoElement && videoElement.srcObject) {
                var tracks = videoElement.srcObject.getTracks();
                tracks.forEach(function(track) { track.stop(); });
                videoElement.srcObject = null;
                console.log(' MediaStream released');
            }
        }
    } catch (e) {
        console.warn('Could not release media stream:', e);
    }
    
    AttendSync.Guard.scanner.state.isCameraStarted = false;
    
    var placeholder = document.getElementById('cameraPlaceholder');
    var toggleBtn = document.getElementById('toggleCameraBtn');
    var statusIndicator = document.getElementById('cameraStatusIndicator');
    var statusText = document.getElementById('cameraStatusText');
    var cameraPreview = document.getElementById('cameraPreview');
    
    if (cameraPreview) {
        cameraPreview.style.display = 'none';
    }
    var previewStage = document.getElementById('guardPreviewStage');
    if (previewStage) previewStage.classList.remove('camera-live');
    if (placeholder) {
        placeholder.style.display = 'flex';
    }
    
    if (statusIndicator) {
        statusIndicator.className = 'status-dot offline';
    }
    if (statusText) {
        statusText.textContent = 'Offline';
    }
    
    if (toggleBtn) {
        toggleBtn.innerHTML = '<i class="bi bi-camera-video"></i> Start Camera';
        toggleBtn.style.background = '';
        toggleBtn.style.color = '';
    }
    
    showGuardNotification(' Camera stopped.', 'info');
    console.log(' Guard camera stopped completely');
}

function onGuardScanSuccess(decodedText, decodedResult, source) {
    if (AttendSync.Guard.scanner.state.isProcessingScan) return;
    
    // v3.0: Fast cooldown (1.5s)
    var now = Date.now();
    if (now - AttendSync.Guard.scanner.state.lastScanTime < 1500) return;
    
    console.log(' QR Code detected:', decodedText ? decodedText.substring(0, 50) : '(empty)');
    
    // Validate payload
    var studentId = decodedText ? decodedText.trim() : '';
    if (!studentId || studentId.length < 2 || studentId.length > 50) {
        console.warn(' Invalid QR payload length:', studentId.length);
        showGuardNotification(' Invalid QR code.', 'warning');
        return;
    }
    
    // Reject obvious non-student-ID patterns
    if (/^(https?:|www\.|<|{|function|var |const |let )/i.test(studentId)) {
        console.warn(' QR payload is not a student ID:', studentId.substring(0, 30));
        showGuardNotification(' Invalid QR code. Please scan an AttendSync student QR.', 'warning');
        return;
    }
    
    // Update cooldown
    AttendSync.Guard.scanner.state.lastScanTime = now;
    AttendSync.Guard.scanner.state.lastScannedId = studentId;
    
    processGuardScan(studentId, source || 'guard_camera');
}

// ============================================
// Manual / USB-wedge scanning (stabilization 2026-12-15)
// The Guard page previously had NO non-camera input: if the camera failed
// (glare, damage, permission), the gate could not record attendance.
// - Visible manual field: type/paste a Student ID, press Enter or Scan.
// - USB keyboard-wedge scanners: rapid keystrokes ending in Enter are
//   captured globally (outside form fields) and submitted the same way.
// Both paths reuse onGuardScanSuccess validation/cooldown + processGuardScan
// duplicate protection; only the scanner_source differs for auditability.
// ============================================
function initGuardManualScan() {
    var form = document.getElementById('guardManualScanForm');
    var input = document.getElementById('guardManualQrInput');
    if (!form || !input || form.dataset.manualWired === '1') return;
    form.dataset.manualWired = '1';

    function submitManual(value) {
        var v = String(value || '').trim();
        if (!v) return;
        onGuardScanSuccess(v, null, 'guard_manual');
        input.value = '';
        input.focus();
    }
    form.addEventListener('submit', function (e) {
        e.preventDefault();
        submitManual(input.value);
    });

    // USB wedge capture: bursts of fast keystrokes terminated by Enter,
    // while focus is NOT in a form field (manual field handles its own).
    var burst = '';
    var burstLast = 0;
    document.addEventListener('keydown', function (e) {
        var t = e.target;
        var tag = t && t.tagName ? String(t.tagName).toUpperCase() : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) { burst = ''; return; }
        var now = Date.now();
        if (e.key === 'Enter') {
            if (burst.length >= 4 && (now - burstLast) < 500) {
                e.preventDefault();
                submitManual(burst);
            }
            burst = '';
            return;
        }
        if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (now - burstLast > 120) burst = ''; // slow typing is not a wedge scan
            burst += e.key;
            burstLast = now;
        }
    });
}

function onGuardScanError(error) {
    // Ignore - called for every frame
}

window.verifyGuardVideoStream = verifyGuardVideoStream;
window.traceGuardVideoChain = traceGuardVideoChain;
window.switchGuardCameraFacing = switchGuardCameraFacing;
window.updateGuardSwitchCameraUI = updateGuardSwitchCameraUI;
