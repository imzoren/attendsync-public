// ============================================
// ATTENDSYNC STUDENT CRUD MODULE
// ============================================

// ============================================
// PHASE 4.6 - EDIT MODAL SECTION SUGGESTIONS
// ============================================

var editSectionSuggestionsCache = {};
var editSectionSuggestionsTimeout = null;

/**
 * Load section suggestions for edit modal
 * @param {string} grade - The grade to fetch sections for
 * @param {string} currentSection - The current section value to preserve
 */
function loadEditSectionSuggestions(grade, currentSection) {
    console.log(' Loading edit section suggestions for grade:', grade);
    
    var datalist = document.getElementById('editSectionSuggestions');
    var sectionInput = document.getElementById('edit_section');
    
    if (!datalist || !sectionInput) {
        console.warn(' Edit section elements not found');
        return;
    }
    
    // Store current value
    var currentValue = sectionInput.value || currentSection || '';
    
    // Clear previous suggestions
    datalist.innerHTML = '';
    
    // If no grade, leave datalist empty
    if (!grade) {
        console.log(' No grade selected, clearing suggestions');
        return;
    }
    
    // Check cache first
    if (editSectionSuggestionsCache[grade]) {
        console.log(' Using cached edit suggestions for grade:', grade);
        populateEditDatalist(datalist, editSectionSuggestionsCache[grade]);
        // Restore current value
        if (currentValue) {
            sectionInput.value = currentValue;
        }
        return;
    }
    
    // Clear timeout
    clearTimeout(editSectionSuggestionsTimeout);
    
    var backendUrl = window.APP ? window.APP.BACKEND : '../backend/';
    
    console.log(' Fetching edit sections from:', backendUrl + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade));
    
    fetch(backendUrl + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade))
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            console.log(' Edit section response:', data);
            
            if (data.success && data.data) {
                // Cache the results
                editSectionSuggestionsCache[grade] = data.data;
                populateEditDatalist(datalist, data.data);
                console.log(' Loaded ' + data.data.length + ' edit section suggestions for grade ' + grade);
            } else {
                console.log(' No existing edit sections found for grade ' + grade);
            }
            // Restore current value
            if (currentValue) {
                sectionInput.value = currentValue;
            }
        })
        .catch(function(error) {
            console.error(' Error loading edit section suggestions:', error);
            if (currentValue) {
                sectionInput.value = currentValue;
            }
        });
}

/**
 * Populate edit modal datalist with section options
 */
function populateEditDatalist(datalist, sections) {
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
 * Initialize edit modal section suggestions
 * Called when edit modal is opened
 */
function initEditSectionSuggestions() {
    var gradeSelect = document.getElementById('edit_grade');
    var sectionInput = document.getElementById('edit_section');
    var datalist = document.getElementById('editSectionSuggestions');
    
    if (!gradeSelect || !sectionInput || !datalist) {
        console.warn(' Edit section elements not found');
        return;
    }
    
    console.log(' Initializing edit section suggestions...');
    
    // Remove any existing listener to prevent duplicates
    if (gradeSelect._editSectionListener) {
        gradeSelect.removeEventListener('change', gradeSelect._editSectionListener);
    }
    
    gradeSelect._editSectionListener = function() {
        var selectedGrade = this.value;
        console.log(' Edit grade changed to:', selectedGrade);
        
        // Clear section when grade changes
        sectionInput.value = '';
        
        if (selectedGrade) {
            loadEditSectionSuggestions(selectedGrade, '');
        } else {
            datalist.innerHTML = '';
        }
    };
    
    gradeSelect.addEventListener('change', gradeSelect._editSectionListener);
    
    // Initial load if grade already has value when modal opens
    if (gradeSelect.value) {
        console.log(' Initial edit grade value detected:', gradeSelect.value);
        // Preserve the current section value
        var currentSection = sectionInput.value || '';
        loadEditSectionSuggestions(gradeSelect.value, currentSection);
    }
}

// ============================================
// VIEW STUDENT MODAL
// ============================================

function viewStudent(id) {
    console.log('Viewing student:', id);
    
    fetch(APP.BACKEND + `student_api.php?action=get&id=${id}`)
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                showStudentModal(data.data);
            } else {
                showStudentErrorModal('Failed to load student details');
            }
        })
        .catch(error => {
            console.error('Error:', error);
            showStudentErrorModal('An error occurred while loading student details');
        });
}

function showStudentModal(student) {
    const existing = document.getElementById('viewStudentModal');
    if (existing) existing.remove();

    const fullName = getFullName(student);
    const birthdate = student.birthdate ? new Date(student.birthdate).toLocaleDateString() : 'N/A';
    const statusBadge = getStatusBadge(student.status);
    const studentId = student.student_id || 'N/A';
    const grade = student.grade || 'N/A';
    const section = student.section || 'N/A';

    let photoHTML = '';
    if (student.photo && student.photo !== '' && student.photo !== null) {
        let photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(student.photo) : '';
        photoHTML = `
            <div style="width:120px; height:120px; border-radius:50%; overflow:hidden; border:4px solid var(--school-gold, #c9a84c); margin:0 auto 15px; box-shadow: 0 4px 16px rgba(0,0,0,0.2); flex-shrink:0;">
                <img src="${photoPath}" alt="${fullName}" style="width:100%; height:100%; object-fit:cover;" 
                     onerror="this.parentElement.innerHTML='<div style=\\'width:120px; height:120px; border-radius:50%; background:var(--school-red); display:flex; align-items:center; justify-content:center; color:white; font-size:48px; font-weight:700; margin:0 auto;\\'>${getInitials(student.first_name, student.middle_name, student.last_name)}</div>'">
            </div>
        `;
    } else {
        photoHTML = `
            <div style="width:120px; height:120px; border-radius:50%; background:var(--school-red); display:flex; align-items:center; justify-content:center; color:white; font-size:48px; font-weight:700; margin:0 auto 15px; box-shadow: 0 4px 16px rgba(0,0,0,0.2); flex-shrink:0;">
                ${getInitials(student.first_name, student.middle_name, student.last_name)}
            </div>
        `;
    }

    // Single clean status presentation  enrollment status
    const isActive = String(student.status || 'Active').trim().toLowerCase() === 'active';
    const statusText = isActive ? 'Active' : 'Inactive';
    const statusBadgeClass = isActive ? 'student-badge-active' : 'student-badge-inactive';
    const statusIcon = isActive ? 'bi-check-circle-fill' : 'bi-x-circle-fill';

    // Guardian linking status: three states instead of two. A student with no
    // issued link token never had anything requested, so "Pending Link" would
    // be misleading for them.
    const telegramStatus = student.telegram_status || 'Pending';
    // A student created through registration now also gets a guardian record (with
    // a token) automatically, so "No Link Requested" only shows when truly nothing
    // was issued - i.e. neither a student token nor a guardian QR is available.
    const hasLinkToken = Boolean(student.telegram_token && String(student.telegram_token).trim() !== '') || student.guardian_qr_exists === true;
    const isLinked = student.has_telegram === true || (String(telegramStatus).toLowerCase() === 'linked') || Boolean(student.telegram_chat_id && String(student.telegram_chat_id).trim() !== '' && String(student.telegram_chat_id) !== '0');
    let guardianBadgeClass, guardianIcon, guardianText, guardianTitle;
    if (isLinked) {
        guardianBadgeClass = 'student-badge-linked';
        guardianIcon = 'bi-link-45deg';
        guardianText = 'Linked';
        guardianTitle = 'Guardian is receiving Telegram notifications';
    } else if (hasLinkToken) {
        guardianBadgeClass = 'student-badge-pending';
        guardianIcon = 'bi-clock-history';
        guardianText = 'Pending Link';
        guardianTitle = 'Link issued - waiting for the guardian to open it in Telegram';
    } else {
        guardianBadgeClass = 'student-badge-pending';
        guardianIcon = 'bi-person-plus';
        guardianText = 'No Link Requested';
        guardianTitle = 'No Telegram link has been issued for this student yet';
    }
    // linked_at is stored in UTC; show it in the viewer's local time.
    let linkedSince = '';
    if (isLinked && student.linked_at) {
        try {
            const linkedDate = new Date(String(student.linked_at).replace(' ', 'T') + 'Z');
            linkedSince = Number.isNaN(linkedDate.getTime())
                ? String(student.linked_at)
                : linkedDate.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        } catch (e) { linkedSince = String(student.linked_at); }
    }

    const studentQRPath = qrImageUrl('student', student.student_id);

    // Detail block for the guardian card: what state the link is in and, when
    // linked, exactly when it was established.
    let telegramLinkDetail;
    if (isLinked) {
        telegramLinkDetail =
            `<span class="student-status-badge student-badge-linked"><i class="bi bi-link-45deg"></i><span>Linked</span></span>` +
            (linkedSince ? `<div class="small text-muted mt-1">Linked since ${linkedSince}</div>` : '');
    } else if (hasLinkToken) {
        telegramLinkDetail =
            `<span class="student-status-badge student-badge-pending"><i class="bi bi-clock-history"></i><span>Pending Link</span></span>` +
            `<div class="small text-muted mt-1">Link issued. Hand the Guardian QR (below) to the guardian; it is active once they open it in Telegram.</div>`;
    } else {
        telegramLinkDetail =
            `<span class="student-status-badge student-badge-pending"><i class="bi bi-person-plus"></i><span>No Link Requested</span></span>` +
            `<div class="small text-muted mt-1">No Telegram link has been issued for this student's guardian yet.</div>`;
    }

    // Guardian cell is data driven: the backend decides whether a guardian
    // record exists for this student (linked, or unambiguously matched by phone
    // and name). No guardian record -> "Guardian Registration Required" with an
    // authorized link/register path. Never pick one of several matches silently.
    var esc = (typeof window.escapeHtml === 'function') ? window.escapeHtml : function (v) { return String(v == null ? '' : v); };
    const guardianQRPath = qrImageUrl('guardian', student.student_id);
    const guardianAmbiguous = student.guardian_ambiguous === true || student.guardian_qr_type === 'ambiguous';
    const guardianAvailable = student.guardian_qr_exists === true || !!student.guardian_id;
    const guardianQRType = student.guardian_qr_type || (guardianAvailable ? 'guardian' : 'registration');
    const guardianIsRegistration = !guardianAmbiguous && guardianQRType !== 'guardian';
    const guardianMatchName = student.guardian_full_name || (student.guardians && student.guardians[0] && student.guardians[0].full_name) || '';
    const guardianMatchStatus = (student.guardians && student.guardians[0] && student.guardians[0].telegram_status) || '';

    let guardianQRCell;
    if (guardianAmbiguous) {
        guardianQRCell = `<div class="text-muted small p-3 border rounded">Multiple guardians match<br><span class="text-secondary">Link the correct one below</span></div>`;
    } else {
        // Both states are printable/scannable: the guardian's own QR when one is
        // linked/matched, otherwise a per-student registration QR.
        guardianQRCell = `<img src="${guardianQRPath}" alt="${guardianIsRegistration ? 'Guardian Registration QR' : 'Guardian QR'}" style="width:100px; height:100px;"
             onerror="this.outerHTML='<div class=\\'text-muted small p-3 border rounded\\'>Guardian QR Unavailable</div>'">
             <div class="small text-muted mt-1">${guardianIsRegistration ? 'Registration QR' : 'Guardian QR'}</div>`;
    }

    const modalHtml = `
        <div class="modal fade" id="viewStudentModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
                <div class="modal-content">
                    <div class="modal-header border-0">
                        <div class="d-flex align-items-center gap-3" style="flex:1;">
                            ${photoHTML}
                            <div>
                                <h5 class="modal-title fw-bold mb-1">${fullName}</h5>
                                <div style="color: rgba(255, 255, 255, 0.82); font-size: 0.8rem;">
                                    <span>${student.student_id}</span>
                                    <span class="mx-2" style="opacity: 0.5;"></span>
                                    <span>Grade ${grade} - ${section}</span>
                                </div>
                                <div class="mt-2 d-flex align-items-center gap-2">
                                    <span class="student-status-badge ${statusBadgeClass}">
                                        <i class="bi ${statusIcon}"></i>
                                        <span>${statusText}</span>
                                    </span>
                                    <span class="student-status-badge ${guardianBadgeClass}" title="${guardianTitle}">
                                        <i class="bi ${guardianIcon}"></i>
                                        <span>${guardianText}</span>
                                    </span>
                                </div>
                            </div>
                        </div>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                    </div>

                    <div class="modal-body">
                        <div class="row g-4">
                            <div class="col-md-6">
                                <div class="card border-0 shadow-sm">
                                    <div class="card-header bg-white border-0 pt-3">
                                        <h6 class="fw-bold text-secondary mb-0">
                                            <i class="bi bi-person-fill me-2" style="color:var(--school-gold);"></i>Student Information
                                        </h6>
                                    </div>
                                    <div class="card-body">
                                        <div class="row g-2">
                                            <div class="col-5"><small class="text-muted">Student ID</small></div>
                                            <div class="col-7"><strong>${student.student_id}</strong></div>
                                            <div class="col-5"><small class="text-muted">School ID</small></div>
                                            <div class="col-7"><strong>${student.school_id}</strong></div>
                                            <div class="col-5"><small class="text-muted">First Name</small></div>
                                            <div class="col-7"><strong>${student.first_name}</strong></div>
                                            <div class="col-5"><small class="text-muted">Middle Name</small></div>
                                            <div class="col-7"><strong>${student.middle_name || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Last Name</small></div>
                                            <div class="col-7"><strong>${student.last_name}</strong></div>
                                            <div class="col-5"><small class="text-muted">Gender</small></div>
                                            <div class="col-7"><strong>${student.gender || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Birthdate</small></div>
                                            <div class="col-7"><strong>${birthdate}</strong></div>
                                            <div class="col-5"><small class="text-muted">Grade & Section</small></div>
                                            <div class="col-7"><strong>Grade ${grade} - ${section}</strong></div>
                                            <div class="col-5"><small class="text-muted">Address</small></div>
                                            <div class="col-7"><strong>${student.address || 'N/A'}</strong></div>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div class="col-md-6">
                                <div class="card border-0 shadow-sm mb-4">
                                    <div class="card-header bg-white border-0 pt-3">
                                        <h6 class="fw-bold text-secondary mb-0">
                                            <i class="bi bi-people-fill me-2" style="color:var(--school-gold);"></i>Parent / Guardian Details
                                        </h6>
                                    </div>
                                    <div class="card-body">
                                        <div class="row g-2">
                                            <div class="col-5"><small class="text-muted">Father's Name</small></div>
                                            <div class="col-7"><strong>${student.father_name || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Mother's Name</small></div>
                                            <div class="col-7"><strong>${student.mother_name || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Guardian Name</small></div>
                                            <div class="col-7"><strong>${student.guardian_name || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Relationship</small></div>
                                            <div class="col-7"><strong>${student.guardian_relationship || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Contact No.</small></div>
                                            <div class="col-7"><strong>${student.guardian_contact || 'N/A'}</strong></div>
                                            <div class="col-5"><small class="text-muted">Telegram Link</small></div>
                                            <div class="col-7">${telegramLinkDetail}</div>
                                        </div>
                                    </div>
                                </div>

                                <div class="card border-0 shadow-sm">
                                    <div class="card-header bg-white border-0 pt-3">
                                        <h6 class="fw-bold text-secondary mb-0">
                                            <i class="bi bi-qr-code me-2" style="color:var(--school-gold);"></i>QR Code Status
                                        </h6>
                                    </div>
                                    <div class="card-body text-center">
                                        <div class="d-flex justify-content-center gap-3">
                                            <div>
                                                <small class="text-muted d-block mb-1">Student QR</small>
                                                <img src="${studentQRPath}" alt="Student QR" style="width:100px; height:100px;" 
                                                     onerror="this.outerHTML='<div class=\\'text-muted small p-3 border rounded\\'>Student QR Unavailable</div>'">
                                            </div>
                                            <div>
                                                <small class="text-muted d-block mb-1">Guardian QR</small>
                                                ${guardianQRCell}
                                            </div>
                                        </div>
                                        
                                        <div class="mt-3 text-center">
                                            <button class="btn btn-primary btn-sm" onclick="window.printBothQRsFromModal('${fullName.replace(/'/g, "\\'")}', '${student.student_id}')">
                                                <i class="bi bi-printer me-1"></i> Print Both QR Codes
                                            </button>
                                        </div>
                                    </div>

                                    <div class="card border-0 shadow-sm mt-3" id="guardianToolsCard" style="display:none;">
                                        <div class="card-header bg-white border-0 pt-3">
                                            <h6 class="fw-bold text-secondary mb-0">
                                                <i class="bi bi-person-check-fill me-2" style="color:var(--school-gold);"></i>Guardian Link Tools
                                            </h6>
                                        </div>
                                        <div class="card-body" id="guardianToolsBody"></div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="modal-footer border-0">
                        <button class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Close</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
    const modal = new bootstrap.Modal(document.getElementById('viewStudentModal'));
    modal.show();
    initGuardianTools(student);
}

// ============================================
// EDIT STUDENT - UPDATED Phase 4.6
// ============================================

function editStudent(id) {
    console.log('Editing student:', id);
    
    fetch(APP.BACKEND + `student_api.php?action=get&id=${id}`)
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                showEditModal(data.data);
            } else {
                showStudentErrorModal('Failed to load student details');
            }
        })
        .catch(error => {
            console.error('Error:', error);
            showStudentErrorModal('An error occurred while loading student details');
        });
}

function showEditModal(student) {
    const existing = document.getElementById('editStudentModal');
    if (existing) existing.remove();

    const fullName = getFullName(student);
    const birthdate = student.birthdate || '';
    const status = student.status || 'Active';

    let photoPreviewHTML = '';
    let photoValue = student.photo || '';
    let oldPhotoValue = student.photo || '';

    if (student.photo && student.photo !== '' && student.photo !== null) {
        let photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(student.photo) : '';
        photoPreviewHTML = `
            <div class="edit-photo-preview" style="width:120px; height:120px; border-radius:50%; overflow:hidden; border:4px solid var(--school-gold, #c9a84c); margin:0 auto 15px; box-shadow: 0 4px 16px rgba(0,0,0,0.15);">
                <img src="${photoPath}" alt="${fullName}" style="width:100%; height:100%; object-fit:cover;" id="editPhotoPreview"
                     onerror="this.parentElement.innerHTML='<div style=\\'width:120px; height:120px; border-radius:50%; background:var(--school-red); display:flex; align-items:center; justify-content:center; color:white; font-size:44px; font-weight:700;\\'>${getInitials(student.first_name, student.middle_name, student.last_name)}</div>'">
            </div>
        `;
    } else {
        photoPreviewHTML = `
            <div style="width:120px; height:120px; border-radius:50%; background:var(--school-red); display:flex; align-items:center; justify-content:center; color:white; font-size:44px; font-weight:700; margin:0 auto 15px; border:4px solid var(--school-gold, #c9a84c); box-shadow: 0 4px 16px rgba(0,0,0,0.15);">
                ${getInitials(student.first_name, student.middle_name, student.last_name)}
            </div>
        `;
    }

    const modalHtml = `
        <div class="modal fade" id="editStudentModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
                <div class="modal-content">
                    <div class="modal-header border-0">
                        <h5 class="modal-title fw-bold">
                            <i class="bi bi-pencil-square me-2"></i>Edit Student
                        </h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                    </div>
                    <form id="editStudentForm" class="edit-student-form" enctype="multipart/form-data">
                        <div class="modal-body">
                            <div id="editStudentError" class="alert alert-danger py-2 px-3 small d-none mb-3" role="alert">
                                <i class="bi bi-exclamation-triangle-fill me-1"></i> <span id="editStudentErrorText"></span>
                            </div>
                            <input type="hidden" id="edit_id" value="${student.id}">
                            <input type="hidden" id="edit_old_photo" value="${oldPhotoValue}">
                            <input type="hidden" id="edit_photo" value="${photoValue}">

                            <div class="text-center mb-3">
                                ${photoPreviewHTML}
                                <div class="d-flex flex-wrap gap-2 justify-content-center">
                                    <button type="button" class="btn btn-outline-primary btn-sm" onclick="document.getElementById('editPhotoInput').click()">
                                        <i class="bi bi-upload me-1"></i> Upload Photo
                                    </button>
                                    <button type="button" class="btn btn-outline-danger btn-sm" onclick="removeEditPhoto()" id="editRemovePhotoBtn" ${!student.photo ? 'style="display:none;"' : ''}>
                                        <i class="bi bi-x-circle me-1"></i> Remove Photo
                                    </button>
                                </div>
                                <div class="text-muted small mt-1">
                                    <span>Supported: JPG, PNG, WEBP</span>
                                    <span class="mx-2"></span>
                                    <span>Max size: 5MB</span>
                                </div>
                                <input type="file" id="editPhotoInput" accept=".jpg,.jpeg,.png,.webp" style="display:none;">
                            </div>

                            <div class="row g-3">
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold small">School ID <span class="text-danger">*</span></label>
                                    <input type="text" class="form-control" id="edit_school_id" value="${student.school_id}" required>
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold small">Student ID</label>
                                    <input type="text" class="form-control" value="${student.student_id}" disabled>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">First Name <span class="text-danger">*</span></label>
                                    <input type="text" class="form-control" id="edit_first_name" value="${student.first_name}" required>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Middle Name</label>
                                    <input type="text" class="form-control" id="edit_middle_name" value="${student.middle_name || ''}">
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Last Name <span class="text-danger">*</span></label>
                                    <input type="text" class="form-control" id="edit_last_name" value="${student.last_name}" required>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Gender <span class="text-danger">*</span></label>
                                    <select class="form-select" id="edit_gender" required>
                                        <option value="Male" ${student.gender === 'Male' ? 'selected' : ''}>Male</option>
                                        <option value="Female" ${student.gender === 'Female' ? 'selected' : ''}>Female</option>
                                        <option value="Other" ${student.gender === 'Other' ? 'selected' : ''}>Other</option>
                                    </select>
                                </div>
                                <div class="col-md-4" id="editOtherGenderContainer" style="display:${student.gender === 'Other' ? 'block' : 'none'};">
                                    <label class="form-label fw-semibold small">Specify Gender</label>
                                    <select class="form-select" id="edit_other_gender">
                                        <option value="" ${!student.other_gender ? 'selected' : ''} disabled>Select...</option>
                                        ${['Gay', 'Lesbian', 'Transgender', 'Non-binary', 'Prefer not to say'].map(o => `<option value="${o}" ${student.other_gender === o ? 'selected' : ''}>${o}</option>`).join('')}
                                    </select>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Birthdate</label>
                                    <input type="date" class="form-control" id="edit_birthdate" value="${birthdate}">
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Grade <span class="text-danger">*</span></label>
                                    <select class="form-select" id="edit_grade" required>
                                        ${[7,8,9,10,11,12].map(g => `<option value="${g}" ${student.grade == g ? 'selected' : ''}>${g}</option>`).join('')}
                                    </select>
                                </div>
                                <!-- ============================================ -->
                                <!-- PHASE 4.6: DYNAMIC SECTION FIELD            -->
                                <!-- ============================================ -->
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold small">Section <span class="text-danger">*</span></label>
                                    <input type="text" class="form-control" id="edit_section" name="section" 
                                        placeholder="Type section name or select from suggestions" 
                                        list="editSectionSuggestions" required autocomplete="off" 
                                        value="${student.section || ''}">
                                    <datalist id="editSectionSuggestions"></datalist>
                                    <div class="invalid-feedback">Section is required</div>
                                    <small class="text-muted">Type any section name or select from suggestions</small>
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold small">Address</label>
                                    <input type="text" class="form-control" id="edit_address" value="${student.address || ''}">
                                </div>
                            </div>

                            <hr>
                            <h6 class="fw-bold small text-secondary mb-3">
                                <i class="bi bi-people me-2" style="color:var(--school-gold);"></i>Parent / Guardian Information
                            </h6>
                            <div class="row g-3">
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Father's Name</label>
                                    <input type="text" class="form-control" id="edit_father_name" value="${student.father_name || ''}">
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Mother's Name</label>
                                    <input type="text" class="form-control" id="edit_mother_name" value="${student.mother_name || ''}">
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Guardian Name <span class="text-danger">*</span></label>
                                    <input type="text" class="form-control" id="edit_guardian_name" value="${student.guardian_name}" required>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Relationship <span class="text-danger">*</span></label>
                                    <select class="form-select" id="edit_guardian_relationship" required>
                                        <option value="Parent" ${student.guardian_relationship === 'Parent' ? 'selected' : ''}>Parent</option>
                                        <option value="Grandparent" ${student.guardian_relationship === 'Grandparent' ? 'selected' : ''}>Grandparent</option>
                                        <option value="Guardian" ${student.guardian_relationship === 'Guardian' ? 'selected' : ''}>Guardian</option>
                                        <option value="Other" ${student.guardian_relationship === 'Other' ? 'selected' : ''}>Other</option>
                                    </select>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold small">Guardian Contact <span class="text-danger">*</span></label>
                                    <input type="tel" class="form-control" id="edit_guardian_contact" value="${student.guardian_contact}" required>
                                </div>
                            </div>

                            <hr>
                            <h6 class="fw-bold small text-secondary mb-3">
                                <i class="bi bi-shield-lock me-2" style="color:var(--school-gold);"></i>Account Status
                            </h6>
                            <div class="row g-3">
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold small">Status</label>
                                    <select class="form-select" id="edit_status">
                                        <option value="Active" ${student.status === 'Active' ? 'selected' : ''}>Active</option>
                                        <option value="Inactive" ${student.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
                                    </select>
                                </div>
                            </div>
                        </div>
                        <div class="modal-footer border-0">
                            <button type="button" class="btn btn-outline-secondary btn-sm px-3" data-bs-dismiss="modal">
                                <i class="bi bi-x-circle me-1"></i> Cancel
                            </button>
                            <button type="submit" class="btn btn-primary btn-sm px-3" id="updateStudentBtn">
                                <i class="bi bi-check2-circle me-1"></i> Save Changes
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
    const modal = new bootstrap.Modal(document.getElementById('editStudentModal'));
    modal.show();

    // Gender "Other" reveal - same behavior as Register Student
    const editGenderSelect = document.getElementById('edit_gender');
    const editOtherGenderContainer = document.getElementById('editOtherGenderContainer');
    const editOtherGenderSelect = document.getElementById('edit_other_gender');
    if (editGenderSelect && editOtherGenderContainer && editOtherGenderSelect) {
        editGenderSelect.addEventListener('change', function() {
            if (this.value === 'Other') {
                editOtherGenderContainer.style.display = 'block';
                editOtherGenderSelect.required = true;
            } else {
                editOtherGenderContainer.style.display = 'none';
                editOtherGenderSelect.required = false;
                editOtherGenderSelect.value = '';
            }
        });
    }

    // PHASE 4.6: Initialize section suggestions after modal is shown
    setTimeout(function() {
        initEditSectionSuggestions();
        // Load suggestions for the current grade
        var grade = document.getElementById('edit_grade').value;
        var section = document.getElementById('edit_section').value;
        if (grade) {
            loadEditSectionSuggestions(grade, section);
        }
    }, 200);

    const editPhotoInput = document.getElementById('editPhotoInput');
    if (editPhotoInput) {
        editPhotoInput.addEventListener('change', function(e) {
            if (this.files && this.files[0]) {
                const file = this.files[0];
                const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
                const maxSize = 5 * 1024 * 1024;

                if (!validTypes.includes(file.type)) {
                    window.ModalUI.warning({ title: 'Invalid File Type', message: 'Only JPG, PNG, and WEBP images are allowed.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] });
                    this.value = '';
                    return;
                }

                if (file.size > maxSize) {
                    window.ModalUI.warning({ title: 'File Too Large', message: 'The photo must be 5MB or smaller.', actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] });
                    this.value = '';
                    return;
                }

                const reader = new FileReader();
                reader.onload = function(e) {
                    const preview = document.getElementById('editPhotoPreview');
                    if (preview) {
                        preview.src = e.target.result;
                        preview.style.display = 'block';
                        // Update hidden input with filename
                        document.getElementById('edit_photo').value = file.name;
                    } else {
                        const container = document.querySelector('#editStudentModal .text-center');
                        if (container) {
                            const newPreview = document.createElement('div');
                            newPreview.className = 'edit-photo-preview';
                            newPreview.style.cssText = 'width:120px; height:120px; border-radius:50%; overflow:hidden; border:4px solid var(--school-gold, #c9a84c); margin:0 auto 15px; box-shadow: 0 4px 16px rgba(0,0,0,0.15);';
                            newPreview.innerHTML = `<img src="${e.target.result}" style="width:100%; height:100%; object-fit:cover;" id="editPhotoPreview">`;
                            const oldPreview = container.querySelector('.edit-photo-preview, div[style*="width:120px"]');
                            if (oldPreview) oldPreview.remove();
                            container.prepend(newPreview);
                            document.getElementById('edit_photo').value = file.name;
                        }
                    }
                    const removeBtn = document.getElementById('editRemovePhotoBtn');
                    if (removeBtn) {
                        removeBtn.style.display = 'inline-block';
                    }
                    // Clear any remove flag
                    const removeFlag = document.getElementById('edit_remove_photo_flag');
                    if (removeFlag) removeFlag.value = '0';
                    console.log(' Photo selected for upload:', file.name);
                };
                reader.readAsDataURL(file);
            }
        });
    }

    document.getElementById('editStudentForm').addEventListener('submit', function(e) {
        e.preventDefault();
        updateStudent();
    });
}

// ============================================
// REMOVE EDIT PHOTO - FIXED
// ============================================

function removeEditPhoto() {
    window.ModalUI.confirm({
        title: 'Remove Photo',
        message: 'Are you sure you want to remove this student\'s photo?',
        note: 'The photo will be deleted when you save your changes.',
        confirmLabel: 'Remove Photo',
        cancelLabel: 'Keep Photo',
        danger: true,
        backdropDismiss: false
    }).then(function (confirmed) {
        if (!confirmed) return;
        applyRemoveEditPhoto();
    });
}

function applyRemoveEditPhoto() {
    // Get the preview container
    const preview = document.getElementById('editPhotoPreview');
    if (preview) {
        const parent = preview.parentElement;
        const firstName = document.getElementById('edit_first_name')?.value || '?';
        const middleName = document.getElementById('edit_middle_name')?.value || '';
        const lastName = document.getElementById('edit_last_name')?.value || '?';
        const initials = getInitials(firstName, middleName, lastName);

        // Replace with initials
        parent.innerHTML = `
            <div style="width:120px; height:120px; border-radius:50%; background:var(--school-red); display:flex; align-items:center; justify-content:center; color:white; font-size:44px; font-weight:700; margin:0 auto 15px; border:4px solid var(--school-gold, #c9a84c); box-shadow: 0 4px 16px rgba(0,0,0,0.15);">
                ${initials}
            </div>
        `;
    }

    // Clear photo values
    document.getElementById('edit_photo').value = '';
    document.getElementById('edit_old_photo').value = '';

    // Clear file input
    const photoInput = document.getElementById('editPhotoInput');
    if (photoInput) {
        photoInput.value = '';
        // Reset files
        const dataTransfer = new DataTransfer();
        photoInput.files = dataTransfer.files;
    }

    // Hide remove button
    const removeBtn = document.getElementById('editRemovePhotoBtn');
    if (removeBtn) {
        removeBtn.style.display = 'none';
    }

    // Set remove flag so backend knows to delete the photo
    let removeFlag = document.getElementById('edit_remove_photo_flag');
    if (!removeFlag) {
        removeFlag = document.createElement('input');
        removeFlag.type = 'hidden';
        removeFlag.id = 'edit_remove_photo_flag';
        const form = document.getElementById('editStudentForm');
        if (form) {
            form.appendChild(removeFlag);
        }
    }
    removeFlag.value = '1';

    console.log(' Photo marked for removal');
    showNotification('Photo will be removed when you save', 'info');
}

// ============================================
// UPDATE STUDENT - FIXED
// ============================================

function updateStudent() {
    const id = document.getElementById('edit_id').value;
    const formData = new FormData();

    // Basic student info
    formData.append('id', id);
    formData.append('school_id', document.getElementById('edit_school_id').value);
    formData.append('first_name', document.getElementById('edit_first_name').value);
    formData.append('middle_name', document.getElementById('edit_middle_name').value);
    formData.append('last_name', document.getElementById('edit_last_name').value);
    formData.append('gender', document.getElementById('edit_gender').value);
    if (document.getElementById('edit_gender').value === 'Other') {
        formData.append('gender_specific', document.getElementById('edit_other_gender').value);
    }
    formData.append('birthdate', document.getElementById('edit_birthdate').value);
    formData.append('grade', document.getElementById('edit_grade').value);
    formData.append('section', document.getElementById('edit_section').value);
    formData.append('address', document.getElementById('edit_address').value);
    formData.append('father_name', document.getElementById('edit_father_name').value);
    formData.append('mother_name', document.getElementById('edit_mother_name').value);
    formData.append('guardian_name', document.getElementById('edit_guardian_name').value);
    formData.append('guardian_relationship', document.getElementById('edit_guardian_relationship').value);
    formData.append('guardian_contact', document.getElementById('edit_guardian_contact').value);
    formData.append('status', document.getElementById('edit_status').value);

    // Photo handling
    const photoInput = document.getElementById('editPhotoInput');
    const photoValue = document.getElementById('edit_photo').value;
    const oldPhoto = document.getElementById('edit_old_photo').value;
    const removeFlag = document.getElementById('edit_remove_photo_flag');

    console.log(' Photo handling:', {
        hasFile: photoInput && photoInput.files && photoInput.files.length > 0,
        photoValue: photoValue,
        oldPhoto: oldPhoto,
        removeFlag: removeFlag ? removeFlag.value : 'none'
    });

    // Case 1: New photo uploaded
    if (photoInput && photoInput.files && photoInput.files.length > 0) {
        const file = photoInput.files[0];
        formData.append('student_photo', file);
        console.log(' New photo uploaded:', file.name, file.size);
    }
    
    // Case 2: Photo removed (remove flag is set)
    if (removeFlag && removeFlag.value === '1') {
        formData.append('remove_photo', '1');
        console.log(' Photo removal flagged');
    }
    
    // Case 3: No photo change (keep old photo)
    if (!photoInput || photoInput.files.length === 0) {
        if (oldPhoto && oldPhoto !== '') {
            formData.append('old_photo', oldPhoto);
            console.log(' Keeping old photo:', oldPhoto);
        }
    }

    const submitBtn = document.getElementById('updateStudentBtn');
    if (typeof Loading !== 'undefined') {
        Loading.buttonStart(submitBtn, 'Saving...');
    } else {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    }

    // Clear previous error
    const errBox = document.getElementById('editStudentError');
    const errText = document.getElementById('editStudentErrorText');
    if (errBox) errBox.classList.add('d-none');

    fetch(APP.BACKEND + 'student_api.php?action=update', {
        method: 'POST',
        body: formData
    })
    .then(response => response.json())
    .then(result => {
        if (typeof Loading !== 'undefined') {
            Loading.buttonEnd(submitBtn, '<i class="bi bi-check2-circle me-1"></i> Save Changes');
        } else {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="bi bi-check2-circle me-1"></i> Save Changes';
        }

        if (result.success) {
            const modal = bootstrap.Modal.getInstance(document.getElementById('editStudentModal'));
            if (modal) modal.hide();
            showNotification('Student updated successfully', 'success');
            loadStudents(AttendSync.Students.list.state.currentPage);
        } else {
            if (errBox && errText) {
                errText.textContent = result.message || 'Failed to update student';
                errBox.classList.remove('d-none');
                const modalBody = document.querySelector('#editStudentModal .modal-body');
                if (modalBody) modalBody.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
                showStudentErrorModal(result.message || 'Failed to update student');
            }
        }
    })
    .catch(error => {
        console.error('Error:', error);
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="bi bi-check2-circle me-1"></i> Save Changes';
        if (errBox && errText) {
            errText.textContent = 'An error occurred while updating student. Please try again.';
            errBox.classList.remove('d-none');
            const modalBody = document.querySelector('#editStudentModal .modal-body');
            if (modalBody) modalBody.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
            showStudentErrorModal('An error occurred while updating student');
        }
    });
}

function deleteStudent(id) {
    const student = AttendSync.Students.list.state.studentsData.find(s => s.id == id);
    if (!student) {
        showStudentErrorModal('Student not found');
        return;
    }

    const fullName = getFullName(student);
    showDeleteModal(id, fullName);
}

function showDeleteModal(id, fullName) {
    const student = AttendSync.Students.list.state.studentsData.find(s => s.id == id) || {};
    const sid = student.student_id || '—';
    const gradeSection = [student.grade, student.section].filter(Boolean).join(' - ') || '—';

    window.ModalUI.open({
        id: 'deleteStudentModal',
        type: 'danger',
        title: 'Delete Student',
        status: 'This action cannot be undone',
        message: 'This will permanently remove ' + fullName + ' from the system, including attendance records, guardian links and QR codes.',
        details: [
            { label: 'Student', value: fullName },
            { label: 'Student ID', value: sid, code: true },
            { label: 'Grade & Section', value: gradeSection }
        ],
        backdropDismiss: false,
        actions: [
            { label: 'Cancel', variant: 'secondary', value: false },
            {
                label: 'Delete Student',
                variant: 'danger',
                icon: 'bi-trash3',
                autofocus: true,
                busyLabel: 'Deleting…',
                onClick: function () { return executeDelete(id); }
            }
        ]
    });
}

function executeDelete(id, callback) {
    return fetch(APP.BACKEND + 'student_api.php?action=delete&id=' + id, {
        method: 'POST',
        credentials: 'include'
    })
        .then(response => response.json())
        .then(result => {
            if (result.success) {
                showNotification('Student deleted successfully');
                loadStudents(AttendSync.Students.list.state.currentPage);
                window.ModalUI.success({
                    id: 'deleteStudentResultModal',
                    title: 'Student Deleted',
                    status: 'Removed permanently',
                    message: 'The student record has been permanently deleted.',
                    note: 'Attendance records, QR codes and guardian links for this student were removed.',
                    actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
                });
                if (callback) callback();
                return true;
            }
            window.ModalUI.error({
                id: 'deleteStudentResultModal',
                title: 'Delete Failed',
                status: 'Student not deleted',
                message: result.message || 'Failed to delete student.',
                note: 'The student record is still present. Please try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
            if (callback) callback();
            return false;
        })
        .catch(error => {
            console.error('Error:', error);
            window.ModalUI.error({
                id: 'deleteStudentResultModal',
                title: 'Delete Failed',
                status: 'Request failed',
                message: error && error.message ? error.message : 'An error occurred while deleting student.',
                note: 'The student record may still be present. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
            if (callback) callback();
            return false;
        });
}

// ============================================
// EXPOSE FUNCTIONS TO NAMESPACE
// ============================================

function showStudentErrorModal(message) {
    if (window.ModalUI) {
        window.ModalUI.error({
            title: 'Something Went Wrong',
            status: 'Operation failed',
            message: message || 'An unexpected error occurred.',
            actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
        });
    } else {
        console.error(message || 'An unexpected error occurred.');
    }
}

AttendSync.Students.list.actions.viewStudent = viewStudent;
AttendSync.Students.list.actions.editStudent = editStudent;
AttendSync.Students.list.actions.deleteStudent = deleteStudent;
AttendSync.Students.list.data.updateStudent = updateStudent;
AttendSync.Students.list.actions.removeEditPhoto = removeEditPhoto;

// Phase 4.6 - Section Suggestions
AttendSync.Students.utils.loadEditSectionSuggestions = loadEditSectionSuggestions;
AttendSync.Students.utils.populateEditDatalist = populateEditDatalist;
AttendSync.Students.utils.initEditSectionSuggestions = initEditSectionSuggestions;

function initGuardianTools(student) {
    var card = document.getElementById('guardianToolsCard');
    var body = document.getElementById('guardianToolsBody');
    if (!card || !body) return;

    var esc = (typeof window.escapeHtml === 'function') ? window.escapeHtml : function (v) { return String(v == null ? '' : v); };
    var role = '';
    try { role = JSON.parse(sessionStorage.getItem('currentUser') || '{}').role || ''; } catch (e) { role = ''; }
    var isAdmin = role === 'Administrator';
    if (role === 'Guard') {
        card.style.display = 'none';
        return;
    }
    card.style.display = '';

    var sid = student.student_id || '';
    var relationship = student.guardian_relationship || 'Guardian';

    function csrf() { return sessionStorage.getItem('csrfToken') || ''; }
    function api(path) {
        var base = (window.APP && window.APP.BASE_PATH) ? window.APP.BASE_PATH : '/';
        return base.replace(/\/*$/, '/') + 'api/' + path;
    }
    function apiJson(path, options) {
        options = options || {};
        options.headers = options.headers || {};
        options.headers['Accept'] = 'application/json';
        if (options.method && options.method !== 'GET') {
            options.headers['Content-Type'] = 'application/json';
            options.headers['X-CSRF-Token'] = csrf();
        }
        options.credentials = 'include';
        return fetch(api(path), options).then(function (res) {
            return res.json().then(function (data) { return { status: res.status, data: data }; }).catch(function () { return { status: res.status, data: null }; });
        });
    }
    function showError(message) {
        var el = body.querySelector('.guardian-tools-error');
        if (!el) {
            el = document.createElement('div');
            el.className = 'alert alert-danger py-2 small mt-2 guardian-tools-error';
            body.appendChild(el);
        }
        el.textContent = message;
    }
    function reloadView() {
        var inst = bootstrap.Modal.getInstance(document.getElementById('viewStudentModal'));
        if (inst) inst.hide();
        viewStudent(student.id);
    }

    var linkedGuardians = Array.isArray(student.guardians) ? student.guardians : [];
    var match = student.guardian_match || (linkedGuardians.length ? 'linked' : null);
    var primary = null;
    for (var i = 0; i < linkedGuardians.length; i++) {
        if (linkedGuardians[i].is_primary) { primary = linkedGuardians[i]; break; }
    }
    if (!primary && linkedGuardians.length) primary = linkedGuardians[0];

    var html = '';
    html += '<div class="small text-muted mb-2">Resolution for <strong>' + esc(sid) + '</strong>:';
    if (match === 'linked' && primary) {
        html += ' <span class="badge bg-success bg-opacity-10 text-success">Guardian linked</span>';
    } else if (match === 'matched') {
        html += ' <span class="badge bg-info bg-opacity-10 text-info">Guardian matched (not linked)</span>';
    } else if (match === 'ambiguous' || student.guardian_ambiguous) {
        html += ' <span class="badge bg-warning bg-opacity-10 text-warning">Multiple guardians match</span>';
    } else {
        html += ' <span class="badge bg-secondary bg-opacity-10 text-secondary">Guardian Registration Required</span>';
    }
    html += '</div>';

    if (!isAdmin) {
        html += '<div class="small text-muted"><i class="bi bi-shield-lock me-1"></i>Linking or registering a guardian is restricted to administrators. Ask the school admin to link this student\'s guardian.</div>';
        body.innerHTML = html;
        return;
    }

    // ---- linked state: show the linked guardian, allow unlink
    if (linkedGuardians.length) {
        for (var li = 0; li < linkedGuardians.length; li++) {
            var g = linkedGuardians[li];
            html += '<div class="border rounded p-2 mb-2 small">';
            html += '<div class="fw-bold"><i class="bi bi-person-check me-1 text-success"></i>' + esc(g.full_name || 'Guardian') + (g.is_primary ? ' <span class="badge bg-light text-secondary">Primary</span>' : '') + '</div>';
            html += '<div class="text-muted">' + esc(g.phone_number || 'No phone on file') + ' · ' + esc(g.relationship || 'Guardian') + ' · ' + esc(g.telegram_status || 'Pending') + '</div>';
            html += '<button type="button" class="btn btn-outline-danger btn-sm mt-1" data-action="unlink" data-gid="' + esc(g.id) + '">Unlink</button>';
            html += '</div>';
        }
        html += '<div class="small text-muted">The Guardian QR stays valid. Unlinking does not delete the guardian record.</div>';
    } else if (match === 'matched' && student.guardian_id) {
        // An unlinked guardian row matching phone+name exists. Offer to link it,
        // never link silently.
        html += '<div class="border border-info rounded p-2 mb-2 small">';
        html += '<div class="fw-bold"><i class="bi bi-info-circle me-1 text-info"></i>Matched guardian (not linked yet)</div>';
        html += '<div class="text-muted">' + esc(student.guardian_full_name || 'Guardian') + ' · ' + esc(student.guardian_phone_number || 'no phone') + '</div>';
        html += '<div class="text-muted mt-1">Matched by the phone number and name recorded on the student. Verify with the family before linking.</div>';
        html += '<button type="button" class="btn btn-primary btn-sm mt-1" data-action="link" data-gid="' + esc(student.guardian_id) + '">Link this guardian to ' + esc(sid) + '</button>';
        html += '</div>';
    } else if (student.guardian_ambiguous || match === 'ambiguous') {
        html += '<div class="alert alert-warning py-2 small"><strong>Multiple guardian records match</strong> the phone and name on this student. Choose the correct one below — the system will not pick one silently.</div>';
        html += '<div id="guardianCandidates" class="small text-muted">Loading candidates…</div>';
    } else {
        html += '<div class="small mb-2">No guardian record is linked yet. The Guardian QR above is a <strong>registration QR</strong>: the guardian scans it, enters their name and phone number, and is linked to this student automatically.</div>';
        if (student.guardian_name || student.guardian_contact) {
            html += '<button type="button" class="btn btn-primary btn-sm mb-2" data-action="create-link">';
            html += '<i class="bi bi-person-plus me-1"></i>Register guardian & link: ' + esc(student.guardian_name || 'Guardian');
            html += '</button>';
        }
        html += '<div class="d-flex flex-wrap gap-1 mb-1">';
        html += '<button type="button" class="btn btn-outline-primary btn-sm" data-action="registration-link"><i class="bi bi-link-45deg me-1"></i>Generate / copy registration link</button>';
        html += '<button type="button" class="btn btn-outline-danger btn-sm" data-action="registration-revoke"><i class="bi bi-x-circle me-1"></i>Revoke printed QR</button>';
        html += '</div>';
        html += '<div id="guardianRegistrationLink" class="small mt-1"></div>';
    }

    // ---- link an existing guardian (always available to admins)
    html += '<hr class="my-2">';
    html += '<div class="small fw-semibold mb-1">Link an existing guardian</div>';
    html += '<div class="input-group input-group-sm mb-2">';
    html += '<input type="text" class="form-control" id="guardianSearchInput" placeholder="Search by name or phone…" autocomplete="off">';
    html += '<button type="button" class="btn btn-outline-secondary" data-action="search">Search</button>';
    html += '</div>';
    html += '<div id="guardianSearchResults" class="small"></div>';

    body.innerHTML = html;

    body.addEventListener('click', function (ev) {
        var copyBtn = ev.target.closest('[data-copy]');
        if (copyBtn) {
            var val = copyBtn.getAttribute('data-copy') || '';
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(val).then(function () {
                    copyBtn.textContent = 'Copied';
                }).catch(function () { showError('Copy failed. Select the link and copy it manually.'); });
            }
            return;
        }
        var btn = ev.target.closest('[data-action]');
        if (!btn) return;
        var action = btn.getAttribute('data-action');
        var gid = parseInt(btn.getAttribute('data-gid') || '0', 10);
        if (action === 'link' && gid > 0) {
            btn.disabled = true;
            apiJson('students/' + encodeURIComponent(student.id) + '/guardians', {
                method: 'POST',
                body: JSON.stringify({ guardian_id: gid, relationship: relationship, is_primary: true }),
            }).then(function (r) {
                if (r.status >= 200 && r.status < 300) { reloadView(); }
                else { btn.disabled = false; showError((r.data && r.data.message) || 'Failed to link guardian.'); }
            });
        } else if (action === 'unlink' && gid > 0) {
            window.ModalUI.confirm({
                title: 'Unlink Guardian',
                message: 'Unlink this guardian from ' + sid + '? The guardian record is kept.',
                confirmLabel: 'Unlink',
                cancelLabel: 'Cancel',
                danger: true,
                backdropDismiss: false
            }).then(function (ok) {
                if (!ok) return;
                btn.disabled = true;
                apiJson('students/' + encodeURIComponent(student.id) + '/guardians/' + encodeURIComponent(gid), {
                    method: 'DELETE',
                }).then(function (r) {
                    if (r.status >= 200 && r.status < 300) { reloadView(); }
                    else { btn.disabled = false; showError((r.data && r.data.message) || 'Failed to unlink guardian.'); }
                });
            });
        } else if (action === 'create-link') {
            btn.disabled = true;
            apiJson('guardians', {
                method: 'POST',
                body: JSON.stringify({ full_name: student.guardian_name || 'Guardian', phone_number: student.guardian_contact || '' }),
            }).then(function (r1) {
                if (r1.status >= 200 && r1.status < 300 && r1.data && r1.data.data && r1.data.data.id) {
                    return apiJson('students/' + encodeURIComponent(student.id) + '/guardians', {
                        method: 'POST',
                        body: JSON.stringify({ guardian_id: r1.data.data.id, relationship: relationship, is_primary: true }),
                    });
                }
                throw new Error((r1.data && r1.data.message) || 'Failed to create guardian.');
            }).then(function (r2) {
                if (r2 && r2.status >= 200 && r2.status < 300) { reloadView(); }
                else { btn.disabled = false; showError((r2 && r2.data && r2.data.message) || 'Guardian created but could not be linked. Use "Link an existing guardian" below.'); }
            }).catch(function (e) {
                btn.disabled = false;
                showError(e.message || 'Failed to create and link guardian.');
            });
        } else if (action === 'registration-link') {
            btn.disabled = true;
            var linkBox = body.querySelector('#guardianRegistrationLink');
            apiJson('students/' + encodeURIComponent(student.id) + '/guardian-registration-link').then(function (r) {
                btn.disabled = false;
                if (r.status !== 200 || !r.data || !r.data.data || !r.data.data.url) {
                    showError((r.data && r.data.message) || 'Could not create a registration link.');
                    return;
                }
                var d = r.data.data;
                if (linkBox) {
                    linkBox.innerHTML = '<div class="border rounded p-2"><div class="text-muted mb-1">Single-use link (expires ' +
                        esc(String(d.expires_at || '')) + '):</div><div class="d-flex gap-1"><input type="text" readonly class="form-control form-control-sm" value="' +
                        esc(d.url) + '" onclick="this.select()"><button type="button" class="btn btn-outline-secondary btn-sm" data-copy="' +
                        esc(d.url) + '">Copy</button></div></div>';
                }
            }).catch(function () {
                btn.disabled = false;
                showError('Could not create a registration link.');
            });
        } else if (action === 'registration-revoke') {
            window.ModalUI.confirm({
                title: 'Revoke Registration QR',
                message: 'Revoke every printed registration QR for ' + sid + '? A new one is generated automatically the next time the QR is viewed.',
                confirmLabel: 'Revoke',
                cancelLabel: 'Cancel',
                danger: true,
                backdropDismiss: false
            }).then(function (ok) {
                if (!ok) return;
                btn.disabled = true;
                apiJson('students/' + encodeURIComponent(student.id) + '/guardian-registration-token/revoke', { method: 'POST' }).then(function (r) {
                    btn.disabled = false;
                    if (r.status >= 200 && r.status < 300) { reloadView(); }
                    else { showError((r.data && r.data.message) || 'Failed to revoke the registration link.'); }
                });
            });
        } else if (action === 'search') {
            var input = body.querySelector('#guardianSearchInput');
            var results = body.querySelector('#guardianSearchResults');
            var q = (input && input.value || '').trim();
            if (!q) { results.innerHTML = '<div class="text-muted">Enter a name or phone number.</div>'; return; }
            results.innerHTML = '<div class="text-muted">Searching…</div>';
            apiJson('guardians?search=' + encodeURIComponent(q)).then(function (r) {
                if (r.status !== 200 || !r.data || !Array.isArray(r.data.data && r.data.data.guardians)) {
                    results.innerHTML = '<div class="text-danger">Search failed.</div>';
                    return;
                }
                var rows = r.data.data.guardians;
                if (!rows.length) { results.innerHTML = '<div class="text-muted">No guardian matches.</div>'; return; }
                var out = '';
                var linkedIds = {};
                linkedGuardians.forEach(function (g) { linkedIds[g.id] = true; });
                rows.slice(0, 12).forEach(function (g) {
                    var already = linkedIds[g.id];
                    out += '<div class="border rounded p-2 mb-1 d-flex justify-content-between align-items-center gap-2">';
                    out += '<div><div class="fw-bold">' + esc(g.full_name || 'Guardian') + '</div>';
                    out += '<div class="text-muted">' + esc(g.phone_number || 'no phone') + ' · ' + esc(g.telegram_status || 'Pending') + ' · ' + Number(g.student_links || 0) + ' linked student(s)</div></div>';
                    out += already
                        ? '<span class="badge bg-success bg-opacity-10 text-success">Linked</span>'
                        : '<button type="button" class="btn btn-outline-primary btn-sm" data-action="link" data-gid="' + esc(g.id) + '">Link</button>';
                    out += '</div>';
                });
                results.innerHTML = out;
            });
        }
    });

    // Ambiguous state: load the matching candidates so the operator can pick.
    if (student.guardian_ambiguous || match === 'ambiguous') {
        var holder = body.querySelector('#guardianCandidates');
        if (holder) {
            var candIds = Array.isArray(student.guardian_match_candidates) ? student.guardian_match_candidates : [];
            apiJson('guardians?search=' + encodeURIComponent(student.guardian_contact || '')).then(function (r) {
                var rows = (r.data && r.data.data && Array.isArray(r.data.data.guardians)) ? r.data.data.guardians : [];
                var hits = candIds.length ? rows.filter(function (g) { return candIds.indexOf(g.id) !== -1; }) : rows;
                if (!hits.length) hits = rows;
                var out = '';
                hits.slice(0, 12).forEach(function (g) {
                    out += '<div class="border rounded p-2 mb-1 d-flex justify-content-between align-items-center gap-2">';
                    out += '<div><div class="fw-bold">' + esc(g.full_name || 'Guardian') + '</div>';
                    out += '<div class="text-muted">' + esc(g.phone_number || 'no phone') + ' · ' + esc(g.telegram_status || 'Pending') + ' · ' + Number(g.student_links || 0) + ' linked student(s)</div></div>';
                    out += '<button type="button" class="btn btn-outline-primary btn-sm" data-action="link" data-gid="' + esc(g.id) + '">Link this guardian</button>';
                    out += '</div>';
                });
                holder.innerHTML = out || '<div class="text-muted">No candidates found.</div>';
            });
        }
    }
}

// Legacy global compatibility for inline HTML handlers
window.initGuardianTools = initGuardianTools;
window.viewStudent = viewStudent;
window.editStudent = editStudent;
window.deleteStudent = deleteStudent;
window.updateStudent = updateStudent;
window.removeEditPhoto = removeEditPhoto;
window.loadEditSectionSuggestions = loadEditSectionSuggestions;
window.populateEditDatalist = populateEditDatalist;
window.initEditSectionSuggestions = initEditSectionSuggestions;

console.log(' crud.js loaded - Phase 4.6 Edit Section Suggestions Ready');
