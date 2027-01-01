// ============================================
// LIVE STUDENT QR CODE GENERATOR
// ============================================

window.AttendSync = window.AttendSync || {};
window.AttendSync.Students = window.AttendSync.Students || {};
var AttendSync = window.AttendSync;

var liveQRTimeout = null;

// Monotonic counters used to discard stale async preview responses. Each render
// increments its counter; a response whose sequence is no longer current is
// dropped, so a slow earlier peek cannot overwrite a newer render.
var liveQRPeekSeq = 0;
var liveGuardianQRPeekSeq = 0;

function initLiveQR() {
    console.log(' Initializing Live Student QR Generator...');
    
    var schoolId = document.getElementById('school_id');
    var firstName = document.getElementById('first_name');
    var lastName = document.getElementById('last_name');
    var middleName = document.getElementById('middle_name');
    
    if (schoolId) {
        schoolId.addEventListener('input', function() {
            debounceLiveQR();
        });
    }
    
    if (firstName) {
        firstName.addEventListener('input', function() {
            debounceLiveQR();
        });
    }
    
    if (lastName) {
        lastName.addEventListener('input', function() {
            debounceLiveQR();
        });
    }
    
    if (middleName) {
        middleName.addEventListener('input', function() {
            debounceLiveQR();
        });
    }
    
    var qrStudentIdDisplay = document.getElementById('qrStudentIdDisplay');
    if (qrStudentIdDisplay) {
        var observer = new MutationObserver(function() {
            debounceLiveQR();
        });
        observer.observe(qrStudentIdDisplay, { childList: true, characterData: true, subtree: true });
    }
    
    var qrStudentNameDisplay = document.getElementById('qrStudentNameDisplay');
    if (qrStudentNameDisplay) {
        var observer2 = new MutationObserver(function() {
            debounceLiveQR();
        });
        observer2.observe(qrStudentNameDisplay, { childList: true, characterData: true, subtree: true });
    }
}

function debounceLiveQR() {
    clearTimeout(liveQRTimeout);
    liveQRTimeout = setTimeout(function() {
        generateLiveQR();
    }, 300);
}

function generateLiveQR() {
    var schoolId = document.getElementById('school_id')?.value || '';
    var firstName = document.getElementById('first_name')?.value || '';
    var lastName = document.getElementById('last_name')?.value || '';
    var studentId = document.getElementById('qrStudentIdDisplay')?.textContent || '---';
    var studentName = document.getElementById('qrStudentNameDisplay')?.textContent || 'Student Name';
    
    var hasData = schoolId.trim() !== '' || firstName.trim() !== '' || lastName.trim() !== '';
    
    var qrImage = document.getElementById('liveQRImage');
    var qrPlaceholder = document.getElementById('liveQRPlaceholder');
    var qrReady = document.getElementById('liveQRReady');
    var qrWaiting = document.getElementById('liveQRWaiting');
    var liveStudentName = document.getElementById('liveStudentName');
    var liveStudentIdValue = document.getElementById('liveStudentIdValue');
    var liveSchoolIdValue = document.getElementById('liveSchoolIdValue');
    var qrWrapper = document.getElementById('liveQRWrapper');
    
    if (liveStudentName) {
        liveStudentName.textContent = studentName !== 'Student Name' ? studentName : 'Enter student details';
        liveStudentName.style.color = studentName !== 'Student Name' ? '#1a1a1a' : '#adb5bd';
    }
    if (liveStudentIdValue) {
        liveStudentIdValue.textContent = studentId !== '---' ? studentId : '---';
    }
    if (liveSchoolIdValue) {
        liveSchoolIdValue.textContent = schoolId || '---';
    }
    
    if (!hasData) {
        if (window._guardianQRGenerated) return;
        if (qrImage) qrImage.style.display = 'none';
        if (qrPlaceholder) { qrPlaceholder.style.display = 'flex'; qrPlaceholder.innerHTML = '<i class="bi bi-qr-code" style="font-size: 5rem;"></i><p class="text-muted small mt-2 mb-0">Enter details</p>'; }
        if (qrReady) qrReady.style.display = 'none';
        if (qrWaiting) qrWaiting.style.display = 'inline-block';
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#e9ecef';
            qrWrapper.style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)';
        }
        return;
    }
    
    if (qrPlaceholder) {
        qrPlaceholder.innerHTML = `
            <div class="spinner-border text-primary" style="width: 2rem; height: 2rem;" role="status">
                <span class="visually-hidden">Loading...</span>
            </div>
            <p class="text-muted small mt-2 mb-0">Generating QR...</p>
        `;
    }
    
    // The preview is rendered by the SAME authenticated backend endpoint that
    // persists the QR when the form is submitted. It used to point at a
    // third-party QR API with a different payload, which (a) sent the student
    // name and school id to an external service, (b) encoded content that is
    // never what gets saved, and (c) always showed a healthy "QR Ready" badge
    // even when the server-side QR pipeline used on submit was failing.
    var backendUrl = window.APP ? window.APP.BACKEND : '../backend/';

    // The student id is allocated server-side on submit, so the preview must ask
    // the server which id the save will actually use. It previously encoded the
    // school_id, meaning the QR shown while filling the form was never the QR
    // that got saved. ?peek_student_id allocates nothing and returns the exact
    // canonical value attendsyncAllocateStudentId() hands to the save path.
    //
    // Deliberately async: this runs on every preview refresh, and a synchronous
    // XHR here would freeze the UI thread (and is deprecated on the main thread).
    // Until the id arrives we show the waiting state rather than guessing.
    function renderPreview(previewKey) {
        if (!/^[A-Za-z0-9_\-]{1,64}$/.test(previewKey)) {
            // No stable id yet: keep the placeholder rather than fabricate a QR.
            if (qrImage) qrImage.style.display = 'none';
            if (qrPlaceholder) qrPlaceholder.style.display = 'flex';
            if (qrReady) qrReady.style.display = 'none';
            if (qrWaiting) qrWaiting.style.display = 'inline-block';
            if (qrWrapper) {
                qrWrapper.style.borderColor = '#e9ecef';
                qrWrapper.style.boxShadow = '0 0 12px rgba(0,0,0,0.08)';
            }
            return;
        }

        if (qrReady) {
            qrReady.style.display = 'none';
        }
        if (qrWaiting) {
            qrWaiting.style.display = 'inline-block';
        }

        qrImage.src = backendUrl + 'register_student.php?generate_qr=' + encodeURIComponent(previewKey);
        qrImage.onload = function() {
            qrImage.style.display = 'block';
            if (qrPlaceholder) qrPlaceholder.style.display = 'none';
            if (qrWrapper) {
                qrWrapper.style.borderColor = '#28a745';
                qrWrapper.style.boxShadow = '0 0 20px rgba(40,167,69,0.2)';
            }
            if (qrReady) {
                qrReady.style.display = 'inline-block';
                qrReady.innerHTML = '<i class="bi bi-check-circle-fill me-1"></i> QR Ready';
            }
            if (qrWaiting) qrWaiting.style.display = 'none';
        console.log(' Student QR generated');
    };
    
    qrImage.onerror = function() {
        qrImage.style.display = 'none';
        if (qrReady) qrReady.style.display = 'none';
        if (qrWaiting) qrWaiting.style.display = 'inline-block';
        if (qrPlaceholder) {
            qrPlaceholder.style.display = 'flex';
            qrPlaceholder.innerHTML = '<i class="bi bi-exclamation-triangle" style="font-size: 3rem; color: #f59e0b;"></i><p class="text-muted small mt-2 mb-0">QR unavailable</p>';
        }
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#f59e0b';
        }
    };
    }

    // Ask the server which student id the save will allocate, then render.
    // Deliberately async: a synchronous XHR here would freeze the UI thread on
    // every preview refresh. Stale responses are discarded via liveQRPeekSeq so
    // a slow earlier peek cannot overwrite a newer render.
    var peekSeq = ++liveQRPeekSeq;
    fetch(backendUrl + 'register_student.php?action=peek_student_id', {
        credentials: 'include'
    })
    .then(function (response) {
        if (!response.ok) throw new Error('peek failed');
        return response.json();
    })
    .then(function (data) {
        if (peekSeq !== liveQRPeekSeq) return; // superseded by a newer render
        var peekedId = (data && data.success && data.data && data.data.student_id)
            ? String(data.data.student_id)
            : '';
        renderPreview(peekedId || ((studentId && studentId !== '---') ? studentId : ''));
    })
    .catch(function () {
        if (peekSeq !== liveQRPeekSeq) return;
        // Fall back to whatever stable id we already have, else the placeholder.
        renderPreview((studentId && studentId !== '---') ? studentId : '');
    });
}

// ============================================
// LIVE GUARDIAN QR CODE GENERATOR
// ============================================

var liveGuardianQRTimeout = null;

function initLiveGuardianQR() {
    console.log(' Initializing Live Guardian QR Generator...');
    // A freshly injected panel (SPA route re-entry) carries no issued QR image,
    // so a flag left over from a previous registration must not suppress the
    // new form's preview.
    var existingImg = document.getElementById('liveGuardianQRImage');
    if (window._guardianQRGenerated && (!existingImg || !existingImg.getAttribute('src'))) {
        window._guardianQRGenerated = false;
    }
    var ids = ['school_id', 'first_name', 'middle_name', 'last_name', 'guardian_name', 'liveGuardianQRImage', 'liveGuardianQRPlaceholder', 'liveGuardianQRWrapper'];
    ids.forEach(function(id) {
        var el = document.getElementById(id);
        if (!el || el.__liveGuardianBound) return;
        el.__liveGuardianBound = true;
        if (id === 'school_id' || id === 'first_name' || id === 'middle_name' || id === 'last_name' || id === 'guardian_name') {
            el.addEventListener('input', function() { beginGuardianPreviewCycle(); });
            el.addEventListener('change', function() { beginGuardianPreviewCycle(); });
        }
    });
    window.generateLiveGuardianQR = generateLiveGuardianQR;
    // Render initial preview (usually empty -> initial placeholder).
    generateLiveGuardianQR();
}

// User edits after a successful registration start a new cycle: the issued QR
// on the panel belongs to the previous student and must not block the new
// preview. Programmatic changes (form.reset, modal flow) never fire input or
// change, so the issued QR still survives form reset and modal closure.
function beginGuardianPreviewCycle() {
    if (window._guardianQRGenerated) window._guardianQRGenerated = false;
    debounceLiveGuardianQR();
}

function debounceLiveGuardianQR() {
    clearTimeout(liveGuardianQRTimeout);
    liveGuardianQRTimeout = setTimeout(function() {
        if (window.generateLiveGuardianQR) window.generateLiveGuardianQR();
    }, 300);
}

function generateLiveGuardianQR() {
    var schoolId = document.getElementById('school_id')?.value || '';
    var firstName = document.getElementById('first_name')?.value || '';
    var middleName = document.getElementById('middle_name')?.value || '';
    var lastName = document.getElementById('last_name')?.value || '';
    var guardianNamePreview = document.getElementById('guardian_name')?.value?.trim() || '';
    var studentId = document.getElementById('qrStudentIdDisplay')?.textContent || '---';
    var studentName = document.getElementById('qrStudentNameDisplay')?.textContent || 'Student';
    
    var hasData = schoolId.trim() !== '' || firstName.trim() !== '' || middleName.trim() !== '' || lastName.trim() !== '' || guardianNamePreview !== '';
    
    var qrImage = document.getElementById('liveGuardianQRImage');
    var qrPlaceholder = document.getElementById('liveGuardianQRPlaceholder');
    var qrWrapper = document.getElementById('liveGuardianQRWrapper');
    var guardianNameDisplay = document.getElementById('liveGuardianName');
    
    if (!hasData) {
        if (window._guardianQRGenerated) return;
        // Restore the initial placeholder state, including removing any stale preview.
        if (qrImage) { qrImage.style.display = 'none'; qrImage.removeAttribute('src'); }
        if (qrPlaceholder) { qrPlaceholder.style.display = 'flex'; qrPlaceholder.innerHTML = '<i class="bi bi-qr-code" style="font-size: 5rem;"></i><p class="text-muted small mt-2 mb-0">Enter details</p>'; }
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#e9ecef';
            qrWrapper.style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)';
        }
        if (guardianNameDisplay) {
            guardianNameDisplay.textContent = 'Enter details';
            guardianNameDisplay.style.color = '#adb5bd';
        }
        // Restore the initial status: a cleared form must not keep the stale
        // "Preview — not active" badge left over from earlier keystrokes.
        var guardianIssuedEmpty = document.getElementById('liveGuardianStatus');
        if (guardianIssuedEmpty) {
            guardianIssuedEmpty.innerHTML = '<span class="badge bg-info bg-opacity-10 text-info"><i class="bi bi-clock me-1"></i> Issued after registration</span>';
        }
        return;
    }
    
    if (qrPlaceholder) {
        qrPlaceholder.innerHTML = `
            <div class="spinner-border text-info" style="width: 2rem; height: 2rem;" role="status">
                <span class="visually-hidden">Loading...</span>
            </div>
            <p class="text-muted small mt-2 mb-0">Generating...</p>
        `;
    }
    
    var fullName = studentName !== 'Student' ? studentName : (firstName + ' ' + lastName).trim() || 'Student';

    if (guardianNameDisplay) {
        guardianNameDisplay.textContent = 'Guardian: ' + fullName;
        guardianNameDisplay.style.color = '#1a1a1a';
    }

    // The guardian record is created from this form's guardian details only
    // when the student is saved, so no truthful Guardian QR exists before that
    // moment. Rather than fabricate one (or hammer a 404 endpoint on every
    // keystroke), the preview honestly states when the QR becomes available.
    // The real QR is served through backend/serve_qr.php once registration
    // completes (see register-submit success screen).
    var guardianIssued = document.getElementById('liveGuardianStatus');
    window.generateLiveGuardianQR = generateLiveGuardianQR;
    function renderPreview(previewKey) {
        // Once a real Guardian QR has been generated after successful registration,
        // do not revert the panel to a placeholder from a stale pending timer.
        if (window._guardianQRGenerated) return;
        // Live, nonfunctional preview QR (no real token; cannot link a guardian).
        if (previewKey) {
            if (qrImage) { qrImage.src = previewKey; qrImage.style.display = 'block'; qrImage.onerror = function() { this.style.display='none'; if (qrPlaceholder) qrPlaceholder.style.display='flex'; }; }
            if (qrPlaceholder) qrPlaceholder.style.display = 'none';
            if (qrWrapper) { qrWrapper.style.borderColor = '#0088cc'; qrWrapper.style.boxShadow = '0 4px 12px rgba(0,136,204,0.15)'; }
            if (guardianIssued) guardianIssued.innerHTML = '<span class="badge bg-info bg-opacity-10 text-info"><i class="bi bi-eye me-1"></i>Preview — Not Active</span>';
            return;
        }
        // No valid live data: initial placeholder state.
        if (qrImage) qrImage.style.display = 'none';
        if (qrPlaceholder) {
            qrPlaceholder.style.display = 'flex';
            qrPlaceholder.innerHTML = '<i class="bi bi-qr-code" style="font-size: 3rem; color: #adb5bd;"></i>'
                + '<p class="text-muted small mt-2 mb-0">Enter details</p>';
        }
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#0088cc';
            qrWrapper.style.boxShadow = '0 4px 12px rgba(0,136,204,0.15)';
        }
        if (guardianIssued) {
            guardianIssued.innerHTML = '<span class="badge bg-info bg-opacity-10 text-info">'
                + '<i class="bi bi-clock me-1"></i> Issued after registration'
                + '</span>';
        }
    }

    // Real-time, nonfunctional preview (no backend token creation on keystroke).
    // All five live fields are encoded so every keystroke visibly changes the QR.
    var previewData = ['student', schoolId, firstName.trim(), middleName.trim(), lastName.trim(), fullName, guardianNamePreview].join('|');
    var previewUrl = (window.APP ? window.APP.BACKEND : 'backend/') + 'serve_qr.php?preview=' + encodeURIComponent(previewData) + '&_=' + Date.now();
    renderPreview(previewUrl);
}

// ============================================
// PHOTO UPLOAD & CAMERA SYSTEM
// ============================================

function initPhotoUpload() {
    console.log(' Setting up photo upload...');
    
    var fileInput = document.getElementById('fileInput');
    var cameraInput = document.getElementById('cameraInput');
    var uploadBtn = document.getElementById('uploadImageBtn');
    var cameraBtn = document.getElementById('captureCameraBtn');
    var removeBtn = document.getElementById('removePhotoBtn');
    var capturePhotoBtn = document.getElementById('capturePhotoBtn');
    var closeCameraBtn = document.getElementById('closeCameraBtn');
    var previewDiv = document.getElementById('photoPreview');
    var previewImg = document.getElementById('photoPreviewImg');
    var cameraContainer = document.getElementById('cameraContainer');
    var cameraVideo = document.getElementById('cameraVideo');
    var photoFilename = document.getElementById('photo_filename');
    
    if (!fileInput) {
        console.warn(' File input not found');
        return;
    }
    
    var photoFile = null;
    var cameraStream = null;
    var isCameraActive = false;
    
    AttendSync.Students.state.photoFile = null;
    
    function validatePhotoFile(file) {
        var validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
        var maxSize = 5 * 1024 * 1024;
        
        if (!validTypes.includes(file.type)) {
            showNotification('Invalid file type. Only JPG, PNG, and WEBP are allowed.', 'danger');
            return false;
        }
        
        if (file.size > maxSize) {
            showNotification('File too large. Maximum size is 5MB.', 'danger');
            return false;
        }
        
        return true;
    }
    
    function displayPhotoPreview(file) {
        AttendSync.Students.state.photoFile = file;
        photoFile = file;
        
        var reader = new FileReader();
        reader.onload = function(e) {
            if (previewDiv) previewDiv.style.display = 'none';
            if (previewImg) {
                previewImg.src = e.target.result;
                previewImg.style.display = 'block';
            }
            if (removeBtn) removeBtn.style.display = 'inline-block';
            console.log(' Photo preview displayed for file:', file.name, file.size, 'bytes');
        };
        reader.readAsDataURL(file);
    }
    
    function setPhotoFile(file, opts) {
        opts = opts || {};
        AttendSync.Students.state.photoFile = file;
        photoFile = file;
        if (fileInput) {
            try {
                var dataTransfer = new DataTransfer();
                dataTransfer.items.add(file);
                fileInput.files = dataTransfer.files;
                console.log(' File input updated with:', file.name);
            } catch (e) {
                console.warn(' File input DataTransfer update failed:', e);
            }
        }
    }
    
    function openCamera() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            (window.ModalUI ? window.ModalUI.warning({ title: 'Camera Unavailable', message: 'Camera not available. Please upload an image file instead.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }) : null);
            if (fileInput) fileInput.click();
            return;
        }
        
        navigator.mediaDevices.getUserMedia({ 
            video: { facingMode: 'environment' } 
        })
        .then(function(stream) {
            cameraStream = stream;
            if (cameraVideo) cameraVideo.srcObject = stream;
            if (cameraContainer) cameraContainer.style.display = 'block';
            isCameraActive = true;
            if (cameraBtn) {
                cameraBtn.textContent = ' Close Camera';
                cameraBtn.className = 'btn btn-outline-danger btn-sm';
            }
        })
        .catch(function(err) {
            console.error('Camera error:', err);
            (window.ModalUI ? window.ModalUI.warning({ title: 'Camera Unavailable', message: 'Camera not available. Please upload an image file instead.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }) : null);
            if (fileInput) fileInput.click();
        });
    }
    
    function closeCamera() {
        if (cameraStream) {
            cameraStream.getTracks().forEach(function(track) { track.stop(); });
            cameraStream = null;
        }
        if (cameraContainer) cameraContainer.style.display = 'none';
        isCameraActive = false;
        if (cameraBtn) {
            cameraBtn.textContent = ' Capture Camera';
            cameraBtn.className = 'btn btn-outline-primary btn-sm';
        }
    }
    
    function removePhoto() {
        AttendSync.Students.state.photoFile = null;
        AttendSync.Students.state.photoFile = null;
        photoFile = null;
        if (previewDiv) previewDiv.style.display = 'flex';
        if (previewImg) {
            previewImg.style.display = 'none';
            previewImg.src = '';
        }
        if (removeBtn) removeBtn.style.display = 'none';
        if (photoFilename) photoFilename.value = '';
        if (fileInput) {
            fileInput.value = '';
            var dataTransfer = new DataTransfer();
            fileInput.files = dataTransfer.files;
        }
        if (cameraInput) cameraInput.value = '';
        if (isCameraActive) closeCamera();
    }
    
    window.openCamera = openCamera;
    window.closeCamera = closeCamera;
    window.removePhoto = removePhoto;
    
    if (uploadBtn && fileInput) {
        uploadBtn.addEventListener('click', function() { 
            fileInput.click(); 
        });
    }
    
    if (fileInput) {
        fileInput.addEventListener('change', function(e) {
            if (this.files && this.files[0]) {
                var file = this.files[0];
                console.log(' File selected from input:', file.name, file.size, 'bytes');
                if (validatePhotoFile(file)) {
                    setPhotoFile(file);
                    displayPhotoPreview(file);
                    if (isCameraActive) closeCamera();
                    return;
                }
            }
            this.value = '';
        });
    }
    
    if (cameraBtn) {
        cameraBtn.addEventListener('click', function() {
            if (isCameraActive) closeCamera();
            else openCamera();
        });
    }
    
    if (cameraInput) {
        cameraInput.addEventListener('change', function(e) {
            if (this.files && this.files[0]) {
                var file = this.files[0];
                console.log(' File selected from camera:', file.name, file.size, 'bytes');
                if (validatePhotoFile(file)) {
                    setPhotoFile(file);
                    displayPhotoPreview(file);
                    return;
                }
            }
            this.value = '';
        });
    }
    
    if (capturePhotoBtn && cameraVideo) {
        capturePhotoBtn.addEventListener('click', function() {
            if (cameraStream) {
                console.log(' Capturing photo from camera...');
                
                var canvas = document.createElement('canvas');
                var videoWidth = cameraVideo.videoWidth || 640;
                var videoHeight = cameraVideo.videoHeight || 480;
                canvas.width = videoWidth;
                canvas.height = videoHeight;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(cameraVideo, 0, 0, videoWidth, videoHeight);
                
                canvas.toBlob(function(blob) {
                    if (!blob) {
                        console.error(' Failed to create blob from canvas');
                        showNotification('Failed to capture photo. Please try again.', 'danger');
                        return;
                    }
                    
                    var timestamp = Date.now();
                    var filename = 'camera_capture_' + timestamp + '.jpg';
                    var file = new File([blob], filename, { type: 'image/jpeg' });
                    console.log(' Camera captured:', file.name, file.size, 'bytes');
                    
                    AttendSync.Students.state.photoFile = file;
                    AttendSync.Students.state.photoFile = file;
                    photoFile = file;
                    
                    if (fileInput) {
                        var dataTransfer = new DataTransfer();
                        dataTransfer.items.add(file);
                        fileInput.files = dataTransfer.files;
                        console.log(' File input updated with camera photo:', file.name);
                    }
                    
                    var reader = new FileReader();
                    reader.onload = function(e) {
                        if (previewDiv) previewDiv.style.display = 'none';
                        if (previewImg) {
                            previewImg.src = e.target.result;
                            previewImg.style.display = 'block';
                        }
                        if (removeBtn) removeBtn.style.display = 'inline-block';
                        console.log(' Camera photo preview displayed');
                    };
                    reader.readAsDataURL(file);
                    
                    if (photoFilename) {
                        photoFilename.value = file.name;
                    }
                    
                    closeCamera();
                    showNotification(' Photo captured successfully!', 'success');
                    
                }, 'image/jpeg', 0.95);
            } else {
                showNotification('Camera not active. Please open camera first.', 'warning');
            }
        });
    }
    
    if (closeCameraBtn) {
        closeCameraBtn.addEventListener('click', closeCamera);
    }
    
    if (removeBtn) {
        removeBtn.addEventListener('click', removePhoto);
    }
}

function initStudentIdPreview() {
    var schoolId = document.getElementById('school_id');
    var firstName = document.getElementById('first_name');
    var lastName = document.getElementById('last_name');
    var qrStudentNameDisplay = document.getElementById('qrStudentNameDisplay');
    var qrStudentIdDisplay = document.getElementById('qrStudentIdDisplay');
    
    if (schoolId) {
        schoolId.addEventListener('input', function() {
            if (qrStudentIdDisplay) {
                qrStudentIdDisplay.textContent = this.value.trim() || '---';
            }
            updateQRPreviews();
        });
    }
    
    if (firstName && lastName) {
        firstName.addEventListener('input', updateStudentName);
        lastName.addEventListener('input', updateStudentName);
    }
    
    function updateStudentName() {
        if (qrStudentNameDisplay) {
            var first = firstName ? firstName.value.trim() : '';
            var last = lastName ? lastName.value.trim() : '';
            qrStudentNameDisplay.textContent = (first + ' ' + last).trim() || 'Student Name';
        }
    }
    
    function updateQRPreviews() {
        var studentId = schoolId ? schoolId.value.trim() : '';
        var studentQRImage = document.getElementById('studentQRImage');
        var guardianQRImage = document.getElementById('guardianQRImage');
        var studentQRPlaceholder = document.getElementById('studentQRPlaceholder');
        var studentQRData = document.getElementById('studentQRData');
        var guardianQRPlaceholder = document.getElementById('guardianQRPlaceholder');
        var guardianQRData = document.getElementById('guardianQRData');
        
        var backendUrl = window.APP ? window.APP.BACKEND : '../backend/';
        
        if (studentId && studentQRImage) {
            studentQRImage.src = backendUrl + 'register_student.php?generate_qr=' + studentId;
            if (studentQRPlaceholder) studentQRPlaceholder.style.display = 'none';
            if (studentQRData) studentQRData.style.display = 'block';
        }
        
        // The guardian record is created on save, so no truthful guardian QR
        // exists yet here either; show the same honest state as the live card.
        var guardianQRStatus = document.getElementById('liveGuardianStatus');
        if (studentId && guardianQRImage) {
            guardianQRImage.style.display = 'none';
            if (guardianQRPlaceholder) guardianQRPlaceholder.style.display = 'flex';
            if (guardianQRPlaceholder) guardianQRPlaceholder.innerHTML = '<i class="bi bi-telegram" style="font-size:2rem; color:#0088cc;"></i><p class="text-muted small mt-2 mb-0">Issued after registration</p>';
        }
    }
}

// ============================================
// EXPOSE REGISTRATION UI FUNCTIONS
// ============================================

AttendSync.Students.registration = AttendSync.Students.registration || { qr: {}, photo: {} };
AttendSync.Students.registration.qr = AttendSync.Students.registration.qr || {};

AttendSync.Students.registration.qr.initLiveQR = initLiveQR;
AttendSync.Students.registration.qr.debounceLiveQR = debounceLiveQR;
AttendSync.Students.registration.qr.generateLiveQR = generateLiveQR;
AttendSync.Students.registration.qr.initLiveGuardianQR = initLiveGuardianQR;
AttendSync.Students.registration.qr.debounceLiveGuardianQR = debounceLiveGuardianQR;
AttendSync.Students.registration.qr.generateLiveGuardianQR = generateLiveGuardianQR;
AttendSync.Students.registration.photo.initStudentIdPreview = initStudentIdPreview;
AttendSync.Students.registration.photo.initPhotoUpload = initPhotoUpload;

// Legacy global compatibility
window.initLiveQR = initLiveQR;
window.debounceLiveQR = debounceLiveQR;
window.generateLiveQR = generateLiveQR;
window.initLiveGuardianQR = initLiveGuardianQR;
function bootLiveGuardianQR() {
    try { initLiveGuardianQR(); } catch (e) { console.error('Live Guardian QR init failed', e); }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootLiveGuardianQR);
else bootLiveGuardianQR();
document.addEventListener('pageshow', bootLiveGuardianQR);
window.debounceLiveGuardianQR = debounceLiveGuardianQR;
window.generateLiveGuardianQR = generateLiveGuardianQR;
window.initStudentIdPreview = initStudentIdPreview;
window.initPhotoUpload = initPhotoUpload;

console.log('? register-ui.js loaded');