// js/settings/teacher-settings.js - Teacher Settings Module
// Version 4.5 - Fixed Toast Notifications

// ============================================
// STATE
// ============================================

let teacherSettingsUserId = null;
let autoSaveTimeout = null;
let isChangingPassword = false;

// ============================================
// INITIALIZATION
// ============================================

function initTeacherSettings() {
    console.log('?? Initializing Teacher Settings...');
    loadTeacherProfile();
    setupTeacherSettingsEvents();
    setupTeacherTabs();
    loadSavedPreferences();
    setupPasswordValidation();
    
    // SECURITY: Ensure password fields are always empty on load
    clearPasswordFields();
}

function setupTeacherTabs() {
    const navItems = document.querySelectorAll('.settings-nav-item');
    const sections = document.querySelectorAll('.settings-section');
    if (!navItems.length || !sections.length) return;
    navItems.forEach(function(item){
        item.addEventListener('click', function(e){
            e.preventDefault();
            const target = this.dataset.target;
            navItems.forEach(function(n){ n.classList.remove('active'); });
            this.classList.add('active');
            sections.forEach(function(s){
                s.classList.remove('active');
                if (s.id === 'section-' + target) s.classList.add('active');
            });
        });
    });
}

// ============================================
// SECURITY: Clear Password Fields
// ============================================

function clearPasswordFields() {
    const passwordFields = ['tsCurrentPassword', 'tsNewPassword', 'tsConfirmPassword'];
    passwordFields.forEach(id => {
        const field = document.getElementById(id);
        if (field) {
            field.value = '';
            field.type = 'password';
            // Remove validation states
            field.classList.remove('is-invalid', 'is-valid');
        }
    });
    
    document.querySelectorAll('.password-toggle-btn i').forEach(icon => {
        icon.className = 'bi bi-eye';
    });
    
    // Hide all validation messages
    hideValidationMessages();
    
    const saveBtn = document.getElementById('tsPasswordSaveBtn');
    if (saveBtn) {
        saveBtn.disabled = true;
    }
}

// ============================================
// VALIDATION MESSAGE HELPERS
// ============================================

function showCurrentPasswordError() {
    const input = document.getElementById('tsCurrentPassword');
    const errorDiv = document.getElementById('currentPasswordError');
    if (input && errorDiv) {
        input.classList.add('is-invalid');
        input.classList.remove('is-valid');
        errorDiv.style.display = 'flex';
        errorDiv.style.animation = 'shakeError 0.4s ease';
        setTimeout(() => {
            errorDiv.style.animation = '';
        }, 500);
    }
}

function hideCurrentPasswordError() {
    const input = document.getElementById('tsCurrentPassword');
    const errorDiv = document.getElementById('currentPasswordError');
    if (input && errorDiv) {
        input.classList.remove('is-invalid');
        input.classList.remove('is-valid');
        errorDiv.style.display = 'none';
    }
}

function showConfirmPasswordError() {
    const input = document.getElementById('tsConfirmPassword');
    const errorDiv = document.getElementById('confirmPasswordError');
    const successDiv = document.getElementById('confirmPasswordSuccess');
    if (input && errorDiv && successDiv) {
        input.classList.add('is-invalid');
        input.classList.remove('is-valid');
        errorDiv.style.display = 'flex';
        successDiv.style.display = 'none';
    }
}

function showConfirmPasswordSuccess() {
    const input = document.getElementById('tsConfirmPassword');
    const errorDiv = document.getElementById('confirmPasswordError');
    const successDiv = document.getElementById('confirmPasswordSuccess');
    if (input && errorDiv && successDiv) {
        input.classList.remove('is-invalid');
        input.classList.add('is-valid');
        errorDiv.style.display = 'none';
        successDiv.style.display = 'flex';
    }
}

function hideConfirmPasswordValidation() {
    const input = document.getElementById('tsConfirmPassword');
    const errorDiv = document.getElementById('confirmPasswordError');
    const successDiv = document.getElementById('confirmPasswordSuccess');
    if (input && errorDiv && successDiv) {
        input.classList.remove('is-invalid', 'is-valid');
        errorDiv.style.display = 'none';
        successDiv.style.display = 'none';
    }
}

function hideValidationMessages() {
    hideCurrentPasswordError();
    hideConfirmPasswordValidation();
}

// ============================================
// CLEAR SPECIFIC FIELD
// ============================================

function clearField(fieldId) {
    const field = document.getElementById(fieldId);
    if (field) {
        field.value = '';
        field.type = 'password';
        field.classList.remove('is-invalid', 'is-valid');
    }
    
    const wrapper = field?.closest('.password-toggle-wrapper');
    if (wrapper) {
        const icon = wrapper.querySelector('.password-toggle-btn i');
        if (icon) {
            icon.className = 'bi bi-eye';
        }
    }
}

// ============================================
// FOCUS FIELD
// ============================================

function focusField(fieldId) {
    const field = document.getElementById(fieldId);
    if (field) {
        field.focus();
        field.style.borderColor = '#ef4444';
        setTimeout(() => {
            field.style.borderColor = '';
        }, 2000);
    }
}

// ============================================
// SUCCESS MODAL
// ============================================

function showPasswordSuccessModal() {
    const modal = document.getElementById('passwordSuccessModal');
    if (modal) {
        modal.classList.add('show');
        document.body.style.overflow = 'hidden';
    }
}

function closePasswordSuccessModal() {
    const modal = document.getElementById('passwordSuccessModal');
    if (modal) {
        modal.classList.remove('show');
        document.body.style.overflow = '';
    }
}

// Close modal on ESC key
document.addEventListener('keydown', function(event) {
    if (event.key === 'Escape') {
        const modal = document.getElementById('passwordSuccessModal');
        if (modal && modal.classList.contains('show')) {
            closePasswordSuccessModal();
        }
    }
});

// Close modal on overlay click
document.addEventListener('click', function(event) {
    const modal = document.getElementById('passwordSuccessModal');
    if (modal && modal.classList.contains('show')) {
        if (event.target === modal) {
            closePasswordSuccessModal();
        }
    }
});

// ============================================
// LOAD TEACHER PROFILE
// ============================================

function loadTeacherProfile() {
    const userData = sessionStorage.getItem('currentUser');
    if (!userData) {
        showToastNotification('Please login again.', 'danger');
        return;
    }
    
    const user = JSON.parse(userData);
    teacherSettingsUserId = user.id;
    
    document.getElementById('tsFirstName').value = user.first_name || '';
    document.getElementById('tsMiddleName').value = user.middle_name || '';
    document.getElementById('tsLastName').value = user.last_name || '';
    document.getElementById('tsSuffix').value = user.suffix || '';
    document.getElementById('tsUsername').value = user.username || '';
    
    clearPasswordFields();
    
    const displayName = generateDisplayName(user.first_name, user.middle_name, user.last_name, user.suffix);
    document.getElementById('tsDisplayName').textContent = displayName || 'Unknown';
    document.getElementById('tsRoleBadge').textContent = user.role || 'Teacher';
    
    const avatarEl = document.getElementById('tsAvatarLarge');
    if (avatarEl) {
        const initials = getInitials(user.first_name, user.last_name);
        avatarEl.textContent = initials || 'U';
    }
    
    document.getElementById('tsLastLogin').textContent = user.last_login ? formatDate(user.last_login) : '--';
    document.getElementById('tsMemberSince').textContent = user.created_at ? formatDate(user.created_at) : '--';
    document.getElementById('tsGrade').textContent = user.grade ? 'Grade ' + user.grade : 'Not assigned';
    document.getElementById('tsSection').textContent = user.section || 'Not assigned';
    
    updateTeacherNamePreview();
    updateGlobalUI(user);
    
    console.log(' Teacher profile loaded');
}

// ============================================
// UPDATE GLOBAL UI ELEMENTS
// ============================================

function updateGlobalUI(user) {
    const avatarElements = document.querySelectorAll('#userAvatar, .avatar-sm');
    const initials = getInitials(user.first_name, user.last_name);
    avatarElements.forEach(el => {
        if (el) el.textContent = initials || 'U';
    });
    
    const roleElements = document.querySelectorAll('#userRole');
    roleElements.forEach(el => {
        if (el) el.textContent = user.role || 'Teacher';
    });
    
    const classDisplay = document.getElementById('teacherClassDisplay');
    if (classDisplay && user.grade && user.section) {
        classDisplay.textContent = 'Grade ' + user.grade + ' - Section ' + user.section;
    }
    
    const gradeDisplay = document.getElementById('teacherGradeDisplay');
    if (gradeDisplay && user.grade) {
        gradeDisplay.textContent = user.grade;
    }
    
    const sectionDisplay = document.getElementById('teacherSectionDisplay');
    if (sectionDisplay && user.section) {
        sectionDisplay.textContent = user.section;
    }
    
    const welcomeBanner = document.querySelector('.teacher-welcome-banner span, .welcome-message');
    if (welcomeBanner && user.first_name) {
        const displayName = generateDisplayName(user.first_name, user.middle_name, user.last_name, user.suffix);
        welcomeBanner.textContent = 'Welcome, ' + displayName + '!';
    }
    
    const avatarLarge = document.getElementById('tsAvatarLarge');
    if (avatarLarge) {
        const initials = getInitials(user.first_name, user.last_name);
        avatarLarge.textContent = initials || 'U';
    }
    
    const displayNameEl = document.getElementById('tsDisplayName');
    if (displayNameEl) {
        const displayName = generateDisplayName(user.first_name, user.middle_name, user.last_name, user.suffix);
        displayNameEl.textContent = displayName || 'Unknown';
    }
}

// ============================================
// HELPERS
// ============================================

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

function getInitials(firstName, lastName) {
    if (typeof window.getInitials === 'function' && window.getInitials !== getInitials) {
        return window.getInitials(firstName, lastName);
    }
    let initials = '';
    if (firstName) initials += firstName.charAt(0);
    if (lastName) initials += lastName.charAt(0);
    return initials.toUpperCase() || 'U';
}

function formatDate(dateStr) {
    if (typeof window.formatDate === 'function' && window.formatDate !== formatDate) {
        return window.formatDate(dateStr);
    }
    try {
        const date = new Date(dateStr);
        return date.toLocaleDateString('en-US', { 
            month: 'short', 
            day: 'numeric', 
            year: 'numeric' 
        });
    } catch {
        return '--';
    }
}

function updateTeacherNamePreview() {
    const firstName = document.getElementById('tsFirstName').value.trim();
    const middleName = document.getElementById('tsMiddleName').value.trim();
    const lastName = document.getElementById('tsLastName').value.trim();
    const suffix = document.getElementById('tsSuffix').value.trim();
    const previewEl = document.getElementById('tsNamePreview');
    
    const displayName = generateDisplayName(firstName, middleName, lastName, suffix);
    previewEl.textContent = displayName || 'Name will appear here';
}

// ============================================
// PASSWORD TOGGLE VISIBILITY
// ============================================

function togglePasswordVisibility(inputId, buttonElement) {
    const input = document.getElementById(inputId);
    if (!input) return;
    
    const icon = buttonElement.querySelector('i');
    
    if (input.type === 'password') {
        input.type = 'text';
        icon.className = 'bi bi-eye-slash';
    } else {
        input.type = 'password';
        icon.className = 'bi bi-eye';
    }
    
    if (inputId === 'tsNewPassword') {
        validatePasswordStrength();
        validateConfirmPassword();
        updateChangePasswordButton();
    } else if (inputId === 'tsConfirmPassword') {
        validateConfirmPassword();
        updateChangePasswordButton();
    } else if (inputId === 'tsCurrentPassword') {
        // If user starts typing, remove error state
        if (input.value.length > 0) {
            hideCurrentPasswordError();
        }
        updateChangePasswordButton();
    }
}

// ============================================
// PASSWORD STRENGTH METER
// ============================================

function setupPasswordValidation() {
    const newPassword = document.getElementById('tsNewPassword');
    const confirmPassword = document.getElementById('tsConfirmPassword');
    const currentPassword = document.getElementById('tsCurrentPassword');
    
    if (newPassword) {
        newPassword.addEventListener('input', function() {
            validatePasswordStrength();
            validateConfirmPassword();
            updateChangePasswordButton();
        });
    }
    
    if (confirmPassword) {
        confirmPassword.addEventListener('input', function() {
            validateConfirmPassword();
            updateChangePasswordButton();
        });
    }
    
    if (currentPassword) {
        currentPassword.addEventListener('input', function() {
            // Remove error state when user types
            if (this.value.length > 0) {
                hideCurrentPasswordError();
            }
            updateChangePasswordButton();
        });
    }
}

function validatePasswordStrength() {
    const password = document.getElementById('tsNewPassword').value;
    const container = document.getElementById('passwordStrengthContainer');
    const fill = document.getElementById('strengthFill');
    const text = document.getElementById('strengthText');
    const percentage = document.getElementById('strengthPercentage');
    
    if (!password || password.length === 0) {
        container.style.display = 'none';
        return;
    }
    
    container.style.display = 'block';
    
    let score = 0;
    
    if (password.length >= 8) score += 25;
    else if (password.length >= 6) score += 15;
    else if (password.length >= 4) score += 5;
    
    if (/[a-z]/.test(password)) score += 25;
    if (/[A-Z]/.test(password)) score += 25;
    if (/[0-9]/.test(password)) score += 15;
    if (/[^a-zA-Z0-9]/.test(password)) score += 10;
    
    score = Math.min(score, 100);
    
    let level = 'Weak';
    let color = '#ef4444';
    let levelClass = 'weak';
    
    if (score >= 80) {
        level = 'Very Strong';
        color = '#10b981';
        levelClass = 'very-strong';
    } else if (score >= 60) {
        level = 'Strong';
        color = '#3b82f6';
        levelClass = 'strong';
    } else if (score >= 40) {
        level = 'Medium';
        color = '#f59e0b';
        levelClass = 'medium';
    } else if (score >= 20) {
        level = 'Weak';
        color = '#ef4444';
        levelClass = 'weak';
    } else {
        level = 'Very Weak';
        color = '#ef4444';
        levelClass = 'weak';
    }
    
    fill.style.width = score + '%';
    fill.style.background = color;
    text.textContent = level;
    text.className = 'strength-text ' + levelClass;
    percentage.textContent = score + '%';
}

function validateConfirmPassword() {
    const newPassword = document.getElementById('tsNewPassword').value;
    const confirmPassword = document.getElementById('tsConfirmPassword').value;
    
    if (!confirmPassword || confirmPassword.length === 0) {
        hideConfirmPasswordValidation();
        return;
    }
    
    if (newPassword === confirmPassword) {
        showConfirmPasswordSuccess();
    } else {
        showConfirmPasswordError();
    }
}

// ============================================
// UPDATE CHANGE PASSWORD BUTTON STATE
// ============================================

function updateChangePasswordButton() {
    const currentPassword = document.getElementById('tsCurrentPassword').value;
    const newPassword = document.getElementById('tsNewPassword').value;
    const confirmPassword = document.getElementById('tsConfirmPassword').value;
    const saveBtn = document.getElementById('tsPasswordSaveBtn');
    
    const isValid = 
        currentPassword.length >= 4 && 
        newPassword.length >= 4 &&
        newPassword === confirmPassword;
    
    if (!isChangingPassword) {
        saveBtn.disabled = !isValid;
    }
    
    if (isValid) {
        saveBtn.title = 'All fields are valid. Click to change password.';
    } else {
        saveBtn.title = 'Please fill all fields correctly.';
    }
}

// ============================================
// TOAST NOTIFICATION SYSTEM  delegates to the canonical ui.js toast
// ============================================

function showToastNotification(message, type = 'success') {
    if (typeof window.showToast === 'function') {
        window.showToast(message, type);
        return;
    }
    // Last-resort fallback if core/ui.js failed to load
    alert(message);
}

// ============================================
// SAVE PROFILE - WITH TOAST
// ============================================

function saveTeacherProfile() {
    const firstName = document.getElementById('tsFirstName')?.value.trim() || '';
    const middleName = document.getElementById('tsMiddleName')?.value.trim() || '';
    const lastName = document.getElementById('tsLastName')?.value.trim() || '';
    const suffix = document.getElementById('tsSuffix')?.value.trim() || '';
    const username = document.getElementById('tsUsername')?.value.trim() || '';
    
    if (!firstName || !lastName) {
        showToastNotification('First Name and Last Name are required.', 'warning');
        return;
    }

    if (!username) {
        showToastNotification('Username cannot be empty.', 'warning');
        const uField = document.getElementById('tsUsername');
        if (uField) uField.focus();
        return;
    }

    if (username.length < 3) {
        showToastNotification('Username must be at least 3 characters.', 'warning');
        const uField = document.getElementById('tsUsername');
        if (uField) uField.focus();
        return;
    }
    
    const data = {
        first_name: firstName,
        middle_name: middleName,
        last_name: lastName,
        suffix: suffix,
        username: username
    };
    
    const saveBtn = document.getElementById('tsProfileSaveBtn');
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    }

    const restoreBtn = (isSuccess) => {
        if (!saveBtn) return;
        if (isSuccess) {
            saveBtn.innerHTML = '<i class="bi bi-check2 me-1"></i> Saved';
            setTimeout(() => {
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Profile';
            }, 1200);
        } else {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="bi bi-save me-1"></i> Save Profile';
        }
    };
    
    fetch(APP.BACKEND + 'user_api.php?action=update_profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(data)
    })
    .then(response => {
        return response.json().then(json => {
            return { ok: response.ok, status: response.status, data: json };
        }).catch(err => {
            return { ok: false, status: response.status, data: { success: false, message: 'Invalid response from server' } };
        });
    })
    .then(res => {
        const result = res.data;
        if (res.ok && result.success) {
            restoreBtn(true);
            const updatedUser = updateSessionUser(data);
            if (updatedUser) {
                loadTeacherProfile();
                updateGlobalUI(updatedUser);
            }
            showToastNotification(' Profile updated successfully!', 'success');
        } else {
            restoreBtn(false);
            showToastNotification(result.message || 'Failed to save profile.', 'danger');
        }
    })
    .catch(error => {
        console.error('Error saving profile:', error);
        restoreBtn(false);
        showToastNotification('Connection error. Please try again.', 'danger');
    });
}

// ============================================
// CHANGE PASSWORD - WITH TOAST
// ============================================

function changeTeacherPassword() {
    if (isChangingPassword) {
        return;
    }
    
    const currentPassword = document.getElementById('tsCurrentPassword').value;
    const newPassword = document.getElementById('tsNewPassword').value;
    const confirmPassword = document.getElementById('tsConfirmPassword').value;
    
    // ============================================
    // INLINE VALIDATION: Check empty fields
    // ============================================
    if (!currentPassword || currentPassword.length === 0) {
        showCurrentPasswordError();
        focusField('tsCurrentPassword');
        return;
    }
    
    if (!newPassword || newPassword.length === 0) {
        showToastNotification('Please enter a new password.', 'warning');
        focusField('tsNewPassword');
        return;
    }
    
    if (!confirmPassword || confirmPassword.length === 0) {
        showConfirmPasswordError();
        focusField('tsConfirmPassword');
        return;
    }
    
    // ============================================
    // INLINE VALIDATION: Check password match
    // ============================================
    if (newPassword !== confirmPassword) {
        showConfirmPasswordError();
        focusField('tsConfirmPassword');
        return;
    }
    
    // ============================================
    // INLINE VALIDATION: Check minimum length
    // ============================================
    if (newPassword.length < 4) {
        showToastNotification('Password must be at least 4 characters.', 'warning');
        focusField('tsNewPassword');
        return;
    }
    
    // ============================================
    // SECURITY: Prepare data
    // ============================================
    const data = {
        current_password: currentPassword,
        password: newPassword
    };
    
    // ============================================
    // UI: Show loading state
    // ============================================
    isChangingPassword = true;
    const saveBtn = document.getElementById('tsPasswordSaveBtn');
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Changing Password...';
    
    // ============================================
    // SEND REQUEST
    // ============================================
    fetch(APP.BACKEND + 'user_api.php?action=update_profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(data)
    })
    .then(response => response.json())
    .then(result => {
        // Restore button state
        isChangingPassword = false;
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="bi bi-key me-1"></i> Change Password';
        
        if (result.success) {
            // ============================================
            // SUCCESS: Password changed successfully
            // ============================================
            clearPasswordFields();
            updateChangePasswordButton();
            
            // Show success modal
            showPasswordSuccessModal();
            
        } else {
            // ============================================
            // ERROR HANDLING: Show inline validation
            // ============================================
            const errorMsg = result.message || 'Failed to change password.';
            
            if (errorMsg.toLowerCase().includes('current password is incorrect') || 
                errorMsg.toLowerCase().includes('incorrect')) {
                // Show inline error for current password
                showCurrentPasswordError();
                focusField('tsCurrentPassword');
                showToastNotification(' ' + errorMsg, 'danger');
            } else if (errorMsg.toLowerCase().includes('same as the current password')) {
                // Show validation message via toast
                showToastNotification(' ' + errorMsg, 'warning');
                clearField('tsNewPassword');
                clearField('tsConfirmPassword');
                focusField('tsNewPassword');
            } else {
                // Generic error - clear all fields for security
                clearPasswordFields();
                showToastNotification(' ' + errorMsg, 'danger');
            }
        }
    })
    .catch(error => {
        console.error('Error changing password:', error);
        isChangingPassword = false;
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="bi bi-key me-1"></i> Change Password';
        clearPasswordFields();
        showToastNotification('Connection error. Please try again.', 'danger');
    });
}

// ============================================
// PREFERENCES (Auto-Save)
// ============================================

function getTeacherPrefKey() {
    try {
        const u = JSON.parse(sessionStorage.getItem('currentUser') || '{}');
        return 'teacher_preferences_' + (u.id || 'anon');
    } catch(e) { return 'teacher_preferences_anon'; }
}

function loadSavedPreferences() {
    const key = getTeacherPrefKey();
    const saved = localStorage.getItem(key) || localStorage.getItem('teacher_preferences');
    if (saved) {
        try {
            const prefs = JSON.parse(saved);
            const tSize = prefs.textSize || prefs.fontSize || prefs.appearance_text_size || 'default';
            const dens = prefs.density || prefs.tableDensity || prefs.appearance_density || 'comfortable';
            const theme = prefs.theme || prefs.appearance_theme || 'light';
            const eye = prefs.eyeComfort !== undefined ? prefs.eyeComfort : (prefs.appearance_eye_comfort || '0');
            const motion = prefs.reduceMotion !== undefined ? prefs.reduceMotion : (prefs.appearance_reduce_motion || '0');
            const contrast = prefs.highContrast !== undefined ? prefs.highContrast : (prefs.appearance_high_contrast || '0');
            const elText = document.getElementById('tsTextSize');
            const elDens = document.getElementById('tsDensity');
            const elTheme = document.getElementById('tsTheme');
            const elEye = document.getElementById('tsEyeComfort');
            const elMotion = document.getElementById('tsReduceMotion');
            const elContrast = document.getElementById('tsHighContrast');
            if (elText) elText.value = (tSize === 'medium' ? 'default' : tSize);
            if (elDens) elDens.value = dens;
            if (elTheme) elTheme.value = theme;
            if (elEye) elEye.value = String(eye);
            if (elMotion) elMotion.value = String(motion);
            if (elContrast) elContrast.value = String(contrast);
            // Sync slider
            const slider = document.getElementById('tsTextSizeSlider');
            const badge = document.getElementById('tsTextSizeValue');
            const rev = {'small':'80','default':'100','large':'120','xlarge':'140'};
            if (slider) slider.value = rev[tSize] || rev[(tSize==='medium'?'default':tSize)] || '100';
            if (badge) badge.textContent = (rev[tSize] || '100') + '%';
            const mapped = {
                appearance_text_size: tSize === 'medium' ? 'default' : tSize,
                appearance_density: dens,
                appearance_theme: theme,
                appearance_eye_comfort: String(eye),
                appearance_reduce_motion: String(motion),
                appearance_high_contrast: String(contrast)
            };
            if (window.AttendSyncAppearance) window.AttendSyncAppearance.apply(mapped);
            else applyPreferences({ textSize: tSize, density: dens, theme: theme, eyeComfort: String(eye), reduceMotion: String(motion), highContrast: String(contrast) });
        } catch {}
    } else {
        if (window.AttendSyncAppearance) try { window.AttendSyncAppearance.fetchAndApply(); } catch(e){}
    }
}

function savePreferences() {
    const prefs = {
        textSize: document.getElementById('tsTextSize')?.value || 'default',
        density: document.getElementById('tsDensity')?.value || 'comfortable',
        theme: document.getElementById('tsTheme')?.value || 'light',
        eyeComfort: document.getElementById('tsEyeComfort')?.value || '0',
        reduceMotion: document.getElementById('tsReduceMotion')?.value || '0',
        highContrast: document.getElementById('tsHighContrast')?.value || '0',
        fontSize: document.getElementById('tsTextSize')?.value || 'default',
        tableDensity: document.getElementById('tsDensity')?.value || 'comfortable',
        appearance_text_size: document.getElementById('tsTextSize')?.value || 'default',
        appearance_density: document.getElementById('tsDensity')?.value || 'comfortable',
        appearance_theme: document.getElementById('tsTheme')?.value || 'light',
        appearance_eye_comfort: document.getElementById('tsEyeComfort')?.value || '0',
        appearance_reduce_motion: document.getElementById('tsReduceMotion')?.value || '0',
        appearance_high_contrast: document.getElementById('tsHighContrast')?.value || '0'
    };
    const key = getTeacherPrefKey();
    localStorage.setItem(key, JSON.stringify(prefs));
    localStorage.setItem('teacher_preferences', JSON.stringify(prefs));
    const mapped = {
        appearance_text_size: prefs.textSize,
        appearance_density: prefs.density,
        appearance_theme: prefs.theme,
        appearance_eye_comfort: prefs.eyeComfort,
        appearance_reduce_motion: prefs.reduceMotion,
        appearance_high_contrast: prefs.highContrast
    };
    if (window.AttendSyncAppearance) window.AttendSyncAppearance.apply(mapped);
    else applyPreferences(prefs);
    showAutoSaveIndicator();
    showToastNotification(' Preferences saved!', 'success');
}

function applyPreferences(prefs) {
    const html = document.documentElement;
    const textSize = prefs.textSize || prefs.fontSize || prefs.appearance_text_size || 'default';
    const density = prefs.density || prefs.tableDensity || prefs.appearance_density || 'comfortable';
    const theme = prefs.theme || prefs.appearance_theme || 'light';
    const eye = prefs.eyeComfort || prefs.appearance_eye_comfort || '0';
    const motion = prefs.reduceMotion || prefs.appearance_reduce_motion || '0';
    const contrast = prefs.highContrast || prefs.appearance_high_contrast || '0';
    html.classList.remove('text-small','text-large','text-xlarge');
    if (textSize === 'small') html.classList.add('text-small');
    else if (textSize === 'large') html.classList.add('text-large');
    else if (textSize === 'xlarge') html.classList.add('text-xlarge');
    html.classList.remove('density-compact','density-comfortable');
    html.classList.add(density === 'compact' ? 'density-compact' : 'density-comfortable');
    html.classList.remove('theme-light','theme-dark');
    let resolved = theme;
    if (theme === 'system') {
        try { resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch(e){ resolved='light'; }
    }
    html.classList.add('theme-' + resolved);
    html.setAttribute('data-theme', resolved);
    html.classList.toggle('eye-comfort', String(eye) === '1');
    html.classList.toggle('reduce-motion', String(motion) === '1');
    html.classList.toggle('high-contrast', String(contrast) === '1');
    document.querySelectorAll('.table').forEach(table => {
        table.classList.remove('table-sm', 'table-md');
        if (density === 'compact') table.classList.add('table-sm');
    });
}

try {
    if (window.matchMedia) {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function(){
            const raw = localStorage.getItem(getTeacherPrefKey());
            if (!raw) return;
            try {
                const p = JSON.parse(raw);
                if ((p.theme||p.appearance_theme||'light') === 'system') applyPreferences(p);
            } catch(e){}
        });
    }
} catch(e){}

function showAutoSaveIndicator() {
    const indicator = document.getElementById('autoSaveIndicator');
    if (!indicator) return;
    const textSpan = document.getElementById('autoSaveText');
    const spinner = indicator.querySelector('.spinner-border');
    
    indicator.style.display = 'inline-flex';
    indicator.classList.add('show');
    if (textSpan) textSpan.textContent = 'Saving...';
    if (spinner) spinner.style.display = 'inline-block';
    
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = setTimeout(() => {
        if (textSpan) textSpan.innerHTML = '<i class="bi bi-check2 text-success me-1"></i> Saved';
        if (spinner) spinner.style.display = 'none';
        
        autoSaveTimeout = setTimeout(() => {
            indicator.classList.remove('show');
            indicator.style.display = 'none';
            if (textSpan) textSpan.textContent = 'Saving...';
            if (spinner) spinner.style.display = 'inline-block';
        }, 1200);
    }, 400);
}

// ============================================
// RESET FORM
// ============================================

function resetSecurityForm() {
    clearPasswordFields();
    
    document.querySelectorAll('.password-toggle-btn i').forEach(icon => {
        icon.className = 'bi bi-eye';
    });
    
    document.querySelectorAll('.password-toggle-wrapper input').forEach(input => {
        input.type = 'password';
    });
    
    // Restore username from session
    const userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            const user = JSON.parse(userData);
            const userField = document.getElementById('tsUsername');
            if (userField) {
                userField.value = user.username || '';
            }
        } catch (e) {}
    }
    
    hideValidationMessages();
    updateChangePasswordButton();
    showToastNotification('Form has been reset.', 'info');
}

// ============================================
// UPDATE SESSION USER
// ============================================

function updateSessionUser(data) {
    const userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            const user = JSON.parse(userData);
            user.first_name = data.first_name;
            user.middle_name = data.middle_name;
            user.last_name = data.last_name;
            user.suffix = data.suffix;
            if (data.username) {
                user.username = data.username;
            }
            
            user.display_name = generateDisplayName(data.first_name, data.middle_name, data.last_name, data.suffix);
            user.initials = getInitials(data.first_name, data.last_name);
            
            sessionStorage.setItem('currentUser', JSON.stringify(user));
            
            if (typeof window.currentUser !== 'undefined') {
                window.currentUser = user;
            }
            
            return user;
        } catch (e) {
            console.error('Error updating session:', e);
            return null;
        }
    }
    return null;
}

// ============================================
// SETUP EVENT LISTENERS
// ============================================

function setupTeacherSettingsEvents() {
    ['tsFirstName', 'tsMiddleName', 'tsLastName', 'tsSuffix'].forEach(id => {
        const field = document.getElementById(id);
        if (field) {
            field.addEventListener('input', updateTeacherNamePreview);
        }
    });
    
    ['tsTheme', 'tsTextSize', 'tsDensity', 'tsEyeComfort', 'tsReduceMotion', 'tsHighContrast'].forEach(id => {
        const field = document.getElementById(id);
        if (field) {
            field.addEventListener('change', function(){
                // Sync slider if text size changed via dropdown
                if (id === 'tsTextSize') {
                    var map = {'small':'80','default':'100','large':'120','xlarge':'140'};
                    var slider = document.getElementById('tsTextSizeSlider');
                    var badge = document.getElementById('tsTextSizeValue');
                    if (slider) slider.value = map[this.value] || '100';
                    if (badge) badge.textContent = (map[this.value] || '100') + '%';
                }
                savePreferences();
            });
        }
    });
    // Text size slider live
    var tSlider = document.getElementById('tsTextSizeSlider');
    if (tSlider) {
        // Map for reverse
        var revMap = {'80':'small','100':'default','120':'large','140':'xlarge'};
        tSlider.addEventListener('input', function(){
            var val = revMap[this.value] || 'default';
            var sel = document.getElementById('tsTextSize');
            if (sel) sel.value = val;
            var badge = document.getElementById('tsTextSizeValue');
            if (badge) badge.textContent = this.value + '%';
            // Live apply
            var prefs = {
                textSize: val, density: document.getElementById('tsDensity')?.value || 'comfortable',
                theme: document.getElementById('tsTheme')?.value || 'light',
                eyeComfort: document.getElementById('tsEyeComfort')?.value || '0',
                reduceMotion: document.getElementById('tsReduceMotion')?.value || '0',
                highContrast: document.getElementById('tsHighContrast')?.value || '0'
            };
            const mapped = {
                appearance_text_size: prefs.textSize,
                appearance_density: prefs.density,
                appearance_theme: prefs.theme,
                appearance_eye_comfort: prefs.eyeComfort,
                appearance_reduce_motion: prefs.reduceMotion,
                appearance_high_contrast: prefs.highContrast
            };
            if (window.AttendSyncAppearance) window.AttendSyncAppearance.apply(mapped);
            else applyPreferences(prefs);
            // Debounced save
            clearTimeout(window._teacherTextSizeTimeout);
            window._teacherTextSizeTimeout = setTimeout(function(){ savePreferences(); }, 600);
        });
        tSlider.addEventListener('change', function(){ savePreferences(); });
    }
    var tMinus = document.getElementById('tsTextSizeMinus');
    var tPlus = document.getElementById('tsTextSizePlus');
    if (tMinus) tMinus.addEventListener('click', function(){
        var s=document.getElementById('tsTextSizeSlider'); if(!s) return;
        var v=parseInt(s.value)-20; if(v<80) v=80; s.value=v; s.dispatchEvent(new Event('input'));
    });
    if (tPlus) tPlus.addEventListener('click', function(){
        var s=document.getElementById('tsTextSizeSlider'); if(!s) return;
        var v=parseInt(s.value)+20; if(v>140) v=140; s.value=v; s.dispatchEvent(new Event('input'));
    });
}

// showNotification: canonical owner is js/core/ui.js - do not override.\r\n
// ============================================
// EXPOSE
// ============================================

window.initTeacherSettings = initTeacherSettings;
window.saveTeacherProfile = saveTeacherProfile;
window.changeTeacherPassword = changeTeacherPassword;
window.resetSecurityForm = resetSecurityForm;
window.savePreferences = savePreferences;
window.updateTeacherNamePreview = updateTeacherNamePreview;
window.updateGlobalUI = updateGlobalUI;
window.togglePasswordVisibility = togglePasswordVisibility;
window.validatePasswordStrength = validatePasswordStrength;
window.validateConfirmPassword = validateConfirmPassword;
window.updateChangePasswordButton = updateChangePasswordButton;
window.clearPasswordFields = clearPasswordFields;
window.clearField = clearField;
window.focusField = focusField;
window.showPasswordSuccessModal = showPasswordSuccessModal;
window.closePasswordSuccessModal = closePasswordSuccessModal;
window.showCurrentPasswordError = showCurrentPasswordError;
window.hideCurrentPasswordError = hideCurrentPasswordError;
window.showConfirmPasswordError = showConfirmPasswordError;
window.showConfirmPasswordSuccess = showConfirmPasswordSuccess;
window.hideConfirmPasswordValidation = hideConfirmPasswordValidation;
window.hideValidationMessages = hideValidationMessages;
window.showToastNotification = showToastNotification;

console.log(' teacher-settings.js loaded successfully (v4.5 - Fixed Toast Notifications)');
