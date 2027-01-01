function requestsNotify(message){ if (window.ModalUI) { window.ModalUI.warning({ title: 'Could Not Load', message: String(message || ''), actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }); } else { alert(message); } }
// ============================================
// STUDENT REQUEST WORKFLOW MODULE (ADD/EDIT/DROP)
// ============================================

// ============================================
// ATTACH ADD STUDENT FORM HANDLER
// ============================================

function attachAddStudentFormHandler() {
    const form = document.getElementById('addStudentForm');
    if (!form) {
        console.warn(' addStudentForm not found in DOM yet');
        return;
    }
    
    console.log(' Attaching Add Student form handler');
    
    const newForm = form.cloneNode(true);
    form.parentNode.replaceChild(newForm, form);
    
    newForm.addEventListener('submit', function(e) {
        e.preventDefault();
        console.log(' Add Student form submitted via handler');
        submitAddStudent();
    });
}

// ============================================
// ADD STUDENT REQUEST MODAL & HANDLERS
// ============================================

function showAddStudentModal() {
    if (typeof isTeacher === 'function' && !isTeacher()) {
        if (typeof showNotification === 'function') {
            showNotification('Only teachers can add students from this page.', 'warning');
        }
        return;
    }
    
    const modal = document.getElementById('addStudentModal');
    if (!modal) {
        console.error('Add student modal not found');
        return;
    }
    
    populateAddGradeSelect();
    populateAddSectionSelect(document.getElementById('add_grade') ? document.getElementById('add_grade').value : '');

    // Reload real sections whenever the grade changes
    const addGradeSelect = document.getElementById('add_grade');
    if (addGradeSelect && !addGradeSelect._addSectionListener) {
        addGradeSelect._addSectionListener = function() {
            populateAddSectionSelect(this.value);
        };
        addGradeSelect.addEventListener('change', addGradeSelect._addSectionListener);
    }
    
    const form = document.getElementById('addStudentForm');
    if (form) form.reset();
    
    const hiddenGrade = document.getElementById('hiddenGrade');
    const hiddenSection = document.getElementById('hiddenSection');
    const gradeSelect = document.getElementById('add_grade');
    const sectionSelect = document.getElementById('add_section');
    
    if (hiddenGrade && gradeSelect) {
        gradeSelect.value = hiddenGrade.value;
    }
    if (hiddenSection && sectionSelect) {
        sectionSelect.value = hiddenSection.value;
    }
    
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

function closeAddStudentModal() {
    const modal = document.getElementById('addStudentModal');
    if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = '';
    }
}

function populateAddGradeSelect() {
    const gradeSelect = document.getElementById('add_grade');
    if (!gradeSelect) return;
    
    const hiddenGrade = document.getElementById('hiddenGrade');
    const gradeFilter = document.getElementById('gradeFilter');
    
    let grades = [];
    if (hiddenGrade) {
        grades = [parseInt(hiddenGrade.value)];
    } else if (gradeFilter) {
        const options = gradeFilter.querySelectorAll('option');
        options.forEach(opt => {
            if (opt.value) grades.push(parseInt(opt.value));
        });
    }
    
    if (grades.length === 0) {
        grades = [7, 8, 9, 10, 11, 12];
    }
    
    gradeSelect.innerHTML = '<option value="">Select Grade</option>';
    grades.forEach(g => {
        const option = document.createElement('option');
        option.value = g;
        option.textContent = 'Grade ' + g;
        gradeSelect.appendChild(option);
    });
}

function populateAddSectionSelect(grade) {
    const sectionSelect = document.getElementById('add_section');
    if (!sectionSelect) return;
    
    const hiddenSection = document.getElementById('hiddenSection');
    
    // Teacher assigned to a specific section -> that's the only option
    // (same rule as Register Student)
    if (hiddenSection && hiddenSection.value) {
        sectionSelect.innerHTML = '<option value="">Select Section</option>';
        const option = document.createElement('option');
        option.value = hiddenSection.value;
        option.textContent = 'Section ' + hiddenSection.value;
        sectionSelect.appendChild(option);
        sectionSelect.value = hiddenSection.value;
        return;
    }
    
    // Otherwise load REAL sections for the selected grade from the same
    // endpoint used by Register Student (no hardcoded lists)
    sectionSelect.innerHTML = '<option value="">Loading sections...</option>';
    if (!grade) {
        sectionSelect.innerHTML = '<option value="">Select Grade first</option>';
        return;
    }
    
    fetch(APP.BACKEND + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade), {
        credentials: 'include'
    })
    .then(response => response.json())
    .then(data => {
        sectionSelect.innerHTML = '<option value="">Select Section</option>';
        if (data.success && data.data && data.data.length > 0) {
            data.data.forEach(s => {
                const option = document.createElement('option');
                option.value = s;
                option.textContent = 'Section ' + s;
                sectionSelect.appendChild(option);
            });
        } else {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = 'No existing sections for this grade';
            option.disabled = true;
            sectionSelect.appendChild(option);
        }
    })
    .catch(error => {
        console.error('Error loading sections:', error);
        sectionSelect.innerHTML = '<option value="">Error loading sections</option>';
    });
}

function submitAddStudent() {
    const submitBtn = document.querySelector('#addStudentForm button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Submitting...';
    }
    
    const requiredFields = [
        'add_school_id', 
        'add_first_name', 
        'add_last_name', 
        'add_gender',
        'add_birthdate',
        'add_grade', 
        'add_section', 
        'add_guardian_name', 
        'add_guardian_contact'
    ];
    
    let isValid = true;
    let firstInvalid = null;
    requiredFields.forEach(id => {
        const field = document.getElementById(id);
        if (field && !field.value.trim()) {
            field.classList.add('request-field-invalid');
            isValid = false;
            if (!firstInvalid) firstInvalid = field;
        } else if (field) {
            field.classList.remove('request-field-invalid');
        }
    });
    
    if (!isValid) {
        if (typeof showNotification === 'function') {
            showNotification(' Please fill in all required fields.', 'warning');
        }
        if (firstInvalid) {
            firstInvalid.focus();
            firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="bi bi-save"></i> Add Student';
        }
        return;
    }
    
    const requestData = {
        school_id: document.getElementById('add_school_id').value.trim(),
        first_name: document.getElementById('add_first_name').value.trim(),
        middle_name: document.getElementById('add_middle_name').value.trim() || '',
        last_name: document.getElementById('add_last_name').value.trim(),
        gender: document.getElementById('add_gender').value,
        birthdate: document.getElementById('add_birthdate').value,
        grade: document.getElementById('add_grade').value,
        section: document.getElementById('add_section').value,
        guardian_name: document.getElementById('add_guardian_name').value.trim(),
        guardian_contact: document.getElementById('add_guardian_contact').value.trim(),
        address: document.getElementById('add_address').value.trim() || '',
        status: 'Active',
        guardian_relationship: 'Parent'
    };
    
    fetch(APP.BACKEND + 'approval_api.php?action=create_request', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            request_type: 'register',
            request_data: requestData
        })
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            if (typeof showNotification === 'function') {
                showNotification(' Request submitted for approval!', 'pending');
            }
            closeAddStudentModal();
            setTimeout(() => {
                if (typeof refreshAttendance === 'function') {
                    refreshAttendance();
                }
            }, 500);
        } else {
            if (typeof showNotification === 'function') {
                showNotification(' ' + (data.message || 'Failed to submit request.'), 'danger');
            }
        }
    })
    .catch(error => {
        console.error(' Error submitting request:', error);
        if (typeof showNotification === 'function') {
            showNotification(' Error: ' + error.message, 'danger');
        }
    })
    .finally(() => {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="bi bi-save"></i> Add Student';
        }
    });
}

// ============================================
// EDIT STUDENT REQUEST
// Uses the SAME data sources as Register Student:
// - Sections: register_student.php?action=get_sections&grade=X
//   (SELECT DISTINCT section FROM students WHERE grade = ?)
// - Grade/Gender/Relationship options: same as register pages
// - Teacher grade/section assignment: session (users table)
// ============================================

// Cache for edit-request section suggestions (per grade)
var editReqSectionSuggestionsCache = {};

function escapeEditReqHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Get the logged-in teacher's assigned grade/section (same source as
 * Register Student: sessionStorage.currentUser <- users.grade/section)
 */
function getTeacherAssignment() {
    try {
        const userData = sessionStorage.getItem('currentUser');
        if (!userData) return null;
        const user = JSON.parse(userData);
        if (!user || !user.grade || !user.section) return null;
        return { grade: String(user.grade), section: String(user.section) };
    } catch (e) {
        return null;
    }
}

/**
 * Load real section suggestions for a grade into the edit request
 * datalist  same endpoint used by Register Student.
 * Preserves currentValue unless it is no longer valid for the grade.
 */
function loadEditReqSectionSuggestions(grade, currentSection) {
    const datalist = document.getElementById('editReqSectionSuggestions');
    const sectionInput = document.getElementById('edit_req_section');
    if (!datalist || !sectionInput) return;

    const currentValue = sectionInput.value || currentSection || '';

    if (!grade) {
        datalist.innerHTML = '';
        return;
    }

    const applySuggestions = function(sections) {
        datalist.innerHTML = '';
        (sections || []).forEach(function(section) {
            const option = document.createElement('option');
            option.value = section;
            datalist.appendChild(option);
        });
        // Preserve current section only if still valid for this grade
        if (currentValue && (!sections || sections.length === 0 || sections.indexOf(currentValue) !== -1)) {
            sectionInput.value = currentValue;
        } else if (sections && sections.length > 0 && sections.indexOf(sectionInput.value) === -1) {
            // Current value invalid for new grade -> require a valid one
            sectionInput.value = '';
            sectionInput.placeholder = 'Select a valid section for Grade ' + grade;
        }
    };

    if (editReqSectionSuggestionsCache[grade]) {
        applySuggestions(editReqSectionSuggestionsCache[grade]);
        return;
    }

    fetch(APP.BACKEND + 'register_student.php?action=get_sections&grade=' + encodeURIComponent(grade), {
        credentials: 'include'
    })
    .then(function(response) { return response.json(); })
    .then(function(data) {
        if (data.success && data.data) {
            editReqSectionSuggestionsCache[grade] = data.data;
            applySuggestions(data.data);
        }
    })
    .catch(function(error) {
        console.error('Error loading section suggestions:', error);
        if (currentValue) sectionInput.value = currentValue;
    });
}

function editStudentFromAttendance(id) {
    if (typeof isTeacher === 'function' && !isTeacher()) {
        if (typeof showNotification === 'function') {
            showNotification('Only teachers can edit students.', 'warning');
        }
        return;
    }

    // Always give visible feedback while loading
    const existingLoader = document.getElementById('editRequestLoading');
    if (existingLoader) existingLoader.remove();
    document.body.insertAdjacentHTML('beforeend', `
        <div id="editRequestLoading" style="position:fixed; inset:0; background:rgba(255,255,255,0.7); backdrop-filter:blur(2px); display:flex; align-items:center; justify-content:center; z-index:99998;">
            <div class="spinner-border text-primary me-3"></span></div>
            <span style="font-size:0.9rem; color:#475569;">Loading student information...</span>
        </div>
    `);

    fetch(APP.BACKEND + `student_api.php?action=get&id=${id}`, {
        credentials: 'include'
    })
    .then(response => response.json())
    .then(data => {
        const loader = document.getElementById('editRequestLoading');
        if (loader) loader.remove();

        if (data.success && data.data) {
            showEditRequestModal(data.data);
        } else {
            if (typeof showNotification === 'function') {
                showNotification('Unable to load student information. Please try again.', 'danger');
            } else {
                requestsNotify('Unable to load student information. Please try again.');
            }
        }
    })
    .catch(error => {
        console.error('Error fetching student:', error);
        const loader = document.getElementById('editRequestLoading');
        if (loader) loader.remove();
        if (typeof showNotification === 'function') {
            showNotification('Unable to load student information. Please try again.', 'danger');
        } else {
            requestsNotify('Unable to load student information. Please try again.');
        }
    });
}

function showEditRequestModal(student) {
    const existing = document.getElementById('editRequestModal');
    if (existing) existing.remove();
    
    const birthdate = student.birthdate || '';
    const assignment = getTeacherAssignment();

    // Grade field: teachers are locked to their assigned grade
    // (same rule as Register Student), everyone else sees the standard list.
    let gradeFieldHtml;
    if (assignment) {
        gradeFieldHtml = `
            <input type="text" class="form-control bg-light" value="Grade ${escapeEditReqHtml(student.grade)}" readonly>
            <input type="hidden" id="edit_req_grade" value="${escapeEditReqHtml(student.grade)}">
            <small class="text-muted">Locked to your assigned grade</small>
        `;
    } else {
        gradeFieldHtml = `
            <select class="form-select" id="edit_req_grade" required>
                ${[7,8,9,10,11,12].map(g => `<option value="${g}" ${student.grade == g ? 'selected' : ''}>${g}</option>`).join('')}
            </select>
        `;
    }

    // Section field: real sections for the student's grade via the SAME
    // endpoint used by Register Student (no hardcoded A-E lists).
    const sectionFieldHtml = `
        <input type="text" class="form-control" id="edit_req_section"
            placeholder="Type or select a section"
            list="editReqSectionSuggestions" required autocomplete="off"
            value="${escapeEditReqHtml(student.section || '')}">
        <datalist id="editReqSectionSuggestions"></datalist>
        <small class="text-muted">Sections for Grade ${escapeEditReqHtml(student.grade)}</small>
    `;

    // Other-gender reveal: same options as Register Student
    const otherGenderOptions = ['Gay', 'Lesbian', 'Transgender', 'Non-binary', 'Prefer not to say'];
    const otherGenderValue = student.other_gender || '';
    const showOtherGender = student.gender === 'Other';
    const otherGenderFieldHtml = `
        <div class="col-md-4" id="editReqOtherGenderContainer" style="display:${showOtherGender ? 'block' : 'none'};">
            <label class="form-label fw-semibold small">Specify Gender</label>
            <select class="form-select" id="edit_req_other_gender">
                <option value="" ${!otherGenderValue ? 'selected' : ''} disabled>Select...</option>
                ${otherGenderOptions.map(o => `<option value="${o}" ${otherGenderValue === o ? 'selected' : ''}>${o}</option>`).join('')}
            </select>
        </div>
    `;

    // Photo: teachers may replace it. The server applies the same rules as
    // Register Student (JPG/PNG/WEBP, 5 MB max) and only swaps the photo onto
    // the student once an administrator approves this request.
    let photoPreviewHtml = `
        <div class="text-center mb-3">
            <img id="editReqPhotoPreview" alt="Student photo"
                src=""
                style="display:none; width:96px; height:96px; border-radius:50%; object-fit:cover; border:2px solid #d8dde3; margin:0 auto;">
            <div id="editReqPhotoPlaceholder"
                style="width:96px; height:96px; border-radius:50%; background:#f1f3f5; border:2px dashed #c9ced6;
                       display:flex; align-items:center; justify-content:center; margin:0 auto; color:#9aa2ad;">
                <i class="bi bi-person" style="font-size:2rem;"></i>
            </div>
            <div class="mt-2">
                <input type="file" id="edit_req_photo" accept="image/jpeg,image/png,image/webp" class="form-control form-control-sm" style="max-width:260px; margin:0 auto;">
            </div>
            <small class="text-muted d-block mt-1">Optional: upload a new photo (JPG, PNG or WEBP, up to 5MB). Leave empty to keep the current photo.</small>
        </div>
    `;
    if (student.photo_url || student.photo) {
        let photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(student.photo) : '';
        photoPreviewHtml = photoPreviewHtml.replace('src=""', `src="${escapeEditReqHtml(photoPath)}" style="width:96px; height:96px; border-radius:50%; object-fit:cover; border:2px solid #d8dde3; margin:0 auto;"`);
        photoPreviewHtml = photoPreviewHtml.replace(
            '<div id="editReqPhotoPlaceholder"',
            '<div id="editReqPhotoPlaceholder" style="display:none;'
        );
    }
    
    const modalHtml = `
        <div class="modal-overlay" id="editRequestModal" style="display:flex; padding:16px;">
            <div class="modal-container" style="max-width:600px; width:95%; max-height:90vh; overflow-y:auto;">
                <div class="modal-header">
                    <div>
                        <h4><i class="bi bi-pencil-square"></i> Edit Student</h4>
                        <small class="text-muted" style="display:block; margin-top:-6px;">Review and submit changes for administrator approval.</small>
                    </div>
                    <button class="modal-close" onclick="document.getElementById('editRequestModal').remove();">&times;</button>
                </div>
                <form id="editRequestForm">
                    <div class="modal-body">
                        <input type="hidden" id="edit_request_id" value="${student.id}">
                        ${photoPreviewHtml}
                        <div class="row g-3">
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">School ID <span class="text-danger">*</span></label>
                                <input type="text" class="form-control" id="edit_req_school_id" value="${escapeEditReqHtml(student.school_id)}" required>
                            </div>
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">Student ID</label>
                                <input type="text" class="form-control" value="${escapeEditReqHtml(student.student_id)}" disabled>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">First Name <span class="text-danger">*</span></label>
                                <input type="text" class="form-control" id="edit_req_first_name" value="${escapeEditReqHtml(student.first_name)}" required>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Middle Name</label>
                                <input type="text" class="form-control" id="edit_req_middle_name" value="${escapeEditReqHtml(student.middle_name || '')}">
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Last Name <span class="text-danger">*</span></label>
                                <input type="text" class="form-control" id="edit_req_last_name" value="${escapeEditReqHtml(student.last_name)}" required>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Gender <span class="text-danger">*</span></label>
                                <select class="form-select" id="edit_req_gender" required>
                                    <option value="Male" ${student.gender === 'Male' ? 'selected' : ''}>Male</option>
                                    <option value="Female" ${student.gender === 'Female' ? 'selected' : ''}>Female</option>
                                    <option value="Other" ${student.gender === 'Other' ? 'selected' : ''}>Other</option>
                                </select>
                            </div>
                            ${otherGenderFieldHtml}
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Birthdate</label>
                                <input type="date" class="form-control" id="edit_req_birthdate" value="${birthdate}">
                            </div>
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">Grade <span class="text-danger">*</span></label>
                                ${gradeFieldHtml}
                            </div>
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">Section <span class="text-danger">*</span></label>
                                ${sectionFieldHtml}
                            </div>
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">Enrollment Type</label>
                                <select class="form-select" id="edit_req_enrollment_type">
                                    <option value="new" ${(student.enrollment_type || 'new') === 'new' ? 'selected' : ''}>New Student</option>
                                    <option value="transfer" ${student.enrollment_type === 'transfer' ? 'selected' : ''}>Transfer</option>
                                </select>
                            </div>
                            <div class="col-md-6">
                                <label class="form-label fw-semibold small">Address</label>
                                <input type="text" class="form-control" id="edit_req_address" value="${escapeEditReqHtml(student.address || '')}">
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Father's Name</label>
                                <input type="text" class="form-control" id="edit_req_father_name" value="${escapeEditReqHtml(student.father_name || '')}">
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Mother's Name</label>
                                <input type="text" class="form-control" id="edit_req_mother_name" value="${escapeEditReqHtml(student.mother_name || '')}">
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Guardian Name <span class="text-danger">*</span></label>
                                <input type="text" class="form-control" id="edit_req_guardian_name" value="${escapeEditReqHtml(student.guardian_name)}" required>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Relationship <span class="text-danger">*</span></label>
                                <select class="form-select" id="edit_req_guardian_relationship" required>
                                    <option value="Parent" ${student.guardian_relationship === 'Parent' ? 'selected' : ''}>Parent</option>
                                    <option value="Grandparent" ${student.guardian_relationship === 'Grandparent' ? 'selected' : ''}>Grandparent</option>
                                    <option value="Guardian" ${student.guardian_relationship === 'Guardian' ? 'selected' : ''}>Guardian</option>
                                    <option value="Other" ${student.guardian_relationship === 'Other' ? 'selected' : ''}>Other</option>
                                </select>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label fw-semibold small">Guardian Contact <span class="text-danger">*</span></label>
                                <input type="tel" class="form-control" id="edit_req_guardian_contact" value="${escapeEditReqHtml(student.guardian_contact)}" required>
                            </div>
                        </div>
                    </div>
                    <div class="modal-actions" style="padding:12px 20px; border-top:1px solid #e8ecf1;">
                        <button type="button" class="btn-secondary" onclick="document.getElementById('editRequestModal').remove();">Cancel</button>
                        <button type="submit" class="btn-primary">
                            <i class="bi bi-send"></i> Submit Request
                        </button>
                    </div>
                </form>
            </div>
        </div>
    `;
    
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    // Photo picker preview + client-side guardrails mirroring the server rules
    const photoInput = document.getElementById('edit_req_photo');
    const photoPreview = document.getElementById('editReqPhotoPreview');
    const photoPlaceholder = document.getElementById('editReqPhotoPlaceholder');
    if (photoInput) {
        photoInput.addEventListener('change', function() {
            const file = this.files && this.files[0];
            if (!file) return;
            const allowed = ['image/jpeg', 'image/png', 'image/webp'];
            const maxSize = 5 * 1024 * 1024;
            if (allowed.indexOf(file.type) === -1) {
                this.value = '';
                if (typeof showNotification === 'function') {
                    showNotification('Photo must be a JPG, PNG or WEBP image.', 'danger');
                }
                return;
            }
            if (file.size > maxSize) {
                this.value = '';
                if (typeof showNotification === 'function') {
                    showNotification('Photo must be 5MB or smaller.', 'danger');
                }
                return;
            }
            const reader = new FileReader();
            reader.onload = function(e) {
                if (photoPreview) {
                    photoPreview.src = e.target.result;
                    photoPreview.style.display = 'block';
                }
                if (photoPlaceholder) photoPlaceholder.style.display = 'none';
            };
            reader.readAsDataURL(file);
        });
    }

    // Gender "Other" reveal  same behavior as Register Student
    const genderSelect = document.getElementById('edit_req_gender');
    const otherGenderContainer = document.getElementById('editReqOtherGenderContainer');
    const otherGenderSelect = document.getElementById('edit_req_other_gender');
    if (genderSelect && otherGenderContainer && otherGenderSelect) {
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

    // Grade change -> reload real sections for that grade, preserve the
    // current section only if still valid (same source as Register Student)
    const gradeInput = document.getElementById('edit_req_grade');
    const sectionInput = document.getElementById('edit_req_section');
    if (gradeInput && sectionInput && !assignment) {
        gradeInput.addEventListener('change', function() {
            loadEditReqSectionSuggestions(this.value, '');
        });
    }

    // Initial load of real sections for the student's current grade
    if (sectionInput) {
        loadEditReqSectionSuggestions(student.grade, student.section || '');
    }
    
    document.getElementById('editRequestForm').addEventListener('submit', function(e) {
        e.preventDefault();
        submitEditRequest();
    });
}

function submitEditRequest() {
    const id = document.getElementById('edit_request_id').value;
    const submitBtn = document.querySelector('#editRequestForm button[type="submit"]');
    
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Submitting...';
    }
    
    // Status is intentionally NOT included: teachers cannot change a
    // student's status (status changes go through the Drop request flow).
    const requestData = {
        id: id,
        school_id: document.getElementById('edit_req_school_id').value,
        first_name: document.getElementById('edit_req_first_name').value,
        middle_name: document.getElementById('edit_req_middle_name').value || '',
        last_name: document.getElementById('edit_req_last_name').value,
        gender: document.getElementById('edit_req_gender').value,
        birthdate: document.getElementById('edit_req_birthdate').value || '',
        grade: document.getElementById('edit_req_grade').value,
        section: document.getElementById('edit_req_section').value,
        address: document.getElementById('edit_req_address').value || '',
        father_name: document.getElementById('edit_req_father_name').value || '',
        mother_name: document.getElementById('edit_req_mother_name').value || '',
        guardian_name: document.getElementById('edit_req_guardian_name').value,
        guardian_relationship: document.getElementById('edit_req_guardian_relationship').value,
        guardian_contact: document.getElementById('edit_req_guardian_contact').value,
        enrollment_type: document.getElementById('edit_req_enrollment_type').value || 'new'
    };

    // Other gender specifics  same persistence as Register Student
    if (requestData.gender === 'Other') {
        requestData.gender_specific = document.getElementById('edit_req_other_gender').value;
    }
    
    fetch(APP.BACKEND + `student_api.php?action=get&id=${id}`, { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (!data.success || !data.data) {
                throw new Error('Failed to fetch original student data');
            }
            
            const originalData = data.data;
            const photoFileInput = document.getElementById('edit_req_photo');
            const hasNewPhoto = !!(photoFileInput && photoFileInput.files && photoFileInput.files[0]);

            // Without a replacement photo the request stays on the plain JSON
            // contract; with one it must be multipart so the server can store it.
            if (!hasNewPhoto) {
                return fetch(APP.BACKEND + 'approval_api.php?action=create_request', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        request_type: 'edit',
                        student_id: id,
                        request_data: requestData,
                        original_data: originalData
                    })
                });
            }

            const formData = new FormData();
            formData.append('request_type', 'edit');
            formData.append('student_id', id);
            formData.append('request_data', JSON.stringify(requestData));
            formData.append('original_data', JSON.stringify(originalData));
            formData.append('student_photo', photoFileInput.files[0]);
            return fetch(APP.BACKEND + 'approval_api.php?action=create_request', {
                method: 'POST',
                credentials: 'include',
                body: formData
            });
        })
        .then(response => response.json())
        .then(result => {
            if (result.success) {
                if (typeof showNotification === 'function') {
                    showNotification(' Edit request submitted for approval!', 'pending');
                }
                const modal = document.getElementById('editRequestModal');
                if (modal) modal.remove();
                setTimeout(() => {
                    if (typeof refreshAttendance === 'function') {
                        refreshAttendance();
                    }
                }, 500);
            } else {
                if (typeof showNotification === 'function') {
                    showNotification('Unable to submit the edit request. ' + (result.message || 'Please try again.'), 'danger');
                }
            }
        })
        .catch(error => {
            console.error('Error submitting edit request:', error);
            if (typeof showNotification === 'function') {
                showNotification('Unable to submit the edit request. Please try again.', 'danger');
            }
        })
        .finally(() => {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="bi bi-send"></i> Submit Request';
            }
        });
}

// ============================================
// DROP STUDENT REQUEST
// ============================================

function dropStudentFromAttendance(id) {
    if (typeof isTeacher === 'function' && !isTeacher()) {
        if (typeof showNotification === 'function') {
            showNotification('Only teachers can drop students.', 'warning');
        }
        return;
    }
    
    const student = typeof AttendanceState !== 'undefined' && typeof AttendanceState.getStudent === 'function'
        ? AttendanceState.getStudent(id)
        : null;
        
    if (!student) {
        if (typeof showNotification === 'function') {
            showNotification('Student not found.', 'danger');
        }
        return;
    }
    
    const nameEl = document.getElementById('dropStudentName');
    const idEl = document.getElementById('dropStudentId');
    if (nameEl) nameEl.textContent = student.full_name;
    if (idEl) idEl.value = id;
    
    const dropReason = document.getElementById('dropReason');
    if (dropReason) {
        dropReason.value = 'Transferred Out';
    }
    
    const modal = document.getElementById('dropConfirmModal');
    if (modal) {
        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden';
    }
}

function closeDropConfirmModal() {
    const modal = document.getElementById('dropConfirmModal');
    if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = '';
    }
}

function confirmDropStudent() {
    const idEl = document.getElementById('dropStudentId');
    const id = idEl ? idEl.value : null;
    const reasonSelect = document.getElementById('dropReason');
    const reason = reasonSelect ? reasonSelect.value : '';
    
    if (!reason) {
        if (typeof showNotification === 'function') {
            showNotification('Please select a reason.', 'warning');
        }
        return;
    }
    
    const confirmBtn = document.querySelector('#dropConfirmModal .btn-primary');
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Submitting...';
    }
    
    fetch(APP.BACKEND + 'approval_api.php?action=create_request', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            request_type: 'drop',
            student_id: id,
            request_data: {
                reason: reason
            }
        })
    })
    .then(response => response.json())
    .then(result => {
        if (result.success) {
            if (typeof showNotification === 'function') {
                showNotification(' Drop request submitted for approval!', 'pending');
            }
            closeDropConfirmModal();
            setTimeout(() => {
                if (typeof refreshAttendance === 'function') {
                    refreshAttendance();
                }
            }, 500);
        } else {
            if (typeof showNotification === 'function') {
                showNotification(' ' + (result.message || 'Failed to submit drop request.'), 'danger');
            }
        }
    })
    .catch(error => {
        console.error('Drop request error:', error);
        if (typeof showNotification === 'function') {
            showNotification(' Error: ' + error.message, 'danger');
        }
    })
    .finally(() => {
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.innerHTML = '<i class="bi bi-box-arrow-right"></i> Drop Student';
        }
    });
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.attachAddStudentFormHandler = attachAddStudentFormHandler;
window.showAddStudentModal = showAddStudentModal;
window.closeAddStudentModal = closeAddStudentModal;
window.populateAddGradeSelect = populateAddGradeSelect;
window.populateAddSectionSelect = populateAddSectionSelect;
window.submitAddStudent = submitAddStudent;

window.editStudentFromAttendance = editStudentFromAttendance;
window.showEditRequestModal = showEditRequestModal;
window.submitEditRequest = submitEditRequest;

window.dropStudentFromAttendance = dropStudentFromAttendance;
window.closeDropConfirmModal = closeDropConfirmModal;
window.confirmDropStudent = confirmDropStudent;