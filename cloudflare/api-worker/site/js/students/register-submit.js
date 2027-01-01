// ============================================
// FORM SUBMISSION WITH VALIDATION (UPDATED - v4.8)
// ============================================

function initFormSubmission() {
    var form = document.getElementById('studentForm');
    var submitBtn = document.getElementById('saveStudentBtn');
    
    if (!form) return;
    
    //  PHASE 4.6: Check if teacher mode (role-based, not readonly)
    var gradeInput = document.getElementById('grade');
    var _cu = null; try { var _ud = sessionStorage.getItem('currentUser'); if (_ud) _cu = JSON.parse(_ud); } catch(e) {}
    var isTeacherMode = _cu && _cu.role === 'Teacher';
    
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
            var msg = errorMessages[0] || 'Please complete all required student information.';
            if (window.ModalUI) {
                window.ModalUI.error({ title: 'Registration Incomplete', status: 'No student was created', message: msg, note: 'Required fields must be completed. Transfer In also requires Grade and Section.', actions: [{ label: 'OK', variant: 'primary', value: false, autofocus: true }] });
            } else {
                showNotification(msg, 'warning');
            }
            return;
        }

        // Teacher class must be present (hidden inputs are not [required])
        if (isTeacherMode) {
            var _gradeCheck = document.getElementById('grade');
            var _sectionCheck = document.getElementById('section');
            var _gVal = _gradeCheck ? _gradeCheck.value.trim() : '';
            var _sVal = _sectionCheck ? _sectionCheck.value.trim() : '';
            if (!_gVal || !_sVal) {
                showNotification('Teacher class not assigned. Please contact administrator.', 'danger');
                return;
            }
        }
        
        if (submitBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonStart(submitBtn, 'Saving...');
            } else {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Saving...';
            }
        }
        
        var formData = new FormData(form);
        
        if (genderSelect && genderSelect.value === 'Other' && otherGenderSelect) {
            formData.append('gender_specific', otherGenderSelect.value);
        }
        
        // PHASE 4.2: Add import error ID if in import error mode
        if (isImportErrorMode && currentImportErrorId) {
            formData.append('import_error_id', currentImportErrorId);
            console.log(' Adding import_error_id to form data:', currentImportErrorId);
        }
        
        var fileInput = document.getElementById('fileInput');
        var photoFile = null;

        console.log(' Checking for photo...');
        
        // PHASE 4.5: Check for existing photo from import first
        if (window._existingPhotoPath) {
            // Use existing photo path from import
            formData.append('existing_photo', window._existingPhotoPath);
            console.log(' Using existing photo from import:', window._existingPhotoPath);
            // Don't clear it yet - it will be cleared after successful save
        }
        
        if (fileInput && fileInput.files && fileInput.files.length > 0) {
            photoFile = fileInput.files[0];
            console.log(' Photo from file input:', photoFile.name, photoFile.size, 'bytes');
        } else if (AttendSync.Students.state.photoFile && AttendSync.Students.state.photoFile.size > 0) {
            photoFile = AttendSync.Students.state.photoFile;
            console.log(' Photo from AttendSync.Students.state.photoFile:', photoFile.name, photoFile.size, 'bytes');
        } else if (AttendSync.Students.state.photoFile && AttendSync.Students.state.photoFile.size > 0) {
            photoFile = AttendSync.Students.state.photoFile;
            console.log(' Photo from AttendSync.Students.state.photoFile:', photoFile.name, photoFile.size, 'bytes');
        } else {
            var previewImg = document.getElementById('photoPreviewImg');
            if (previewImg && previewImg.src && previewImg.src !== '' && previewImg.src.startsWith('data:image')) {
                if (fileInput && fileInput.files && fileInput.files.length > 0) {
                    photoFile = fileInput.files[0];
                    console.log(' Found photo on second check:', photoFile.name);
                } else {
                    try {
                        var dataURL = previewImg.src;
                        var blob = dataURLToBlob(dataURL);
                        if (blob) {
                            photoFile = new File([blob], 'student_photo.jpg', { type: 'image/jpeg' });
                            console.log(' Created file from data URL:', photoFile.name, photoFile.size, 'bytes');
                        }
                    } catch (err) {
                        console.warn('Could not convert data URL to file:', err);
                    }
                }
            }
        }

        if (photoFile && photoFile.size > 0) {
            formData.append('student_photo', photoFile, photoFile.name);
            console.log(' Photo appended to form data with key: student_photo');
            console.log(' Photo details:', {
                name: photoFile.name,
                size: photoFile.size,
                type: photoFile.type
            });
        } else {
            console.log(' No photo selected for upload');
        }
        
        console.log(' Form data being sent:');
        for (var pair of formData.entries()) {
            if (pair[0] === 'student_photo') {
                console.log('   student_photo: [FILE]', pair[1].name, pair[1].size, 'bytes');
            } else if (pair[0] === 'existing_photo') {
                console.log('   existing_photo:', pair[1]);
            } else {
                console.log('   ' + pair[0] + ':', pair[1]);
            }
        }
        
        var backendUrl = window.APP ? window.APP.BACKEND : '../backend/';

        // Prevent double submission already handled by disabled button; keep flag
        if (submitBtn && submitBtn.dataset.submitting === '1') {
            console.warn('Duplicate submission blocked');
            return;
        }
        if (submitBtn) submitBtn.dataset.submitting = '1';

        fetch(backendUrl + 'register_student.php', {
            method: 'POST',
            body: formData,
            credentials: 'same-origin'
        })
        .then(function(response) {
            console.log(' Response status:', response.status);
            // Always try to parse JSON even for 4xx/5xx  backend returns JSON errors
            return response.text().then(function(text) {
                var data;
                try {
                    data = text ? JSON.parse(text) : {};
                } catch (e) {
                    console.error('Non-JSON response:', text.substring(0, 2000));
                    // Surface real server output (trim HTML tags for readability)
                    var clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 300);
                    throw new Error(clean || 'Server returned invalid response (' + response.status + ')');
                }
                data._httpStatus = response.status;
                data._httpOk = response.ok;
                if (!response.ok && !data.message) {
                    data.message = 'Request failed (' + response.status + ')';
                }
                return data;
            });
        })
        .then(function(data) {
            console.log(' Server response:', data);

            if (submitBtn) {
                if (typeof Loading !== 'undefined') {
                    Loading.buttonEnd(submitBtn, '<i class="bi bi-save me-1"></i> Save Student');
                } else {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Student';
                }
                submitBtn.dataset.submitting = '0';
            }

            if (data.success) {
                // Professionally distinguish teacher pending vs admin success
                var isPending = !!(data.is_pending || data.is_teacher);
                try {
                    if (isPending) {
                        showTeacherPendingModal(data);
                        // Also show a clean toast for accessibility and audit
                        var studentName = (data.data && data.data.student_name) ? data.data.student_name : (document.getElementById('first_name').value + ' ' + document.getElementById('last_name').value).trim();
                        if (studentName) {
                            showNotification((studentName + "'s registration request has been sent to the Administrator for review."), 'pending');
                        } else {
                            showNotification('Student registration submitted for administrator review.', 'pending');
                        }
                    } else {
                        showSuccessModal(data.data);
                        showNotification('Student registered successfully.', 'success');
                    }
                } catch (modalErr) {
                    console.error('Modal display failed:', modalErr);
                    // Even if modal fails, still confirm success via toast
                    if (isPending) {
                        var sName = (data.data && data.data.student_name) ? data.data.student_name : 'Student';
                        showNotification((sName + "'s registration request has been sent to the Administrator for review."), 'pending');
                    } else {
                        showNotification('Student registered successfully.', 'success');
                    }
                }
                
                // ============================================
                // PHASE 4.5: Clear existing photo after successful save
                // ============================================
                window._existingPhotoPath = null;
                
                // ============================================
                // PHASE 4.2: AUTO-REMOVE FROM PENDING ERRORS
                // ============================================
                if (isImportErrorMode && currentImportErrorId && data.student_id) {
                    console.log(' Import error fixed! Student ID:', data.student_id);
                    
                    // Call handleImportErrorFixed to remove from pending list
                    if (typeof window.handleImportErrorFixed === 'function') {
                        window.handleImportErrorFixed(currentImportErrorId, data.student_id);
                    } else if (typeof window.markImportErrorImported === 'function') {
                        window.markImportErrorImported(currentImportErrorId, data.student_id)
                            .then(function(success) {
                                if (success) {
                                    console.log(' Import error marked as imported');
                                    clearImportErrorMode();
                                    // Refresh pending errors panel
                                    if (typeof window.loadAllPendingErrors === 'function') {
                                        setTimeout(window.loadAllPendingErrors, 300);
                                    }
                                }
                            });
                    } else {
                        clearImportErrorMode();
                    }
                }
                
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
                
                AttendSync.Students.state.photoFile = null;
                AttendSync.Students.state.photoFile = null;
                window._existingPhotoPath = null;
                
    if (otherGenderContainer) otherGenderContainer.style.display = 'none';
    if (otherGenderSelect) otherGenderSelect.value = '';
                
                // Clear import error mode if not already cleared
                if (isImportErrorMode) {
                    clearImportErrorMode();
                }
            } else {
                // Distinguish error types for precise feedback
                var msg = data.message || 'Registration failed.';
                var status = data._httpStatus || 0;
                if (status === 401) {
                    msg = 'Your session has expired. Please sign in again.';
                    showNotification(msg, 'danger');
                    // Optionally redirect to login after short delay
                } else if (/duplicate|already exists/i.test(msg)) {
                    showNotification(msg, 'warning');
                    if (window.ModalUI) { window.ModalUI.warning({ title: 'Duplicate Registration', status: 'No new record created', message: msg, note: 'A student with this identifier already exists. Review the existing record instead of creating a duplicate.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }); }
                } else if (/required|missing|invalid|grade|section|guardian|school id|phone/i.test(msg)) {
                    showNotification(msg, 'warning');
                } else if (status >= 500) {
                    showNotification('Unable to submit the registration request right now. Please try again.', 'danger');
                    console.error('Server error details:', msg);
                } else {
                    showNotification(msg, 'danger');
                }
            }
        })
        .catch(function(error) {
            console.error(' Error:', error);
            if (submitBtn) {
                if (typeof Loading !== 'undefined') {
                    Loading.buttonEnd(submitBtn, '<i class="bi bi-save me-1"></i> Save Student');
                } else {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Student';
                }
                submitBtn.dataset.submitting = '0';
            }
            // Surface real reason instead of generic
            var realMsg = (error && error.message) ? error.message : '';
            if (/Failed to fetch|NetworkError|Load failed/i.test(realMsg)) {
                showNotification('Network error. Please check your connection and try again.', 'danger');
            } else if (realMsg) {
                // Clean up technical prefixes
                var friendly = realMsg.replace(/^.*?:\s*/, '').trim();
                // If the real message looks like HTML or very long, fallback
                if (friendly.length > 250) friendly = 'Unable to submit the registration request. Please try again.';
                if (!friendly) friendly = 'Unable to submit the registration request. Please try again.';
                // Map auth errors
                if (/unauthorized|login|session/i.test(friendly)) {
                    showNotification('Your session has expired. Please sign in again.', 'danger');
                } else {
                    showNotification(friendly, 'danger');
                }
            } else {
                showNotification('Unable to submit the registration request. Please try again.', 'danger');
            }
        });
    });
}

// ============================================
// Helper: Convert Data URL to Blob
// ============================================

function dataURLToBlob(dataURL) {
    try {
        var parts = dataURL.split(',');
        var mimeType = parts[0].split(':')[1].split(';')[0];
        var byteString = atob(parts[1]);
        var arrayBuffer = new ArrayBuffer(byteString.length);
        var uint8Array = new Uint8Array(arrayBuffer);
        for (var i = 0; i < byteString.length; i++) {
            uint8Array[i] = byteString.charCodeAt(i);
        }
        return new Blob([arrayBuffer], { type: mimeType });
    } catch (e) {
        console.error('Error converting data URL to blob:', e);
        return null;
    }
}

// ============================================
// SUCCESS MODAL - REGISTER PAGE VERSION
// ============================================

function updateGuardianQRPanel(studentId) {
    if (!studentId) return;
    window._guardianQRGenerated = true;
    var url = qrImageUrl('guardian', studentId);
    // In-page blue Guardian QR panel.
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

    // Generic in-page panel IDs (if present).
    var gImg = document.getElementById('guardianQRImage');
    if (gImg) {
        gImg.src = url;
        gImg.style.display = 'block';
        gImg.onerror = function() { this.style.display = 'none'; };
    }
    var placeholder = document.getElementById('guardianQRPlaceholder');
    if (placeholder) placeholder.style.display = 'none';
    var dataEl = document.getElementById('guardianQRData');
    if (dataEl) dataEl.style.display = 'block';

    // Remove any "issued after registration" placeholder text.
    if (livePlaceholder && !liveImg) livePlaceholder.style.display = 'none';

}

function showExistingRegistrationSuccessModal() {
    var modal = document.getElementById('registrationSuccessModal') || document.getElementById('successModal');
    if (!modal) return false;
    try {
        if (window.bootstrap && window.bootstrap.Modal) {
            window.bootstrap.Modal.getOrCreateInstance(modal).show();
            return true;
        }
    } catch (e) { /* fall through */ }
    // Fallback: reveal the static modal without Bootstrap.
    modal.style.display = 'block';
    modal.classList.add('show');
    return true;
}

function showSuccessModal(data) {
    console.log(' [REGISTER] Showing success modal with data:', data);
    
    // Try to find the modal
    var modal = document.getElementById('successModal');
    
    if (!modal) {
        var pageContent = document.getElementById('page-content');
        if (pageContent) {
            modal = pageContent.querySelector('#successModal');
        }
    }
    
    if (!modal) {
        console.error(' Success modal not found in DOM');
        showNotification(' Student registered successfully!', 'success');
        return;
    }
    
    window._lastRegisteredStudent = data;
    
    // Get all modal elements - check if they exist first
    var studentName = document.getElementById('successStudentName');
    var studentId = document.getElementById('successStudentId');
    var studentIdShort = document.getElementById('successStudentIdShort');
    var studentNameHeader = document.getElementById('successStudentNameHeader');
    var studentQR = document.querySelector('#successStudentQR img') || document.querySelector('#successStudentQR');
    var guardianQR = document.querySelector('#successGuardianQR img') || document.querySelector('#successGuardianQR');
    var studentPhoto = document.getElementById('successStudentPhoto');
    var studentPhotoContainer = document.getElementById('successStudentPhotoContainer');
    var studentInitials = document.getElementById('successStudentInitials');
    var statusBadge = document.getElementById('telegramStatusBadge');
    
    var fullName = data.student_name || 'Student';
    
    // Only set textContent if elements exist
    if (studentName) studentName.textContent = fullName;
    if (studentId) studentId.textContent = 'ID: ' + (data.student_id || '---');
    if (studentIdShort) studentIdShort.textContent = data.student_id || '---';
    if (studentNameHeader) studentNameHeader.textContent = fullName + '  ' + (data.student_id || '');
    
    // Handle photo  reuse same logic as Students table (table.js getStudentPhotoHTML)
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
    
    // Set QR codes  always the authenticated serve_qr.php endpoint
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

    // Also update the in-page Guardian QR panel (not just the success modal).
    updateGuardianQRPanel(data.student_id);

    // Update status badge
    if (statusBadge) {
        statusBadge.innerHTML = '<i class="bi bi-clock"></i> Pending Linking';
        statusBadge.className = 'badge bg-warning bg-opacity-10 text-warning';
    }
    
    // Show the existing registration success modal (which contains the real
    // Student + Guardian QR panels), not a generic ModalUI modal.
    if (showExistingRegistrationSuccessModal()) {
        return;
    }
    if (window.ModalUI) {
        var sd = data || {};
        window.ModalUI.success({ id: 'registrationSuccessModal', title: 'Student Registered', status: 'Official Active record', message: (fullName + ' is now an official Active student.'), details: [ { label: 'Student', value: fullName }, { label: 'Student ID', value: sd.student_id || '---', code: true }, { label: 'School ID', value: sd.school_id || sd.schoolId || '---', code: true }, { label: 'Grade & Section', value: [sd.grade, sd.section].filter(Boolean).join(' - ') || '---' }, { label: 'Enrollment', value: (sd.enrollment_type === 'transfer' ? 'Transfer In' : 'Ordinary'), tone: sd.enrollment_type === 'transfer' ? 'info' : 'success' } ], actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }] });
        return;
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
        showNotification(' Student registered successfully!', 'success');
    }
}

// ============================================
// TEACHER PENDING APPROVAL MODAL - PHASE 4.8
// ============================================

function showTeacherPendingModal(data) {
    console.log(' [REGISTER] Showing teacher pending modal with data:', data);

    var payload = (data && data.data) ? data.data : {};
    var fullName = payload.student_name || 'Student';
    var studentId = payload.student_id || payload.school_id || '';
    var grade = payload.grade || '';
    var section = payload.section || '';
    var total = payload.total_students || data.total_students || 1;
    var requestId = payload.request_id || (data && data.request_id) || '';

    if (window.ModalUI && typeof window.ModalUI.pending === 'function') {
        var details = [
            { label: 'Student', value: fullName },
            { label: 'Student ID', value: studentId || 'Pending' },
            { label: 'Grade & Section', value: [grade, section].filter(Boolean).join(' - ') || 'Pending' }
        ];
        if (requestId) details.push({ label: 'Request ID', value: '#' + requestId, code: true });
        if (Number(total) > 1) details.push({ label: 'Records submitted', value: String(total) });

        window.ModalUI.pending({
            id: 'teacherPendingModal',
            title: 'Registration Submitted Successfully!',
            status: 'Pending Admin Approval',
            statusIcon: 'bi-hourglass-split',
            message: 'The registration request has been sent to the Administrator. The student record is not official yet - it will appear in the student list, attendance, SF2/SF4 and reports only after an Administrator approves it.',
            details: details,
            note: 'You will receive a notification once the request is reviewed.',
            size: 'md',
            backdropDismiss: false,
            actions: [
                {
                    label: 'Submit Another',
                    variant: 'secondary',
                    icon: 'bi-plus-lg',
                    onClick: function () { window.registerAnother(); }
                },
                {
                    label: 'Done',
                    variant: 'primary',
                    icon: 'bi-check2',
                    value: true,
                    autofocus: true
                }
            ]
        });
        return;
    }

    // Fallback when the shared component is unavailable.
    showNotification('Registration submitted successfully! Waiting for Administrator approval.', 'pending');
}

// ============================================
// HELPER FUNCTIONS FOR SUCCESS MODAL
// ============================================

window.downloadStudentQRFromSuccess = function() {
    var data = window._lastRegisteredStudent;
    if (data && data.student_id) {
        var link = document.createElement('a');
        link.href = qrImageUrl('student', data.student_id);
        link.download = 'student_' + data.student_id + '.png';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showNotification('Student QR downloaded!', 'success');
    } else {
        showNotification('No QR code found.', 'error');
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
        showNotification('Guardian QR downloaded!', 'success');
    } else {
        showNotification('No QR code found.', 'error');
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
    
    var pendingModal = document.getElementById('teacherPendingModal');
    if (pendingModal) {
        var pendingInstance = bootstrap.Modal.getInstance(pendingModal);
        if (pendingInstance) pendingInstance.hide();
    }
    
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
    
    AttendSync.Students.state.photoFile = null;
    window._existingPhotoPath = null;
    
    var backdrops = document.querySelectorAll('.modal-backdrop');
    backdrops.forEach(function(b) { b.remove(); });
    document.body.classList.remove('modal-open');
    
    // Clear import error mode if active
    if (isImportErrorMode) {
        clearImportErrorMode();
    }

    // Begin a clean Guardian QR preview cycle for the next student: the issued
    // QR still on the panel belongs to the previous registration. The prefilled
    // school id makes the live preview render immediately for the new form.
    window._guardianQRGenerated = false;
    if (typeof window.generateLiveGuardianQR === 'function') window.generateLiveGuardianQR();

    showNotification('Form cleared. Ready for next registration!', 'info');
};

window.goToStudents = function() {
    var modal = bootstrap.Modal.getInstance(document.getElementById('successModal'));
    if (modal) modal.hide();
    
    var pendingModal = document.getElementById('teacherPendingModal');
    if (pendingModal) {
        var pendingInstance = bootstrap.Modal.getInstance(pendingModal);
        if (pendingInstance) pendingInstance.hide();
    }
    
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
// EXPOSE REGISTRATION SUBMIT FUNCTIONS
// ============================================

AttendSync.Students.registration.submit.initFormSubmission = initFormSubmission;
AttendSync.Students.registration.submit.dataURLToBlob = dataURLToBlob;
AttendSync.Students.registration.submit.showSuccessModal = showSuccessModal;
AttendSync.Students.registration.submit.showTeacherPendingModal = showTeacherPendingModal;

// Modals use inline HTML for these
window.downloadStudentQRFromSuccess = downloadStudentQRFromSuccess;
window.printStudentQRFromSuccess = printStudentQRFromSuccess;
window.registerAnother = registerAnother;
window.goToStudents = goToStudents;

// Legacy global compatibility
window.initFormSubmission = initFormSubmission;
window.dataURLToBlob = dataURLToBlob;
window.showSuccessModal = showSuccessModal;
window.showTeacherPendingModal = showTeacherPendingModal;

console.log('? register-submit.js loaded');
