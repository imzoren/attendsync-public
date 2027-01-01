// ============================================
// PHASE 4.2 - ERROR RECOVERY PANEL
// ============================================




/**
 * Navigate to the Import section on Register Student page
 */
function navigateToImportSection() {
    console.log(' Navigating to Import section...');
    
    var container = document.getElementById('pendingErrorsContainer');
    if (container) {
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        loadAllPendingErrors();
        return;
    }
    
    // Check if we're on the Register Student page
    var registerPage = document.getElementById('studentForm');
    
    if (registerPage) {
        console.log(' On Register Student page');
        var fileInput = document.getElementById('import_file');
        if (fileInput) {
            fileInput.closest('.card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        setTimeout(loadAllPendingErrors, 300);
        return;
    }
    
    // Navigate to Register Student page
    if (typeof window.loadPage === 'function') {
        console.log(' Navigating to Register Student page...');
        window.loadPage('register-student');
    } else if (typeof loadPage === 'function') {
        loadPage('register-student');
    }
    
    setTimeout(function() {
        loadAllPendingErrors();
        var container = document.getElementById('pendingErrorsContainer');
        if (container) {
            container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }, 600);
}

/**
 * Load all pending errors from the database
 */
function loadAllPendingErrors() {
    if (pendingErrorsLoading) return;
    pendingErrorsLoading = true;
    
    var container = document.getElementById('pendingErrorsContainer');
    if (!container) {
        console.warn(' pendingErrorsContainer not found in DOM');
        pendingErrorsLoading = false;
        return;
    }
    
    fetch(APP.BACKEND + 'import_students.php?action=get_pending_errors')
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            pendingErrorsLoading = false;
            if (data.success) {
                pendingErrors = data.data || [];
                renderPendingErrorsPanel(pendingErrors);
            } else {
                console.warn(' Failed to load pending errors:', data.message);
                container.style.display = 'none';
            }
        })
        .catch(function(error) {
            pendingErrorsLoading = false;
            console.error(' Error loading pending errors:', error);
            container.style.display = 'none';
        });
}

/**
 * Render the pending errors panel
 */
function renderPendingErrorsPanel(errors) {
    var container = document.getElementById('pendingErrorsContainer');
    if (!container) return;
    
    // Clear existing content
    container.innerHTML = '';
    
    // When zero errors: hide entire panel (no card, no header, no empty-state)
    if (!errors || errors.length === 0) {
        container.style.display = 'none';
        container.innerHTML = '';
        var oldContainer = document.getElementById('pendingErrorContainer');
        if (oldContainer) oldContainer.style.display = 'none';
        return;
    }
    
    container.style.display = 'block';
    
    var html = `
        <div class="card pending-errors-panel mt-3">
            <div class="card-header bg-warning d-flex justify-content-between align-items-center">
                <h6 class="mb-0">
                    <i class="bi bi-exclamation-triangle"></i> Pending Import Errors 
                    <span class="badge bg-danger" id="pendingErrorsBadge">${errors.length}</span>
                </h6>
                <div>
                    <button class="btn btn-sm btn-light" onclick="window.refreshPendingErrors()" title="Refresh">
                        <i class="bi bi-arrow-clockwise"></i> Refresh
                    </button>
                </div>
            </div>
            <div class="card-body p-2" style="max-height: 400px; overflow-y: auto;">
    `;
    
    errors.forEach(function(error) {
        var rawData = error.raw_data || {};
        if (typeof rawData === 'string') { try { rawData = JSON.parse(rawData); } catch(e) { rawData = {}; } }
        var studentName = (rawData.first_name || '') + ' ' + (rawData.last_name || '');
        studentName = studentName.trim() || 'Unknown';
        var validationErrors = error.validation_errors || [];
        if (typeof validationErrors === 'string') { try { validationErrors = JSON.parse(validationErrors); } catch(e) { validationErrors = [validationErrors]; } }
        if (!Array.isArray(validationErrors)) validationErrors = [String(validationErrors)];
        var errorMessage = validationErrors.join(', ') || 'Validation error';
        var errorId = error.id;
        var rowNumber = error.excel_row || '?';
        
        html += `
            <div class="pending-error-item" data-error-id="${errorId}">
                <div class="d-flex justify-content-between align-items-start">
                    <div>
                        <span class="badge bg-secondary">Row ${rowNumber}</span>
                        <span class="student-name ms-2">${studentName}</span>
                        <div class="error-message mt-1">
                            <small class="text-danger">${errorMessage}</small>
                        </div>
                    </div>
                    <button class="btn btn-sm btn-primary fix-error-btn" data-error-id="${errorId}">
                        <i class="bi bi-pencil"></i> Continue Fix
                    </button>
                </div>
            </div>
        `;
    });
    
    html += `
            </div>
            <div class="card-footer bg-light text-center" style="padding: 10px; border-top: 1px solid #dee2e6;">
                <button class="btn btn-sm btn-outline-danger" onclick="window.clearPendingImportErrors()" style="min-width: 180px;">
                    <i class="bi bi-trash me-1"></i> Clear Pending Errors
                </button>
            </div>
        </div>
    `;
    
    container.innerHTML = html;
    
    // Attach event listeners
    container.querySelectorAll('.fix-error-btn').forEach(function(btn) {
        btn.addEventListener('click', function(e) {
            var errorId = parseInt(e.currentTarget.dataset.errorId);
            window.fixPendingError(errorId);
        });
    });
}

function clearPendingImportErrors() {
    var existing = document.getElementById('clearPendingErrorsModal');
    if (existing) existing.remove();
    var modalHTML = `
        <div class="modal fade" id="clearPendingErrorsModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content" style="border-radius: 16px; overflow: hidden; border: none; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
                    <div class="modal-header border-0" style="background: linear-gradient(135deg, #f59e0b 0%, #f97316 100%); padding: 16px 24px;">
                        <h5 class="modal-title text-white fw-bold" style="font-size:1rem;"><i class="bi bi-trash me-2"></i>Clear Pending Import Errors?</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body py-3" style="background: #f8f9fa;">
                        <p class="small mb-2">This will remove pending import-error records from this list.</p>
                        <div class="alert alert-info mb-0" style="border-radius:8px; font-size:0.8rem; border-left:4px solid #0dcaf0;">
                            <strong>It will NOT delete:</strong>
                            <ul class="mb-0 mt-1" style="font-size:0.75rem;">
                                <li>students, guardians, attendance, or other actual data</li>
                            </ul>
                            <span class="d-block mt-1">It <strong>ONLY</strong> clears the pending error records.</span>
                        </div>
                    </div>
                    <div class="modal-footer border-0 justify-content-center gap-2" style="background: #f8f9fa; padding: 12px 20px;">
                        <button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Cancel</button>
                        <button type="button" class="btn btn-warning btn-sm" onclick="window.confirmClearPendingImportErrors()"><i class="bi bi-trash me-1"></i>Clear Errors</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    var modal = new bootstrap.Modal(document.getElementById('clearPendingErrorsModal'));
    modal.show();
}

function confirmClearPendingImportErrors() {
    var modalEl = document.getElementById('clearPendingErrorsModal');
    var modal = modalEl ? bootstrap.Modal.getInstance(modalEl) : null;
    if (modal) modal.hide();
    fetch(APP.BACKEND + 'import_students.php?action=clear_pending_errors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin'
    })
    .then(function(r){ return r.json(); })
    .then(function(data){
        if (data.success) {
            showNotification('Pending import errors cleared', 'success');
            loadAllPendingErrors();
        } else {
            showNotification(data.message || 'Failed to clear', 'danger');
        }
    })
    .catch(function(e){
        console.error('Clear failed', e);
        showNotification('Failed to clear pending errors', 'danger');
    });
}

/**
 * Fix a pending error by loading into the registration form
 */
function fixPendingError(errorId) {
    console.log(' Fixing error:', errorId);
    
    showNotification(' Loading student data for fixing...', 'info');
    
    fetch(APP.BACKEND + 'import_students.php?action=get_pending_error&id=' + errorId)
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            if (!data.success || !data.data) {
                showNotification(' Failed to load error data: ' + (data.message || 'Unknown error'), 'danger');
                return;
            }
            
            var errorData = data.data;
            var rawData = errorData.raw_data || {};
            var validationErrors = errorData.validation_errors || [];
            
            console.log(' Loaded error data:', errorData);
            
            // Populate the registration form
            if (typeof window.populateFromImportError === 'function') {
                window.populateFromImportError(errorData);
                showNotification(' Student data loaded. Fill in missing fields and save.', 'success');
            } else {
                // Fallback: try to populate manually
                populateFormManually(rawData, errorData.id, validationErrors);
            }
            
            // Scroll to the form
            var form = document.getElementById('studentForm');
            if (form) {
                form.scrollIntoView({ behavior: 'smooth', block: 'start' });
                var firstEmpty = form.querySelector('input[required]:not([value]), select[required]:not([value])');
                if (firstEmpty) {
                    setTimeout(function() { firstEmpty.focus(); }, 500);
                }
            }
        })
        .catch(function(error) {
            console.error(' Error fixing error:', error);
            showNotification(' Failed to load error: ' + error.message, 'danger');
        });
}

/**
 * Manual form population (fallback)
 */
function populateFormManually(rawData, errorId, validationErrors) {
    var form = document.getElementById('studentForm');
    if (!form) {
        console.warn(' studentForm not found');
        return;
    }
    
    // Add hidden input for error ID
    var hiddenInput = document.getElementById('importErrorId');
    if (!hiddenInput) {
        hiddenInput = document.createElement('input');
        hiddenInput.type = 'hidden';
        hiddenInput.id = 'importErrorId';
        hiddenInput.name = 'import_error_id';
        form.prepend(hiddenInput);
    }
    hiddenInput.value = errorId;
    
    // Map fields
    var fieldMap = {
        'school_id': rawData.school_id || '',
        'first_name': rawData.first_name || '',
        'middle_name': rawData.middle_name || '',
        'last_name': rawData.last_name || '',
        'gender': rawData.gender || '',
        'birthdate': rawData.birthdate || '',
        'grade': rawData.grade || '',
        'section': rawData.section || '',
        'address': rawData.address || '',
        'father_name': rawData.father_name || '',
        'mother_name': rawData.mother_name || '',
        'guardian_name': rawData.guardian_name || '',
        'guardian_relationship': rawData.guardian_relationship || '',
        'guardian_contact': rawData.guardian_contact || '',
        'status': rawData.status || 'Active'
    };
    
    // Populate fields
    Object.keys(fieldMap).forEach(function(fieldId) {
        var element = document.getElementById(fieldId);
        if (element) {
            element.value = fieldMap[fieldId];
            element.dispatchEvent(new Event('change'));
        }
    });
    
    // Highlight missing fields
    var fieldNameMap = {
        'School ID': 'school_id',
        'First Name': 'first_name',
        'Last Name': 'last_name',
        'Gender': 'gender',
        'Grade': 'grade',
        'Section': 'section',
        'Guardian Name': 'guardian_name',
        'Guardian Contact': 'guardian_contact'
    };
    
    document.querySelectorAll('.field-missing').forEach(function(el) {
        el.classList.remove('field-missing');
        el.style.borderColor = '';
        el.style.backgroundColor = '';
    });
    
    Object.keys(fieldNameMap).forEach(function(errorText) {
        if (validationErrors.some(function(err) { return err.includes(errorText); })) {
            var fieldId = fieldNameMap[errorText];
            var element = document.getElementById(fieldId);
            if (element) {
                element.classList.add('field-missing');
                element.style.borderColor = '#dc3545';
                element.style.backgroundColor = '#fff8f8';
            }
        }
    });
    
    showErrorBadge(errorId, validationErrors);
}

/**
 * Show error fixing badge
 */
function showErrorBadge(errorId, validationErrors) {
    var existingBadge = document.getElementById('importErrorBadge');
    if (existingBadge) {
        existingBadge.remove();
    }
    
    var form = document.getElementById('studentForm');
    if (!form) return;
    
    var badge = document.createElement('div');
    badge.id = 'importErrorBadge';
    badge.className = 'alert alert-warning mb-3';
    badge.style.borderLeft = '4px solid #ffc107';
    badge.innerHTML = `
        <h6 class="mb-1">
            <i class="bi bi-pencil"></i> Editing Import Error
            <button type="button" class="btn-close float-end" onclick="this.closest('.alert').remove(); window.clearImportErrorMode();"></button>
        </h6>
        <ul class="mb-0 mt-1" style="list-style-type: none; padding-left: 0;">
            ${validationErrors.map(function(err) {
                return '<li class="text-danger"><i class="bi bi-x-circle"></i> ' + err + '</li>';
            }).join('')}
        </ul>
    `;
    
    form.prepend(badge);
}

/**
 * Refresh pending errors
 */
function refreshPendingErrors() {
    showNotification(' Refreshing pending errors...', 'info');
    loadAllPendingErrors();
}

// ============================================
// PHASE 4.2: AUTO-REMOVE FROM PENDING ERRORS
// ============================================

/**
 * Handle import error fixed - called after successful save
 * This function:
 * 1. Marks the error as imported in the backend
 * 2. Removes the card from the DOM
 * 3. Updates the badge count
 * 4. Hides the panel if no errors remain
 * 5. Shows success message
 * 
 * @param {number} errorId - The ID of the import error
 * @param {string} studentId - The ID of the newly created student
 */
function handleImportErrorFixed(errorId, studentId) {
    console.log(' Handling import error fixed:', errorId, studentId);
    
    // 1. Mark as imported in backend
    markImportErrorImported(errorId, studentId)
        .then(function(success) {
            if (success) {
                // 2. Remove the card from DOM
                removePendingErrorCard(errorId);
                
                // 3. Update badge count
                updatePendingErrorBadge();
                
                // 4. Check if no errors remain
                if (pendingErrors.length === 0) {
                    hidePendingErrorsPanel();
                    showNotification(' All pending import errors have been resolved!', 'success');
                } else {
                    showNotification(' Fixed! ' + pendingErrors.length + ' error(s) remaining.', 'info');
                }
            }
        })
        .catch(function(error) {
            console.error(' Error handling import fix:', error);
            loadAllPendingErrors();
        });
}

/**
 * Remove a specific error card from the DOM
 * @param {number} errorId - The ID of the error to remove
 */
function removePendingErrorCard(errorId) {
    console.log(' Removing error card:', errorId);
    
    // Remove from the pendingErrors array
    pendingErrors = pendingErrors.filter(function(error) {
        return error.id !== errorId;
    });
    
    // Remove the DOM element with animation
    var container = document.getElementById('pendingErrorsContainer');
    if (container) {
        var card = container.querySelector('.pending-error-item[data-error-id="' + errorId + '"]');
        if (card) {
            // Animate removal
            card.style.transition = 'all 0.3s ease';
            card.style.opacity = '0';
            card.style.transform = 'translateX(-20px)';
            setTimeout(function() {
                card.remove();
                // Re-render the panel to ensure consistency
                renderPendingErrorsPanel(pendingErrors);
            }, 300);
        } else {
            // Fallback: re-render the whole panel
            renderPendingErrorsPanel(pendingErrors);
        }
    }
}

/**
 * Update the pending error badge count
 */
function updatePendingErrorBadge() {
    var badge = document.getElementById('pendingErrorsBadge');
    if (badge) {
        var count = pendingErrors.length;
        badge.textContent = count;
        badge.style.display = count > 0 ? 'inline' : 'none';
    }
    
    // Also update the header count
    var countEl = document.querySelector('#pendingErrorsContainer .card-header .badge');
    if (countEl) {
        countEl.textContent = pendingErrors.length;
    }
}

/**
 * Hide the pending errors panel when no errors remain
 */
function hidePendingErrorsPanel() {
    var container = document.getElementById('pendingErrorsContainer');
    if (container) {
        container.style.display = 'none';
        container.innerHTML = '';
    }
    
    var oldContainer = document.getElementById('pendingErrorContainer');
    if (oldContainer) {
        oldContainer.style.display = 'none';
    }
}

/**
 * Mark an import error as imported (called after successful save)
 */
function markImportErrorImported(errorId, studentId) {
    console.log(' Marking error as imported:', errorId, studentId);
    
    return fetch(APP.BACKEND + 'import_students.php?action=mark_imported', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            error_id: errorId,
            student_id: studentId || ''
        })
    })
    .then(function(response) {
        return response.json();
    })
    .then(function(data) {
        if (data.success) {
            console.log(' Error marked as imported');
            return true;
        } else {
            console.warn(' Failed to mark error as imported:', data.message);
            return false;
        }
    })
    .catch(function(error) {
        console.error(' Error marking as imported:', error);
        return false;
    });
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

AttendSync.Students.import.errors.loadAllPendingErrors = loadAllPendingErrors;
AttendSync.Students.import.errors.renderPendingErrorsPanel = renderPendingErrorsPanel;
AttendSync.Students.import.errors.fixPendingError = fixPendingError;
AttendSync.Students.import.errors.populateFormManually = populateFormManually;
AttendSync.Students.import.errors.showErrorBadge = showErrorBadge;
AttendSync.Students.import.errors.refreshPendingErrors = refreshPendingErrors;
AttendSync.Students.import.errors.handleImportErrorFixed = handleImportErrorFixed;
AttendSync.Students.import.errors.removePendingErrorCard = removePendingErrorCard;
/**
 * Show row-level validation errors directly from any page (including the
 * registration page), instead of relying on the students-page panel container.
 */
function showPendingErrorsModal() {
    var esc = function(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); };
    var old = document.getElementById('pendingErrorsModal');
    if (old) old.remove();
    fetch(APP.BACKEND + 'import_students.php?action=get_pending_errors', { credentials: 'include' })
        .then(function(r){ return r.json(); })
        .then(function(data){
            var errors = (data && data.success) ? (data.data || []) : [];
            var rows = errors.map(function(e){
                var raw = e.raw_data || {}; if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch(x) { raw = {}; } }
                var v = e.validation_errors || []; if (typeof v === 'string') { try { v = JSON.parse(v); } catch(x) { v = [v]; } }
                if (!Array.isArray(v)) v = [String(v)];
                return '<tr><td>'+esc(e.excel_row || '?')+'</td><td>'+esc(raw.school_id || raw.student_id || '')+'</td><td>'+esc((raw.first_name||'')+' '+(raw.last_name||''))+'</td><td>'+esc(v.join(', '))+'</td></tr>';
            }).join('');
            var html = '<div class="modal fade" id="pendingErrorsModal" tabindex="-1"><div class="modal-dialog modal-lg modal-dialog-centered"><div class="modal-content">'+
                '<div class="modal-header" style="background:#800000;color:#fff;"><h5 class="modal-title"><i class="bi bi-exclamation-triangle me-2"></i>Pending Import Errors ('+errors.length+')</h5><button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button></div>'+
                '<div class="modal-body p-2" style="max-height:55vh;overflow:auto;">'+
                (rows ? '<table class="table table-sm table-striped mb-0"><thead><tr><th>Row</th><th>School ID</th><th>Name</th><th>Reason</th></tr></thead><tbody>'+rows+'</tbody></table>' : '<div class="text-muted">No pending errors.</div>')+
                '</div><div class="modal-footer"><button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Close</button></div></div></div></div>';
            document.body.insertAdjacentHTML('beforeend', html);
            new bootstrap.Modal(document.getElementById('pendingErrorsModal')).show();
        })
        .catch(function(){
            showToast && showToast('Could not load pending import errors.', 'error');
        });
}
window.showPendingErrorsModal = showPendingErrorsModal;

AttendSync.Students.import.errors.updatePendingErrorBadge = updatePendingErrorBadge;
AttendSync.Students.import.errors.hidePendingErrorsPanel = hidePendingErrorsPanel;
AttendSync.Students.import.errors.markImportErrorImported = markImportErrorImported;
AttendSync.Students.import.errors.clearPendingImportErrors = clearPendingImportErrors;
AttendSync.Students.import.errors.confirmClearPendingImportErrors = confirmClearPendingImportErrors;

window.loadAllPendingErrors = loadAllPendingErrors;
window.renderPendingErrorsPanel = renderPendingErrorsPanel;
window.fixPendingError = fixPendingError;
window.populateFormManually = populateFormManually;
window.showErrorBadge = showErrorBadge;
window.refreshPendingErrors = refreshPendingErrors;
window.handleImportErrorFixed = handleImportErrorFixed;
window.removePendingErrorCard = removePendingErrorCard;
window.updatePendingErrorBadge = updatePendingErrorBadge;
window.hidePendingErrorsPanel = hidePendingErrorsPanel;
window.markImportErrorImported = markImportErrorImported;
window.clearPendingImportErrors = clearPendingImportErrors;
window.confirmClearPendingImportErrors = confirmClearPendingImportErrors;
// navigateToImportSection is declared in this file; export it here so
// import-admin.js (which loads earlier) doesn't reference it prematurely.
window.navigateToImportSection = navigateToImportSection;
// Alias used by index.html pendingErrorContainer refresh button
window.refreshErrorList = refreshPendingErrors;

