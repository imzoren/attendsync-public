// ============================================
// USER MANAGEMENT CORE ORCHESTRATOR
// ============================================

var _presenceRefreshTimer = null;
function initUsersPage() {
    console.log('Initializing Users page...');
    loadUsers();
    setupEventListeners();
    // Refresh presence automatically; avoid full page reload.
    if (_presenceRefreshTimer) clearInterval(_presenceRefreshTimer);
    _presenceRefreshTimer = setInterval(loadUsers, 30000);
}

function generateDisplayName(firstName, middleName, lastName, suffix) {
    if (typeof window.generateDisplayName === 'function' && window.generateDisplayName !== generateDisplayName) {
        return window.generateDisplayName(firstName, middleName, lastName, suffix);
    }
    let name = lastName || '';
    if (firstName) {
        name += ', ' + firstName;
    }
    if (middleName) {
        name += ' ' + middleName.charAt(0) + '.';
    }
    if (suffix) {
        name += ' ' + suffix;
    }
    return name || 'Unknown';
}

// ============================================
// FIX: Helper to get the actual role select element
// ============================================
function getRoleSelect() {
    // First try to find the select inside the form
    const form = document.getElementById('userForm');
    if (form) {
        const select = form.querySelector('select#userRole');
        if (select) return select;
    }
    // Fallback: get by ID and verify it's a SELECT
    const el = document.getElementById('userRole');
    if (el && el.tagName === 'SELECT') {
        return el;
    }
    // Last resort: find any select with name userRole
    return document.querySelector('select[name="userRole"]');
}

function setupEventListeners() {
    const roleFilter = document.getElementById('roleFilter');
    if (roleFilter) {
        roleFilter.addEventListener('change', loadUsers);
    }
    
    const userForm = document.getElementById('userForm');
    if (userForm) {
        userForm.addEventListener('submit', saveUser);
    }
    
    // ============================================
    // FIX: Use event delegation on the modal for the role dropdown
    // ============================================
    const modalElement = document.getElementById('userModal');
    if (modalElement) {
        // Remove existing listener to avoid duplicates
        modalElement.removeEventListener('change', handleRoleChange);
        // Add listener
        modalElement.addEventListener('change', handleRoleChange);
        console.log(' Role change handler attached using delegation');
    } else {
        // Fallback: attach directly to the role select
        const userRole = getRoleSelect();
        if (userRole) {
            userRole.removeEventListener('change', toggleTeacherFields);
            userRole.addEventListener('change', toggleTeacherFields);
            console.log(' Role change handler attached directly to select');
        }
    }
    
    const userGrade = document.getElementById('userGrade');
    if (userGrade) {
        userGrade.addEventListener('change', function() {
            const grade = this.value;
            loadSectionsForAssignment(grade);
            checkAssignment();
        });
    }
    
    const userSection = document.getElementById('userSection');
    if (userSection) {
        userSection.addEventListener('change', function() {
            checkAssignment();
        });
        userSection.addEventListener('input', function() {
            checkAssignment();
        });
    }
    
    ['userFirstName', 'userMiddleName', 'userLastName', 'userSuffix'].forEach(id => {
        const field = document.getElementById(id);
        if (field) {
            field.addEventListener('input', updateNamePreview);
            field.addEventListener('change', updateNamePreview);
        }
    });
}

// ============================================
// FIX: Handle role change with delegation - get fresh value
// ============================================
function handleRoleChange(e) {
    // Check if the event target is the role select or if it's inside the form
    const target = e.target;
    
    // If the target is the select directly
    if (target && target.id === 'userRole' && target.tagName === 'SELECT') {
        const newRole = target.value;
        console.log(' Role changed to:', newRole);
        toggleTeacherFieldsWithValue(newRole);
        return;
    }
    
    // If the target is a span or label with id userRole, find the actual select
    if (target && target.id === 'userRole' && target.tagName !== 'SELECT') {
        // This is the conflicting span, find the actual select
        const roleSelect = getRoleSelect();
        if (roleSelect) {
            const newRole = roleSelect.value;
            console.log(' Role changed (from select via span conflict):', newRole);
            toggleTeacherFieldsWithValue(newRole);
            return;
        }
    }
    
    // If the target is a child of the modal, check if there's a role change
    const roleSelect = getRoleSelect();
    if (roleSelect && roleSelect.value) {
        // Only update if the value actually changed
        const currentRole = roleSelect.value;
        if (currentRole !== window._lastRoleValue) {
            window._lastRoleValue = currentRole;
            console.log(' Role changed (detected via form):', currentRole);
            toggleTeacherFieldsWithValue(currentRole);
        }
    }
}

// ============================================
// Toggle with explicit value
// ============================================
function toggleTeacherFieldsWithValue(roleValue) {
    const classSection = document.getElementById('classAssignmentSection');
    const gradeField = document.getElementById('teacherGradeField');
    const sectionField = document.getElementById('teacherSectionField');
    const gradeSelect = document.getElementById('userGrade');
    const sectionSelect = document.getElementById('userSection');
    
    const isTeacher = roleValue === 'Teacher';
    console.log(' Toggle teacher fields - Role:', roleValue, 'isTeacher:', isTeacher);
    
    if (classSection) {
        classSection.style.display = isTeacher ? 'block' : 'none';
        console.log(' Class section display:', classSection.style.display);
    }
    if (gradeField) {
        gradeField.style.display = isTeacher ? 'block' : 'none';
    }
    if (sectionField) {
        sectionField.style.display = isTeacher ? 'block' : 'none';
    }
    
    // Handle required attributes and values
    if (!isTeacher) {
        if (gradeSelect) {
            gradeSelect.value = '';
            gradeSelect.removeAttribute('required');
        }
        if (sectionSelect) {
            if (sectionSelect.tagName === 'SELECT') {
                sectionSelect.innerHTML = '<option value="">Select grade first</option>';
            } else {
                sectionSelect.value = '';
                sectionSelect.placeholder = 'Select grade first';
                const dl = document.getElementById('sectionSuggestions');
                if (dl) dl.innerHTML = '';
            }
            sectionSelect.removeAttribute('required');
        }
        const warningEl = document.getElementById('assignmentWarning');
        if (warningEl) warningEl.style.display = 'none';
        const saveBtn = document.getElementById('saveUserBtn');
        if (saveBtn) saveBtn.disabled = false;
    } else {
        if (gradeSelect) {
            gradeSelect.setAttribute('required', 'required');
        }
        if (sectionSelect) {
            sectionSelect.setAttribute('required', 'required');
        }
        checkAssignment();
    }
}

// Expose globally
window.initUsersPage = initUsersPage;
window.generateDisplayName = generateDisplayName;
window.setupEventListeners = setupEventListeners;
window.handleRoleChange = handleRoleChange;
window.toggleTeacherFieldsWithValue = toggleTeacherFieldsWithValue;
window.getRoleSelect = getRoleSelect;

console.log(' Users orchestrator module loaded!');