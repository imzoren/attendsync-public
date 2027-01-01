// ============================================
// MAIN IMPORT FUNCTION - ADMIN USE ONLY
// ============================================

function handleImport() {
    // Prevent accidental duplicate processing (double-click / repeated drop).
    if (handleImport._inFlight) return;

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
            if (user.role !== 'Administrator') {
                showNotification('You are logged in as ' + (user.role || 'unknown') + '. Please log in as Administrator to import students.', 'danger');
                return;
            }
        } catch (e) {}
    }

    var hasInputFile = fileInput && fileInput.files && fileInput.files.length > 0;
    var droppedFile = (typeof window !== 'undefined' && window.__droppedImportFile) ? window.__droppedImportFile : null;
    if (!hasInputFile && !droppedFile) {
        showNotification('Please select an Excel file to import.', 'warning');
        return;
    }

    var excelFile = hasInputFile ? fileInput.files[0] : (fileInput.files[0] || droppedFile);
    var validExtensions = ['xlsx', 'xls', 'csv'];
    var fileExt = excelFile.name.split('.').pop().toLowerCase();

    if (validExtensions.indexOf(fileExt) === -1) {
        showNotification('Invalid file type. Please upload .xlsx, .xls, or .csv files only.', 'danger');
        return;
    }

    var formData = new FormData();
    formData.append('file', excelFile);

    var photoCount = 0;
    var validPhotoExts = ['jpg','jpeg','png','webp'];
    var ignoredCount = 0;
    if (photoInput && photoInput.files && photoInput.files.length > 0) {
        for (var i = 0; i < photoInput.files.length; i++) {
            var f = photoInput.files[i];
            var ext = f.name.split('.').pop().toLowerCase();
            if (validPhotoExts.indexOf(ext) === -1) {
                ignoredCount++;
                console.log('📷 Ignoring non-photo file:', f.name);
                continue;
            }
            formData.append('photo_files[]', f);
            photoCount++;
        }
        if (photoCount > 0) {
            console.log('📷 Photo folder selected:', photoCount, 'valid photos ('+ignoredCount+' ignored)');
        } else if (ignoredCount > 0) {
            console.log('📷 Photo folder selected but no valid photos (ignored '+ignoredCount+')');
        }
    } else {
        console.log('📷 No photo folder selected');
    }
    if (typeof appendPhotoZipToForm === 'function') appendPhotoZipToForm(formData);

    if (progressContainer) {
        progressContainer.style.display = 'block';
        progressBar.style.width = '0%';
        progressText.textContent = 'Preparing import...';
    }

    if (importBtn) {
        if (typeof Loading !== 'undefined') {
            Loading.buttonStart(importBtn, 'Importing...');
        } else {
            importBtn.disabled = true;
            importBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Importing...';
        }
    }

    // In-flight guard set only once validation passed; cleared in finally.
    handleImport._inFlight = true;

    var progressInterval = setInterval(function() {
        var currentWidth = parseInt(progressBar.style.width) || 0;
        if (currentWidth < 80) {
            var increment = Math.floor(Math.random() * 10) + 5;
            var newWidth = Math.min(currentWidth + increment, 80);
            progressBar.style.width = newWidth + '%';
            progressText.textContent = 'Processing... ' + newWidth + '%';
        }
    }, 500);

    // Log backend target and version for device-specific debugging
    var importUrl = APP.BACKEND + 'import_students.php';
    console.log('[Import] Target:', importUrl, '| APP.VERSION:', APP.VERSION, '| Backend:', APP.BACKEND);

    fetch(importUrl, {
        method: 'POST',
        body: formData,
        headers: {
            'X-AttendSync-Version': APP.VERSION || 'unknown'
        }
    })
    .then(function(response) {
        return response.text().then(function(text) {
            var data;
            try {
                data = JSON.parse(text);
                data._httpStatus = response.status;
                data._httpOk = response.ok;
                data._rawText = text;
            } catch (e) {
                console.error('Non-JSON response (status '+response.status+'):', text.substring(0,2000));
                // Try to extract useful error from HTML
                var cleanText = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g,' ').trim().substring(0,300);
                throw new Error('Server returned invalid response ('+response.status+'): ' + (cleanText || 'Empty response'));
            }
            if (!response.ok && !data.success) {
                // HTTP error but JSON parsed – treat as data
                data._httpOk = false;
            }
            return data;
        });
    })
    .then(function(data) {
        clearInterval(progressInterval);
        progressBar.style.width = '100%';
        progressText.textContent = 'Done!';

        if (importBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(importBtn, '<i class="bi bi-upload me-1"></i> Import');
            } else {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
        }

        setTimeout(function() {
            if (progressContainer) {
                progressContainer.style.display = 'none';
                progressBar.style.width = '0%';
            }
        }, 1000);

        if (data.success) {
            var imported = data.data.imported || 0;
            var photosMatched = data.data.photos_matched || 0;
            var photosMissing = data.data.photos_missing || 0;
            var photosTotal = data.data.photos_total || 0;
            var photoErrors = data.data.photo_errors || [];
            var photoWarning = data.data.photo_warning || null;
            var totalPhotos = photosMatched + photosMissing;
            var guardiansCreated = data.data.guardians_created || 0;
            var guardiansReused = data.data.guardians_reused || 0;
            var guardiansUsed = guardiansCreated + guardiansReused;
            var errorCount = data.data.error_count || 0;

            var hasPhotoWarnings = photoErrors.length > 0 || photoWarning || (photosMissing > 0 && photosTotal > 0);
            var message = imported + ' students imported';
            if (guardiansUsed > 0) {
                message += ', ' + guardiansUsed + ' guardian' + (guardiansUsed > 1 ? 's' : '') + ' ' + 
                           (imported > guardiansUsed ? '(with sibling reuse)' : 'created');
            }
            if (photosTotal > 0 || photosMatched > 0) {
                message += ', ' + photosMatched + ' photos matched';
                if (photosMissing > 0) message += ', ' + photosMissing + ' missing';
            }
            if (photoErrors.length > 0) {
                message += '. ⚠️ ' + photoErrors.length + ' photo(s) could not be attached';
            } else if (photoWarning) {
                message += '. ⚠️ Photo folder warning';
            }
            if (errorCount > 0) {
                message += '. ⚠️ ' + errorCount + ' error(s) need fixing';
            }
            
            // Show appropriate notification
            try {
                if (hasPhotoWarnings && imported > 0) {
                    showNotification(message, 'warning');
                } else {
                    showNotification(message, 'success');
                }
            } catch(e) {}

            // Render summary SEPARATELY; a render error must not mark a successful import failed.
            try { showImportSummaryModal(data.data || {}); } catch (e) { console.error('summary render', e); }

            fileInput.value = '';
            if (photoInput) photoInput.value = '';
            document.getElementById('filePreviewContainer').style.display = 'none';
            document.getElementById('photoPreviewContainer').style.display = 'none';
            document.getElementById('photoCountDisplay').textContent = '';

            // Refresh student list SEPARATELY from import status: a refresh
            // failure must NOT turn a successful import into "Import Failed".
            try {
                var p = null;
                if (typeof loadStudents === 'function') p = loadStudents(1);
                if (p && typeof p.catch === 'function') p.catch(function(){ try { showNotification('Import completed successfully, but the student list could not refresh. Please reload the page.', 'warning'); } catch(e){} });
            } catch (e) { try { showNotification('Import completed successfully, but the student list could not refresh. Please reload the page.', 'warning'); } catch(e2){} }
            try { if (typeof loadRecentImports === 'function') loadRecentImports(); } catch(e) {}
            try { setTimeout(loadAllPendingErrors, 500); } catch(e) {}

        } else {
            // Backend returned success:false – show structured error modal if possible
            console.warn('Import failed (success:false):', data);
            if (data.data && (data.data.photo_errors || data.data.photo_warning)) {
                showImportSummaryModal(data.data);
            } else {
                showImportErrorModal(data.message || 'Import failed.', data);
            }
            if (progressContainer) {
                progressContainer.style.display = 'none';
            }
        }
    })
    .catch(function(error) {
        console.error('Import error (catch):', error);
        clearInterval(progressInterval);
        if (importBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(importBtn, '<i class="bi bi-upload me-1"></i> Import');
            } else {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
        }
        if (progressContainer) {
            progressContainer.style.display = 'none';
        }
        showImportErrorModal(error.message || 'An error occurred during import. Please try again.', { _rawError: error.message });
    })
    .finally(function() {
        handleImport._inFlight = false;
        if (typeof window !== 'undefined') window.__droppedImportFile = null;
    });
}

// ============================================
// IMPORT SUMMARY MODAL (NO FIX BUTTON)
// ============================================

function showImportSummaryModal(data) {
    data = data || {};
    if (window.ModalUI) window.ModalUI.close('importSummaryModal');

    var photosMatched = data.photos_matched || 0;
    var photosMissing = data.photos_missing || 0;
    var photosTotal = data.photos_total || 0;
    var photoErrors = data.photo_errors || [];
    var photoWarning = data.photo_warning || null;
    var imported = data.imported || 0;
    var skipped = data.skipped || 0;
    var failed = data.failed || 0;
    var total = data.total || 0;
    var errorCount = (data.error_count != null ? data.error_count : (data.errors ? data.errors.length : 0)) || 0;
    var alreadyExisting = data.already_existing || 0;
    var duplicateInFile = data.duplicate_in_file || 0;
    var importSessionId = data.import_session_id || '';
    var guardiansCreated = data.guardians_created || 0;
    var guardiansReused = data.guardians_reused || 0;
    var guardiansUsed = guardiansCreated + guardiansReused;

    var processed = imported + skipped + failed;
    var hasPhotoIssues = photoErrors.length > 0 || photoWarning || photosMissing > 0;

    var isSuccess = imported > 0 && skipped === 0 && failed === 0 && errorCount === 0 && !hasPhotoIssues;
    var isNoRecords = imported === 0 && skipped === 0 && failed === 0 && errorCount === 0 && total === 0;
    var isAlreadyImported = imported === 0 && failed === 0 && skipped > 0 && total > 0;
    var isWarning = imported > 0 && (hasPhotoIssues || skipped > 0 || failed > 0 || errorCount > 0);
    var isFailed = imported === 0 && failed > 0 && total > 0;

    var state = isSuccess ? 'success' : (isWarning || isAlreadyImported) ? 'warning' : isFailed ? 'error' : 'info';
    var headerTitle, status, message;

    if (isSuccess) {
        headerTitle = 'Import Completed Successfully!';
        status = 'Import complete';
        message = imported + ' student' + (imported === 1 ? '' : 's') + ' imported successfully' +
            (photosTotal > 0 ? ' and ' + photosMatched + ' photo' + (photosMatched === 1 ? '' : 's') + ' attached' : '') + '.';
    } else if (isNoRecords) {
        headerTitle = 'No Students to Import';
        status = 'Nothing changed';
        message = 'The workbook contains no student rows, so no records were changed.';
    } else if (isAlreadyImported) {
        headerTitle = 'Already Imported';
        status = 'No new records';
        message = skipped + ' record' + (skipped === 1 ? '' : 's') + ' already exist. No new students were imported.';
    } else if (isWarning) {
        headerTitle = hasPhotoIssues ? 'Import Completed with Warnings' : 'Import Completed with Warnings';
        status = 'Partial completion';
        message = imported + ' student' + (imported === 1 ? '' : 's') + ' imported, but ' +
            (skipped + failed + errorCount) + ' row' + ((skipped + failed + errorCount) === 1 ? '' : 's') +
            ' need attention. Review the details below.';
    } else {
        headerTitle = 'Import Failed';
        status = 'No records were changed';
        message = 'No students were imported. Please fix the errors below and try again.';
    }

    var details = [
        { label: 'Rows processed', value: String(processed) },
        { label: 'Imported', value: String(imported), tone: imported > 0 ? 'success' : 'muted' },
        { label: 'Skipped', value: String(skipped), tone: skipped > 0 ? 'warning' : 'muted' },
        { label: 'Failed', value: String(failed), tone: failed > 0 ? 'danger' : 'muted' }
    ];
    if (alreadyExisting > 0) details.push({ label: 'Already existing', value: String(alreadyExisting), tone: 'warning' });
    if (duplicateInFile > 0) details.push({ label: 'Duplicates in file', value: String(duplicateInFile), tone: 'warning' });
    if (errorCount > 0) details.push({ label: 'Stored for fixing', value: String(errorCount), tone: 'warning' });
    if (guardiansUsed > 0) {
        details.push({
            label: 'Guardians',
            value: String(guardiansUsed) +
                (guardiansCreated > 0 ? ' (' + guardiansCreated + ' new)' : '') +
                (guardiansReused > 0 ? ' (' + guardiansReused + ' reused)' : '')
        });
    }
    if (importSessionId) details.push({ label: 'Import session', value: importSessionId, code: true });

    var esc = (typeof window.escapeHtml === 'function')
        ? window.escapeHtml
        : (window.ModalUI ? window.ModalUI.escape : function (v) { return String(v == null ? '' : v); });

    var content = '';

    if (photosTotal > 0 || photoErrors.length > 0 || photoWarning || photosMissing > 0) {
        content += '<div class="as-modal__content">' +
            '<div class="d-flex align-items-center gap-2 mb-2" style="font-size:.74rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b;">' +
            '<i class="bi bi-images"></i> Photos</div>' +
            '<div class="as-modal__details">' +
            '<div class="as-modal__row"><span class="as-modal__label">Matched</span><span class="as-modal__value is-success">' + photosMatched + '</span></div>' +
            '<div class="as-modal__row"><span class="as-modal__label">Missing</span><span class="as-modal__value' + (photosMissing > 0 ? ' is-warning' : ' is-muted') + '">' + photosMissing + '</span></div>' +
            '<div class="as-modal__row"><span class="as-modal__label">Failed</span><span class="as-modal__value' + (photoErrors.length > 0 ? ' is-danger' : ' is-muted') + '">' + photoErrors.length + '</span></div>' +
            '</div>';

        if (photoWarning) {
            content += '<div class="as-modal__note" style="border-left-color:#b7791f;">' + esc(photoWarning) + '</div>';
        }
        if (photoErrors.length > 0) {
            content += '<div class="as-modal__note" style="border-left-color:#dc2626;">' +
                '<strong>' + photoErrors.length + ' photo(s) could not be attached:</strong><div class="as-modal__scroll mt-1" style="max-height:120px;padding:6px 10px;">';
            photoErrors.slice(0, 5).forEach(function (e) {
                content += '<div class="d-flex justify-content-between py-1 border-bottom" style="font-size:.76rem;gap:12px;">' +
                    '<span class="fw-semibold">' + esc(e.filename) + '</span>' +
                    '<span class="text-danger text-end">' + esc(e.reason) + '</span></div>';
            });
            if (photoErrors.length > 5) {
                content += '<div class="text-muted mt-1" style="font-size:.72rem;">+' + (photoErrors.length - 5) + ' more photo error(s).</div>';
            }
            content += '</div><div class="text-muted mt-1" style="font-size:.72rem;">Students were still imported; photos can be added later from the student profile.</div></div>';
        } else if (photosMissing > 0) {
            content += '<div class="as-modal__note">' + photosMissing + ' student(s) imported without photos. Photos are optional and can be added later.</div>';
        } else if (photosMatched > 0) {
            content += '<div class="as-modal__note" style="border-left-color:#0f9d6e;">All photos matched successfully.</div>';
        }
        content += '</div>';
    }

    var actions = [{ label: 'Close', variant: 'secondary', value: false }];
    if (errorCount > 0) {
        actions.push({
            label: 'View Pending Errors',
            variant: 'warning',
            icon: 'bi-pencil-square',
            onClick: function () {
                if (typeof window.showPendingErrorsModal === 'function') window.showPendingErrorsModal();
            }
        });
    }
    if (imported > 0) {
        actions.push({
            label: 'View Students',
            variant: 'primary',
            icon: 'bi-people',
            onClick: function () { closeImportModalAndGoToStudents(); }
        });
    }

    window.ModalUI.open({
        id: 'importSummaryModal',
        type: state,
        size: 'lg',
        title: headerTitle,
        status: status,
        message: message,
        details: details,
        content: content,
        backdropDismiss: false,
        actions: actions,
        onClose: function () {
            if (errorCount > 0 && typeof loadAllPendingErrors === 'function') {
                setTimeout(loadAllPendingErrors, 200);
            }
        }
    });
}

function showImportErrorModal(message, data) {
    if (window.ModalUI) window.ModalUI.close('importErrorModal');

    var detail = '';
    if (data && data._rawError) detail = data._rawError;
    else if (data && data.detail) detail = data.detail;
    else if (data && data.message && data.message !== message) detail = data.message;

    // Determine if this is a server-side issue vs a file issue
    var isServerError = (data && (data.code === 'ZIP_EXTENSION_MISSING' || data.code === 'MEMORY_EXCEEDED' || data.code === 'TIMEOUT' || data.code === 'IMPORT_ERROR'))
        || (message && (message.indexOf('ZipArchive') !== -1 || message.indexOf('zip extension') !== -1 || message.indexOf('temporarily unavailable') !== -1 || message.indexOf('server') !== -1));

    var helperText = isServerError
        ? 'This is a server configuration issue, not a problem with your Excel file. Please contact the system administrator.'
        : 'Please check your Excel file and photo folder, then try again. If the problem persists, check the browser console for details.';

    var esc = (typeof window.escapeHtml === 'function')
        ? window.escapeHtml
        : (window.ModalUI ? window.ModalUI.escape : function (v) { return String(v == null ? '' : v); });

    var content = '';
    if (detail) {
        content = '<div class="as-modal__note" style="word-break:break-word;">' +
            '<span class="d-block text-uppercase fw-bold mb-1" style="font-size:.66rem;letter-spacing:.06em;color:#94a3b8;">Technical detail</span>' +
            esc(String(detail).substring(0, 500)) +
            '</div>';
    }

    window.ModalUI.error({
        id: 'importErrorModal',
        title: 'Import Failed',
        status: isServerError ? 'Server configuration issue' : 'No records were changed',
        message: message || 'The import could not be completed.',
        content: content,
        note: helperText,
        actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
    });
    console.error('Import error modal:', message, data);
}

function closeImportModalAndGoToStudents() {
    var modalElement = document.getElementById('importSummaryModal');
    if (modalElement) {
        var modal = bootstrap.Modal.getInstance(modalElement);
        if (modal) {
            modal.hide();
        }
    }
    
    if (typeof window.loadPage === 'function') {
        setTimeout(function() {
            window.loadPage('students');
        }, 300);
    } else if (typeof loadPage === 'function') {
        setTimeout(function() {
            loadPage('students');
        }, 300);
    } else {
        window.location.href = '#students';
        location.reload();
    }
}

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
function downloadImportTemplate() { return downloadAttendSyncTemplate(); }

// ============================================
// PREVIEW IMPORT
// ============================================

function previewImport() {
    var fileInput = document.getElementById('import_file');
    
    var currentUserData = sessionStorage.getItem('currentUser');
    if (currentUserData) {
        try {
            var user = JSON.parse(currentUserData);
            if (user.role !== 'Administrator') {
                showNotification('You are logged in as ' + (user.role || 'unknown') + '. Please log in as Administrator to preview imports.', 'danger');
                return;
            }
        } catch (e) {}
    }

    var hasInputFile = fileInput && fileInput.files && fileInput.files.length > 0;
    var droppedFile = (typeof window !== 'undefined' && window.__droppedImportFile) ? window.__droppedImportFile : null;
    if (!hasInputFile && !droppedFile) {
        showNotification('Please select an Excel file first.', 'warning');
        return;
    }

    var excelFile = hasInputFile ? fileInput.files[0] : droppedFile;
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
    if (typeof appendPhotoZipToForm === 'function') appendPhotoZipToForm(formData);

    showNotification('📊 Analyzing file...', 'info');
    
    var importBtn = document.getElementById('importBtn');
    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Analyzing...';
    }

    fetch(APP.BACKEND + 'import_students.php?action=preview', {
        method: 'POST',
        body: formData
    })
    .then(function(response) {
        return response.json();
    })
    .then(function(data) {
        if (importBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(importBtn, '<i class="bi bi-upload me-1"></i> Import');
            } else {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
        }

        if (data.success && data.action === 'preview') {
            showImportPreviewModal(data.data);
        } else {
            showNotification(data.message || 'Failed to preview file.', 'danger');
        }
    })
    .catch(function(error) {
        console.error('Preview error:', error);
        if (importBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(importBtn, '<i class="bi bi-upload me-1"></i> Import');
            } else {
                importBtn.disabled = false;
                importBtn.innerHTML = '<i class="bi bi-upload me-1"></i> Import';
            }
        }
        showNotification('Error analyzing file. Please try again.', 'danger');
    });
}

function showImportPreviewModal(data) {
    var existing = document.getElementById('importPreviewModal');
    if (existing) existing.remove();

    var rows = data.rows || [];
    var total = data.total || 0;
    var valid = data.valid || 0;
    var invalid = data.invalid || 0;
    var hasErrors = data.has_errors || false;
    var headers = data.headers || [];
    var guardianCount = 0;
    
    var guardians = {};
    rows.forEach(function(row) {
        if (row.valid && row.data.guardian_contact) {
            var key = row.data.guardian_contact.replace(/[\s\-()]/g, '');
            if (!guardians[key]) {
                guardians[key] = { name: row.data.guardian_name, count: 0 };
            }
            guardians[key].count++;
        }
    });
    guardianCount = Object.keys(guardians).length;

    // Photo preview support
    var photosMatchedCount = data.photos_matched || 0;
    var photosMissingCount = data.photos_missing || 0;
    var photosTotalCount = data.photos_total || 0;
    var photoErrorsList = data.photo_errors || [];
    var duplicatePhotoRefs = data.duplicate_photo_references || [];
    var photoFileMap = {};
    try {
        var pfInput = document.getElementById('photo_folder');
        if (pfInput && pfInput.files) {
            for (var pi = 0; pi < pfInput.files.length; pi++) {
                var pf = pfInput.files[pi];
                var pfn = (pf.name || '').toLowerCase();
                if (pfn) photoFileMap[pfn] = pf;
            }
        }
    } catch(e) {}
    function photoThumbHtml(photo, row) {
        var fname = (photo && (photo.filename || photo.name)) || (row && row.data && (row.data.photo_filename || row.data.photo)) || '';
        fname = String(fname || '');
        var key = fname.toLowerCase();
        var file = photoFileMap[key];
        var url = file ? URL.createObjectURL(file) : '';
        var studentName = ((row && row.data) ? ((row.data.first_name||'') + ' ' + (row.data.last_name||'')).trim() : '');
        if (photo && photo.matched && url) {
            return '<div style="display:flex;align-items:center;gap:6px;"><img src="'+url+'" style="width:34px;height:34px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;" alt=""><div><div style="font-size:.68rem;font-weight:600;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+fname+'</div><div class="text-success" style="font-size:.64rem;">Matched</div></div></div>';
        }
        if (fname) {
            return '<div style="font-size:.68rem;"><div style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+fname+'</div><div class="text-danger">Missing photo</div></div>';
        }
        return '<span class="text-muted" style="font-size:.68rem;">No photo</span>';
    }

    var modalHTML = `
        <div class="modal fade" id="importPreviewModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-scrollable modal-lg">
                <div class="modal-content" style="border-radius: 16px; overflow: hidden; border: none; box-shadow: 0 20px 60px rgba(0,0,0,0.3); max-height: 90vh;">
                    <div class="modal-header border-0" style="background: ${hasErrors ? 'linear-gradient(135deg, #dc3545 0%, #e74c3c 100%)' : 'linear-gradient(135deg, #8b1a1a 0%, #b91c1c 100%)'}; padding: 20px 28px; flex-shrink: 0;">
                        <div class="d-flex align-items-center">
                            <div class="rounded-circle bg-white bg-opacity-20 p-2 me-2" style="width: 44px; height: 44px; display: flex; align-items: center; justify-content: center;">
                                <i class="bi ${hasErrors ? 'bi-exclamation-triangle-fill' : 'bi-file-earmark-excel'} text-white" style="font-size: 1.5rem;"></i>
                            </div>
                            <div>
                                <h5 class="modal-title text-white fw-bold mb-0" style="font-size: 1.1rem;">
                                    ${hasErrors ? '⚠️ Data Preview - Issues Found' : '📊 Data Preview'}
                                </h5>
                                <small class="text-white-50">${total} rows found, ${valid} valid, ${invalid} need attention</small>
                            </div>
                        </div>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body py-3" style="background: #f8f9fa; max-height: 65vh; overflow-y: auto;">
                        <div class="row g-2 mb-3">
                            <div class="col-3 text-center">
                                <div class="p-2 rounded-3 bg-white shadow-sm" style="border-left: 3px solid #0d6efd;">
                                    <div class="fw-bold text-primary">${total}</div>
                                    <small class="text-muted" style="font-size: 0.65rem;">📊 Total Rows</small>
                                </div>
                            </div>
                            <div class="col-3 text-center">
                                <div class="p-2 rounded-3 bg-white shadow-sm" style="border-left: 3px solid #28a745;">
                                    <div class="fw-bold text-success">${valid}</div>
                                    <small class="text-muted" style="font-size: 0.65rem;">✅ Valid</small>
                                </div>
                            </div>
                            <div class="col-3 text-center">
                                <div class="p-2 rounded-3 bg-white shadow-sm" style="border-left: 3px solid #dc3545;">
                                    <div class="fw-bold text-danger">${invalid}</div>
                                    <small class="text-muted" style="font-size: 0.65rem;">❌ Invalid</small>
                                </div>
                            </div>
                            <div class="col-3 text-center">
                                <div class="p-2 rounded-3 bg-white shadow-sm" style="border-left: 3px solid #8b1a1a;">
                                    <div class="fw-bold text-primary">${guardianCount}</div>
                                    <small class="text-muted" style="font-size: 0.65rem;">👨‍👩‍👧‍👦 Guardians</small>
                                </div>
                            </div>
                        </div>

                        <div class="table-responsive" style="max-height: 350px; overflow-y: auto; border-radius: 8px; border: 1px solid #dee2e6;">
                            <table class="table table-sm table-hover mb-0" style="font-size: 0.8rem;">
                                <thead style="position: sticky; top: 0; background: #fff; z-index: 10; border-bottom: 2px solid #dee2e6;">
                                    <tr>
                                        <th style="min-width: 50px;">#</th>
                                        ${headers.map(function(h) {
                                            return '<th style="min-width: 80px;">' + h.replace(/_/g, ' ').toUpperCase() + '</th>';
                                        }).join('')}
                                        <th style="min-width: 180px;">Photo</th>
                                        <th style="min-width: 120px;">Status</th>
                                        <th style="min-width: 150px;">Issues</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${rows.map(function(row) {
                                        var isInvalid = !row.valid;
                                        var rowClass = isInvalid ? 'table-danger' : 'table-success';
                                        var statusBadge = isInvalid ? 
                                            '<span class="badge bg-danger bg-opacity-10 text-danger"><i class="bi bi-x-circle me-1"></i> Invalid</span>' : 
                                            '<span class="badge bg-success bg-opacity-10 text-success"><i class="bi bi-check-circle me-1"></i> Ready</span>';
                                        var issues = [];
                                        if (row.errors) issues = issues.concat(row.errors);
                                        if (row.warnings) issues = issues.concat(row.warnings);
                                        var issuesText = issues.length > 0 ? issues.join('<br>') : '—';
                                        var issueClass = isInvalid ? 'text-danger' : 'text-warning';
                                        
                                        return `
                                            <tr class="${rowClass}">
                                                <td><strong>${row.excel_row}</strong></td>
                                                ${headers.map(function(h) {
                                                    var value = row.data[h] || '';
                                                    var isMissing = !value && row.errors && row.errors.some(function(e) { return e.indexOf('Missing:') > -1 && e.indexOf(h.replace(/_/g, ' ')) > -1; });
                                                    return '<td class="' + (isMissing ? 'text-danger fw-bold' : '') + '" style="font-size: 0.75rem;">' + (value || '<span class="text-muted">—</span>') + '</td>';
                                                }).join('')}
                                                <td>${photoThumbHtml(row.photo || row.photo_match, row)}</td>
                                                <td>${statusBadge}</td>
                                                <td class="${issueClass}" style="font-size: 0.7rem;">${issuesText}</td>
                                            </tr>
                                        `;
                                    }).join('')}
                                </tbody>
                            </table>
                        </div>

                        ${invalid > 0 ? `
                        <div class="alert alert-info mt-2 mb-0" style="border-radius: 8px; font-size: 0.8rem;">
                            <i class="bi bi-lightbulb me-1"></i>
                            <strong>Tip:</strong> Invalid rows will be stored for fixing after import. You can correct them without re-uploading.
                            ${guardianCount > 0 ? '<br><i class="bi bi-people-fill me-1"></i> <strong>' + guardianCount + '</strong> unique guardian(s) will be created or reused.' : ''}
                        </div>
                        ` : `
                        <div class="alert alert-success mt-2 mb-0" style="border-radius: 8px; font-size: 0.8rem;">
                            <i class="bi bi-check-circle-fill me-1"></i>
                            <strong>All rows are valid!</strong> Click "Import All" to proceed.
                            ${guardianCount > 0 ? '<br><i class="bi bi-people-fill me-1"></i> <strong>' + guardianCount + '</strong> unique guardian(s) will be created or reused.' : ''}
                        </div>
                        `}
                    </div>

                    <div class="modal-footer border-0 justify-content-center gap-2" style="background: #f8f9fa; padding: 12px 20px; flex-shrink: 0;">
                        <button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">
                            <i class="bi bi-x-circle me-1"></i> Close
                        </button>
                        ${valid > 0 ? `
                            <button type="button" class="btn btn-${invalid > 0 ? 'warning' : 'success'} btn-sm" onclick="window.confirmImportFromPreview()">
                                <i class="bi bi-upload me-1"></i> Import ${valid} Valid Row${valid > 1 ? 's' : ''}
                            </button>
                        ` : ''}
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    var modal = new bootstrap.Modal(document.getElementById('importPreviewModal'));
    modal.show();

    window._previewData = data;
}

function confirmImportFromPreview() {
    var previewData = window._previewData;
    if (!previewData) {
        showNotification('No preview data found. Please try again.', 'error');
        return;
    }

    var validRows = previewData.rows.filter(function(row) { return row.valid; });
    if (validRows.length === 0) {
        showNotification('No valid rows to import.', 'warning');
        return;
    }

    var guardianCount = 0;
    var guardians = {};
    validRows.forEach(function(row) {
        if (row.data.guardian_contact) {
            var key = row.data.guardian_contact.replace(/[\s\-()]/g, '');
            if (!guardians[key]) {
                guardians[key] = true;
                guardianCount++;
            }
        }
    });

    var invalidCount = previewData.rows.length - validRows.length;
    var details = [
        { label: 'Valid students', value: String(validRows.length), tone: 'success' },
        { label: 'Invalid rows', value: String(invalidCount), tone: invalidCount > 0 ? 'warning' : 'muted' },
        { label: 'Unique guardians', value: String(guardianCount) }
    ];

    return window.ModalUI.confirm({
        title: 'Import ' + validRows.length + ' student' + (validRows.length === 1 ? '' : 's') + '?',
        message: 'Valid rows will be imported now. Invalid rows will be stored for fixing after the import.',
        details: details,
        confirmLabel: 'Start Import',
        confirmIcon: 'bi-upload',
        cancelLabel: 'Cancel',
        backdropDismiss: false
    }).then(function (confirmed) {
        if (!confirmed) return false;
        var modal = bootstrap.Modal.getInstance(document.getElementById('importPreviewModal'));
        if (modal) modal.hide();
        handleImport();
        return true;
    });
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

AttendSync.Students.import.admin.handleImport = handleImport;
AttendSync.Students.import.admin.showImportSummaryModal = showImportSummaryModal;
AttendSync.Students.import.admin.closeImportModalAndGoToStudents = closeImportModalAndGoToStudents;
AttendSync.Students.import.admin.downloadImportTemplate = downloadImportTemplate;
AttendSync.Students.import.admin.previewImport = previewImport;
AttendSync.Students.import.admin.showImportPreviewModal = showImportPreviewModal;
AttendSync.Students.import.admin.confirmImportFromPreview = confirmImportFromPreview;
// NOTE: navigateToImportSection is declared in import-errors.js (loaded after
// this file) and is exported to window there — see import-errors.js.

window.handleImport = handleImport;
window.showImportSummaryModal = showImportSummaryModal;
window.closeImportModalAndGoToStudents = closeImportModalAndGoToStudents;
window.downloadImportTemplate = downloadImportTemplate;
window.previewImport = previewImport;
window.showImportPreviewModal = showImportPreviewModal;
window.confirmImportFromPreview = confirmImportFromPreview;
