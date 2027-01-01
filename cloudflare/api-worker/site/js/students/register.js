/**
 * AttendSync - Student Registration, Camera & Live Preview Module
 * 
 * PHASE 4.2: Added import error recovery support
 * - populateFromImportError() - Fill form from import error data
 * - clearImportErrorMode() - Reset import error mode
 * - showImportErrorBadge() - Display error badge above form
 * - Modified form submission to support import error marking
 * - Auto-remove fixed errors from pending list via handleImportErrorFixed()
 * 
 * PHASE 4.3: Added dynamic section suggestions
 * - loadSectionSuggestions() - Fetch sections by grade from database
 * - populateDatalist() - Populate datalist with section options
 * - initSectionSuggestions() - Initialize section suggestions on grade change
 * - Caching for section suggestions per grade
 * - Preserve section value during import recovery
 * 
 * PHASE 4.4.1: Fixed section suggestions initialization
 * - Added better logging for debugging
 * - Removed duplicate event listeners
 * - Ensured suggestions load on grade change during manual registration
 * - Preserved initial load for Continue Fix
 * 
 * PHASE 4.5: Preserve matched photo during Continue Fix
 * - restorePhotoFromImport() - Restore photo from import error
 * - Added photo restoration in populateFromImportError()
 * - Updated form submission to handle existing photo from import
 * - Store existing photo path for backend
 * 
 * PHASE 4.6: Teacher mode support
 * - Added teacher mode detection in initRegisterStudent()
 * - Auto-fills grade/section from teacher session
 * - Prevents teachers from changing grade/section
 * 
 * PHASE 4.8: Teacher Pending Approval
 * - Added showTeacherPendingModal() for teacher submissions
 * - Modified success handling to detect pending requests
 * - Shows "Waiting for Administrator Approval" modal
 * 
 * FIXES: 
 * - School ID validation now accepts any school prefix (ASNHS, SID, etc.)
 * - Name validation now allows periods for initials (W., M., etc.)
 * - Removed "Format: SID-2026-0001" hint text
 * - Updated error messages to show ASNHS-2026-0001 format
 * 
 * @version 4.8
 */

// ============================================
// REGISTRATION NAMESPACE & STATE
// ============================================

window.AttendSync = window.AttendSync || {};
window.AttendSync.Students = window.AttendSync.Students || {};
window.AttendSync.Students.registration = {
    mode: {
        type: 'admin',
        grade: null,
        section: null
    },
    state: {
        isImportErrorMode: false,
        currentImportErrorId: null
    },
    validation: {},
    photo: {},
    qr: {},
    form: {},
    submit: {},
    init: null
};

// Legacy getters for backward compatibility with other files (like register-submit.js)
Object.defineProperties(window, {
    isImportErrorMode: { get: () => AttendSync.Students.registration.state.isImportErrorMode, set: (v) => AttendSync.Students.registration.state.isImportErrorMode = v },
    currentImportErrorId: { get: () => AttendSync.Students.registration.state.currentImportErrorId, set: (v) => AttendSync.Students.registration.state.currentImportErrorId = v }
});

function initRegisterStudent() {
    console.log(' Initializing register student page with photo support...');
    
    var form = document.getElementById('studentForm');
    if (!form) {
        console.warn(' Student form not found, not on register page');
        return;
    }
    
    console.log(' Student form found, setting up photo upload...');
    
    // ============================================
    //  PHASE 4.6: Check if this is teacher mode
    // ============================================
    var gradeInput = document.getElementById('grade');
    var sectionInput = document.getElementById('section');
    var gradeDisplay = document.getElementById('teacherGradeDisplay');
    var sectionDisplay = document.getElementById('teacherSectionDisplay');
    var classBanner = document.getElementById('teacherClassDisplay');
    
    // Teacher mode is determined by role, not by readonly attribute (hidden inputs are not readonly)
    var currentUserForMode = null;
    try { var ud = sessionStorage.getItem('currentUser'); if (ud) currentUserForMode = JSON.parse(ud); } catch(e) {}
    var isTeacherMode = currentUserForMode && currentUserForMode.role === 'Teacher';
    
    if (isTeacherMode) {
        console.log(' Teacher mode detected - grade/section are readonly');
        
        // Get teacher data from session
        try {
            var userData = sessionStorage.getItem('currentUser');
            if (userData) {
                var user = JSON.parse(userData);
                
                // Set display elements
                if (gradeDisplay) {
                    gradeDisplay.textContent = user.grade || 'Not set';
                }
                if (sectionDisplay) {
                    sectionDisplay.textContent = user.section || 'Not set';
                }
                if (classBanner) {
                    classBanner.textContent = 'Grade ' + (user.grade || '?') + '  Section ' + (user.section || '?');
                }
                
                // Set hidden inputs
                if (gradeInput) {
                    gradeInput.value = user.grade || '';
                }
                if (sectionInput) {
                    sectionInput.value = user.section || '';
                }
                
                console.log(' Teacher class set:', user.grade, user.section);
            }
        } catch (e) {
            console.error('Error setting teacher class:', e);
        }
    }
    
    // showSuccessModal canonical implementation lives in register-submit.js
    // (global function declarations resolve to the last-loaded file, so no
    // runtime re-assignment is needed here)
    
    initPhotoUpload();
    initStudentIdPreview();
    initFormSubmission();
    initLiveQR();
    initLiveGuardianQR();
    if (typeof initImportDropZone === 'function') initImportDropZone();
    
    // PHASE 4.3: Initialize section suggestions
    // This must be called AFTER the form elements exist
    initSectionSuggestions();
    
    // Phase 4.2 - Load pending errors on page load
    if (typeof window.loadAllPendingErrors === 'function') {
        setTimeout(window.loadAllPendingErrors, 500);
    }
    
    // DATA-LOADING FIX: the register page embeds a Recent Imports table.
    // Start its loader here  previously nothing triggered it on this page,
    // leaving "Loading recent imports..." until a focus/tab-switch event.
    if (typeof startLiveRecentImports === 'function') {
        startLiveRecentImports();
    }
    
    console.log(' Register student page initialized with photo support' + (isTeacherMode ? ' (Teacher Mode)' : ''));

    // Registration Workspace toggle (Manual vs Bulk)  must run after DOM is ready
    initRegistrationWorkspace();
}

// ============================================
// REGISTRATION WORKSPACE  Manual vs Bulk toggle
// ============================================
function switchRegistrationMode(mode) {
    var manual = document.getElementById('manualPanel');
    var bulk = document.getElementById('bulkPanel');
    var btns = document.querySelectorAll('.registration-method-btn');
    btns.forEach(function(b){
        var isActive = b.getAttribute('data-mode') === mode;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    if (manual) manual.style.display = mode === 'manual' ? 'block' : 'none';
    if (bulk) bulk.style.display = mode === 'bulk' ? 'block' : 'none';
    if (mode === 'bulk' && typeof loadRecentImports === 'function') {
        setTimeout(function(){ try{ loadRecentImports(); }catch(e){} }, 80);
    }
    try { sessionStorage.setItem('teacher_register_mode', mode); } catch(e){}
}
function initRegistrationWorkspace() {
    var selector = document.querySelector('.registration-method-selector');
    if (!selector) return;
    // Bind if not already bound (inline onclick already works, but also handle via listener for robustness)
    if (!selector._workspaceBound) {
        selector.addEventListener('click', function(e){
            var btn = e.target.closest('.registration-method-btn');
            if (!btn) return;
            var mode = btn.getAttribute('data-mode');
            if (mode) switchRegistrationMode(mode);
        });
        selector._workspaceBound = true;
    }
    // Restore last mode or default to manual
    var saved = null;
    try { saved = sessionStorage.getItem('teacher_register_mode'); } catch(e){}
    if (saved === 'bulk' || saved === 'manual') {
        switchRegistrationMode(saved);
    } else {
        switchRegistrationMode('manual');
    }
}

// ============================================
// PHASE 4.3 - SECTION SUGGESTIONS
// ============================================

// Cache for section suggestions per grade
var sectionSuggestionsCache = {};
var sectionSuggestionsTimeout = null;

/**
 * Load section suggestions based on selected grade
 * @param {string} grade - The grade to fetch sections for
 * @param {boolean} preserveValue - Whether to preserve current input value (default: false)
 */
function loadSectionSuggestions(grade, preserveValue) {
    console.log(' Loading section suggestions for grade:', grade);
    
    var datalist = document.getElementById('sectionSuggestions');
    var sectionInput = document.getElementById('section');
    
    if (!datalist || !sectionInput) {
        console.warn(' Datalist or section input not found');
        return;
    }
    
    // Store current value if preserving
    var currentValue = sectionInput.value;
    
    // Clear previous suggestions
    datalist.innerHTML = '';
    
    // If no grade, leave datalist empty
    if (!grade) {
        console.log(' No grade selected, clearing suggestions');
        return;
    }
    
    // Check cache first
    if (sectionSuggestionsCache[grade]) {
        console.log(' Using cached suggestions for grade:', grade, sectionSuggestionsCache[grade]);
        populateDatalist(datalist, sectionSuggestionsCache[grade]);
        // Restore value if preserving
        if (preserveValue) {
            sectionInput.value = currentValue;
        }
        return;
    }
    
    // Clear timeout
    clearTimeout(sectionSuggestionsTimeout);
    
    var backendUrl = window.APP ? window.APP.BACKEND : '../backend/';
    
    console.log(' Fetching sections from:', backendUrl + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade));
    
    fetch(backendUrl + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade), { credentials: 'same-origin' })
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            console.log(' Section response:', data);
            
            if (data.success && data.data) {
                // Cache the results
                sectionSuggestionsCache[grade] = data.data;
                populateDatalist(datalist, data.data);
                console.log(' Loaded ' + data.data.length + ' section suggestions for grade ' + grade);
            } else {
                console.log(' No existing sections found for grade ' + grade);
                // Leave datalist empty - user can type freely
            }
            // Restore value if preserving
            if (preserveValue) {
                sectionInput.value = currentValue;
            }
        })
        .catch(function(error) {
            console.error(' Error loading section suggestions:', error);
            // Leave datalist empty on error - user can still type
            if (preserveValue) {
                sectionInput.value = currentValue;
            }
        });
}

/**
 * Populate datalist with section options
 * @param {HTMLElement} datalist - The datalist element
 * @param {Array} sections - Array of section names
 */
function populateDatalist(datalist, sections) {
    datalist.innerHTML = '';
    
    if (!sections || sections.length === 0) {
        return;
    }
    
    sections.forEach(function(section) {
        var option = document.createElement('option');
        option.value = section;
        datalist.appendChild(option);
    });
}

/**
 * Initialize section suggestions - called when grade changes
 * Also handles initial load if grade already has a value
 */
function initSectionSuggestions() {
    var gradeSelect = document.getElementById('grade');
    var sectionInput = document.getElementById('section');
    
    if (!gradeSelect || !sectionInput) {
        console.warn(' Grade select or section input not found');
        return;
    }
    
    console.log(' Initializing section suggestions...');
    
    // Remove any existing listener to prevent duplicates
    if (gradeSelect._sectionListener) {
        gradeSelect.removeEventListener('change', gradeSelect._sectionListener);
    }
    
    gradeSelect._sectionListener = function() {
        var selectedGrade = this.value;
        var isImportRecovery = window.isImportErrorMode || false;
        
        console.log(' Grade changed to:', selectedGrade, 'Import recovery:', isImportRecovery);
        
        // Only clear section field during manual registration, not import recovery
        if (!isImportRecovery) {
            sectionInput.value = '';
        }
        
        if (selectedGrade) {
            loadSectionSuggestions(selectedGrade, isImportRecovery);
        } else {
            var datalist = document.getElementById('sectionSuggestions');
            if (datalist) {
                datalist.innerHTML = '';
            }
        }
    };
    
    gradeSelect.addEventListener('change', gradeSelect._sectionListener);
    
    // Initial load if grade is already selected (e.g., during Continue Fix)
    if (gradeSelect.value) {
        console.log(' Initial grade value detected:', gradeSelect.value);
        loadSectionSuggestions(gradeSelect.value, false);
    } else {
        console.log(' No initial grade value, waiting for user selection');
    }
}

// ============================================
// PHASE 4.5 - RESTORE PHOTO FROM IMPORT
// ============================================

/**
 * Restore photo from import error
 * @param {string} photoPath - The photo path stored during import
 */
function restorePhotoFromImport(photoPath) {
    console.log(' Restoring photo from import:', photoPath);
    
    var previewDiv = document.getElementById('photoPreview');
    var previewImg = document.getElementById('photoPreviewImg');
    var removeBtn = document.getElementById('removePhotoBtn');
    var photoFilename = document.getElementById('photo_filename');
    
    if (!previewImg || !previewDiv) {
        console.warn(' Photo preview elements not found');
        return;
    }
    
    // Construct full path
    var fullPath = photoPath;
    if (!fullPath.startsWith('http') && !fullPath.startsWith('../')) {
        fullPath = '../' + fullPath;
    }
    
    // Set the image preview
    previewImg.src = fullPath;
    previewImg.style.display = 'block';
    previewDiv.style.display = 'none';
    
    if (removeBtn) {
        removeBtn.style.display = 'inline-block';
    }
    
    if (photoFilename) {
        // Store the photo path for form submission
        photoFilename.value = fullPath;
    }
    
    // Clear any pending file upload
    AttendSync.Students.state.photoFile = null;
    AttendSync.Students.state.photoFile = null;
    
    // Store the existing photo path for the backend
    window._existingPhotoPath = fullPath;
    
    console.log(' Photo restored from import:', fullPath);
}

// ============================================
// PHASE 4.2 - IMPORT ERROR RECOVERY FUNCTIONS
// ============================================

/**
 * Populate registration form from import error data
 * @param {Object} errorData - The error object from import_errors
 */
function populateFromImportError(errorData) {
    console.log(' Populating form from import error:', errorData);
    
    var rawData = errorData.raw_data || {};
    var errorId = errorData.id;
    var validationErrors = errorData.validation_errors || [];
    var rowNumber = errorData.excel_row || '?';
    
    // Set import error mode
    isImportErrorMode = true;
    currentImportErrorId = errorId;
    
    // Create or update hidden input
    var hiddenInput = document.getElementById('importErrorId');
    if (!hiddenInput) {
        hiddenInput = document.createElement('input');
        hiddenInput.type = 'hidden';
        hiddenInput.id = 'importErrorId';
        hiddenInput.name = 'import_error_id';
        var form = document.getElementById('studentForm');
        if (form) {
            form.prepend(hiddenInput);
        }
    }
    hiddenInput.value = errorId;
    
    // Map fields from import data to form fields
    //  REMOVED 'status' field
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
        'guardian_contact': rawData.guardian_contact || ''
    };
    
    // Populate form fields
    Object.keys(fieldMap).forEach(function(fieldId) {
        var element = document.getElementById(fieldId);
        if (element) {
            element.value = fieldMap[fieldId];
            // Trigger change event for any listeners
            var event = new Event('change', { bubbles: true });
            element.dispatchEvent(event);
        }
    });
    
    //  ADD: Set enrollment type from import data
    var enrollmentType = rawData.enrollment_type || 'new';
    var enrollmentNew = document.querySelector('input[name="enrollment_type"][value="new"]');
    var enrollmentTransfer = document.querySelector('input[name="enrollment_type"][value="transfer"]');
    
    if (enrollmentType === 'transfer' && enrollmentTransfer) {
        enrollmentTransfer.checked = true;
        console.log(' Enrollment type set to: Transfer In');
    } else if (enrollmentNew) {
        enrollmentNew.checked = true;
        console.log(' Enrollment type set to: New Student (default)');
    }
    
    // PHASE 4.5: Restore matched photo if exists
    if (rawData._matched_photo) {
        console.log(' Restoring matched photo from import:', rawData._matched_photo);
        restorePhotoFromImport(rawData._matched_photo);
    }
    
    // PHASE 4.3: Load section suggestions based on the grade from import data
    var gradeValue = document.getElementById('grade')?.value;
    if (gradeValue) {
        // Load suggestions without clearing the section field (preserveValue = true)
        loadSectionSuggestions(gradeValue, true);
    }
    
    // Show import error badge (filter out status errors)
    showImportErrorBadge(rowNumber, validationErrors);
    
    // Highlight missing fields
    highlightMissingFields(validationErrors);
    
    // Trigger QR regeneration
    debounceLiveQR();
    debounceLiveGuardianQR();
    
    // Focus first missing field
    var firstMissing = document.querySelector('.field-missing');
    if (firstMissing) {
        setTimeout(function() { firstMissing.focus(); }, 300);
    }
    
    console.log(' Form populated from import error #' + errorId);
}

/**
 * Show import error badge above the form
 */
function showImportErrorBadge(rowNumber, validationErrors) {
    // Remove existing badge
    var existingBadge = document.getElementById('importErrorBadge');
    if (existingBadge) {
        existingBadge.remove();
    }
    
    var form = document.getElementById('studentForm');
    if (!form) return;
    
    //  Filter out status-related errors
    var filteredErrors = validationErrors.filter(function(err) {
        return !err.toLowerCase().includes('status');
    });
    
    var badge = document.createElement('div');
    badge.id = 'importErrorBadge';
    badge.className = 'alert alert-warning mb-3';
    badge.style.borderLeft = '4px solid #ffc107';
    badge.style.borderRadius = '8px';
    badge.innerHTML = `
        <h6 class="mb-1">
            <i class="bi bi-pencil"></i> Editing Import Error - Row ${rowNumber}
            <button type="button" class="btn-close float-end" onclick="window.clearImportErrorMode();">
            </button>
        </h6>
        <ul id="validationIssuesList" class="mb-0 mt-1" style="list-style-type: none; padding-left: 0;">
            ${filteredErrors.map(function(err) {
                return '<li class="text-danger"><i class="bi bi-x-circle"></i> ' + err + '</li>';
            }).join('')}
        </ul>
    `;
    
    form.prepend(badge);
}

/**
 * Highlight missing fields in the form
 */
function highlightMissingFields(validationErrors) {
    // Clear previous highlights
    document.querySelectorAll('.field-missing').forEach(function(el) {
        el.classList.remove('field-missing');
        el.style.borderColor = '';
        el.style.backgroundColor = '';
    });
    
    // Map error messages to field IDs
    //  REMOVED 'status' mapping
    var fieldMap = {
        'School ID': 'school_id',
        'First Name': 'first_name',
        'Last Name': 'last_name',
        'Gender': 'gender',
        'Grade': 'grade',
        'Section': 'section',
        'Guardian Name': 'guardian_name',
        'Guardian Contact': 'guardian_contact',
        'Birthdate': 'birthdate',
        'Address': 'address'
    };
    
    var errorsString = validationErrors.join(' ');
    
    Object.keys(fieldMap).forEach(function(errorText) {
        if (errorsString.includes(errorText)) {
            var fieldId = fieldMap[errorText];
            var element = document.getElementById(fieldId);
            if (element) {
                element.classList.add('field-missing');
                element.style.borderColor = '#dc3545';
                element.style.backgroundColor = '#fff8f8';
            }
        }
    });
}

/**
 * Clear import error mode
 */
function clearImportErrorMode() {
    console.log(' Clearing import error mode...');
    
    isImportErrorMode = false;
    currentImportErrorId = null;
    
    // Remove hidden input
    var hiddenInput = document.getElementById('importErrorId');
    if (hiddenInput) {
        hiddenInput.remove();
    }
    
    // Remove badge
    var badge = document.getElementById('importErrorBadge');
    if (badge) {
        badge.remove();
    }
    
    // Clear highlights
    document.querySelectorAll('.field-missing').forEach(function(el) {
        el.classList.remove('field-missing');
        el.style.borderColor = '';
        el.style.backgroundColor = '';
    });
    
    // Refresh pending errors panel
    if (typeof window.loadAllPendingErrors === 'function') {
        setTimeout(window.loadAllPendingErrors, 300);
    }
}

// ============================================
// EXPOSE REGISTRATION INITIALIZER
// ============================================

AttendSync.Students.registration.init = initRegisterStudent;
AttendSync.Students.registration.form.loadSectionSuggestions = loadSectionSuggestions;
AttendSync.Students.registration.form.populateDatalist = populateDatalist;
AttendSync.Students.registration.form.initSectionSuggestions = initSectionSuggestions;
AttendSync.Students.registration.form.restorePhotoFromImport = restorePhotoFromImport;
AttendSync.Students.registration.form.populateFromImportError = populateFromImportError;
AttendSync.Students.registration.form.showImportErrorBadge = showImportErrorBadge;
AttendSync.Students.registration.form.highlightMissingFields = highlightMissingFields;
AttendSync.Students.registration.form.clearImportErrorMode = clearImportErrorMode;

// Legacy global compatibility for external systems calling these
window.initRegisterStudent = initRegisterStudent;
window.loadSectionSuggestions = loadSectionSuggestions;
window.populateDatalist = populateDatalist;
window.initSectionSuggestions = initSectionSuggestions;
window.restorePhotoFromImport = restorePhotoFromImport;
window.populateFromImportError = populateFromImportError;
window.showImportErrorBadge = showImportErrorBadge;
window.highlightMissingFields = highlightMissingFields;
window.clearImportErrorMode = clearImportErrorMode;
window.switchRegistrationMode = switchRegistrationMode;
window.initRegistrationWorkspace = initRegistrationWorkspace;

console.log('? register.js orchestrator loaded');
