// ============================================
// USERS CRUD & MODALS MODULE (Create, Delete, Reset Password)
// ============================================

let deleteUserId = 0;
let deleteUserName = '';
let resetUserId = 0;
let resetUserName = '';
let editingUserId = 0;

// Helper function to get the role select element
function getRoleSelect() {
    // Try to get the select element specifically
    const select = document.querySelector('#userForm select#userRole');
    if (select) return select;
    // Fallback: get by ID but verify it's a select
    const el = document.getElementById('userRole');
    if (el && el.tagName === 'SELECT') return el;
    // Last resort: find any select with name userRole
    return document.querySelector('select[name="userRole"]');
}

function openAddUserModal() {
    editingUserId = 0;
    const firstName = document.getElementById('userFirstName');
    const middleName = document.getElementById('userMiddleName');
    const lastName = document.getElementById('userLastName');
    const suffix = document.getElementById('userSuffix');
    const username = document.getElementById('userUsername');
    const role = getRoleSelect();
    const password = document.getElementById('userPassword');
    const grade = document.getElementById('userGrade');
    const section = document.getElementById('userSection');
    const warningEl = document.getElementById('assignmentWarning');

    if (firstName) firstName.value = '';
    if (middleName) middleName.value = '';
    if (lastName) lastName.value = '';
    if (suffix) suffix.value = '';
    if (username) { username.value = ''; username.readOnly = false; username.disabled = false; }
    if (role) role.value = 'Teacher';
    if (password) password.value = '';
    if (grade) grade.value = '';
    if (section) {
        if (section.tagName === 'SELECT') {
            section.innerHTML = '<option value="">Select grade first</option>';
        } else {
            section.value = '';
            section.placeholder = 'Select grade first';
            const dl = document.getElementById('sectionSuggestions');
            if (dl) dl.innerHTML = '';
        }
    }
    if (warningEl) warningEl.style.display = 'none';

    if (password) {
        password.required = true;
    }

    const titleEl = document.querySelector('#userModal .modal-title');
    if (titleEl) titleEl.innerHTML = '<i class="bi bi-person-plus me-2"></i> Add User';
    const saveBtn = document.getElementById('saveUserBtn');
    if (saveBtn) saveBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save User';

    document.getElementById('passwordHelp').textContent = 'Enter a password for the new user';
    document.getElementById('passwordField').style.display = 'block';
    const passwordRequired = document.getElementById('passwordRequired');
    if (passwordRequired) passwordRequired.style.display = '';

    updateNamePreview();
    toggleTeacherFields();
    loadGradesForAssignment();

    const modalElement = document.getElementById('userModal');
    const modal = new bootstrap.Modal(modalElement);
    modal.show();
}

function openEditUserModal(id) {
    editingUserId = id;
    fetch(APP.BACKEND + `user_api.php?action=get&id=${id}`, { credentials: 'include' })
        .then(function (response) { return response.json(); })
        .then(function (result) {
            if (!result.success || !result.data) {
                window.showNotification(result.message || 'Failed to load user', 'danger');
                return;
            }
            const user = result.data;
            const firstName = document.getElementById('userFirstName');
            const middleName = document.getElementById('userMiddleName');
            const lastName = document.getElementById('userLastName');
            const suffix = document.getElementById('userSuffix');
            const username = document.getElementById('userUsername');
            const role = getRoleSelect();
            const password = document.getElementById('userPassword');
            const grade = document.getElementById('userGrade');
            const section = document.getElementById('userSection');
            const warningEl = document.getElementById('assignmentWarning');

            if (firstName) firstName.value = user.first_name || '';
            if (middleName) middleName.value = user.middle_name || '';
            if (lastName) lastName.value = user.last_name || '';
            if (suffix) suffix.value = user.suffix || '';
            if (username) { username.value = user.username || ''; username.readOnly = true; username.disabled = true; }
            if (role) role.value = user.role || 'Teacher';
            if (password) { password.value = ''; password.required = false; }
            if (warningEl) warningEl.style.display = 'none';

            const titleEl = document.querySelector('#userModal .modal-title');
            if (titleEl) titleEl.innerHTML = '<i class="bi bi-pencil me-2"></i> Edit User';
            const saveBtn = document.getElementById('saveUserBtn');
            if (saveBtn) saveBtn.innerHTML = '<i class="bi bi-save me-1"></i> Update User';

            const passwordHelp = document.getElementById('passwordHelp');
            if (passwordHelp) passwordHelp.textContent = 'Leave blank to keep current password';
            const passwordRequired = document.getElementById('passwordRequired');
            if (passwordRequired) passwordRequired.style.display = 'none';
            const passwordField = document.getElementById('passwordField');
            if (passwordField) passwordField.style.display = 'block';

            loadGradesForAssignment();
            if (grade && user.grade) grade.value = String(user.grade);
            if (section) {
                if (section.tagName === 'SELECT') section.value = user.section || '';
                else section.value = user.section || '';
            }
            updateNamePreview();
            toggleTeacherFields();

            const modalElement = document.getElementById('userModal');
            const modal = new bootstrap.Modal(modalElement);
            modal.show();
        })
        .catch(function (error) {
            console.error('Error loading user for edit:', error);
            window.showNotification('Connection error. Please try again.', 'danger');
        });
}

function updateNamePreview() {
    const firstName = document.getElementById('userFirstName');
    const middleName = document.getElementById('userMiddleName');
    const lastName = document.getElementById('userLastName');
    const suffix = document.getElementById('userSuffix');
    const previewEl = document.getElementById('namePreview');
    
    if (!firstName || !lastName || !previewEl) {
        console.warn('Name preview elements not yet available in DOM');
        return;
    }
    
    const firstNameVal = firstName.value.trim();
    const middleNameVal = middleName ? middleName.value.trim() : '';
    const lastNameVal = lastName.value.trim();
    const suffixVal = suffix ? suffix.value.trim() : '';
    
    let displayName = lastNameVal || '';
    if (firstNameVal) {
        displayName += ', ' + firstNameVal;
    }
    if (middleNameVal) {
        displayName += ' ' + middleNameVal.charAt(0) + '.';
    }
    if (suffixVal) {
        displayName += ' ' + suffixVal;
    }
    
    previewEl.textContent = displayName || 'Name preview will appear here';
    previewEl.style.color = displayName ? 'var(--school-red)' : '#94a3b8';
}

function toggleTeacherFields() {
    const role = getRoleSelect();
    if (!role) {
        console.warn('userRole select element not found');
        return;
    }
    const currentRole = role.value;
    // Use the function from users.js
    if (typeof window.toggleTeacherFieldsWithValue === 'function') {
        window.toggleTeacherFieldsWithValue(currentRole);
    } else {
        // Fallback implementation
        const isTeacher = currentRole === 'Teacher';
        const classSection = document.getElementById('classAssignmentSection');
        if (classSection) {
            classSection.style.display = isTeacher ? 'block' : 'none';
        }
        const gradeField = document.getElementById('teacherGradeField');
        if (gradeField) {
            gradeField.style.display = isTeacher ? 'block' : 'none';
        }
        const sectionField = document.getElementById('teacherSectionField');
        if (sectionField) {
            sectionField.style.display = isTeacher ? 'block' : 'none';
        }
        if (!isTeacher) {
            const warningEl = document.getElementById('assignmentWarning');
            if (warningEl) warningEl.style.display = 'none';
            const saveBtn = document.getElementById('saveUserBtn');
            if (saveBtn) saveBtn.disabled = false;
        } else {
            checkAssignment();
        }
    }
}

function showUserSuccessModal(title, message, userData) {
    title = title || 'Success!';
    message = message || 'Operation completed successfully.';

    var details = [];
    if (userData) {
        var displayName = userData.last_name || '';
        if (userData.first_name) displayName += ', ' + userData.first_name;
        if (userData.middle_name) displayName += ' ' + userData.middle_name.charAt(0) + '.';
        if (userData.suffix) displayName += ' ' + userData.suffix;
        if (displayName) details.push({ label: 'Name', value: displayName });
        if (userData.username) details.push({ label: 'Username', value: userData.username, code: true });
        if (userData.role) details.push({ label: 'Role', value: userData.role });

        var assignedClass = '';
        if (userData.role === 'Teacher' && userData.grade && userData.section) {
            assignedClass = 'Grade ' + userData.grade + ' - Section ' + userData.section;
        } else if (userData.role === 'Teacher') {
            assignedClass = 'No Class Assigned';
        } else if (userData.role === 'Guard') {
            assignedClass = 'Guard';
        }
        if (assignedClass) details.push({ label: 'Assigned class', value: assignedClass });
    }

    if (window.ModalUI) {
        window.ModalUI.success({
            id: 'userSuccessModal',
            title: title,
            status: 'Saved successfully',
            message: message,
            details: details,
            actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
        });
        return;
    }

    // Legacy fallback
    var modalEl = document.getElementById('successModal');
    if (!modalEl) { console.warn('Success modal not found'); return; }
    document.getElementById('successTitle').textContent = title;
    document.getElementById('successMessage').textContent = message;
    if (document.getElementById('successDetails')) {
        document.getElementById('successDetails').style.display = details.length ? 'block' : 'none';
    }
    var modal = new bootstrap.Modal(modalEl, { backdrop: 'static', keyboard: false });
    modal.show();
    setTimeout(function () { if (modal) modal.hide(); }, 5000);
}

async function saveUser(e) {
    e.preventDefault();
    e.stopPropagation();
    
    // Get all form elements
    const firstName = document.getElementById('userFirstName');
    const middleName = document.getElementById('userMiddleName');
    const lastName = document.getElementById('userLastName');
    const suffix = document.getElementById('userSuffix');
    const username = document.getElementById('userUsername');
    // Use the helper function to get the role select
    const role = getRoleSelect();
    const grade = document.getElementById('userGrade');
    const section = document.getElementById('userSection');
    const password = document.getElementById('userPassword');
    
    if (!firstName || !lastName || !username || !role) {
        console.error('Required form elements not found');
        window.showNotification('Form error. Please refresh the page.', 'danger');
        return;
    }
    
    const firstNameVal = firstName.value.trim();
    const middleNameVal = middleName ? middleName.value.trim() : '';
    const lastNameVal = lastName.value.trim();
    const suffixVal = suffix ? suffix.value.trim() : '';
    const usernameVal = username.value.trim();
    
    // Get role value from the select
    const roleVal = role.value;
    
    const gradeVal = grade ? grade.value : '';
    const sectionVal = section ? section.value : '';
    const passwordVal = password ? password.value : '';
    
    console.log(' Form data:', { 
        firstNameVal, 
        lastNameVal, 
        usernameVal, 
        roleVal, 
        gradeVal, 
        sectionVal, 
        passwordVal: passwordVal ? '***' : '' 
    });
    console.log(' Role element (select):', role);
    console.log(' Role value:', roleVal);
    console.log(' Role selectedIndex:', role.selectedIndex);
    
    // Validation
    if (!firstNameVal || !lastNameVal || !usernameVal) {
        window.showNotification('First Name, Last Name, and Username are required', 'warning');
        return;
    }
    
    if (!roleVal || roleVal === '') {
        window.showNotification('Please select a role', 'warning');
        return;
    }
    
    if (roleVal === 'Teacher' && (!gradeVal || !sectionVal)) {
        window.showNotification('Grade and Section are required for Teachers', 'warning');
        return;
    }
    
    if (roleVal === 'Teacher' && gradeVal && sectionVal) {
        try {
            const checkResponse = await fetch(APP.BACKEND + `user_api.php?action=check_assignment&grade=${encodeURIComponent(gradeVal)}&section=${encodeURIComponent(sectionVal)}${editingUserId ? '&exclude_id=' + editingUserId : ''}`, { credentials: 'include' });
            const checkData = await checkResponse.json();

            if (checkData.exists) {
                window.showNotification(`This grade and section is already assigned to: ${checkData.teacher_name}`, 'warning');
                return;
            }
        } catch (error) {
            console.error('Error checking assignment:', error);
            window.showNotification('Error checking assignment. Please try again.', 'danger');
            return;
        }
    }

    if (editingUserId) {
        // Edit mode: password optional (blank = keep current)
        if (passwordVal && passwordVal.length < 4) {
            window.showNotification('Password must be at least 4 characters', 'warning');
            return;
        }
    } else if (!passwordVal || passwordVal.length < 4) {
        window.showNotification('Password must be at least 4 characters', 'warning');
        return;
    }

    const data = {
        first_name: firstNameVal,
        middle_name: middleNameVal,
        last_name: lastNameVal,
        suffix: suffixVal,
        role: roleVal,
        grade: roleVal === 'Teacher' ? gradeVal : '',
        section: roleVal === 'Teacher' ? sectionVal : ''
    };
    if (editingUserId) {
        data.id = editingUserId;
        if (passwordVal) data.password = passwordVal;
    } else {
        data.username = usernameVal;
        data.password = passwordVal;
    }
    
    console.log(' Sending user data:', data);
    
    const saveBtn = document.getElementById('saveUserBtn');
    if (saveBtn) {
        if (typeof Loading !== 'undefined') {
            Loading.buttonStart(saveBtn, 'Saving...');
        } else {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
        }
    }
    
    const url = APP.BACKEND + 'user_api.php?action=' + (editingUserId ? 'update' : 'create');

    fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        credentials: 'include'
    })
    .then(response => response.json())
    .then(result => {
        const isEdit = !!editingUserId;
        const saveLabel = isEdit ? '<i class="bi bi-save me-1"></i> Update User' : '<i class="bi bi-save me-1"></i> Save User';
        if (saveBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(saveBtn, saveLabel);
            } else {
                saveBtn.disabled = false;
                saveBtn.innerHTML = saveLabel;
            }
        }

        if (result.success) {
            const userModal = bootstrap.Modal.getInstance(document.getElementById('userModal'));
            if (userModal) userModal.hide();

            showUserSuccessModal(
                isEdit ? 'User Updated!' : 'Registration Successful!',
                isEdit ? 'User has been updated successfully.' : 'User has been registered successfully.',
                data
            );
            editingUserId = 0;
            loadUsers();
        } else {
            window.showNotification(result.message || 'Failed to save user', 'danger');
        }
    })
    .catch(error => {
        console.error('Error saving user:', error);
        const saveLabel = editingUserId ? '<i class="bi bi-save me-1"></i> Update User' : '<i class="bi bi-save me-1"></i> Save User';
        if (saveBtn) {
            if (typeof Loading !== 'undefined') {
                Loading.buttonEnd(saveBtn, saveLabel);
            } else {
                saveBtn.disabled = false;
                saveBtn.innerHTML = saveLabel;
            }
        }
        window.showNotification('Connection error. Please try again.', 'danger');
    });
}

function openDeleteModal(id, name) {
    deleteUserId = id;
    deleteUserName = name;
    if (window.ModalUI) window.ModalUI.close('deleteUserModal');

    window.ModalUI.open({
        id: 'deleteUserModal',
        type: 'danger',
        title: 'Delete User',
        status: 'This action cannot be undone',
        message: 'This will permanently remove the user ' + name + '. They will no longer be able to sign in.',
        details: [
            { label: 'User', value: name },
            { label: 'Action', value: 'Permanently delete account', tone: 'danger' }
        ],
        backdropDismiss: false,
        actions: [
            { label: 'Cancel', variant: 'secondary', value: false },
            {
                label: 'Delete',
                variant: 'danger',
                icon: 'bi-trash3',
                autofocus: true,
                busyLabel: 'Deleting…',
                onClick: function () { return confirmDelete(id, name); }
            }
        ]
    });
}

function confirmDelete(id, name) {
    id = id != null ? id : deleteUserId;
    name = name != null ? name : deleteUserName;

    return fetch(APP.BACKEND + `user_api.php?action=delete&id=${id}`, {
        method: 'DELETE',
        credentials: 'include'
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            showUserSuccessModal('User Deleted!', '"' + name + '" has been deleted successfully.', null);
            loadUsers();
            return true;
        }
        window.showNotification(data.message || 'Failed to delete user', 'danger');
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'deleteUserResultModal',
                title: 'Delete Failed',
                status: 'User not deleted',
                message: data.message || 'Failed to delete user.',
                note: 'The user account may still exist. Please try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        return false;
    })
    .catch(error => {
        console.error('Error deleting user:', error);
        window.showNotification('Connection error', 'danger');
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'deleteUserResultModal',
                title: 'Delete Failed',
                status: 'Request failed',
                message: 'Connection error while deleting user.',
                note: 'The user account may still exist. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        return false;
    });
}

function openResetPassword(id, name) {
    resetUserId = id;
    resetUserName = name;
    document.getElementById('resetUserId').value = id;
    document.getElementById('resetUserName').textContent = name;
    
    // Reset the input value and visibility
    const passwordInput = document.getElementById('resetPassword');
    if (passwordInput) {
        passwordInput.value = 'password123';
        passwordInput.type = 'password';
    }
    const passwordIcon = document.getElementById('resetPasswordIcon');
    if (passwordIcon) {
        passwordIcon.className = 'bi bi-eye';
    }
    
    const modal = new bootstrap.Modal(document.getElementById('resetPasswordModal'));
    modal.show();
}

function toggleResetPasswordVisibility() {
    const input = document.getElementById('resetPassword');
    const icon = document.getElementById('resetPasswordIcon');
    if (input.type === 'password') {
        input.type = 'text';
        icon.className = 'bi bi-eye-slash';
    } else {
        input.type = 'password';
        icon.className = 'bi bi-eye';
    }
}

function confirmResetPassword() {
    const id = document.getElementById('resetUserId').value;
    const password = document.getElementById('resetPassword').value.trim();
    const name = resetUserName;
    
    if (!password || password.length < 8) {
        // Matches the server-side minimum in user_api.php resetPassword(), so
        // the user is told before the request instead of receiving a failure.
        window.showNotification('Password must be at least 8 characters', 'warning');
        return;
    }
    
    const resetBtn = document.querySelector('#resetPasswordModal .btn-warning');
    resetBtn.disabled = true;
    resetBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Resetting...';
    
    fetch(APP.BACKEND + 'user_api.php?action=reset_password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, password: password }),
        credentials: 'include'
    })
    .then(response => response.json())
    .then(data => {
        resetBtn.disabled = false;
        resetBtn.innerHTML = '<i class="bi bi-key me-1"></i> Reset';
        
        if (data.success) {
            const resetModal = bootstrap.Modal.getInstance(document.getElementById('resetPasswordModal'));
            if (resetModal) resetModal.hide();
            
            showUserSuccessModal('Password Reset!', `Password for "${name}" has been successfully reset.\nUser should change this password after first login.`, null);
            loadUsers();
        } else {
            window.showNotification(data.message || 'Failed to reset password', 'danger');
        }
    })
    .catch(error => {
        console.error('Error resetting password:', error);
        resetBtn.disabled = false;
        resetBtn.innerHTML = '<i class="bi bi-key me-1"></i> Reset';
        window.showNotification('Connection error', 'danger');
    });
}

// Expose globally
window.openAddUserModal = openAddUserModal;
window.openEditUserModal = openEditUserModal;
window.updateNamePreview = updateNamePreview;
window.toggleTeacherFields = toggleTeacherFields;
window.showUserSuccessModal = showUserSuccessModal;
window.saveUser = saveUser;
window.openDeleteModal = openDeleteModal;
window.confirmDelete = confirmDelete;
window.openResetPassword = openResetPassword;
window.confirmResetPassword = confirmResetPassword;
window.toggleResetPasswordVisibility = toggleResetPasswordVisibility;