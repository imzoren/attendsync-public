/**
 * AttendSync - Student Registration, Camera & Live Preview Module
 * Extracted from students.js (Stage 6.6)
 * 
 * UPDATED: Now supports Guardian-based Telegram status display
 * UPDATED: Validation functions now accept ASNHS prefix and periods for initials
 * UPDATED: Added validateSection() for dynamic section suggestions (Phase 4.3)
 * UPDATED: Fixed initRegisterStudent() to call initSectionSuggestions() (Phase 4.4.1)
 * REMOVED: Reset button functionality (no longer needed)
 * @version 2.4
 */

// ============================================
// TELEGRAM STATUS HELPER FUNCTIONS
// ============================================

/**
 * Get Telegram status badge HTML
 * @param {string} status - 'Linked', 'Pending' (link issued) or 'None' (no link issued)
 * @param {string} guardianName - Optional guardian name for tooltip
 * @returns {string} HTML badge
 */
function getTelegramStatusBadge(status, guardianName = null) {
    if (status === 'Linked' || status === 'linked') {
        let tooltip = 'Linked to Telegram';
        if (guardianName) {
            tooltip += ` via ${guardianName}`;
        }
        return `<span class="badge bg-success bg-opacity-10 text-success" title="${tooltip}">
            <i class="bi bi-check-circle-fill me-1"></i> Linked
        </span>`;
    } else if (status === 'None') {
        return `<span class="badge bg-secondary bg-opacity-10 text-secondary" title="No Telegram link issued for this student's guardian">
            <i class="bi bi-person-plus me-1"></i> No Link
        </span>`;
    } else {
        return `<span class="badge bg-warning bg-opacity-10 text-warning" title="Link issued - guardian has not opened it yet">
            <i class="bi bi-clock me-1"></i> Pending
        </span>`;
    }
}

/**
 * Get Telegram status for display
 * Derives from guardian relationship (source of truth)
 * @param {Object} student - Student data from API
 * @returns {string} 'Linked', 'Pending' or 'None'
 */
function getTelegramStatus(student) {
    // If student has guardian_id and guardian is linked
    if (student.guardian_id && student.telegram_status === 'Linked') {
        return 'Linked';
    }
    
    // Legacy fallback: Check student's own status
    if (student.telegram_status === 'Linked' || student.telegram_status === 'linked') {
        return 'Linked';
    }

    // No token means nothing was ever requested, which is not "pending".
    if (!student.telegram_token || String(student.telegram_token).trim() === '') {
        return 'None';
    }
    
    return 'Pending';
}

/**
 * Get Telegram chat ID for notifications
 * Derives from guardian (source of truth)
 * @param {Object} student - Student data from API
 * @returns {string|null} Telegram chat ID or null
 */
function getTelegramChatId(student) {
    // Primary: Use guardian's chat ID
    if (student.guardian_id && student.telegram_chat_id) {
        return student.telegram_chat_id;
    }
    
    // Legacy fallback: Use student's own chat ID
    return student.telegram_chat_id || null;
}

// ============================================
// REGISTER STUDENT - PHOTO UPLOAD (UPDATED - Phase 4.4.1)
// ============================================

function initRegisterStudent() {
    console.log(' Initializing register student page with photo support...');
    
    var form = document.getElementById('studentForm');
    if (!form) {
        console.warn(' Student form not found, not on register page');
        return;
    }
    
    console.log(' Student form found, setting up photo upload...');
    
    initPhotoUpload();
    initStudentIdPreview();
    initFormSubmission();
    initLiveQR();
    initLiveGuardianQR();
    
    // PHASE 4.3: Initialize section suggestions
    console.log(' Initializing section suggestions...');
    initSectionSuggestions();
    
    // PHASE 4.4.1: If grade already has a value, load suggestions
    var gradeSelect = document.getElementById('grade');
    if (gradeSelect && gradeSelect.value) {
        console.log(' Initial grade value detected (' + gradeSelect.value + '), loading suggestions...');
        if (typeof loadSectionSuggestions === 'function') {
            loadSectionSuggestions(gradeSelect.value, false);
        }
    }
    
    // Check if we need to scroll to import
    if (sessionStorage.getItem('scrollToImport') === 'true') {
        sessionStorage.removeItem('scrollToImport');
        setTimeout(() => {
            const importSection = document.getElementById('importStudentsSection');
            if (importSection) {
                // Scroll to the entire section, giving a bit of top margin via start block
                importSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
                // Briefly highlight the area
                const originalBg = importSection.style.backgroundColor;
                importSection.style.transition = 'background-color 0.5s ease';
                importSection.style.backgroundColor = 'rgba(139, 26, 26, 0.05)';
                setTimeout(() => { 
                    importSection.style.backgroundColor = originalBg; 
                }, 2000);
            }
        }, 100); // reduced timeout now that initRegisterStudent is directly called
    }
    
    console.log(' Register student page initialized with photo support');
}

// ============================================
// LIVE STUDENT QR CODE GENERATOR
// ============================================

var liveQRTimeout = null;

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
        if (qrImage) qrImage.style.display = 'none';
        if (qrPlaceholder) qrPlaceholder.style.display = 'flex';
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
    
    var qrContent = '';
    if (studentId !== '---') {
        qrContent += 'ID: ' + studentId + '\n';
    }
    if (schoolId) {
        qrContent += 'School: ' + schoolId + '\n';
    }
    if (studentName !== 'Student Name') {
        qrContent += 'Name: ' + studentName + '\n';
    }
    qrContent += 'Generated: ' + new Date().toLocaleString();
    
    if (qrReady) {
        qrReady.style.display = 'inline-block';
        qrReady.innerHTML = '<i class="bi bi-check-circle-fill me-1"></i> QR Ready';
    }
    if (qrWaiting) {
        qrWaiting.style.display = 'none';
    }
    
    var apiUrl = 'data:,' /* third-party QR service removed (privacy, 2026-12-15); use serve_qr.php */ + encodeURIComponent(qrContent) + '&bgcolor=ffffff&color=1a1a1a&margin=10';
    
    qrImage.src = apiUrl;
    qrImage.onload = function() {
        qrImage.style.display = 'block';
        if (qrPlaceholder) qrPlaceholder.style.display = 'none';
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#28a745';
            qrWrapper.style.boxShadow = '0 4px 20px rgba(40,167,69,0.2)';
        }
        console.log(' Student QR generated');
    };
    
    qrImage.onerror = function() {
        qrImage.style.display = 'none';
        if (qrPlaceholder) {
            qrPlaceholder.style.display = 'flex';
            qrPlaceholder.innerHTML = '<i class="bi bi-exclamation-triangle" style="font-size: 3rem; color: #f59e0b;"></i><p class="text-muted small mt-2 mb-0">QR unavailable</p>';
        }
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#f59e0b';
        }
    };
}

// ============================================
// LIVE GUARDIAN QR CODE GENERATOR
// ============================================

var liveGuardianQRTimeout = null;

function initLiveGuardianQR() {
    console.log(' Initializing Live Guardian QR Generator...');
    
    var schoolId = document.getElementById('school_id');
    var firstName = document.getElementById('first_name');
    var lastName = document.getElementById('last_name');
    
    if (schoolId) {
        schoolId.addEventListener('input', function() {
            debounceLiveGuardianQR();
        });
    }
    
    if (firstName) {
        firstName.addEventListener('input', function() {
            debounceLiveGuardianQR();
        });
    }
    
    if (lastName) {
        lastName.addEventListener('input', function() {
            debounceLiveGuardianQR();
        });
    }
}

function debounceLiveGuardianQR() {
    clearTimeout(liveGuardianQRTimeout);
    liveGuardianQRTimeout = setTimeout(function() {
        generateLiveGuardianQR();
    }, 300);
}

function generateLiveGuardianQR() {
    var schoolId = document.getElementById('school_id')?.value || '';
    var firstName = document.getElementById('first_name')?.value || '';
    var lastName = document.getElementById('last_name')?.value || '';
    var studentName = document.getElementById('qrStudentNameDisplay')?.textContent || 'Student';
    
    var hasData = schoolId.trim() !== '' || firstName.trim() !== '' || lastName.trim() !== '';
    
    var qrImage = document.getElementById('liveGuardianQRImage');
    var qrPlaceholder = document.getElementById('liveGuardianQRPlaceholder');
    var qrWrapper = document.getElementById('liveGuardianQRWrapper');
    var guardianNameDisplay = document.getElementById('liveGuardianName');
    
    if (!hasData) {
        if (qrImage) qrImage.style.display = 'none';
        if (qrPlaceholder) qrPlaceholder.style.display = 'flex';
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#e9ecef';
            qrWrapper.style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)';
        }
        if (guardianNameDisplay) {
            guardianNameDisplay.textContent = 'Enter details';
            guardianNameDisplay.style.color = '#adb5bd';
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

    // Truthful, nonfunctional preview. The real Guardian QR carries a guardian
    // token that only exists after the guardian record is saved, so the preview
    // goes through serve_qr.php's preview renderer. The previous data: URL was
    // not an image at all (the <img> always errored) and encoded a student id as
    // if it were a Telegram linking token, which could never link anything.
    var previewData = ['guardian-preview', schoolId, firstName.trim(), lastName.trim(), fullName].join('|');
    var apiUrl = (window.APP ? window.APP.BACKEND : 'backend/') + 'serve_qr.php?preview=' + encodeURIComponent(previewData) + '&_=' + Date.now();
    
    qrImage.src = apiUrl;
    qrImage.onload = function() {
        qrImage.style.display = 'block';
        if (qrPlaceholder) qrPlaceholder.style.display = 'none';
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#0088cc';
            qrWrapper.style.boxShadow = '0 4px 20px rgba(0,136,204,0.2)';
        }
        console.log(' Guardian QR generated');
    };
    
    qrImage.onerror = function() {
        qrImage.style.display = 'none';
        if (qrPlaceholder) {
            qrPlaceholder.style.display = 'flex';
            qrPlaceholder.innerHTML = '<i class="bi bi-exclamation-triangle" style="font-size: 3rem; color: #f59e0b;"></i><p class="text-muted small mt-2 mb-0">QR unavailable</p>';
        }
        if (qrWrapper) {
            qrWrapper.style.borderColor = '#f59e0b';
        }
    };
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
    
    window.photoFile = null;
    
    function setPhotoFile(file) {
        window.photoFile = file;
        photoFile = file;
        if (fileInput) {
            var dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            fileInput.files = dataTransfer.files;
            console.log(' File input updated with:', file.name);
        }
    }
    
    function openCamera() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            (window.ModalUI ? window.ModalUI.warning({ title: 'Camera Unavailable', message: 'Camera not available. Please upload an image file instead.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }) : alert('Camera not available. Please upload an image file instead.'));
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
            (window.ModalUI ? window.ModalUI.warning({ title: 'Camera Unavailable', message: 'Camera not available. Please upload an image file instead.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }) : alert('Camera not available. Please upload an image file instead.'));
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
        window.photoFile = null;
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
                }
            }
            this.value = '';
        });
    }
    
    if (capturePhotoBtn && cameraVideo) {
        capturePhotoBtn.addEventListener('click', function() {
            if (cameraStream) {
                var canvas = document.createElement('canvas');
                canvas.width = cameraVideo.videoWidth || 640;
                canvas.height = cameraVideo.videoHeight || 480;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(cameraVideo, 0, 0);
                
                canvas.toBlob(function(blob) {
                    var timestamp = Date.now();
                    var filename = 'camera_capture_' + timestamp + '.jpg';
                    var file = new File([blob], filename, { type: 'image/jpeg' });
                    console.log(' Camera captured:', file.name, file.size, 'bytes');
                    
                    if (validatePhotoFile(file)) {
                        setPhotoFile(file);
                        displayPhotoPreview(file);
                        closeCamera();
                        console.log(' Camera photo stored for upload');
                    }
                }, 'image/jpeg', 0.9);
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
        
        if (studentId && studentQRImage) {
            studentQRImage.src = APP.BACKEND + 'register_student.php?generate_qr=' + studentId;
            if (studentQRPlaceholder) studentQRPlaceholder.style.display = 'none';
            if (studentQRData) studentQRData.style.display = 'block';
        }
        
        // Guardian QR cannot truthfully exist before the student is saved (it is
        // derived from the guardian record created on save), so the preview shows
        // the same honest state instead of a QR for a record that does not exist.
        if (studentId && guardianQRImage) {
            guardianQRImage.style.display = 'none';
            if (guardianQRPlaceholder) guardianQRPlaceholder.style.display = 'flex';
            if (guardianQRData) guardianQRData.style.display = 'none';
        }
    }
}

// ============================================
// VALIDATION FUNCTIONS
// ============================================

/**
 * Validate School ID format
 * ACCEPTS: ASNHS-2026-0001, SID-2026-0001, numbers only
 */
function validateSchoolId(value) {
    var patterns = [
        /^[A-Z]{2,6}-\d{4}-\d{4,6}$/i,
        /^\d+$/
    ];
    return patterns.some(function(pattern) { return pattern.test(value.trim()); });
}

function validatePhoneNumber(value) {
    var cleaned = value.replace(/[\s\-()]/g, '');
    return /^\+?\d{10,13}$/.test(cleaned);
}

function validateName(value) {
    return /^[a-zA-Z\s\-\.']+$/.test(value.trim());
}

function validateAddress(value) {
    return /^[a-zA-Z0-9\s\-.,/#]+$/.test(value.trim());
}

function validateSection(value) {
    return value !== undefined && value !== null && value.trim() !== '';
}

// ============================================
// getValidationError WITH SECTION SUPPORT
// ============================================
function getValidationError(fieldName, value) {
    switch(fieldName) {
        case 'school_id':
            if (!validateSchoolId(value)) {
                return 'School ID must be in format: ASNHS-2026-0001 or numbers only';
            }
            break;
        case 'first_name':
        case 'middle_name':
        case 'last_name':
        case 'guardian_name':
        case 'father_name':
        case 'mother_name':
            if (value && !validateName(value)) {
                return 'Name should contain only letters, spaces, hyphens, apostrophes, and periods (for initials)';
            }
            break;
        case 'guardian_contact':
            if (!validatePhoneNumber(value)) {
                return 'Please enter a valid phone number (e.g., 09123456789 or +639123456789)';
            }
            break;
        case 'address':
            if (value && !validateAddress(value)) {
                return 'Address contains invalid characters';
            }
            break;
        case 'section':
            if (!validateSection(value)) {
                return 'Please enter a valid section';
            }
            break;
    }
    return null;
}

// ============================================
// FORM SUBMISSION WITH VALIDATION
// ============================================

function initFormSubmission() {
    var form = document.getElementById('studentForm');
    var submitBtn = document.getElementById('saveStudentBtn');
    
    if (!form) return;
    
    var genderSelect = document.getElementById('gender');
    var otherGenderContainer = document.getElementById('otherGenderContainer');
    var otherGenderSelect = document.getElementById('other_gender');
    
    if (genderSelect && otherGenderContainer) {
        genderSelect.addEventListener('change', function() {
            if (this.value === 'Other') {
                otherGenderContainer.style.display = 'block';
                otherGenderSelect.required = true;
            } else {
                otherGenderContainer.style.display = 'none';
                otherGenderSelect.required = false;
                otherGenderSelect.value = '';
            }
        });
    }
    
    form.addEventListener('submit', function(e) {
        e.preventDefault();
        
        form.querySelectorAll('.is-invalid').forEach(function(el) { el.classList.remove('is-invalid'); });
        form.querySelectorAll('.invalid-feedback.show').forEach(function(el) { el.classList.remove('show'); });
        
        var requiredFields = form.querySelectorAll('[required]');
        var isValid = true;
        var firstInvalid = null;
        var errorMessages = [];
        
        requiredFields.forEach(function(field) {
            if (!field.value.trim()) {
                field.classList.add('is-invalid');
                isValid = false;
                if (!firstInvalid) firstInvalid = field;
                errorMessages.push((field.getAttribute('name') || field.id) + ' is required');
            }
        });
        
        if (genderSelect && genderSelect.value === 'Other') {
            if (!otherGenderSelect || !otherGenderSelect.value) {
                otherGenderSelect.classList.add('is-invalid');
                isValid = false;
                if (!firstInvalid) firstInvalid = otherGenderSelect;
                errorMessages.push('Please specify your gender');
            }
        }
        
        var schoolId = document.getElementById('school_id');
        var firstName = document.getElementById('first_name');
        var middleName = document.getElementById('middle_name');
        var lastName = document.getElementById('last_name');
        var guardianName = document.getElementById('guardian_name');
        var fatherName = document.getElementById('father_name');
        var motherName = document.getElementById('mother_name');
        var guardianContact = document.getElementById('guardian_contact');
        var address = document.getElementById('address');
        
        var fieldsToValidate = [
            { id: schoolId, name: 'school_id' },
            { id: firstName, name: 'first_name' },
            { id: middleName, name: 'middle_name' },
            { id: lastName, name: 'last_name' },
            { id: guardianName, name: 'guardian_name' },
            { id: fatherName, name: 'father_name' },
            { id: motherName, name: 'mother_name' },
            { id: guardianContact, name: 'guardian_contact' },
            { id: address, name: 'address' }
        ];
        
        fieldsToValidate.forEach(function(item) {
            var id = item.id;
            var name = item.name;
            if (id && id.value.trim()) {
                var error = getValidationError(name, id.value);
                if (error) {
                    id.classList.add('is-invalid');
                    var feedback = id.parentElement.querySelector('.invalid-feedback');
                    if (!feedback) {
                        feedback = document.createElement('div');
                        feedback.className = 'invalid-feedback';
                        id.parentElement.appendChild(feedback);
                    }
                    feedback.textContent = error;
                    feedback.classList.add('show');
                    isValid = false;
                    if (!firstInvalid) firstInvalid = id;
                    errorMessages.push(error);
                }
            }
        });
        
        if (!isValid) {
            if (firstInvalid) {
                firstInvalid.focus();
                firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            showNotification(errorMessages[0] || 'Please fix the errors above.', 'danger');
            return;
        }
        
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Saving...';
        }
        
        var formData = new FormData(form);
        
        if (genderSelect && genderSelect.value === 'Other' && otherGenderSelect) {
            formData.append('gender_specific', otherGenderSelect.value);
        }
        
        var fileInput = document.getElementById('fileInput');
        var photoFile = null;

        if (fileInput && fileInput.files && fileInput.files.length > 0) {
            photoFile = fileInput.files[0];
            console.log(' Photo from file input:', photoFile.name, photoFile.size, 'bytes');
        } else if (window.photoFile) {
            photoFile = window.photoFile;
            console.log(' Photo from camera capture:', photoFile.name, photoFile.size, 'bytes');
        }

        if (photoFile && photoFile.size > 0) {
            formData.append('student_photo', photoFile, photoFile.name);
            console.log(' Photo appended to form data with key: student_photo');
        } else {
            console.log(' No photo selected for upload');
        }
        
        console.log(' Form data being sent:');
        for (var pair of formData.entries()) {
            if (pair[0] === 'student_photo') {
                console.log('   student_photo: [FILE]', pair[1].name, pair[1].size, 'bytes');
            } else {
                console.log('   ' + pair[0] + ':', pair[1]);
            }
        }
        
        fetch(APP.BACKEND + "register_student.php", {
            method: 'POST',
            body: formData
        })
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            console.log(' Server response:', data);
            
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Student';
            }
            
            if (data.success) {
                showNotification('Student registered successfully!', 'success');
                var registered = data.data || {};
                updateLiveGuardianQRPanel(registered.student_id || data.student_id, registered.student_name || data.student_name || 'Student');
                form.reset();
                var previewDiv = document.getElementById('photoPreview');
                var previewImg = document.getElementById('photoPreviewImg');
                var removeBtn = document.getElementById('removePhotoBtn');
                if (previewDiv) previewDiv.style.display = 'flex';
                if (previewImg) {
                    previewImg.style.display = 'none';
                    previewImg.src = '';
                }
                if (removeBtn) removeBtn.style.display = 'none';
                document.getElementById('photo_filename').value = '';
                if (fileInput) fileInput.value = '';
                
                if (otherGenderContainer) otherGenderContainer.style.display = 'none';
                if (otherGenderSelect) otherGenderSelect.value = '';
            } else {
                showNotification(data.message || 'Registration failed.', 'danger');
            }
        })
        .catch(function(error) {
            console.error(' Error:', error);
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Student';
            }
            showNotification('An error occurred. Please try again.', 'danger');
        });
    });
}

// ============================================
// SUCCESS MODAL - WITH GUARDIAN TELEGRAM STATUS
// ============================================

function updateLiveGuardianQRPanel(studentId, fullName) {
    if (!studentId) return;
    var url = qrImageUrl('guardian', studentId);
    window._guardianQRGenerated = true;

    var liveImg = document.getElementById('liveGuardianQRImage');
    if (liveImg) {
        liveImg.src = url;
        liveImg.style.display = 'block';
        liveImg.onerror = function() { this.style.display = 'none'; };
    }
    var livePlaceholder = document.getElementById('liveGuardianQRPlaceholder');
    if (livePlaceholder) livePlaceholder.style.display = 'none';
    var liveWrapper = document.getElementById('liveGuardianQRWrapper');
    if (liveWrapper) { liveWrapper.style.borderColor = '#0088cc'; liveWrapper.style.boxShadow = '0 4px 12px rgba(0,136,204,0.18)'; }
    var liveName = document.getElementById('liveGuardianName');
    if (liveName) { liveName.textContent = 'Guardian QR'; liveName.style.color = '#1a1a1a'; }
    var liveStatus = document.getElementById('liveGuardianStatus');
    if (liveStatus) liveStatus.innerHTML = '<span class="badge bg-success bg-opacity-10 text-success"><i class="bi bi-telegram me-1"></i>Scan with Telegram to link guardian.</span>';

    var gImg = document.getElementById('guardianQRImage');
    if (gImg) { gImg.src = url; gImg.style.display = 'block'; gImg.onerror = function() { this.style.display = 'none'; }; }
    var placeholder = document.getElementById('guardianQRPlaceholder');
    if (placeholder) placeholder.style.display = 'none';
    var dataEl = document.getElementById('guardianQRData');
    if (dataEl) dataEl.style.display = 'block';
}

function showSuccessModal(data) {
    console.log(' Showing success modal with data:', data);
    
    var modal = document.getElementById('successModal');
    
    if (!modal) {
        var pageContent = document.getElementById('page-content');
        if (pageContent) {
            modal = pageContent.querySelector('#successModal');
        }
    }
    
    if (!modal) {
        console.error(' Success modal not found in DOM');
        showToast(' Student registered successfully!', 'success');
        return;
    }
    
    window._lastRegisteredStudent = data;
    
    var studentName = document.getElementById('successStudentName');
    var studentId = document.getElementById('successStudentId');
    var studentIdShort = document.getElementById('successStudentIdShort');
    var studentNameHeader = document.getElementById('successStudentNameHeader');
    var studentQR = document.querySelector('#successStudentQR img') || document.querySelector('#successStudentQR');
    var guardianQR = document.querySelector('#successGuardianQR img') || document.querySelector('#successGuardianQR');
    
    var studentPhoto = document.getElementById('successStudentPhoto');
    var studentPhotoContainer = document.getElementById('successStudentPhotoContainer');
    var studentInitials = document.getElementById('successStudentInitials');
    
    var fullName = data.student_name || 'Student';
    
    if (studentName) studentName.textContent = fullName;
    if (studentId) studentId.textContent = 'ID: ' + (data.student_id || '---');
    if (studentIdShort) studentIdShort.textContent = data.student_id || '---';
    if (studentNameHeader) studentNameHeader.textContent = fullName + '  ' + (data.student_id || '');
    
    if (studentPhoto && data.photo) {
        var photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(data.photo) : '';
        studentPhoto.src = photoPath;
        studentPhoto.style.display = 'block';
        if (studentPhotoContainer) studentPhotoContainer.style.display = 'block';
        if (studentInitials) studentInitials.style.display = 'none';
        studentPhoto.onerror = function() {
            this.style.display = 'none';
            if (studentPhotoContainer) studentPhotoContainer.style.display = 'none';
            if (studentInitials) {
                studentInitials.style.display = 'flex';
                var nameParts = fullName.split(' ');
                var initials = '';
                if (nameParts.length >= 2) {
                    initials = nameParts[0].charAt(0) + nameParts[nameParts.length - 1].charAt(0);
                } else if (nameParts.length === 1) {
                    initials = nameParts[0].charAt(0);
                }
                studentInitials.textContent = initials.toUpperCase() || 'S';
            }
        };
    } else if (studentInitials) {
        studentInitials.style.display = 'flex';
        var nameParts = fullName.split(' ');
        var initials = '';
        if (nameParts.length >= 2) {
            initials = nameParts[0].charAt(0) + nameParts[nameParts.length - 1].charAt(0);
        } else if (nameParts.length === 1) {
            initials = nameParts[0].charAt(0);
        }
        studentInitials.textContent = initials.toUpperCase() || 'S';
        if (studentPhoto) studentPhoto.style.display = 'none';
        if (studentPhotoContainer) studentPhotoContainer.style.display = 'none';
    }
    
    if (studentQR) {
        studentQR.src = qrImageUrl('student', data.student_id);
        studentQR.onerror = function() {
            this.style.display = 'none';
            this.parentElement.innerHTML = '<i class="bi bi-qr-code" style="font-size: 3rem; color: #adb5bd;"></i>';
        };
    }
    
    if (guardianQR) {
        guardianQR.src = qrImageUrl('guardian', data.student_id);
        guardianQR.onerror = function() {
            this.style.display = 'none';
            this.parentElement.innerHTML = '<i class="bi bi-qr-code" style="font-size: 3rem; color: #adb5bd;"></i>';
        };
    }

    updateLiveGuardianQRPanel(data.student_id, fullName);

    var statusBadge = document.getElementById('telegramStatusBadge');
    if (statusBadge) {
        var isLinked = false;
        var guardianName = null;
        
        if (data.guardian_id && data.telegram_status === 'Linked') {
            isLinked = true;
            guardianName = data.guardian_full_name || 'Guardian';
        } else if (data.telegram_status === 'Linked' || data.telegram_status === 'linked') {
            isLinked = true;
        }
        
        if (isLinked) {
            var tooltip = 'Linked to Telegram';
            if (guardianName) {
                tooltip += ` via ${guardianName}`;
            }
            if (data.linked_at) {
                var linkedDate = new Date(String(data.linked_at).replace(' ', 'T') + 'Z');
                if (!Number.isNaN(linkedDate.getTime())) {
                    tooltip += ' since ' + linkedDate.toLocaleString(undefined, {
                        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                    });
                }
            }
            statusBadge.innerHTML = `<i class="bi bi-check-circle-fill me-1"></i> Linked`;
            statusBadge.className = 'badge bg-success bg-opacity-10 text-success';
            statusBadge.title = tooltip;
        } else if (!data.telegram_token && !data.guardian_id) {
            statusBadge.innerHTML = `<i class="bi bi-person-plus me-1"></i> No Link Requested`;
            statusBadge.className = 'badge bg-secondary bg-opacity-10 text-secondary';
            statusBadge.title = 'No guardian record is linked to this student';
        } else {
            statusBadge.innerHTML = `<i class="bi bi-clock me-1"></i> Pending Linking`;
            statusBadge.className = 'badge bg-warning bg-opacity-10 text-warning';
            statusBadge.title = 'Link issued - guardian has not opened it yet';
        }
    }
    
    var guardianInfo = document.getElementById('successGuardianInfo');
    if (guardianInfo && data.guardian_full_name) {
        guardianInfo.style.display = 'block';
        guardianInfo.innerHTML = `
            <div class="mt-2 p-2 bg-light rounded">
                <small class="text-muted">Guardian:</small>
                <strong>${data.guardian_full_name}</strong>
                ${data.guardian_phone_number ? `<br><small class="text-muted">Contact:</small> <strong>${data.guardian_phone_number}</strong>` : ''}
            </div>
        `;
    } else if (guardianInfo) {
        guardianInfo.style.display = 'none';
    }
    
    try {
        if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            var existingBackdrops = document.querySelectorAll('.modal-backdrop');
            existingBackdrops.forEach(function(b) { b.remove(); });
            
            var modalInstance = new bootstrap.Modal(modal, {
                backdrop: 'static',
                keyboard: false
            });
            modalInstance.show();
            console.log(' Modal shown with Bootstrap');
        } else {
            modal.style.display = 'block';
            modal.classList.add('show');
            document.body.classList.add('modal-open');
            
            if (!document.querySelector('.modal-backdrop')) {
                var backdrop = document.createElement('div');
                backdrop.className = 'modal-backdrop fade show';
                document.body.appendChild(backdrop);
            }
            console.log(' Modal shown with fallback');
        }
    } catch (error) {
        console.error(' Error showing modal:', error);
        showToast(' Student registered successfully!', 'success');
    }
}

// Helper functions for success modal actions
window.downloadStudentQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data && data.student_id) {
        var link = document.createElement('a');
        link.href = qrImageUrl('student', data.student_id);
        link.download = 'student_' + data.student_id + '.png';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast('Student QR downloaded!', 'success');
    } else {
        showToast('No QR code found.', 'error');
    }
};

window.downloadGuardianQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data && data.student_id) {
        var link = document.createElement('a');
        link.href = qrImageUrl('guardian', data.student_id);
        link.download = 'guardian_' + data.student_id + '.png';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast('Guardian QR downloaded!', 'success');
    } else {
        showToast('No QR code found.', 'error');
    }
};

window.printStudentQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data) {
        if (typeof printStudentQR === 'function') {
            printStudentQR(data.student_name, data.student_id, data.student_id, 'Student');
        }
    }
};

window.printGuardianQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data) {
        if (typeof printStudentQR === 'function') {
            printStudentQR(data.student_name, data.student_id, data.student_id, 'Guardian');
        }
    }
};

window.printBothQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data) {
        if (typeof printBothQRsFromModal === 'function') {
            printBothQRsFromModal(data.student_name, data.student_id);
        }
    }
};

window.registerAnother = function() {
    var modal = bootstrap.Modal.getInstance(document.getElementById('successModal'));
    if (modal) modal.hide();
    
    var form = document.getElementById('studentForm');
    if (form) form.reset();
    
    var previewDiv = document.getElementById('photoPreview');
    var previewImg = document.getElementById('photoPreviewImg');
    var removeBtn = document.getElementById('removePhotoBtn');
    if (previewDiv) previewDiv.style.display = 'flex';
    if (previewImg) {
        previewImg.style.display = 'none';
        previewImg.src = '';
    }
    if (removeBtn) removeBtn.style.display = 'none';
    
    var schoolIdField = document.getElementById('school_id');
    if (schoolIdField) {
        var year = new Date().getFullYear();
        var random = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
        schoolIdField.value = 'ASNHS-' + year + '-' + random;
    }
    
    var studentQRData = document.getElementById('studentQRData');
    var studentQRPlaceholder = document.getElementById('studentQRPlaceholder');
    var guardianQRData = document.getElementById('guardianQRData');
    var guardianQRPlaceholder = document.getElementById('guardianQRPlaceholder');
    
    if (studentQRData) studentQRData.style.display = 'none';
    if (studentQRPlaceholder) studentQRPlaceholder.style.display = 'block';
    if (guardianQRData) guardianQRData.style.display = 'none';
    if (guardianQRPlaceholder) guardianQRPlaceholder.style.display = 'block';
    
    var qrStudentNameDisplay = document.getElementById('qrStudentNameDisplay');
    var qrStudentIdDisplay = document.getElementById('qrStudentIdDisplay');
    if (qrStudentNameDisplay) qrStudentNameDisplay.textContent = 'Student Name';
    if (qrStudentIdDisplay) qrStudentIdDisplay.textContent = '---';
    
    window.photoFile = null;
    
    var backdrops = document.querySelectorAll('.modal-backdrop');
    backdrops.forEach(function(b) { b.remove(); });
    document.body.classList.remove('modal-open');
    
    showToast('Form cleared. Ready for next registration!', 'info');
};

window.goToStudents = function() {
    var modal = bootstrap.Modal.getInstance(document.getElementById('successModal'));
    if (modal) modal.hide();
    
    var backdrops = document.querySelectorAll('.modal-backdrop');
    backdrops.forEach(function(b) { b.remove(); });
    document.body.classList.remove('modal-open');
    
    setTimeout(function() {
        if (typeof loadPage === 'function') {
            loadPage('students');
        }
    }, 300);
};

// ============================================
// STUDENT LIST - TELEGRAM STATUS RENDERER
// ============================================

function renderTelegramStatus(student) {
    var status = getTelegramStatus(student);
    var guardianName = student.guardian_name || null;
    return getTelegramStatusBadge(status, guardianName);
}

function getTelegramTooltip(student) {
    if (student.guardian_id && student.telegram_status === 'Linked') {
        var base = `Linked via ${student.guardian_name || 'Guardian'}`;
        if (student.linked_at) {
            var d = new Date(String(student.linked_at).replace(' ', 'T') + 'Z');
            if (!Number.isNaN(d.getTime())) {
                base += ' since ' + d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
            }
        }
        return base;
    }
    if (!student.telegram_token || String(student.telegram_token).trim() === '') {
        return 'No Telegram link issued yet';
    }
    return 'Link issued - guardian has not opened it yet';
}

// ============================================
// INITIALIZE STUDENTS PAGE - MAIN ORCHESTRATOR
// ============================================

function initializeStudentsPage() {
    console.log(' Initializing Students Page...');
    
    const studentsTableBody = document.getElementById('studentsTableBody');
    const studentForm = document.getElementById('studentForm');
    
    if (studentForm) {
        console.log(' Registration page detected');
        initRegisterStudent();
        return;
    }
    
    if (studentsTableBody) {
        console.log(' Students list page detected');
        
        if (typeof loadFiltersData === 'function') {
            console.log(' Loading filter data...');
            loadFiltersData();
        } else {
            console.warn(' loadFiltersData not available');
        }
        
        if (typeof attachStudentsEvents === 'function') {
            console.log(' Attaching events...');
            attachStudentsEvents();
        } else {
            console.warn(' attachStudentsEvents not available');
        }
        
        if (typeof loadStudentStats === 'function') {
            console.log(' Loading student stats...');
            loadStudentStats();
        }
        
        if (typeof loadStudents === 'function') {
            console.log(' Loading students (page 1)...');
            loadStudents(1);
        } else {
            console.warn(' loadStudents not available');
        }
        
        console.log(' Students Page initialization complete');
    } else {
        console.log(' No students list or registration form found - skipping initialization');
    }
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

console.log(' students.js loaded, exposing functions globally...');

window.initRegisterStudent = initRegisterStudent;
window.initLiveQR = initLiveQR;
window.debounceLiveQR = debounceLiveQR;
window.generateLiveQR = generateLiveQR;
window.initLiveGuardianQR = initLiveGuardianQR;
window.debounceLiveGuardianQR = debounceLiveGuardianQR;
window.generateLiveGuardianQR = generateLiveGuardianQR;
window.initPhotoUpload = initPhotoUpload;
window.initStudentIdPreview = initStudentIdPreview;
window.validateSchoolId = validateSchoolId;
window.validatePhoneNumber = validatePhoneNumber;
window.validateName = validateName;
window.validateAddress = validateAddress;
window.validateSection = validateSection;
window.getValidationError = getValidationError;
window.initFormSubmission = initFormSubmission;
window.showSuccessModal = showSuccessModal;
window.initializeStudentsPage = initializeStudentsPage;
window.getTelegramStatus = getTelegramStatus;
window.getTelegramChatId = getTelegramChatId;
window.getTelegramStatusBadge = getTelegramStatusBadge;
window.renderTelegramStatus = renderTelegramStatus;
window.getTelegramTooltip = getTelegramTooltip;

console.log(' initializeStudentsPage exposed globally');
console.log(' students.js v2.4 loaded successfully - Reset button removed');