// ============================================
// TEACHER IMPORT FUNCTIONS (v5.0)
// ============================================

/**
 * Teacher Import - Handles import with strict teacher restrictions
 * First validates, then creates approval request (not direct insert)
 */
function handleImportTeacher(opts) {
    opts = opts || {};
    var allowEligible = !!opts.allowEligible;
    console.log('👨‍🏫 Teacher Import: Starting strict import...');
    
    var fileInput = document.getElementById('import_file');
    var photoInput = document.getElementById('photo_folder');
    var importBtn = document.getElementById('importBtn');
    var progressContainer = document.getElementById('importProgressContainer');
    var progressBar = document.getElementById('importProgressBar');
    var progressText = document.getElementById('importProgressText');

    var currentUserData = sessionStorage.getItem('currentUser');
    if (currentUserData) {
        try {
            var user = JSON.parse(currentUserData);
            if (user.role !== 'Teacher') {
                showNotification('You are logged in as ' + (user.role || 'unknown') + '. Please log in as Teacher to use this import.', 'danger');
                return;
            }
        } catch (e) {}
    }

    if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
        showNotification('Please select an Excel file to import.', 'warning');
        return;
    }

    var excelFile = fileInput.files[0];
    var validExtensions = ['xlsx', 'xls', 'csv'];
    var fileExt = excelFile.name.split('.').pop().toLowerCase();

    if (validExtensions.indexOf(fileExt) === -1) {
        showNotification('Invalid file type. Please upload .xlsx, .xls, or .csv files only.', 'danger');
        return;
    }

    if (window._teacherImportSubmitting) {
        showNotification('An import is already in progress. Please wait for it to complete before starting another.', 'warning');
        return;
    }

    // Show validation progress
    showNotification('🔍 Validating file...', 'info');

    var formData = new FormData();
    formData.append('file', excelFile);

    var photoInput = document.getElementById('photo_folder');
    var validPhotoExts = ['jpg','jpeg','png','webp'];
    if (photoInput && photoInput.files && photoInput.files.length > 0) {
        for (var i = 0; i < photoInput.files.length; i++) {
            var pf = photoInput.files[i];
            var pext = pf.name.split('.').pop().toLowerCase();
            if (validPhotoExts.indexOf(pext) === -1) continue;
            formData.append('photo_files[]', pf);
        }
    }
    if (typeof appendPhotoZipToForm === 'function') appendPhotoZipToForm(formData);

    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Validating...';
    }

    // STEP 1: Validate first (robust JSON handling)
    fetch(APP.BACKEND + 'import_students.php?action=preview', {
        method: 'POST',
        body: formData,
        credentials: 'same-origin'
    })
    .then(function(response) {
        return response.text().then(function(text){
            try {
                var data = JSON.parse(text);
                data._httpStatus = response.status;
                data._httpOk = response.ok;
                return data;
            } catch(e){
                console.error('Non-JSON preview response (status '+response.status+'):', text.substring(0,2000));
                throw new Error('Server returned invalid preview response ('+response.status+'): '+text.replace(/<[^>]*>/g,' ').trim().substring(0,300));
            }
        });
    })
    .then(function(previewData) {
        console.log('📋 Preview response:', previewData);

        // Check if validation was rejected
        if (previewData.rejected === true) {
            console.log('❌ Import rejected by backend');
            if (importBtn) {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
            showTeacherImportRejectionModal(previewData);
            return;
        }

        if (!previewData.success) {
            console.log('❌ Preview failed:', previewData.message);
            if (importBtn) {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
            showNotification(previewData.message || 'Validation failed.', 'danger');
            return;
        }

        // Check if there are invalid rows
        var validCount = previewData.data && previewData.data.valid ? previewData.data.valid : 0;
        var invalidCount = previewData.data && previewData.data.invalid ? previewData.data.invalid : 0;
        
        if (validCount === 0 && invalidCount > 0) {
            console.log('❌ No eligible rows found. All ' + invalidCount + ' rows belong to other classes or have errors.');
            if (importBtn) {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
            showTeacherImportRejectionModal(previewData);
            return;
        }
        
        if (invalidCount > 0 && validCount > 0 && !allowEligible) {
            console.log(validCount + ' eligible rows, ' + invalidCount + ' rows need attention - showing preview');
            showTeacherImportPreviewModal(previewData.data, previewData.teacher_grade, previewData.teacher_section);
            return;
        }

        // ============================================
        // CREATE APPROVAL REQUEST (all-valid or eligible-only)
        // ============================================
        var validRows = previewData.data.valid || 0;
        var totalRows = previewData.data.total || 0;
        var invalidRows = previewData.data.invalid || 0;

        if (invalidRows > 0) {
            console.log('Submitting ' + validRows + ' eligible row(s); ' + invalidRows + ' row(s) will be stored as validation errors.');
        } else {
            console.log('All ' + totalRows + ' rows are valid. Creating approval request...');
        }
        if (validRows <= 0) {
            showNotification('No eligible rows to submit.', 'warning');
            if (importBtn) { importBtn.disabled = false; importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import'; }
            return;
        }
        
        // STEP 2: Submit as approval request (not direct insert)
        var importFormData = new FormData();
        importFormData.append('file', excelFile);

        // Add photos if any (filter to supported extensions only)
        var validPhotoExtsTeacher = ['jpg','jpeg','png','webp'];
        var ignoredTeacher = 0;
        var validTeacherCount = 0;
        if (photoInput && photoInput.files && photoInput.files.length > 0) {
            for (var i = 0; i < photoInput.files.length; i++) {
                var f = photoInput.files[i];
                var ext = f.name.split('.').pop().toLowerCase();
                if (validPhotoExtsTeacher.indexOf(ext) === -1) {
                    ignoredTeacher++;
                    console.log('📷 Ignoring non-photo file:', f.name);
                    continue;
                }
                importFormData.append('photo_files[]', f);
                validTeacherCount++;
            }
            if (validTeacherCount > 0) console.log('📷 Photo folder selected:', validTeacherCount, 'valid photos ('+ignoredTeacher+' ignored)');
            else if (ignoredTeacher > 0) console.log('📷 Photo folder selected but no valid photos (ignored '+ignoredTeacher+')');
        }

        if (progressContainer) {
            progressContainer.style.display = 'block';
            progressBar.style.width = '0%';
            progressText.textContent = 'Submitting import request...';
        }

        if (importBtn) {
            importBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Submitting...';
        }

        var progressInterval = setInterval(function() {
            var currentWidth = parseInt(progressBar.style.width) || 0;
            if (currentWidth < 80) {
                var increment = Math.floor(Math.random() * 10) + 5;
                var newWidth = Math.min(currentWidth + increment, 80);
                progressBar.style.width = newWidth + '%';
                progressText.textContent = 'Processing... ' + newWidth + '%';
            }
        }, 500);

        // Use import_students.php - backend detects teacher role (robust JSON handling)
        var importUrl = APP.BACKEND + 'import_students.php';
        console.log('[Import-Teacher] Target:', importUrl, '| APP.VERSION:', APP.VERSION);
        window._teacherImportSubmitting = true;
        return fetch(importUrl, {
            method: 'POST',
            body: importFormData,
            credentials: 'same-origin',
            headers: {
                'X-AttendSync-Version': APP.VERSION || 'unknown'
            }
        })
        .then(function(response) {
            return response.text().then(function(text){
                try {
                    var data = JSON.parse(text);
                    data._httpStatus = response.status;
                    data._httpOk = response.ok;
                    data._rawText = text;
                    return data;
                } catch(e){
                    console.error('Non-JSON import response (status '+response.status+'):', text.substring(0,2000));
                    throw new Error('Server returned invalid response ('+response.status+'): '+text.replace(/<[^>]*>/g,' ').trim().substring(0,300));
                }
            });
        })
        .then(function(importData) {
            window._teacherImportSubmitting = false;
            clearInterval(progressInterval);
            if (progressBar) progressBar.style.width = '100%';
            if (progressText) progressText.textContent = 'Done!';

            if (importBtn) {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }

            setTimeout(function() {
                if (progressContainer) {
                    progressContainer.style.display = 'none';
                    if (progressBar) progressBar.style.width = '0%';
                }
            }, 1000);

            var isPendingResponse = !!(importData.is_pending || (importData.data && importData.data.is_pending));
            var isTeacherResponse = !!(importData.is_teacher || (importData.data && importData.data.is_teacher));

            if (importData.success && isPendingResponse) {
                // Teacher submission - show pending modal
                try {
                    showTeacherImportPendingModal(importData);
                } catch (modalErr) {
                    console.error('Pending modal render failed:', modalErr);
                    var pendingCount = (importData.student_count || (importData.data && (importData.data.student_count || importData.data.submitted)) || (importData.data && importData.data.total) || 0);
                    var pendingReqId = (importData.request_id || (importData.data && importData.data.request_id) || '');
                    showNotification('Registration submitted successfully: ' + pendingCount + ' student(s) pending Admin approval.' + (pendingReqId ? ' Request ID: #' + pendingReqId : ''), 'success');
                }
                
                // Reset form
                fileInput.value = '';
                if (photoInput) photoInput.value = '';
                var fp = document.getElementById('filePreviewContainer'); if (fp) fp.style.display = 'none';
                var pp = document.getElementById('photoPreviewContainer'); if (pp) pp.style.display = 'none';
                var pc = document.getElementById('photoCountDisplay'); if (pc) pc.textContent = '';

                if (typeof loadRecentImports === 'function') {
                    try { loadRecentImports(); } catch (e) { console.warn('loadRecentImports failed:', e); }
                }

            } else if (importData.success) {
                // Admin import - show success modal (with photo warnings)
                var imported = importData.data.imported || 0;
                var photosMatched = importData.data.photos_matched || 0;
                var photosMissing = importData.data.photos_missing || 0;
                var photosTotal = importData.data.photos_total || 0;
                var photoErrors = importData.data.photo_errors || [];
                var photoWarning = importData.data.photo_warning || null;
                var totalPhotos = photosMatched + photosMissing;
                var guardiansCreated = importData.data.guardians_created || 0;
                var guardiansReused = importData.data.guardians_reused || 0;
                var guardiansUsed = guardiansCreated + guardiansReused;
                var hasPhotoIssues = photoErrors.length > 0 || photoWarning || (photosMissing > 0 && photosTotal > 0);

                var message = imported + ' students imported successfully';
                if (guardiansUsed > 0) {
                    message += ', ' + guardiansUsed + ' guardian' + (guardiansUsed > 1 ? 's' : '') + ' ' + 
                               (imported > guardiansUsed ? '(with sibling reuse)' : 'created');
                }
                if (photosTotal > 0 || photosMatched > 0) {
                    message += ', ' + photosMatched + ' photos matched';
                    if (photosMissing > 0) message += ', ' + photosMissing + ' missing';
                }
                if (photoErrors.length > 0) message += '. ⚠️ ' + photoErrors.length + ' photo(s) could not be attached';
                else if (photoWarning) message += '. ⚠️ Photo folder warning';

                if (hasPhotoIssues) showNotification(message, 'warning');
                else showNotification(message, 'success');
                // Use the enhanced modal that shows photo warnings
                if (typeof showImportSummaryModal === 'function') showImportSummaryModal(importData.data);
                else if (typeof window.showImportSummaryModal === 'function') window.showImportSummaryModal(importData.data);

                fileInput.value = '';
                if (photoInput) photoInput.value = '';
                var fp2 = document.getElementById('filePreviewContainer'); if (fp2) fp2.style.display = 'none';
                var pp2 = document.getElementById('photoPreviewContainer'); if (pp2) pp2.style.display = 'none';
                var pc2 = document.getElementById('photoCountDisplay'); if (pc2) pc2.textContent = '';

                if (typeof loadStudents === 'function') {
                    loadStudents(1);
                }
                if (typeof loadRecentImports === 'function') {
                    loadRecentImports();
                }

            } else if (importData.code === 'DUPLICATE_PENDING_REQUEST') {
                // Duplicate pending guard: show a clear duplicate warning, not "Import Failed".
                console.warn('Duplicate pending registration blocked:', importData.message);
                if (progressContainer) {
                    progressContainer.style.display = 'none';
                }
                if (importBtn) {
                    importBtn.disabled = false;
                    importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
                }
                if (typeof showTeacherImportDuplicateModal === 'function') {
                    try { showTeacherImportDuplicateModal(importData); } catch (dupErr) { showNotification(importData.message || 'A pending registration request already exists for these students.', 'warning'); }
                }
            } else {
                console.warn('Import failed (success:false):', importData);
                if (importData.data && (importData.data.photo_errors || importData.data.photo_warning)) {
                    if (typeof showImportSummaryModal === 'function') showImportSummaryModal(importData.data);
                    else showNotification(importData.message || 'Import failed.', 'danger');
                } else if (typeof showImportErrorModal === 'function') {
                    showImportErrorModal(importData.message || 'Import failed.', importData);
                } else {
                    showNotification(importData.message || 'Import failed.', 'danger');
                }
                if (progressContainer) {
                    progressContainer.style.display = 'none';
                }
            }
        });
    })
    .catch(function(error) {
        window._teacherImportSubmitting = false;
        console.error('❌ Import error (catch):', error);
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
        }
        if (progressContainer) {
            progressContainer.style.display = 'none';
        }
        if (typeof showImportErrorModal === 'function') {
            showImportErrorModal(error.message || 'An error occurred during import. Please try again.', { _rawError: error.message });
        } else {
            showNotification('An error occurred during import: ' + error.message, 'danger');
        }
    });
}

/**
 * Teacher Preview - Preview import with teacher restrictions
 * The backend detects teacher role and shows teacher-specific preview
 */
function previewImportTeacher() {
    console.log('👨‍🏫 Teacher Preview: Previewing import...');
    previewImport();
}

/**
 * Download Teacher Import Template
 * Template WITHOUT Grade and Section columns (auto-assigned by backend)
 */
async function downloadAttendSyncTemplate() {
    try {
        var url = (window.APP ? window.APP.BASE_PATH : '') + 'templates/AttendSync_Student_Registration_Template.xlsx';
        var resp = await fetch(url);
        if (!resp.ok) throw new Error('Template download failed: ' + resp.status);
        var blob = await resp.blob();
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'AttendSync_Student_Registration_Template.xlsx';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function(){ URL.revokeObjectURL(link.href); }, 1000);
        if (window.ModalUI) { window.ModalUI.success({ title: 'Template Downloaded', status: 'New Excel template', message: 'AttendSync_Student_Registration_Template.xlsx downloaded.', details: [{ label: 'Photo Filename', value: 'Match image filename in selected folder' }, { label: 'Admin / Teacher', value: 'Same columns' }], actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }] }); }
        else if (typeof showNotification === 'function') showNotification('Template downloaded successfully!');
    } catch (e) {
        if (window.ModalUI) { window.ModalUI.error({ title: 'Template Download Failed', status: 'Nothing downloaded', message: e && e.message ? e.message : 'Could not download template.', actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }] }); }
        else if (typeof showNotification === 'function') showNotification('Template download failed.', 'danger');
    }
}
function downloadImportTemplateTeacher() { return downloadAttendSyncTemplate(); }

/**
 * Teacher Import Full - Complete import with teacher-specific summary
 * DEPRECATED: Use handleImportTeacher() instead
 */
function handleImportTeacherFull() {
    console.log('👨‍🏫 Teacher Import Full: Delegating to handleImportTeacher()...');
    handleImportTeacher();
}

/**
 * Teacher Import Summary Modal (No Fix Buttons - Admin only)
 */
function showTeacherImportSummaryModal(data, teacherGrade, teacherSection) {
    data = data || {};
    if (window.ModalUI) window.ModalUI.close('importSummaryModal');

    var photosMatched = data.photos_matched || 0;
    var photosMissing = data.photos_missing || 0;
    var photosTotal = data.photos_total || 0;
    var imported = data.imported || 0;
    var skipped = data.skipped || 0;
    var failed = data.failed || 0;
    var total = data.total || 0;
    var errorCount = data.error_count || 0;
    var guardiansCreated = data.guardians_created || 0;
    var guardiansReused = data.guardians_reused || 0;
    var guardiansUsed = guardiansCreated + guardiansReused;

    var processed = imported + skipped + failed;
    var issues = skipped + failed + errorCount;

    var isSuccess = imported > 0 && skipped === 0 && failed === 0 && errorCount === 0;
    var isPartial = imported > 0 && issues > 0;
    var isFailed = imported === 0 && issues > 0;
    var state = isSuccess ? 'success' : isPartial ? 'warning' : isFailed ? 'error' : 'info';

    var title = isSuccess ? 'Import Complete!'
        : isPartial ? 'Partial Import'
        : isFailed ? 'Import Failed'
        : 'Nothing to Import';

    var status = isSuccess ? 'All records imported'
        : isPartial ? 'Some rows need attention'
        : isFailed ? 'No students were imported'
        : 'No changes made';

    var message = isSuccess
        ? imported + ' student' + (imported === 1 ? '' : 's') + ' imported to Grade ' + teacherGrade + ' - Section ' + teacherSection + '.'
        : isPartial
            ? imported + ' student' + (imported === 1 ? '' : 's') + ' imported, but ' + issues + ' row' + (issues === 1 ? '' : 's') + ' need attention.'
            : isFailed
                ? 'No students were imported. Please review the file and try again.'
                : 'The file produced no student records, so nothing was changed.';

    var details = [
        { label: 'Rows processed', value: String(processed) },
        { label: 'Imported', value: String(imported), tone: imported > 0 ? 'success' : 'muted' },
        { label: 'Skipped / failed', value: String(skipped + failed), tone: (skipped + failed) > 0 ? 'warning' : 'muted' }
    ];
    if (photosTotal > 0) {
        details.push({
            label: 'Photos attached',
            value: String(photosMatched) + ' of ' + String(photosTotal),
            tone: photosMissing > 0 ? 'warning' : 'success'
        });
    }
    if (guardiansUsed > 0) {
        details.push({
            label: 'Guardians',
            value: String(guardiansUsed) +
                (guardiansCreated > 0 ? ' (' + guardiansCreated + ' new)' : '') +
                (guardiansReused > 0 ? ' (' + guardiansReused + ' reused)' : '')
        });
    }
    if (teacherGrade && teacherSection) {
        details.push({ label: 'Assigned class', value: 'Grade ' + teacherGrade + ' - Section ' + teacherSection });
    }

    var content = '';
    if (errorCount > 0) {
        content += '<div class="as-modal__note" style="border-left-color:#b7791f;">' +
            errorCount + ' row' + (errorCount === 1 ? '' : 's') + ' have errors and were stored for the Administrator to fix.' +
            '</div>';
    }

    var actions = [{ label: 'Close', variant: 'secondary', value: false }];
    if (imported > 0) {
        actions.push({
            label: 'View Students',
            variant: 'primary',
            icon: 'bi-people',
            autofocus: true,
            onClick: function () { closeImportModalAndGoToStudents(); }
        });
    }

    window.ModalUI.open({
        id: 'importSummaryModal',
        type: state,
        size: 'md',
        title: title,
        status: status,
        message: message,
        details: details,
        content: content,
        backdropDismiss: false,
        actions: actions
    });
}

// ============================================
// TEACHER IMPORT PENDING MODAL - v5.0
// ============================================

function showTeacherImportPendingModal(data) {
    var pendingData = (data && data.data) || {};
    var total = data.student_count || pendingData.student_count || pendingData.submitted || pendingData.total || data.total_students || pendingData.total_students || 0;
    var requestId = data.request_id || pendingData.request_id || '';
    if (window.ModalUI) window.ModalUI.close('teacherImportPendingModal');

    var details = [
        { label: 'Students submitted', value: String(total) },
        { label: 'Status', value: 'Pending Administrator approval', tone: 'info' }
    ];
    if (requestId) details.push({ label: 'Request ID', value: '#' + requestId, code: true });

    window.ModalUI.pending({
        id: 'teacherImportPendingModal',
        title: 'Registration Submitted Successfully!',
        status: 'PENDING ADMIN APPROVAL',
        statusIcon: 'bi-hourglass-split',
        message: 'Your uploaded student records were received and are waiting for Administrator approval. Nothing is final yet.',
        details: details,
        content: '<div class="as-modal__note" style="border-left-color:#4f46e5;">' +
            '<strong>These students will not appear in:</strong>' +
            '<ul style="margin:6px 0 0;padding-left:18px;font-size:.8rem;">' +
            '<li>Student List</li>' +
            '<li>Attendance &amp; QR Scanner</li>' +
            '<li>Reports &amp; SF4</li>' +
            '<li>Telegram &amp; Guardian Linking</li>' +
            '</ul>' +
            '<div style="margin-top:8px;"><strong>until an administrator approves this request.</strong></div>' +
            '</div>',
        backdropDismiss: false,
        actions: [
            {
                label: 'Import Another',
                variant: 'secondary',
                icon: 'bi-plus-circle',
                onClick: function () {
                    if (typeof window.clearFilePreview === 'function') window.clearFilePreview();
                    location.reload();
                }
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
}

/**
 * Show Teacher Import Duplicate Pending Modal
 * Shown when a submission is blocked by the backend duplicate-pending guard.
 */
function showTeacherImportDuplicateModal(data) {
    var dupIds = (data && data.duplicate_school_ids) || (data && data.data && data.data.duplicate_school_ids) || [];
    if (window.ModalUI) window.ModalUI.close('teacherImportDuplicateModal');

    window.ModalUI.warning({
        id: 'teacherImportDuplicateModal',
        title: 'Duplicate Pending Request',
        status: 'Pending registration already exists',
        message: 'A pending registration request already exists for ' + (dupIds.length ? dupIds.join(', ') : 'these students') + '.',
        note: 'The submission was blocked to prevent duplicate pending requests. No new request was created. Please wait for the Administrator to review the existing request before submitting again.',
        backdropDismiss: false,
        actions: [{ label: 'Close', variant: 'secondary', value: false, autofocus: true }]
    });
}

// ============================================
// TEACHER STRICT IMPORT FUNCTIONS (v4.9)
// All-or-nothing validation for Teacher imports
// ============================================

/**
 * Teacher Strict Preview - Validates all rows before import
 * Rejects entire file if ANY row has errors
 */
function previewImportTeacherStrict() {
    console.log('👨‍🏫 Teacher Strict Preview: Validating all rows...');
    
    var fileInput = document.getElementById('import_file');
    
    var currentUserData = sessionStorage.getItem('currentUser');
    if (currentUserData) {
        try {
            var user = JSON.parse(currentUserData);
            if (user.role !== 'Teacher') {
                showNotification('You are logged in as ' + (user.role || 'unknown') + '. Please log in as Teacher to validate imports.', 'danger');
                return;
            }
        } catch (e) {}
    }
    
    if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
        showNotification('Please select an Excel file first.', 'warning');
        return;
    }

    var excelFile = fileInput.files[0];
    var validExtensions = ['xlsx', 'xls', 'csv'];
    var fileExt = excelFile.name.split('.').pop().toLowerCase();

    if (validExtensions.indexOf(fileExt) === -1) {
        showNotification('Invalid file type. Please upload .xlsx, .xls, or .csv files only.', 'danger');
        return;
    }

    var formData = new FormData();
    formData.append('file', excelFile);

    var photoInput = document.getElementById('photo_folder');
    var validPhotoExts = ['jpg','jpeg','png','webp'];
    if (photoInput && photoInput.files && photoInput.files.length > 0) {
        for (var i = 0; i < photoInput.files.length; i++) {
            var pf = photoInput.files[i];
            var pext = pf.name.split('.').pop().toLowerCase();
            if (validPhotoExts.indexOf(pext) === -1) continue;
            formData.append('photo_files[]', pf);
        }
    }

    showNotification('Validating file...', 'info');
    
    var importBtn = document.getElementById('importBtn');
    var validateBtn = document.getElementById('validateBtn');
    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Validating...';
    }
    if (validateBtn) {
        validateBtn.disabled = true;
        validateBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Validating...';
    }

    fetch(APP.BACKEND + 'import_students.php?action=preview', {
        method: 'POST',
        body: formData,
        credentials: 'same-origin'
    })
    .then(function(response) {
        return response.text().then(function(text) {
            try { var data = JSON.parse(text); data._httpStatus = response.status; return data; } catch(e) { throw new Error('Server returned invalid response ('+response.status+')'); }
        });
    })
    .then(function(data) {
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
        }
        if (validateBtn) {
            validateBtn.disabled = false;
            validateBtn.innerHTML = '<i class="bi bi-eye me-1"></i> Validate';
        }

        // Check if the preview was rejected
        if (data.rejected) {
            showTeacherImportRejectionModal(data);
            return;
        }

        if (data.success && data.action === 'preview') {
            // Check if there are invalid rows
            if (data.data.invalid > 0) {
                var invalid = data.data.invalid;
                var valid = data.data.valid;
                showNotification(invalid + ' record(s) contain errors. ' + valid + ' ready to import. See details.', 'warning');
                showTeacherImportPreviewModal(data.data, data.teacher_grade, data.teacher_section);
            } else {
                var total = data.data.valid || data.data.total || 0;
                showNotification('Validation successful — ' + total + ' student record(s) are ready to import.', 'success');
                showTeacherImportSuccessPreviewModal(data.data, data.teacher_grade, data.teacher_section);
            }
        } else {
            var msg = data.message || 'Failed to validate file.';
            if (data._httpStatus === 401) msg = 'Your session has expired. Please sign in again.';
            showNotification(msg, 'danger');
        }
    })
    .catch(function(error) {
        console.error('Preview error:', error);
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
        }
        if (validateBtn) {
            validateBtn.disabled = false;
            validateBtn.innerHTML = '<i class="bi bi-eye me-1"></i> Validate';
        }
        var msg = error && error.message ? error.message : '';
        if (/unauthorized|session|401/i.test(msg)) {
            showNotification('Your session has expired. Please sign in again.', 'danger');
        } else if (msg) {
            var clean = msg.replace(/^.*?:\s*/, '').trim().substring(0, 250);
            showNotification(clean || 'Unable to validate file. Please try again.', 'danger');
        } else {
            showNotification('Unable to validate file. Please try again.', 'danger');
        }
    });
}

/**
 * Show Teacher Import Rejection Modal
 */
function showTeacherImportRejectionModal(data) {
    data = data || {};
    if (window.ModalUI) window.ModalUI.close('importRejectionModal');

    var payload = data.data || {};
    var rowErrors = payload.row_errors || [];
    var errorCount = payload.error_count || rowErrors.length || 0;
    var teacherGrade = data.teacher_grade || '';
    var teacherSection = data.teacher_section || '';
    var expectedGrade = payload.expected_grade || teacherGrade;
    var expectedSection = payload.expected_section || teacherSection;

    var esc = (typeof window.escapeHtml === 'function')
        ? window.escapeHtml
        : (window.ModalUI ? window.ModalUI.escape : function (v) { return String(v == null ? '' : v); });

    var rowsHtml = rowErrors.map(function (err) {
        var errorsHtml = (err.errors || []).map(function (e) {
            return '<div style="color:#b91c1c;font-size:.76rem;">' + esc(e) + '</div>';
        }).join('');
        return '<tr>' +
            '<td style="font-weight:700;vertical-align:top;">' + esc(err.row) + '</td>' +
            '<td>' + errorsHtml + '</td>' +
            '</tr>';
    }).join('');

    var table = '<div class="as-modal__scroll" style="max-height:280px;">' +
        '<table class="table table-sm mb-0"><thead><tr><th style="width:70px;">Row</th><th>Issue</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody></table></div>';

    var details = [
        { label: 'Rows rejected', value: String(errorCount), tone: 'danger' },
        { label: 'Students imported', value: '0', tone: 'muted' }
    ];
    if (teacherGrade && teacherSection) {
        details.push({ label: 'Your assigned class', value: 'Grade ' + teacherGrade + ' - Section ' + teacherSection });
    }
    if (expectedGrade || expectedSection) {
        details.push({ label: 'File class', value: 'Grade ' + (expectedGrade || '—') + ' - Section ' + (expectedSection || '—'), tone: 'warning' });
    }

    window.ModalUI.error({
        id: 'importRejectionModal',
        size: 'lg',
        title: 'Import Cancelled',
        status: '0 students imported',
        message: 'The uploaded Excel file contains rows that cannot be imported. Please fix the issues below and try again.',
        details: details,
        content: table,
        note: 'The whole file was rejected. No student records were created or changed.',
        backdropDismiss: false,
        actions: [
            { label: 'Close', variant: 'secondary', value: false },
            {
                label: 'Download Template',
                variant: 'warning',
                icon: 'bi-download',
                autofocus: true,
                onClick: function () { window.downloadImportTemplateTeacher(); }
            }
        ]
    });
}

/**
 * Show Teacher Import Preview Modal (with errors)
 */
function showTeacherImportPreviewModal(data, teacherGrade, teacherSection) {
    data = data || {};
    if (window.ModalUI) window.ModalUI.close('importPreviewModal');

    var rows = data.rows || [];
    var total = data.total || 0;
    var valid = data.valid || 0;
    var invalid = data.invalid || 0;
    var headers = data.headers || [];
    var photosMatchedCount = data.photos_matched || 0;
    var photosMissingCount = data.photos_missing || 0;
    var photoErrorsList = data.photo_errors || [];
    var photoFileMap = {};
    try { var pfInput = document.getElementById('photo_folder'); if (pfInput && pfInput.files) { for (var pi=0; pi<pfInput.files.length; pi++){ var pf=pfInput.files[pi]; var pfn=(pf.name||'').toLowerCase(); if(pfn) photoFileMap[pfn]=pf; } } } catch(e){}
    function photoThumbHtml(photo,row){ var fname=(photo&&(photo.filename||photo.name))||(row&&row.data&&(row.data.photo_filename||row.data.photo))||''; fname=String(fname||''); var f=photoFileMap[fname.toLowerCase()]; var url=f?URL.createObjectURL(f):''; if(photo&&photo.matched&&url){ return '<div style="display:flex;align-items:center;gap:6px;"><img src="'+url+'" style="width:30px;height:30px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;"><div><div style="font-size:.68rem;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+fname+'</div><div style="color:#047857;font-size:.64rem;">Matched</div></div></div>'; } if(fname){ return '<div style="font-size:.68rem;"><div style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+fname+'</div><div style="color:#b91c1c;">Missing</div></div>'; } return '<span style="color:#94a3b8;font-size:.68rem;">No photo</span>'; }

    var esc = (typeof window.escapeHtml === 'function')
        ? window.escapeHtml
        : (window.ModalUI ? window.ModalUI.escape : function (v) { return String(v == null ? '' : v); });

    var headHtml = '<tr><th style="width:52px;">#</th>' +
        headers.map(function (h) { return '<th>' + esc(String(h).replace(/_/g, ' ').toUpperCase()) + '</th>'; }).join('') +
        '<th style="width:160px;">Photo</th><th style="width:96px;">Status</th><th style="width:180px;">Issues</th></tr>';

    var bodyHtml = rows.map(function (row) {
        var isInvalid = !row.valid;
        var issues = [];
        if (row.errors) issues = issues.concat(row.errors);
        if (row.warnings) issues = issues.concat(row.warnings);
        var issuesText = issues.length ? issues.map(function (i) { return esc(i); }).join('<br>') : '—';
        var statusBadge = isInvalid
            ? '<span class="as-modal__pill" style="--as-accent:#b91c1c;--as-accent-soft:#fef2f2;--as-accent-line:rgba(220,38,38,.22);">Invalid</span>'
            : '<span class="as-modal__pill" style="--as-accent:#047857;--as-accent-soft:#e9f8f1;--as-accent-line:rgba(15,157,110,.22);">Valid</span>';
        var cells = headers.map(function (h) {
            var value = row.data && row.data[h] != null ? row.data[h] : '';
            return '<td>' + (value !== '' ? esc(value) : '<span style="color:#94a3b8;">—</span>') + '</td>';
        }).join('');
        return '<tr>' +
            '<td style="font-weight:700;">' + esc(row.excel_row) + '</td>' +
            cells +
            '<td>' + photoThumbHtml(row.photo || row.photo_match, row) + '</td>' +
            '<td>' + statusBadge + '</td>' +
            '<td style="font-size:.72rem;color:#b91c1c;">' + issuesText + '</td>' +
            '</tr>';
    }).join('');

    var table = '<div class="as-modal__scroll" style="max-height:300px;">' +
        '<table class="table table-sm mb-0"><thead>' + headHtml + '</thead><tbody>' + bodyHtml + '</tbody></table></div>';

    var details = [
        { label: 'Rows found', value: String(total) },
        { label: 'Valid', value: String(valid), tone: valid > 0 ? 'success' : 'muted' },
        { label: 'Need attention', value: String(invalid), tone: invalid > 0 ? 'danger' : 'muted' },
        { label: 'Photos matched', value: String(photosMatchedCount), tone: photosMatchedCount>0?'success':'muted' },
        { label: 'Photos missing', value: String(photosMissingCount), tone: photosMissingCount>0?'warning':'muted' }
    ];
    if (teacherGrade && teacherSection) {
        details.push({ label: 'Your assigned class', value: 'Grade ' + teacherGrade + ' - Section ' + teacherSection });
    }

    var actions = [{ label: 'Close', variant: 'secondary', value: false }];
    if (valid > 0) {
        actions.push({
            label: 'Import ' + valid + ' Eligible Student' + (valid > 1 ? 's' : ''),
            variant: 'success',
            icon: 'bi-upload',
            autofocus: true,
            onClick: function () { window.confirmImportTeacherEligible(); }
        });
    } else {
        actions.push({
            label: 'Download Template',
            variant: 'warning',
            icon: 'bi-download',
            autofocus: true,
            onClick: function () { window.downloadImportTemplateTeacher(); }
        });
    }

    window._previewData = data;

    window.ModalUI.warning({
        id: 'importPreviewModal',
        size: 'xl',
        title: 'Validation Errors Found',
        status: 'Review before importing',
        message: invalid + ' row' + (invalid === 1 ? '' : 's') + ' have errors. Rows that do not match your class will be skipped.',
        details: details,
        content: table,
        note: valid > 0
            ? valid + ' eligible student(s) will be submitted for approval. ' + invalid + ' row(s) will be skipped.'
            : 'No rows match your assigned class, so nothing can be imported.',
        backdropDismiss: false,
        actions: actions
    });
}

/**
 * Show Teacher Import Success Preview Modal
 */
function showTeacherImportSuccessPreviewModal(data, teacherGrade, teacherSection) {
    data = data || {};
    if (window.ModalUI) window.ModalUI.close('importPreviewModal');

    var total = data.total || 0;
    var valid = data.valid || 0;

    var details = [
        { label: 'Total rows', value: String(total) },
        { label: 'Valid rows', value: String(valid), tone: 'success' },
        { label: 'Photos matched', value: String(data.photos_matched || 0), tone: (data.photos_matched||0)>0?'success':'muted' },
        { label: 'Photos missing', value: String(data.photos_missing || 0), tone: (data.photos_missing||0)>0?'warning':'muted' }
    ];
    if (teacherGrade && teacherSection) {
        details.push({ label: 'Your assigned class', value: 'Grade ' + teacherGrade + ' - Section ' + teacherSection });
    }

    window._previewData = data;

    window.ModalUI.info({
        id: 'importPreviewModal',
        title: 'All Rows Valid',
        status: 'Ready to submit',
        message: 'All ' + total + ' row' + (total === 1 ? '' : 's') + ' passed validation. Importing submits them to the Administrator for approval.',
        details: details,
        note: 'Submitted students stay pending until an Administrator approves them.',
        backdropDismiss: false,
        actions: [
            { label: 'Close', variant: 'secondary', value: false },
            {
                label: 'Import All (' + valid + ')',
                variant: 'primary',
                icon: 'bi-upload',
                autofocus: true,
                onClick: function () { window.confirmImportTeacherStrict(); }
            }
        ]
    });
}

/**
 * Confirm Teacher Strict Import
 */
function confirmImportTeacherStrict() {
    if (window.ModalUI) window.ModalUI.close('importPreviewModal');

    var previewData = window._previewData;
    if (!previewData) {
        showNotification('No preview data found. Please try again.', 'error');
        return;
    }

    if (previewData.invalid > 0) {
        showNotification('Cannot import: ' + previewData.invalid + ' row(s) have errors. Please fix them first.', 'danger');
        return;
    }

    var validRows = (previewData.rows || []).filter(function (row) { return row.valid; });
    if (validRows.length === 0) {
        showNotification('No valid rows to import.', 'warning');
        return;
    }

    return window.ModalUI.confirm({
        title: 'Submit ' + validRows.length + ' student' + (validRows.length === 1 ? '' : 's') + '?',
        message: 'All rows passed validation. The records will be submitted to the Administrator and stay pending until approved.',
        details: [
            { label: 'Students', value: String(validRows.length), tone: 'success' },
            { label: 'Result', value: 'Pending approval', tone: 'info' }
        ],
        confirmLabel: 'Submit for Approval',
        confirmIcon: 'bi-upload',
        cancelLabel: 'Cancel',
        backdropDismiss: false
    }).then(function (confirmed) {
        if (!confirmed) return false;
        handleImportTeacher();
        return true;
    });
}

// ============================================
// CONFIRM ELIGIBLE ROW IMPORT (mixed valid/invalid)
// ============================================

function confirmImportTeacherEligible() {
    if (window.ModalUI) window.ModalUI.close('importPreviewModal');

    var previewData = window._previewData || {};
    var valid = previewData.valid || 0;

    return window.ModalUI.confirm({
        title: 'Import eligible students?',
        message: 'Only rows matching your assigned class will be submitted. Rows belonging to other classes are skipped.',
        details: [
            { label: 'Eligible rows', value: String(valid), tone: valid > 0 ? 'success' : 'muted' },
            { label: 'Result', value: 'Pending approval', tone: 'info' }
        ],
        confirmLabel: 'Submit for Approval',
        confirmIcon: 'bi-upload',
        cancelLabel: 'Cancel',
        backdropDismiss: false
    }).then(function (confirmed) {
        if (!confirmed) return false;
        handleImportTeacher({ allowEligible: true });
        return true;
    });
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

AttendSync.Students.import.teacher.handleImportTeacher = handleImportTeacher;
AttendSync.Students.import.teacher.previewImportTeacher = previewImportTeacher;
AttendSync.Students.import.teacher.downloadImportTemplateTeacher = downloadImportTemplateTeacher;
AttendSync.Students.import.teacher.handleImportTeacherFull = handleImportTeacherFull;
AttendSync.Students.import.teacher.showTeacherImportSummaryModal = showTeacherImportSummaryModal;
AttendSync.Students.import.teacher.showTeacherImportPendingModal = showTeacherImportPendingModal;
AttendSync.Students.import.teacher.previewImportTeacherStrict = previewImportTeacherStrict;
AttendSync.Students.import.teacher.showTeacherImportRejectionModal = showTeacherImportRejectionModal;
AttendSync.Students.import.teacher.showTeacherImportPreviewModal = showTeacherImportPreviewModal;
AttendSync.Students.import.teacher.showTeacherImportSuccessPreviewModal = showTeacherImportSuccessPreviewModal;
AttendSync.Students.import.teacher.confirmImportTeacherStrict = confirmImportTeacherStrict;
AttendSync.Students.import.teacher.confirmImportTeacherEligible = confirmImportTeacherEligible;
AttendSync.Students.import.teacher.showTeacherImportDuplicateModal = showTeacherImportDuplicateModal;

window.handleImportTeacher = handleImportTeacher;
window.previewImportTeacher = previewImportTeacher;
window.downloadImportTemplateTeacher = downloadImportTemplateTeacher;
window.handleImportTeacherFull = handleImportTeacherFull;
window.showTeacherImportSummaryModal = showTeacherImportSummaryModal;
window.showTeacherImportPendingModal = showTeacherImportPendingModal;
window.previewImportTeacherStrict = previewImportTeacherStrict;
window.showTeacherImportRejectionModal = showTeacherImportRejectionModal;
window.showTeacherImportPreviewModal = showTeacherImportPreviewModal;
window.showTeacherImportSuccessPreviewModal = showTeacherImportSuccessPreviewModal;
window.confirmImportTeacherStrict = confirmImportTeacherStrict;
window.confirmImportTeacherEligible = confirmImportTeacherEligible;
window.showTeacherImportDuplicateModal = showTeacherImportDuplicateModal;
