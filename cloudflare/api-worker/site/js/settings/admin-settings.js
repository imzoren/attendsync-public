/**
 * AttendSync - Admin Settings Orchestrator (COMPLETE)
 * UPDATED: Added Half-Day message template
 */

// ============================================
// STATE - ALL RENAMED TO AVOID CONFLICTS
// ============================================

let adminSettingsData = {};
let adminIsSaving = false;
let adminModalStudents = [];
let adminSelectedStudent = null;
let adminModalInstance = null;

// ============================================
// INITIALIZATION
// ============================================

function initAdminSettings() {
    console.log(' Admin Settings: Initializing...');
    
    setupSettingsTabs();
    loadAdminProfile();
    loadAdminSettings();
    setupAdminSettingsEvents();
    setupManualMessageModal();
    setupTimePickerValidation();
    initCalendarVerification();
    initAttendanceAutomation();
    if (window.initHandoverUI) window.initHandoverUI();
    
    console.log(' Admin Settings initialized successfully');
}

// ============================================
// ADMINISTRATOR ACCOUNT - PROFILE & PASSWORD
// ============================================

function loadAdminProfile() {
    var userData = null;
    try {
        userData = JSON.parse(sessionStorage.getItem('currentUser'));
    } catch(e) {}
    
    if (!userData) return;
    
    var firstName = document.getElementById('asAdminFirstName');
    var middleName = document.getElementById('asAdminMiddleName');
    var lastName = document.getElementById('asAdminLastName');
    var suffix = document.getElementById('asAdminSuffix');
    var username = document.getElementById('asAdminUsername');
    var avatar = document.getElementById('asAdminAvatar');
    var displayName = document.getElementById('asAdminDisplayName');
    var preview = document.getElementById('asAdminNamePreview');
    
    if (firstName) firstName.value = userData.first_name || '';
    if (middleName) middleName.value = userData.middle_name || '';
    if (lastName) lastName.value = userData.last_name || '';
    if (suffix) suffix.value = userData.suffix || '';
    if (username) username.value = userData.username || '';
    
    var initials = ((userData.first_name || '')[0] || '') + ((userData.last_name || '')[0] || '');
    if (avatar) avatar.textContent = initials.toUpperCase() || 'A';
    if (displayName) displayName.textContent = (userData.last_name || '') + ', ' + (userData.first_name || '') + (userData.middle_name ? ' ' + userData.middle_name.charAt(0) + '.' : '') + (userData.suffix ? ' ' + userData.suffix : '');
    if (preview) preview.textContent = displayName ? displayName.textContent : '';
    
    ['asAdminFirstName', 'asAdminMiddleName', 'asAdminLastName', 'asAdminSuffix'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener('input', updateAdminNamePreview);
    });
}

function updateAdminNamePreview() {
    var first = document.getElementById('asAdminFirstName').value || '';
    var middle = document.getElementById('asAdminMiddleName').value || '';
    var last = document.getElementById('asAdminLastName').value || '';
    var suffix = document.getElementById('asAdminSuffix').value || '';
    
    var display = last;
    if (first) display += ', ' + first;
    if (middle) display += ' ' + middle.charAt(0) + '.';
    if (suffix) display += ' ' + suffix;
    
    document.getElementById('asAdminNamePreview').textContent = display || '';
}

function saveAdminProfile() {
    var firstName = document.getElementById('asAdminFirstName').value.trim();
    var lastName = document.getElementById('asAdminLastName').value.trim();
    
    if (!firstName || !lastName) {
        showSettingsNotification('First Name and Last Name are required.', 'error');
        return;
    }
    
    var btn = document.querySelector('#adminProfileForm button[type="submit"]');
    var origHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...'; }
    
    fetch(APP.BACKEND + 'user_api.php?action=update_profile', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            first_name: firstName,
            middle_name: document.getElementById('asAdminMiddleName').value.trim(),
            last_name: lastName,
            suffix: document.getElementById('asAdminSuffix').value
        })
    })
    .then(function(r) { return r.json(); })
    .then(function(result) {
        if (result.success) {
            showSettingsNotification('Profile updated successfully.', 'success');
            // Update sessionStorage
            try {
                var userData = JSON.parse(sessionStorage.getItem('currentUser'));
                if (userData) {
                    userData.first_name = firstName;
                    userData.middle_name = document.getElementById('asAdminMiddleName').value.trim();
                    userData.last_name = lastName;
                    userData.suffix = document.getElementById('asAdminSuffix').value;
                    sessionStorage.setItem('currentUser', JSON.stringify(userData));
                }
            } catch(e) {}
            loadAdminProfile();
        } else {
            showSettingsNotification(result.message || 'Failed to update profile.', 'error');
        }
    })
    .catch(function(err) {
        showSettingsNotification('Error: ' + err.message, 'error');
    })
    .finally(function() {
        if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
    });
}

function changeAdminPassword() {
    var current = document.getElementById('asAdminCurrentPassword').value;
    var newPass = document.getElementById('asAdminNewPassword').value;
    var confirm = document.getElementById('asAdminConfirmPassword').value;
    
    if (!current || !newPass || !confirm) {
        showSettingsNotification('All password fields are required.', 'error');
        return;
    }
    
    if (newPass.length < 4) {
        showSettingsNotification('New password must be at least 4 characters.', 'error');
        return;
    }
    
    if (newPass !== confirm) {
        showSettingsNotification('New password and confirmation do not match.', 'error');
        return;
    }
    
    if (newPass === current) {
        showSettingsNotification('New password must be different from current password.', 'error');
        return;
    }
    
    var btn = document.querySelector('#adminPasswordForm button[type="submit"]');
    var origHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Changing...'; }
    
    fetch(APP.BACKEND + 'user_api.php?action=update_profile', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            current_password: current,
            password: newPass
        })
    })
    .then(function(r) { return r.json(); })
    .then(function(result) {
        if (result.success) {
            showSettingsNotification('Password changed successfully.', 'success');
            document.getElementById('asAdminCurrentPassword').value = '';
            document.getElementById('asAdminNewPassword').value = '';
            document.getElementById('asAdminConfirmPassword').value = '';
        } else {
            showSettingsNotification(result.message || 'Failed to change password.', 'error');
        }
    })
    .catch(function(err) {
        showSettingsNotification('Error: ' + err.message, 'error');
    })
    .finally(function() {
        if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
    });
}

// ============================================
// MANUAL MESSAGE MODAL (Admin Settings)
//
// Root-cause fix: this page embeds the SAME manual-message modal markup
// (ids: modalStudentSearch, modalGradeFilter, modalStudentList,
// modalRecipient, modalMessageContent, modalSendBtn, ...) used by the
// Messages page. The bespoke admin* function family referenced below never
// existed anywhere in the codebase, which made initAdminSettings() throw a
// ReferenceError and abort Admin Settings initialization.
// Instead of resurrecting duplicates, wire the existing telegram.js modal
// functions (shared with Messages) through router.js's setupMessagesPageEvents.
// ============================================

function setupManualMessageModal() {
    // telegram.js provides loadModalStudents/filterStudents/sendModalMessage etc.
    if (typeof window.loadModalStudents !== 'function') {
        console.warn(' Manual message modal: telegram.js module not loaded');
        return;
    }

    if (typeof setupMessagesPageEvents === 'function') {
        setupMessagesPageEvents();
    } else {
        console.warn(' Manual message modal: setupMessagesPageEvents unavailable');
    }

    window.loadModalStudents();
}

// ============================================
// TIME PICKER VALIDATION - REMOVED HARDCODED LIMITS
// ============================================

function setupTimePickerValidation() {
    console.log(' Setting up time picker validation...');
    
    const allTimePickers = [
        'asTimeInStart', 'asTimeInEnd', 'asLateThreshold',
        'asTimeOutStart', 'asTimeOutEnd', 'asTimeOutWarning',
        'asAfternoonTimeInStart', 'asAfternoonTimeInEnd', 'asAfternoonLateThreshold',
        'asAfternoonTimeOutStart', 'asAfternoonTimeOutEnd', 'asAfternoonTimeOutWarning'
    ];
    
    allTimePickers.forEach(function(id) {
        const input = document.getElementById(id);
        if (input) {
            input.removeAttribute('min');
            input.removeAttribute('max');
            input.removeAttribute('step');
            input.addEventListener('change', function() {
                validateTimeInput(this);
            });
            input.addEventListener('blur', function() {
                validateTimeInput(this);
            });
        }
    });
    
    console.log(' Time picker validation setup complete');
}

function validateTimeInput(input) {
    if (!input || !input.value) return;
    
    const parts = input.value.split(':');
    if (parts.length !== 2) return;
    
    const hour = parseInt(parts[0]);
    const minute = parseInt(parts[1]);
    
    if (isNaN(hour) || isNaN(minute)) {
        input.value = '';
        input.classList.add('is-invalid');
        showSettingsNotification('Invalid time format.', 'warning');
        return;
    }
    
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        input.value = '';
        input.classList.add('is-invalid');
        showSettingsNotification('Time must be between 00:00 and 23:59.', 'warning');
    } else {
        input.classList.remove('is-invalid');
    }
}

// ============================================
// TAB NAVIGATION
// ============================================

function setupSettingsTabs() {
    console.log(' Setting up tabs...');
    
    const navItems = document.querySelectorAll('.settings-nav-item');
    const sections = document.querySelectorAll('.settings-section');
    
    if (navItems.length === 0) {
        console.warn(' No settings nav items found');
        return;
    }
    
    navItems.forEach(item => {
        item.addEventListener('click', function(e) {
            e.preventDefault();
            const target = this.dataset.target;
            console.log(' Switching to tab:', target);
            
            navItems.forEach(nav => nav.classList.remove('active'));
            this.classList.add('active');
            
            sections.forEach(section => {
                section.classList.remove('active');
                if (section.id === 'section-' + target) {
                    section.classList.add('active');
                }
            });
            if (target === 'backup' && typeof loadPendingCleanups === 'function') loadPendingCleanups();
        });
    });
    
    console.log(' Tabs setup complete');
}

// ============================================
// LOAD SETTINGS
// ============================================

function loadAdminSettings() {
    console.log(' Loading settings...');
    
    showLoadingState(true);
    
    fetch(APP.BACKEND + 'settings_api.php?action=get', {
        credentials: 'include'
    })
    .then(function(response) {
        return response.json().then(function(data) {
            return { status: response.status, data: data };
        });
    })
    .then(function(result) {
        if (result.status === 403) {
            console.error(' Session role mismatch:', result.data.message);
            sessionStorage.removeItem('currentUser');
            sessionStorage.removeItem('session_active');
            showSettingsNotification('Session expired. Redirecting to login...', 'error');
            setTimeout(function() { loadPage('login'); }, 1500);
            return;
        }
        if (result.data.success && result.data.data) {
            adminSettingsData = result.data.data;
            populateSettings(adminSettingsData);
            console.log(' Settings loaded successfully');
        } else {
            console.error(' Failed to load settings:', result.data.message);
            showSettingsNotification('Failed to load settings: ' + (result.data.message || 'Unknown error'), 'error');
        }
    })
    .catch(function(error) {
        console.error(' Error loading settings:', error);
        showSettingsNotification('Error loading settings: ' + error.message, 'error');
    })
    .finally(function() {
        showLoadingState(false);
    });
}

// ============================================
// POPULATE SETTINGS - UPDATED with Half-Day
// ============================================

function populateSettings(settings) {
    console.log(' Populating settings form...');
    
    // Morning Settings
    var timeInStart = document.getElementById('asTimeInStart');
    var timeInEnd = document.getElementById('asTimeInEnd');
    var lateThreshold = document.getElementById('asLateThreshold');
    var timeOutStart = document.getElementById('asTimeOutStart');
    var timeOutEnd = document.getElementById('asTimeOutEnd');
    var timeOutWarning = document.getElementById('asTimeOutWarning');
    var qrScanDuration = document.getElementById('asQRScanDuration');
    var enableAfternoon = document.getElementById('asEnableAfternoon');
    
    if (timeInStart) timeInStart.value = settings.time_in_start || '07:00';
    if (timeInEnd) timeInEnd.value = settings.time_in_end || '08:00';
    if (lateThreshold) lateThreshold.value = settings.late_threshold || '08:01';
    if (timeOutStart) timeOutStart.value = settings.time_out_start || '11:30';
    if (timeOutEnd) timeOutEnd.value = settings.time_out_end || '12:00';
    if (timeOutWarning) timeOutWarning.value = settings.time_out_warning || '11:45';
    if (qrScanDuration) qrScanDuration.value = settings.qr_scan_duration || '5';
    if (enableAfternoon) enableAfternoon.value = settings.enable_afternoon !== undefined ? settings.enable_afternoon : '1';
    
    // Afternoon Settings
    var afternoonTimeInStart = document.getElementById('asAfternoonTimeInStart');
    var afternoonTimeInEnd = document.getElementById('asAfternoonTimeInEnd');
    var afternoonLateThreshold = document.getElementById('asAfternoonLateThreshold');
    var afternoonTimeOutStart = document.getElementById('asAfternoonTimeOutStart');
    var afternoonTimeOutEnd = document.getElementById('asAfternoonTimeOutEnd');
    var afternoonTimeOutWarning = document.getElementById('asAfternoonTimeOutWarning');
    
    if (afternoonTimeInStart) afternoonTimeInStart.value = settings.afternoon_time_in_start || '13:00';
    if (afternoonTimeInEnd) afternoonTimeInEnd.value = settings.afternoon_time_in_end || '14:00';
    if (afternoonLateThreshold) afternoonLateThreshold.value = settings.afternoon_late_threshold || '13:30';
    if (afternoonTimeOutStart) afternoonTimeOutStart.value = settings.afternoon_time_out_start || '16:00';
    if (afternoonTimeOutEnd) afternoonTimeOutEnd.value = settings.afternoon_time_out_end || '17:00';
    if (afternoonTimeOutWarning) afternoonTimeOutWarning.value = settings.afternoon_time_out_warning || '16:45';
    
    // School Info - Dynamic SF4 fields
    var schoolName = document.getElementById('asSchoolName');
    var schoolId = document.getElementById('asSchoolId');
    var region = document.getElementById('asRegion');
    var division = document.getElementById('asDivision');
    var district = document.getElementById('asDistrict');
    var principalName = document.getElementById('asPrincipalName');
    var schoolAddress = document.getElementById('asSchoolAddress');
    var schoolContact = document.getElementById('asSchoolContact');
    
    if (schoolName) schoolName.value = settings.school_name || 'Agusan del Sur National Science High School';
    if (schoolId) schoolId.value = settings.school_id || '304704';
    if (region) region.value = settings.region || 'CARAGA';
    if (division) division.value = settings.division || 'Agusan del Sur';
    if (district) district.value = settings.district || '';
    if (principalName) {
        // Resolve principal from any alias
        var principalVal = settings.principal_name || settings.school_head_name || settings.school_head || settings.principal || '';
        // Guard against hardcoded fakes
        if (['ALGERD POGI','GERMAN TALAGON','GERMAN CORDERO TALAGON'].indexOf((principalVal||'').toUpperCase())!==-1) principalVal='';
        principalName.value = principalVal;
    }
    if (schoolAddress) schoolAddress.value = settings.school_address || '';
    if (schoolContact) schoolContact.value = settings.school_contact || '';
    var logoPreview = document.getElementById('asSchoolLogoPreview');
    var logoName = document.getElementById('asSchoolLogoName');
    if (logoPreview) {
        var logoPath = settings.school_logo || 'assets/school-logo.png';
        // Use backend path if needed, but school logo is in uploads/school/logo.png (relative to root)
        logoPreview.src = logoPath;
        logoPreview.onerror = function(){ this.src='assets/school-logo.png'; };
    }
    if (logoName) {
        logoName.textContent = settings.school_logo ? settings.school_logo : 'Default logo';
    }
    // Store current logo for comparison
    if (logoPreview) logoPreview.dataset.currentLogo = settings.school_logo || '';
    
    // Telegram bot/config (admin-only; used for Guardian QR/registration deep links)
    var botUser = document.getElementById('asTelegramBotUsername');
    if (botUser) botUser.value = settings.telegram_bot_username || 'AttendSyncGuardianBot';

    // Telegram Templates - UPDATED with Half-Day
    var timeInMsg = document.getElementById('asTimeInMessage');
    var lateMsg = document.getElementById('asLateMessage');
    var timeOutMsg = document.getElementById('asTimeOutMessage');
    var absentMsg = document.getElementById('asAbsentMessage');
    var excusedMsg = document.getElementById('asExcusedMessage');
    var timeOutWarningMsg = document.getElementById('asTimeOutWarningMessage');
    var missingTimeOutMsg = document.getElementById('asMissingTimeOutMessage');
    var halfDayMsg = document.getElementById('asHalfDayMessage');
    var manualMsg = document.getElementById('asManualAttendanceMessage');
    var linkMsg = document.getElementById('asLinkMessage');
    
    if (timeInMsg) timeInMsg.value = settings.telegram_time_in_message || '';
    if (lateMsg) lateMsg.value = settings.telegram_late_message || '';
    if (timeOutMsg) timeOutMsg.value = settings.telegram_time_out_message || '';
    if (absentMsg) absentMsg.value = settings.telegram_absent_message || '';
    if (excusedMsg) excusedMsg.value = settings.telegram_excused_message || '';
    if (timeOutWarningMsg) timeOutWarningMsg.value = settings.telegram_time_out_warning_message || '';
    if (missingTimeOutMsg) missingTimeOutMsg.value = settings.telegram_missing_time_out_message || '';
    if (halfDayMsg) halfDayMsg.value = settings.telegram_half_day_message || '';
    if (manualMsg) manualMsg.value = settings.telegram_manual_attendance_change_message || '';
    // Guardian Linking Confirmation: the built-in default is shown like every other
    // field, and overridden by whatever the school saved.
    if (linkMsg) linkMsg.value = settings.telegram_link_message || '';
    // Remember the built-in default per field so "Reset to default" can restore it
    // (captured only when nothing custom is stored for that key).
    if (window.tgRememberBuiltinDefaults) window.tgRememberBuiltinDefaults(settings);
    // The tool bars attach at init time (before the fetch resolves), so refresh
    // the live character counters now that the textareas actually hold values.
    var groups = document.querySelectorAll('.telegram-template-group');
    Array.prototype.forEach.call(groups, function (group) {
        var ta = group.querySelector('textarea');
        var counter = group.querySelector('.tg-char-count');
        if (!ta || !counter) return;
        var len = String(ta.value || '').length;
        counter.textContent = len + ' / ' + TG_MAX_LENGTH;
        counter.classList.toggle('text-danger', len > TG_MAX_LENGTH);
    });
    
    // Risk Notification Templates
    var riskModConsecAbs = document.getElementById('asRiskModerateConsecAbsenceMsg');
    var riskModTotalAbs = document.getElementById('asRiskModerateTotalAbsenceMsg');
    var riskModConsecLate = document.getElementById('asRiskModerateConsecLateMsg');
    var riskHighConsecAbs = document.getElementById('asRiskHighConsecAbsenceMsg');
    var riskLowAtt = document.getElementById('asRiskLowAttendanceMsg');
    var riskIntervention = document.getElementById('asRiskInterventionRequiredMsg');
    
    if (riskModConsecAbs) riskModConsecAbs.value = settings.telegram_risk_moderate_consecutive_absence_message || '';
    if (riskModTotalAbs) riskModTotalAbs.value = settings.telegram_risk_moderate_total_absence_message || '';
    if (riskModConsecLate) riskModConsecLate.value = settings.telegram_risk_moderate_consecutive_late_message || '';
    if (riskHighConsecAbs) riskHighConsecAbs.value = settings.telegram_risk_high_consecutive_absence_message || '';
    if (riskLowAtt) riskLowAtt.value = settings.telegram_risk_low_attendance_message || '';
    if (riskIntervention) riskIntervention.value = settings.telegram_risk_intervention_required_message || '';
    
    // System Preferences
    var timezone = document.getElementById('asTimezone');
    var dateFormat = document.getElementById('asDateFormat');
    var schoolYear = document.getElementById('asSchoolYear');
    
    if (timezone) timezone.value = settings.timezone || 'Asia/Manila';
    if (dateFormat) dateFormat.value = settings.date_format || 'MM/DD/YYYY';
    if (schoolYear) schoolYear.value = settings.school_year || '2026-2027';
    
    // User Settings
    var defaultPassword = document.getElementById('asDefaultPassword');
    var passwordPolicy = document.getElementById('asPasswordPolicy');
    
    if (defaultPassword) defaultPassword.value = settings.default_password || 'password123';
    if (passwordPolicy) passwordPolicy.value = settings.password_policy || 'medium';
    
    // Appearance & Accessibility - reuse existing architecture (settings_api + appearance.js)
    if (window.AttendSyncAppearance) {
        // Persist server values to local and apply globally
        try { window.AttendSyncAppearance.persistLocal(settings); window.AttendSyncAppearance.apply(settings); } catch(e){}
    }
    // Text size
    var tSize = settings.appearance_text_size || 'default';
    document.querySelectorAll('#prefTextSize .seg-btn').forEach(function(b){
        b.classList.toggle('active', b.dataset.value === tSize);
    });
    var slider = document.getElementById('prefTextSizeSlider');
    var badge = document.getElementById('prefTextSizeValue');
    var rev = {'small':'80','default':'100','large':'120','xlarge':'140'};
    if (slider) slider.value = rev[tSize] || '100';
    if (badge) badge.textContent = (rev[tSize] || '100') + '%';
    // Density
    var dens = settings.appearance_density || 'comfortable';
    document.querySelectorAll('#prefDensity .seg-btn').forEach(function(b){
        b.classList.toggle('active', b.dataset.value === dens);
    });
    // Theme
    var theme = settings.appearance_theme || 'light';
    document.querySelectorAll('#prefTheme .seg-btn').forEach(function(b){
        b.classList.toggle('active', b.dataset.value === theme);
    });
    // Toggles
    var eye = document.getElementById('prefEyeComfort');
    if (eye) eye.checked = (settings.appearance_eye_comfort === '1' || settings.appearance_eye_comfort === 1);
    var motion = document.getElementById('prefReduceMotion');
    if (motion) motion.checked = (settings.appearance_reduce_motion === '1');
    var contrast = document.getElementById('prefHighContrast');
    if (contrast) contrast.checked = (settings.appearance_high_contrast === '1');
    
    console.log(' Settings populated successfully');
}

function showLoadingState(loading) {
    // During a save operation, don't touch the save button's loading state.
    if (adminIsSaving) return;
    var forms = document.querySelectorAll('.settings-section form');
    forms.forEach(function(form) {
        var submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) {
            if (loading) {
                if (!submitBtn.dataset.originalText) {
                    submitBtn.dataset.originalText = submitBtn.innerHTML;
                }
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Loading...';
            } else {
                submitBtn.disabled = false;
                if (submitBtn.dataset.originalText) {
                    submitBtn.innerHTML = submitBtn.dataset.originalText;
                    delete submitBtn.dataset.originalText;
                }
            }
        }
    });
}

// ============================================
// SETUP EVENTS
// ============================================

function setupAdminSettingsEvents() {
    console.log(' Setting up admin settings events...');
    
    var profileForm = document.getElementById('adminProfileForm');
    if (profileForm) {
        profileForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveAdminProfile();
        });
    }
    
    var passwordForm = document.getElementById('adminPasswordForm');
    if (passwordForm) {
        passwordForm.addEventListener('submit', function(e) {
            e.preventDefault();
            changeAdminPassword();
        });
    }
    
    var qrForm = document.getElementById('qrSettingsForm');
    if (qrForm) {
        qrForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveQRSettings();
        });
    }
    
    var schoolForm = document.getElementById('adminSettingsForm');
    if (schoolForm) {
        schoolForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveSchoolInfo();
        });
    }
    
    var templateForm = document.getElementById('telegramTemplatesForm');
    if (templateForm) {
        templateForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveTelegramMessages();
        });
        // Preview / Reset-to-default / live validation for every message template.
        if (typeof setupTelegramTemplateTools === 'function') setupTelegramTemplateTools();
        if (typeof loadTelegramTemplateCatalog === 'function') loadTelegramTemplateCatalog();
    }
    
    var prefForm = document.getElementById('systemPreferencesForm');
    if (prefForm) {
        prefForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveSystemPreferences();
        });
    }
    
    var userForm = document.getElementById('userSettingsForm');
    if (userForm) {
        userForm.addEventListener('submit', function(e) {
            e.preventDefault();
            saveUserSettings();
        });
    }

    // School logo preview
    var logoInput = document.getElementById('asSchoolLogo');
    if (logoInput) {
        logoInput.addEventListener('change', function(){
            var file = this.files && this.files[0];
            var preview = document.getElementById('asSchoolLogoPreview');
            var nameEl = document.getElementById('asSchoolLogoName');
            if (!file || !preview) return;
            if (file.size > 2*1024*1024) {
                showSettingsNotification('Logo too large. Max 2MB.', 'warning');
                this.value = '';
                return;
            }
            var allowed = ['image/jpeg','image/png','image/webp','image/jpg'];
            if (allowed.indexOf(file.type) === -1) {
                showSettingsNotification('Only JPG, PNG, WEBP allowed.', 'warning');
                this.value = '';
                return;
            }
            var reader = new FileReader();
            reader.onload = function(e){
                preview.src = e.target.result;
                if (nameEl) nameEl.textContent = file.name + ' (' + (file.size/1024).toFixed(1) + ' KB) - preview, not yet saved';
            };
            reader.readAsDataURL(file);
        });
    }

    // Appearance & Accessibility
    var appearanceForm = document.getElementById('appearanceForm');
    if (appearanceForm) {
        appearanceForm.addEventListener('submit', function(e){
            e.preventDefault();
            saveAppearance();
        });
        // Segmented controls live preview + sync slider
        document.querySelectorAll('.segmented-control .seg-btn').forEach(function(btn){
            btn.addEventListener('click', function(){
                var group = this.closest('.segmented-control');
                group.querySelectorAll('.seg-btn').forEach(function(b){ b.classList.remove('active'); });
                this.classList.add('active');
                if (group.id === 'prefTextSize') {
                    syncTextSizeSliderFromValue(this.dataset.value);
                }
                // Live preview
                var tmp = collectAppearanceSettings();
                if (window.AttendSyncAppearance) {
                    window.AttendSyncAppearance.persistLocal(tmp);
                    window.AttendSyncAppearance.apply(tmp);
                }
            });
        });
        // Text size slider live
        var slider = document.getElementById('prefTextSizeSlider');
        if (slider) {
            slider.addEventListener('input', function(){
                var val = TEXT_SIZE_MAP[this.value] || 'default';
                syncTextSizeSliderFromValue(val);
                var tmp = collectAppearanceSettings();
                if (window.AttendSyncAppearance) {
                    window.AttendSyncAppearance.persistLocal(tmp);
                    window.AttendSyncAppearance.apply(tmp);
                }
                // Auto-save while dragging (debounced)
                clearTimeout(window._textSizeSaveTimeout);
                window._textSizeSaveTimeout = setTimeout(function(){ saveAppearance(); }, 600);
            });
            // Keyboard: Home/End already handled by range, ensure
            slider.addEventListener('change', function(){
                var val = TEXT_SIZE_MAP[this.value] || 'default';
                applyAndSaveTextSize(val);
            });
        }
        var minusBtn = document.getElementById('textSizeMinus');
        var plusBtn = document.getElementById('textSizePlus');
        if (minusBtn) minusBtn.addEventListener('click', function(){
            var s=document.getElementById('prefTextSizeSlider');
            if (!s) return;
            var v=parseInt(s.value)-20;
            if (v<80) v=80;
            s.value=v;
            s.dispatchEvent(new Event('input'));
        });
        if (plusBtn) plusBtn.addEventListener('click', function(){
            var s=document.getElementById('prefTextSizeSlider');
            if (!s) return;
            var v=parseInt(s.value)+20;
            if (v>140) v=140;
            s.value=v;
            s.dispatchEvent(new Event('input'));
        });
        // Toggles live preview
        ['prefEyeComfort','prefReduceMotion','prefHighContrast'].forEach(function(id){
            var el=document.getElementById(id);
            if(el) el.addEventListener('change', function(){
                var tmp=collectAppearanceSettings();
                if (window.AttendSyncAppearance) {
                    window.AttendSyncAppearance.persistLocal(tmp);
                    window.AttendSyncAppearance.apply(tmp);
                }
            });
        });
    }
}

function collectAppearanceSettings(){
    function activeVal(id){
        var el=document.querySelector('#'+id+' .seg-btn.active');
        return el ? el.dataset.value : null;
    }
    return {
        appearance_text_size: activeVal('prefTextSize') || 'default',
        appearance_density: activeVal('prefDensity') || 'comfortable',
        appearance_theme: activeVal('prefTheme') || 'light',
        appearance_eye_comfort: document.getElementById('prefEyeComfort')?.checked ? '1' : '0',
        appearance_reduce_motion: document.getElementById('prefReduceMotion')?.checked ? '1' : '0',
        appearance_high_contrast: document.getElementById('prefHighContrast')?.checked ? '1' : '0'
    };
}

// Text Size Slider helpers (80->small, 100->default, 120->large, 140->xlarge)
const TEXT_SIZE_MAP = { '80':'small', '100':'default', '120':'large', '140':'xlarge' };
const TEXT_SIZE_REVERSE = { 'small':'80', 'default':'100', 'large':'120', 'xlarge':'140' };

function syncTextSizeSliderFromValue(val){
    var slider=document.getElementById('prefTextSizeSlider');
    var badge=document.getElementById('prefTextSizeValue');
    var num = TEXT_SIZE_REVERSE[val] || '100';
    if (slider) slider.value = num;
    if (badge) badge.textContent = num + '%';
    // Sync segmented buttons
    document.querySelectorAll('#prefTextSize .seg-btn').forEach(function(b){
        b.classList.toggle('active', b.dataset.value === val);
    });
}

function applyAndSaveTextSize(val){
    // Update segmented
    syncTextSizeSliderFromValue(val);
    var tmp=collectAppearanceSettings();
    if (window.AttendSyncAppearance) {
        window.AttendSyncAppearance.persistLocal(tmp);
        window.AttendSyncAppearance.apply(tmp);
    }
    // Auto-save
    if (!adminIsSaving) {
        // Debounce save to avoid spam while dragging
        clearTimeout(window._textSizeSaveTimeout);
        window._textSizeSaveTimeout = setTimeout(function(){
            saveAppearance();
        }, 600);
    }
}

// ============================================
// SAVE QR SETTINGS
// ============================================

function saveQRSettings() {
    if (adminIsSaving) return;
    
    var btn = document.querySelector('#qrSettingsForm button[type="submit"]');
    if (!btn) return;
    
    var allTimeInputs = document.querySelectorAll('#qrSettingsForm input[type="time"]');
    var isValid = true;
    
    allTimeInputs.forEach(function(input) {
        if (input.classList.contains('is-invalid')) {
            isValid = false;
        }
    });
    
    if (!isValid) {
        showSettingsNotification('Please fix invalid time values before saving.', 'error');
        return;
    }
    
    var originalHtml = btn.innerHTML;
    var btnRef = btn;
    
    var settings = {
        time_in_start: document.getElementById('asTimeInStart')?.value || '07:00',
        time_in_end: document.getElementById('asTimeInEnd')?.value || '08:00',
        late_threshold: document.getElementById('asLateThreshold')?.value || '08:01',
        time_out_start: document.getElementById('asTimeOutStart')?.value || '11:30',
        time_out_end: document.getElementById('asTimeOutEnd')?.value || '12:00',
        time_out_warning: document.getElementById('asTimeOutWarning')?.value || '11:45',
        qr_scan_duration: document.getElementById('asQRScanDuration')?.value || '5',
        enable_afternoon: document.getElementById('asEnableAfternoon')?.value || '1',
        afternoon_time_in_start: document.getElementById('asAfternoonTimeInStart')?.value || '13:00',
        afternoon_time_in_end: document.getElementById('asAfternoonTimeInEnd')?.value || '14:00',
        afternoon_late_threshold: document.getElementById('asAfternoonLateThreshold')?.value || '13:30',
        afternoon_time_out_start: document.getElementById('asAfternoonTimeOutStart')?.value || '16:00',
        afternoon_time_out_end: document.getElementById('asAfternoonTimeOutEnd')?.value || '17:00',
        afternoon_time_out_warning: document.getElementById('asAfternoonTimeOutWarning')?.value || '16:45'
    };
    
    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    
    saveSettings(settings)
        .then(function(result) {
            if (result.success) {
                showSettingsNotification(' QR Attendance settings saved successfully!', 'success');
            } else {
                showSettingsNotification(' ' + (result.message || 'Failed to save QR settings.'), 'error');
            }
        })
        .catch(function(error) {
            showSettingsNotification(' Error: ' + error.message, 'error');
        })
        .finally(function() {
            adminIsSaving = false;
            btnRef.disabled = false;
            btnRef.innerHTML = originalHtml;
        });
}

function saveSchoolInfo() {
    if (adminIsSaving) return;

    var btn = document.querySelector('#adminSettingsForm button[type="submit"]');
    if (!btn) return;

    var originalHtml = btn.innerHTML;
    // Guard against a stale loading state from a previous stuck call: if the
    // button is currently showing a spinner, restore the known default label.
    if (originalHtml.indexOf('spinner-border') !== -1) {
        originalHtml = '<i class="bi bi-check2 me-1"></i> Save Changes';
    }
    var btnRef = btn;

    var schoolName = document.getElementById('asSchoolName')?.value || '';
    var schoolId = document.getElementById('asSchoolId')?.value || '';
    var region = document.getElementById('asRegion')?.value || '';
    var division = document.getElementById('asDivision')?.value || '';
    var district = document.getElementById('asDistrict')?.value || '';
    var principalName = document.getElementById('asPrincipalName')?.value || '';
    var schoolAddress = document.getElementById('asSchoolAddress')?.value || '';
    var schoolContact = document.getElementById('asSchoolContact')?.value || '';
    var logoInput = document.getElementById('asSchoolLogo');
    var hasFile = logoInput && logoInput.files && logoInput.files[0];

    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';

    function resetButton() {
        adminIsSaving = false;
        if (btnRef) {
            btnRef.disabled = false;
            delete btnRef.dataset.originalText;
            btnRef.innerHTML = '<i class="bi bi-check2 me-1"></i> Save Changes';
        }
    }

    function onSuccess(result) {
        if (result && result.success) {
            showSettingsNotification(' School information saved successfully!', 'success');
            try { loadAdminSettings(); } catch (e) { console.error('loadAdminSettings failed:', e); }
            try { if (window.AttendSyncSchool) window.AttendSyncSchool.refresh(); } catch (e) { console.error('branding refresh failed:', e); }
            if (logoInput) logoInput.value = '';
        } else {
            showSettingsNotification(' ' + ((result && result.message) || 'Failed to save school information.'), 'error');
        }
    }

    if (hasFile) {
        var file = logoInput.files[0];
        var allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
        if (allowed.indexOf(file.type) === -1) {
            showSettingsNotification('Invalid logo. Only JPG, PNG, WEBP allowed.', 'error');
            resetButton();
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            showSettingsNotification('Logo too large. Max 2MB.', 'error');
            resetButton();
            return;
        }
        var fd = new FormData();
        fd.append('school_name', schoolName);
        fd.append('school_id', schoolId);
        fd.append('region', region);
        fd.append('division', division);
        fd.append('district', district);
        fd.append('principal_name', principalName);
        fd.append('school_address', schoolAddress);
        fd.append('school_contact', schoolContact);
        fd.append('school_logo', file);

        fetch(APP.BACKEND + 'settings_api.php?action=save', {
            method: 'POST',
            credentials: 'include',
            body: fd
        }).then(function(r) {
            return r.json().then(function(d) { return { status: r.status, data: d }; });
        }).then(function(res) {
            if (res.status === 403) {
                sessionStorage.removeItem('currentUser');
                sessionStorage.removeItem('session_active');
                showSettingsNotification('Session expired. Redirecting to login...', 'error');
                setTimeout(function() { loadPage('login'); }, 1500);
                throw new Error((res.data && res.data.message) || 'Forbidden');
            }
            if (res.data && res.data.success) {
                onSuccess(res.data);
            } else {
                throw new Error((res.data && res.data.message) || 'Failed');
            }
        }).catch(function(e) {
            showSettingsNotification(' Error: ' + e.message, 'error');
        }).finally(function() {
            resetButton();
        });
    } else {
        var settings = {
            school_name: schoolName,
            school_id: schoolId,
            region: region,
            division: division,
            district: district,
            principal_name: principalName,
            school_address: schoolAddress,
            school_contact: schoolContact
        };
        saveSettings(settings)
            .then(function(result) {
                onSuccess(result);
            })
            .catch(function(error) {
                showSettingsNotification(' Error: ' + error.message, 'error');
            })
            .finally(function() {
                resetButton();
            });
    }
}

// ============================================
// SAVE TELEGRAM MESSAGES - UPDATED with Half-Day
// ============================================

function saveTelegramMessages() {
    if (adminIsSaving) return;
    
    var btn = document.querySelector('#telegramTemplatesForm button[type="submit"]');
    if (!btn) return;
    
    // Client-side validation first: never send a template Telegram would reject.
    var problems = (typeof tgValidationSummary === 'function') ? tgValidationSummary() : [];
    if (problems.length) {
        if (typeof tgMarkInvalidFields === 'function') tgMarkInvalidFields();
        showSettingsNotification('  Not saved — ' + problems[0], 'error');
        return;
    }

    var originalHtml = btn.innerHTML;
    var btnRef = btn;
    
    var settings = {
        telegram_bot_username: (document.getElementById('asTelegramBotUsername')?.value || '').trim().replace(/^@/, '') || 'AttendSyncGuardianBot',
        telegram_link_message: document.getElementById('asLinkMessage')?.value || '',
        telegram_time_in_message: document.getElementById('asTimeInMessage')?.value || '',
        telegram_late_message: document.getElementById('asLateMessage')?.value || '',
        telegram_time_out_message: document.getElementById('asTimeOutMessage')?.value || '',
        telegram_absent_message: document.getElementById('asAbsentMessage')?.value || '',
        telegram_excused_message: document.getElementById('asExcusedMessage')?.value || '',
        telegram_time_out_warning_message: document.getElementById('asTimeOutWarningMessage')?.value || '',
        telegram_missing_time_out_message: document.getElementById('asMissingTimeOutMessage')?.value || '',
        telegram_half_day_message: document.getElementById('asHalfDayMessage')?.value || '',
        telegram_manual_attendance_change_message: document.getElementById('asManualAttendanceMessage')?.value || '',
        telegram_risk_moderate_consecutive_absence_message: document.getElementById('asRiskModerateConsecAbsenceMsg')?.value || '',
        telegram_risk_moderate_total_absence_message: document.getElementById('asRiskModerateTotalAbsenceMsg')?.value || '',
        telegram_risk_moderate_consecutive_late_message: document.getElementById('asRiskModerateConsecLateMsg')?.value || '',
        telegram_risk_high_consecutive_absence_message: document.getElementById('asRiskHighConsecAbsenceMsg')?.value || '',
        telegram_risk_low_attendance_message: document.getElementById('asRiskLowAttendanceMsg')?.value || '',
        telegram_risk_intervention_required_message: document.getElementById('asRiskInterventionRequiredMsg')?.value || ''
    };
    
    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    
    saveSettings(settings)
        .then(function(result) {
            if (result.success) {
                showSettingsNotification(' Telegram messages saved successfully!', 'success');
            } else {
                showSettingsNotification(' ' + (result.message || 'Failed to save Telegram messages.'), 'error');
            }
        })
        .catch(function(error) {
            showSettingsNotification(' Error: ' + error.message, 'error');
        })
        .finally(function() {
            adminIsSaving = false;
            btnRef.disabled = false;
            btnRef.innerHTML = originalHtml;
        });
}

// ============================================
// TELEGRAM TEMPLATES - PREVIEW / RESET / VALIDATION
// ============================================

// Setting key <-> textarea id for every editable message template.
var TG_FIELD_KEYS = {
    asLinkMessage: 'telegram_link_message',
    asTimeInMessage: 'telegram_time_in_message',
    asLateMessage: 'telegram_late_message',
    asTimeOutMessage: 'telegram_time_out_message',
    asAbsentMessage: 'telegram_absent_message',
    asExcusedMessage: 'telegram_excused_message',
    asTimeOutWarningMessage: 'telegram_time_out_warning_message',
    asMissingTimeOutMessage: 'telegram_missing_time_out_message',
    asHalfDayMessage: 'telegram_half_day_message',
    asManualAttendanceMessage: 'telegram_manual_attendance_change_message',
    asRiskModerateConsecAbsenceMsg: 'telegram_risk_moderate_consecutive_absence_message',
    asRiskModerateTotalAbsenceMsg: 'telegram_risk_moderate_total_absence_message',
    asRiskModerateConsecLateMsg: 'telegram_risk_moderate_consecutive_late_message',
    asRiskHighConsecAbsenceMsg: 'telegram_risk_high_consecutive_absence_message',
    asRiskLowAttendanceMsg: 'telegram_risk_low_attendance_message',
    asRiskInterventionRequiredMsg: 'telegram_risk_intervention_required_message'
};

// Mirrors src/templates.js. Overwritten by settings_api.php?action=templates
// when that call succeeds, so the UI can never drift from the server rules.
var TG_SUPPORTED_PLACEHOLDERS = ['{Name}', '{GuardianName}', '{Students}', '{LRN}', '{Grade}',
    '{Section}', '{Time}', '{Date}', '{School}', '{Reason}', '{Session}', '{TimeOutStart}',
    '{TimeOutWarning}', '{TimeOutEnd}', '{RiskLevel}',
    '{TriggerType}', '{AttendanceRate}', '{ConsecutiveAbsences}', '{TotalAbsences}',
    '{ConsecutiveLates}', '{Threshold}', '{LookbackDays}', '{PreviousStatus}', '{NewStatus}', '{EventId}'];
var TG_MAX_LENGTH = 4096;
var tgTemplateCatalog = null;

var TG_SAMPLE_DATA = {
    '{Name}': 'Juan Dela Cruz',
    '{GuardianName}': 'Maria Dela Cruz',
    '{Students}': 'Juan Dela Cruz, Jose Dela Cruz',
    '{LRN}': '1234567890123',
    '{Grade}': '10',
    '{Section}': 'Sampaguita',
    '{Time}': '07:15 AM',
    '{Date}': 'October 17, 2026',
    '{School}': 'Agusan del Sur National Science High School',
    '{Reason}': 'Medical appointment',
    '{Session}': 'Morning',
    '{TimeOutStart}': '11:00 AM',
    '{TimeOutWarning}': '11:45 AM',
    '{TimeOutEnd}': '12:30 PM',
    '{RiskLevel}': 'MODERATE',
    '{TriggerType}': 'consecutive_absences',
    '{AttendanceRate}': '72',
    '{ConsecutiveAbsences}': '3',
    '{TotalAbsences}': '5',
    '{ConsecutiveLates}': '4',
    '{Threshold}': '80',
    '{LookbackDays}': '30',
    '{PreviousStatus}': 'Absent',
    '{NewStatus}': 'Present',
    '{EventId}': '1dfb9018'
};

function tgTemplateGroup(ta) {
    return ta && ta.closest ? ta.closest('.telegram-template-group') : null;
}

// Captured during populate: the value shown when nothing custom is stored.
window.tgRememberBuiltinDefaults = function (settings) {
    settings = settings || {};
    Object.keys(TG_FIELD_KEYS).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        if (settings[TG_FIELD_KEYS[id]]) return;
        el.dataset.builtinDefault = el.value;
        var group = tgTemplateGroup(el);
        if (group && !group.dataset.templateDefault) {
            group.dataset.templateDefault = el.value;
            var btn = group.querySelector('.tg-reset-btn');
            if (btn) btn.disabled = !el.value;
        }
    });
};

function tgKnownPlaceholders() {
    return TG_SUPPORTED_PLACEHOLDERS;
}

// Client-side twin of validateTemplate() in src/templates.js.
function tgValidate(text) {
    text = String(text == null ? '' : text);
    if (text.length > TG_MAX_LENGTH) {
        return 'Message is ' + text.length + ' characters; the maximum is ' + TG_MAX_LENGTH + '.';
    }
    var known = tgKnownPlaceholders();
    var unknown = [];
    var re = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
    var m;
    while ((m = re.exec(text)) !== null) {
        var token = '{' + m[1] + '}';
        if (known.indexOf(token) === -1 && unknown.indexOf(token) === -1) unknown.push(token);
    }
    if (unknown.length) {
        return 'Unknown placeholder' + (unknown.length > 1 ? 's' : '') + ' ' + unknown.join(', ') +
            '. Supported: ' + known.join(', ') + '.';
    }
    var stripped = text.replace(/<\/?(?:b|i|u|s|code|pre|blockquote|tg-spoiler|em|strong|a)>|<a\s+href="[^"]*">|<tg-emoji[^>]*>/gi, '');
    if (stripped.indexOf('<') !== -1 || stripped.indexOf('>') !== -1) {
        return 'Remove "<" or ">" - Telegram would reject this message. Allowed tags: <b>, <i>, <u>, <s>, <code>, <pre>, <blockquote>, <a href="...">, <tg-spoiler>.';
    }
    return null;
}

function tgValidationSummary() {
    var problems = [];
    Object.keys(TG_FIELD_KEYS).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        var err = tgValidate(el.value);
        if (err) problems.push(TG_FIELD_KEYS[id] + ': ' + err);
    });
    return problems;
}

function tgMarkInvalidFields() {
    Object.keys(TG_FIELD_KEYS).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        var err = tgValidate(el.value);
        var group = tgTemplateGroup(el);
        var box = group ? group.querySelector('.tg-validation') : null;
        el.classList.toggle('is-invalid', !!err);
        if (box) {
            box.textContent = err || '';
            box.classList.toggle('d-none', !err);
        }
    });
}

function tgUpdateCharCount(ta, group) {
    if (!group) return;
    var counter = group.querySelector('.tg-char-count');
    if (!counter) return;
    var len = String(ta.value || '').length;
    counter.textContent = len + ' / ' + TG_MAX_LENGTH;
    counter.classList.toggle('text-danger', len > TG_MAX_LENGTH);
}

function tgTogglePreview(ta, box, btn) {
    if (!box) return;
    if (!box.classList.contains('d-none')) {
        box.classList.add('d-none');
        if (btn) btn.innerHTML = '<i class="bi bi-eye me-1"></i>Preview';
        return;
    }
    var rendered = String(ta.value || '').replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, function (token) {
        return Object.prototype.hasOwnProperty.call(TG_SAMPLE_DATA, token) ? TG_SAMPLE_DATA[token] : token;
    });
    box.textContent = rendered || '(empty - the built-in default will be used)';
    box.classList.remove('d-none');
    if (btn) btn.innerHTML = '<i class="bi bi-eye-slash me-1"></i>Hide preview';
}

function tgResetTemplate(ta) {
    var group = tgTemplateGroup(ta);
    var fallback = group ? group.dataset.templateDefault : '';
    var def = (tgTemplateCatalog && tgTemplateCatalog[TG_FIELD_KEYS[ta.id]] &&
        tgTemplateCatalog[TG_FIELD_KEYS[ta.id]]['default']) || ta.dataset.builtinDefault || fallback || '';
    if (!def) return;
    ta.value = def;
    var evt;
    try { evt = new Event('input', { bubbles: true }); } catch (e) { evt = document.createEvent('Event'); evt.initEvent('input', true, true); }
    ta.dispatchEvent(evt);
    if (typeof showSettingsNotification === 'function') {
        showSettingsNotification(' Template reset to default - remember to save.', 'success');
    }
}

// Adds Preview / Reset / validation + a character counter to every template field.
function setupTelegramTemplateTools() {
    var form = document.getElementById('telegramTemplatesForm');
    if (!form) return;
    var groups = form.querySelectorAll('.telegram-template-group');
    Array.prototype.forEach.call(groups, function (group) {
        var ta = group.querySelector('textarea');
        if (!ta || !TG_FIELD_KEYS[ta.id] || ta.dataset.tgTools === '1') return;
        ta.dataset.tgTools = '1';

        var bar = document.createElement('div');
        bar.className = 'd-flex align-items-center gap-2 flex-wrap mt-2';
        bar.innerHTML =
            '<button type="button" class="btn btn-sm btn-outline-secondary tg-preview-btn"><i class="bi bi-eye me-1"></i>Preview</button>' +
            '<button type="button" class="btn btn-sm btn-outline-warning tg-reset-btn" disabled><i class="bi bi-arrow-counterclockwise me-1"></i>Reset to default</button>' +
            '<span class="ms-auto small text-muted tg-char-count"></span>';
        group.appendChild(bar);

        var msg = document.createElement('div');
        msg.className = 'small text-danger mt-1 d-none tg-validation';
        group.appendChild(msg);

        var box = document.createElement('div');
        box.className = 'border rounded p-3 mt-2 tg-preview d-none';
        box.style.whiteSpace = 'pre-wrap';
        box.style.fontSize = '0.85rem';
        box.style.background = 'rgba(0, 0, 0, 0.03)';
        group.appendChild(box);

        var previewBtn = bar.querySelector('.tg-preview-btn');
        var resetBtn = bar.querySelector('.tg-reset-btn');
        previewBtn.addEventListener('click', function () { tgTogglePreview(ta, box, previewBtn); });
        resetBtn.addEventListener('click', function () { tgResetTemplate(ta); });
        ta.addEventListener('input', function () {
            var err = tgValidate(ta.value);
            var errBox = group.querySelector('.tg-validation');
            ta.classList.toggle('is-invalid', !!err);
            if (errBox) { errBox.textContent = err || ''; errBox.classList.toggle('d-none', !err); }
            tgUpdateCharCount(ta, group);
        });
        tgUpdateCharCount(ta, group);
    });
    // Buttons can be created after populate() has already run (or before it):
    // reconcile the Reset state with whatever defaults are known so far.
    Object.keys(TG_FIELD_KEYS).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        var group = tgTemplateGroup(el);
        if (!group) return;
        if (!group.dataset.templateDefault && el.dataset.builtinDefault) {
            group.dataset.templateDefault = el.dataset.builtinDefault;
        }
        var resetBtn = group.querySelector('.tg-reset-btn');
        if (resetBtn) resetBtn.disabled = !group.dataset.templateDefault;
    });
    tgApplyTemplateCatalog();
}

// Admin-only catalogue: built-in defaults (Reset), placeholder list, limits.
function loadTelegramTemplateCatalog() {
    if (!window.APP || !APP.BACKEND) return;
    fetch(APP.BACKEND + 'settings_api.php?action=templates', { credentials: 'include' })
        .then(function (r) { return r.json(); })
        .then(function (res) {
            var data = res && res.data;
            if (!res || res.success === false || !data || !data.templates) return;
            var map = {};
            data.templates.forEach(function (t) { map[t.key] = t; });
            tgTemplateCatalog = map;
            if (Array.isArray(data.placeholders) && data.placeholders.length) {
                TG_SUPPORTED_PLACEHOLDERS = data.placeholders;
            }
            if (data.max_length) TG_MAX_LENGTH = data.max_length;
            tgApplyTemplateCatalog();
        })
        .catch(function () {
            // Preview still works and saving still validates with the built-in rules;
            // only "Reset to default" may stay disabled for a field with no default.
        });
}

function tgApplyTemplateCatalog() {
    if (!tgTemplateCatalog) return;
    Object.keys(TG_FIELD_KEYS).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        var group = tgTemplateGroup(el);
        if (!group) return;
        var cat = tgTemplateCatalog[TG_FIELD_KEYS[id]];
        var def = (cat && cat['default']) || el.dataset.builtinDefault || '';
        group.dataset.templateDefault = def;
        var resetBtn = group.querySelector('.tg-reset-btn');
        if (resetBtn) resetBtn.disabled = !def;
        // The authoritative default is shown whenever nothing is saved, so
        // the operator sees exactly what the notification engine will send.
        if (!el.value.trim() && def) {
            el.value = def;
            if (!el.dataset.builtinDefault) el.dataset.builtinDefault = def;
        }
    });
}

function saveSystemPreferences() {
    if (adminIsSaving) return;
    
    var btn = document.querySelector('#systemPreferencesForm button[type="submit"]');
    if (!btn) return;
    
    var originalHtml = btn.innerHTML;
    var btnRef = btn;
    
    var settings = {
        timezone: document.getElementById('asTimezone')?.value || 'Asia/Manila',
        date_format: document.getElementById('asDateFormat')?.value || 'MM/DD/YYYY',
        school_year: document.getElementById('asSchoolYear')?.value || '2026-2027'
    };
    
    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    
    saveSettings(settings)
        .then(function(result) {
            if (result.success) {
                showSettingsNotification(' System preferences saved successfully!', 'success');
            } else {
                showSettingsNotification(' ' + (result.message || 'Failed to save system preferences.'), 'error');
            }
        })
        .catch(function(error) {
            showSettingsNotification(' Error: ' + error.message, 'error');
        })
        .finally(function() {
            adminIsSaving = false;
            btnRef.disabled = false;
            btnRef.innerHTML = originalHtml;
        });
}

function saveUserSettings() {
    if (adminIsSaving) return;
    
    var btn = document.querySelector('#userSettingsForm button[type="submit"]');
    if (!btn) return;
    
    var originalHtml = btn.innerHTML;
    var btnRef = btn;
    
    var passValue = document.getElementById('asDefaultPassword')?.value || '';
    
    if (passValue && passValue.length < 4) {
        showSettingsNotification('Default password must be at least 4 characters.', 'warning');
        return;
    }
    
    var settings = {
        default_password: passValue,
        password_policy: document.getElementById('asPasswordPolicy')?.value || 'medium'
    };
    
    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    
    saveSettings(settings)
        .then(function(result) {
            if (result.success) {
                showSettingsNotification(' User settings saved successfully!', 'success');
            } else {
                showSettingsNotification(' ' + (result.message || 'Failed to save user settings.'), 'error');
            }
        })
        .catch(function(error) {
            showSettingsNotification(' Error: ' + error.message, 'error');
        })
        .finally(function() {
            adminIsSaving = false;
            btnRef.disabled = false;
            btnRef.innerHTML = originalHtml;
        });
}

function saveAppearance() {
    if (adminIsSaving) return;
    var btn = document.querySelector('#appearanceForm button[type="submit"]');
    if (!btn) return;
    var originalHtml = btn.innerHTML;
    var btnRef = btn;
    var settings = collectAppearanceSettings();
    // Apply immediately and persist locally
    if (window.AttendSyncAppearance) {
        window.AttendSyncAppearance.persistLocal(settings);
        window.AttendSyncAppearance.apply(settings);
    }
    adminIsSaving = true;
    btnRef.disabled = true;
    btnRef.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Saving...';
    saveSettings(settings)
        .then(function(result){
            if (result.success) {
                showSettingsNotification(' Appearance saved successfully!', 'success');
            } else {
                showSettingsNotification(' '+(result.message||'Failed to save appearance.'),'error');
            }
        })
        .catch(function(error){
            showSettingsNotification(' Error: '+error.message,'error');
        })
        .finally(function(){
            adminIsSaving=false;
            btnRef.disabled=false;
            btnRef.innerHTML=originalHtml;
        });
}

function saveSettings(settings) {
    return fetch(APP.BACKEND + 'settings_api.php?action=save', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
    }).then(function(response) {
        return response.json().then(function(data) {
            if (response.status === 403) {
                sessionStorage.removeItem('currentUser');
                sessionStorage.removeItem('session_active');
                showSettingsNotification('Session expired. Redirecting to login...', 'error');
                setTimeout(function() { loadPage('login'); }, 1500);
                throw new Error((data && data.message) || 'Forbidden');
            }
            if (!data || !data.success) {
                throw new Error((data && data.message) || 'Failed to save settings (HTTP ' + response.status + ')');
            }
            Object.assign(adminSettingsData, settings);
            return data;
        });
    });
}

// ============================================
// SETTINGS NOTIFICATION
// ============================================

function showSettingsNotification(message, type = 'success') {
    const normType = (type === 'error' || type === 'danger') ? 'danger' : type;
    if (typeof window.showToast === 'function') {
        window.showToast(message, normType);
        return;
    }
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, normType);
        return;
    }
    if (window.ModalUI) {
        var variant = normType === 'danger' ? 'error' : normType === 'warning' ? 'warning' : normType === 'info' ? 'info' : 'success';
        window.ModalUI[variant]({ title: 'Notification', message: String(message), actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] });
        return;
    }
    console.warn(message);
}

// ============================================
// MANUAL MESSAGE MODAL (Keep existing code)
// ============================================

// ... (manual message modal code remains the same) ...

// ============================================
// DEFAULT PASSWORD VISIBILITY TOGGLE
// ============================================

function toggleDefaultPasswordVisibility() {
    const input = document.getElementById('asDefaultPassword');
    const icon = document.getElementById('defaultPasswordIcon');
    if (input.type === 'password') {
        input.type = 'text';
        icon.className = 'bi bi-eye-slash';
    } else {
        input.type = 'password';
        icon.className = 'bi bi-eye';
    }
}

// ============================================
// CLEAR STUDENT DATA - Administrator only, filtered, transactional
// ============================================
let clearPreviewData = null;

function initClearStudentData() {
    var scopeSel = document.getElementById('clearScope');
    var gradeSel = document.getElementById('clearGrade');
    var sectionSel = document.getElementById('clearSection');
    var gradeWrap = document.getElementById('clearGradeWrap');
    var sectionWrap = document.getElementById('clearSectionWrap');
    if (!scopeSel) return;
    // Load grades dynamically from preview endpoint (no hardcode)
    fetch(APP.BACKEND + 'settings_api.php?action=preview_clear_student_data', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({scope:'all'})
    }).then(function(r){return r.json();}).then(function(res){
        if (res.success && res.data && res.data.available_grades) {
            var grades = res.data.available_grades;
            gradeSel.innerHTML = '<option value="">Select Grade</option>';
            grades.forEach(function(g){
                var o=document.createElement('option'); o.value=g; o.textContent='Grade '+g; gradeSel.appendChild(o);
            });
            // Store for later section updates
            window._clearSectionsByGrade = res.data.sections_by_grade || {};
        }
    }).catch(function(){});
    scopeSel.addEventListener('change', function(){
        var v=this.value;
        if (v==='all') { gradeWrap.style.display='none'; sectionWrap.style.display='none'; }
        else if (v==='grade') { gradeWrap.style.display='block'; sectionWrap.style.display='none'; }
        else if (v==='grade_section') { gradeWrap.style.display='block'; sectionWrap.style.display='block'; }
        document.getElementById('clearPreviewArea').style.display='none';
        document.getElementById('clearExecuteBtn').disabled=true;
    });
    if (gradeSel) gradeSel.addEventListener('change', function(){
        var g=this.value;
        var secs = (window._clearSectionsByGrade && window._clearSectionsByGrade[g]) || [];
        sectionSel.innerHTML = '<option value="">Select Section</option>';
        secs.forEach(function(s){
            var o=document.createElement('option'); o.value=s; o.textContent=s; sectionSel.appendChild(o);
        });
        // Also refresh sections if grade_section scope needs it
    });
    var confirmInput=document.getElementById('asClearConfirmInput');
    if (confirmInput) confirmInput.addEventListener('input', function(){
        document.getElementById('clearConfirmBtn').disabled = (this.value.trim() !== 'CLEAR STUDENTS');
    });
}

function fmtCounts(obj) {
    if (!obj || typeof obj !== 'object') return 'unavailable';
    var parts = [];
    for (var k in obj) {
        var v = obj[k];
        parts.push(k.replace(/_/g, ' ') + ': ' + ((v === null || v === undefined) ? 'unavailable' : v));
    }
    return parts.length ? parts.join(' | ') : 'unavailable';
}
function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }

function showClearPreviewModal(d) {
    if (window.ModalUI) window.ModalUI.close('clearPreviewModal');

    var scopeText = d.scope + (d.grade ? ' / Grade ' + d.grade : '') + (d.section ? ' / ' + d.section : '');
    var studentCount = (d.student_count == null) ? 'unavailable' : String(d.student_count);

    var details = [
        { label: 'Scope', value: scopeText, code: true },
        { label: 'Students affected', value: studentCount, tone: 'danger' },
        { label: 'Related database records', value: fmtCounts(d.related_counts) },
        { label: 'Files in configured storage', value: fmtCounts(d.file_counts) },
        { label: 'Preserved', value: ((d.preserved_categories || []).join(', ') || 'unavailable') }
    ];

    var content = '';
    if (d.warnings && d.warnings.length) {
        content += '<div class="as-modal__note" style="border-left-color:#b7791f;">' +
            '<strong>Warnings:</strong> ' + d.warnings.map(escHtml).join('; ') + '</div>';
    }
    if (d.backup_available === false) {
        content += '<div class="as-modal__note" style="border-left-color:#dc2626;">' +
            escHtml(d.backup_note || 'No backup is available for this operation.') + '</div>';
    }

    var actions = [{ label: 'Close', variant: 'secondary', value: false }];
    if (d.student_count > 0) {
        actions.push({
            label: 'Continue to Confirmation',
            variant: 'danger',
            icon: 'bi-arrow-right',
            autofocus: true,
            onClick: function (ctx) {
                ctx.close(true);
                setTimeout(showClearWarningModal, 80);
            }
        });
    }

    window.ModalUI.open({
        id: 'clearPreviewModal',
        type: 'info',
        size: 'lg',
        title: 'Clear Student Data — Preview',
        status: 'Nothing has been deleted yet',
        message: 'Review exactly which records and files will be permanently removed before confirming.',
        details: details,
        content: content,
        note: 'Preview only. No student records are deleted until you type the confirmation phrase.',
        backdropDismiss: false,
        actions: actions
    });
}
window.showClearPreviewModal = showClearPreviewModal;

function showClearResultModal(res, retry) {
    if (window.ModalUI) window.ModalUI.close('clearResultModal');

    var d = res.data || {};
    var partial = !!res.partial;
    var op = res.cleanup_operation_id || d.operation_id || 'unavailable';
    var success = !!res.success && !partial;

    var details = [];
    function push(label, value, tone) {
        details.push({
            label: label,
            value: (value == null || value === '') ? 'unavailable' : String(value),
            tone: tone
        });
    }

    if (retry) {
        var files = d.files || [];
        var okFiles = files.filter(function (f) { return f.status === 'success'; }).length;
        var pendingFiles = files.filter(function (f) { return f.status !== 'success'; }).length;
        push('Operation', op, 'muted');
        push('Files successful', okFiles, 'success');
        push('Files pending', pendingFiles, pendingFiles > 0 ? 'danger' : 'success');
        push('Metadata remaining', d.metadata_remaining, 'muted');
    } else {
        push('Operation', op, 'muted');
        push('Students deleted', d.students_deleted, 'success');
        push('Attendance records', d.related_deleted && d.related_deleted.attendance, 'muted');
        push('Guardian links', d.related_deleted && d.related_deleted.student_guardians, 'muted');
        push('Files deleted', d.files_deleted, 'muted');
        push('Database verified', d.db_verified, d.db_verified === false ? 'danger' : 'success');
        push('Audit preserved', d.scan_audit_preserved, 'muted');
        push('Pending file retries', d.file_errors ? d.file_errors.length : 0, (d.file_errors && d.file_errors.length) ? 'warning' : 'muted');
    }

    var title = retry
        ? (success ? 'Retry Complete' : 'Retry Partial')
        : (success ? 'Student Data Cleared Successfully' : partial ? 'Student Data Cleanup Partial' : 'Student Data Clear Failed');

    var status = success
        ? (retry ? 'File cleanup verified' : 'Deletion verified')
        : partial
            ? 'Files still pending'
            : 'Deletion could not be completed';

    var content = '';
    if (d.file_errors && d.file_errors.length) {
        content += '<div class="as-modal__note" style="border-left-color:#b7791f;">' +
            '<strong>Files pending retry:</strong> ' + d.file_errors.map(function (f) { return escHtml(f.key); }).join(', ') +
            '</div>';
    }

    var actions = [{ label: 'Close', variant: 'secondary', value: false }];
    if ((partial || !res.success) && op !== 'unavailable') {
        actions.push({
            label: 'Retry Cleanup',
            variant: 'warning',
            icon: 'bi-arrow-clockwise',
            autofocus: true,
            onClick: function () { retryClearStudentFiles(op); }
        });
    }

    window.ModalUI.open({
        id: 'clearResultModal',
        type: success ? 'success' : partial ? 'warning' : 'error',
        size: 'lg',
        title: title,
        status: status,
        message: res.message || '',
        details: details,
        content: content,
        note: success
            ? 'The database was verified after deletion. Preserved audit records remain available.'
            : 'The operation is not fully complete. Use Retry Cleanup to finish removing pending files. Do not assume the data is fully cleared.',
        backdropDismiss: false,
        actions: actions
    });
}
window.showClearResultModal = showClearResultModal;

function previewClearStudentData(showModal) {
    var scope=document.getElementById('clearScope').value;
    var grade=document.getElementById('clearGrade').value;
    var section=document.getElementById('clearSection').value;
    var btn=document.getElementById('clearPreviewBtn');
    var orig=btn.innerHTML;
    btn.disabled=true; btn.innerHTML='<span class="spinner-border spinner-border-sm me-1"></span> Checking...';
    fetch(APP.BACKEND + 'settings_api.php?action=preview_clear_student_data', {
        method:'POST',
        credentials:'include',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({scope:scope, grade:grade, section:section})
    }).then(function(r){return r.json();}).then(function(res){
        btn.disabled=false; btn.innerHTML=orig;
        var area=document.getElementById('clearPreviewArea');
        if (!res.success) { area.style.display='block'; area.innerHTML='<span style="color:#dc2626;">'+(res.message||'Failed')+'</span>'; return; }
        clearPreviewData=res.data;
        var d=res.data;
        var html='<strong>Found '+(d.student_count==null?'unavailable':d.student_count)+' students</strong> for scope <code>'+d.scope+(d.grade?' / Grade '+d.grade:'')+(d.section?' / '+d.section:'')+'</code><br>';
        if (d.student_count===0) {
            html+='<span class="text-muted">No matching students. Nothing will be deleted.</span>';
            document.getElementById('clearExecuteBtn').disabled=true;
        } else {
            html+='<div style="margin-top:6px;font-size:0.75rem;"><strong>Related database records:</strong> '+fmtCounts(d.related_counts)+'</div>';
            html+='<div style="margin-top:4px;font-size:0.75rem;"><strong>Files (actual storage):</strong> '+fmtCounts(d.file_counts)+'</div>';
            if (d.preserved_categories && d.preserved_categories.length) html+='<div style="margin-top:4px;font-size:0.7rem;" class="text-muted"><strong>Preserved:</strong> '+d.preserved_categories.map(escHtml).join(', ')+'</div>';
            if (d.warnings && d.warnings.length) html+='<div style="margin-top:4px;font-size:0.7rem;" class="text-warning"><strong>Warnings:</strong> '+d.warnings.map(escHtml).join('; ')+'</div>';
            if (d.backup_available===false) html+='<div class="text-warning" style="font-size:0.7rem; margin-top:4px;"><i class="bi bi-exclamation-triangle"></i> '+ (d.backup_note||'No backup') +'</div>';
            document.getElementById('clearExecuteBtn').disabled=false;
        }
        area.innerHTML=html; area.style.display='block';
        if (showModal !== false) showClearPreviewModal(d);
    }).catch(function(e){
        btn.disabled=false; btn.innerHTML=orig;
        var area=document.getElementById('clearPreviewArea');
        area.style.display='block'; area.innerHTML='<span style="color:#dc2626;">Error: '+e.message+'</span>';
    });
}

function showClearWarningModal() {
    if (!clearPreviewData || clearPreviewData.student_count === 0) {
        showSettingsNotification('Please preview and find students to clear first.', 'warning');
        return;
    }
    if (window.ModalUI) window.ModalUI.close('clearWarningModal');

    var d = clearPreviewData;
    var scopeText = d.scope + (d.grade ? ' / Grade ' + d.grade : '') + (d.section ? ' / ' + d.section : '');

    var details = [
        { label: 'Scope', value: scopeText, code: true },
        { label: 'Students to delete', value: String(d.student_count), tone: 'danger' },
        { label: 'Database records', value: fmtCounts(d.related_counts) },
        { label: 'Files', value: fmtCounts(d.file_counts) }
    ];

    var content = '<div class="as-modal__content">' +
        '<label for="asClearConfirmInput" class="form-label" style="font-size:.74rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b;">Type <code>CLEAR STUDENTS</code> to confirm</label>' +
        '<input type="text" class="form-control" id="asClearConfirmInput" placeholder="CLEAR STUDENTS" autocomplete="off" spellcheck="false">' +
        '<div id="asClearConfirmError" class="text-danger mt-1" style="display:none;font-size:.78rem;">The confirmation phrase does not match. Type CLEAR STUDENTS exactly.</div>' +
        '</div>';

    window.ModalUI.open({
        id: 'clearWarningModal',
        type: 'danger',
        title: 'Confirm Destructive Clear',
        status: 'This cannot be undone',
        message: 'This will permanently delete ' + d.student_count + ' student' + (d.student_count === 1 ? '' : 's') + ' and all related records and files for this scope.',
        details: details,
        content: content,
        backdropDismiss: false,
        actions: [
            { label: 'Cancel', variant: 'secondary', value: false },
            {
                label: 'Permanently Delete',
                variant: 'danger',
                icon: 'bi-trash3',
                autofocus: true,
                busyLabel: 'Deleting…',
                onClick: function (ctx) { return executeClearStudentData(ctx); }
            }
        ]
    });
}

function executeClearStudentData(ctx) {
    ctx = ctx || {};

    var input = document.getElementById('asClearConfirmInput');
    var errorEl = document.getElementById('asClearConfirmError');
    var confirmVal = input ? input.value.trim() : '';

    if (confirmVal !== 'CLEAR STUDENTS') {
        if (errorEl) errorEl.style.display = 'block';
        if (input) {
            input.style.borderColor = '#dc2626';
            input.focus();
        }
        showSettingsNotification('Type CLEAR STUDENTS exactly.', 'warning');
        return false;
    }

    if (errorEl) errorEl.style.display = 'none';
    if (input) input.style.borderColor = '';

    var scope = document.getElementById('clearScope').value;
    var grade = document.getElementById('clearGrade').value;
    var section = document.getElementById('clearSection').value;

    return fetch(APP.BACKEND + 'settings_api.php?action=clear_student_data', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: scope, grade: grade, section: section, confirm_text: confirmVal })
    }).then(function (r) { return r.json(); }).then(function (res) {
        if (res.success || res.partial) {
            var d = res.data || {};
            showClearResultModal(res, false);

            if (res.partial && res.cleanup_operation_id) {
                var retryArea = document.getElementById('clearPreviewArea');
                if (retryArea) {
                    retryArea.style.display = 'block';
                    retryArea.innerHTML += '<div style="margin-top:8px;" class="text-warning"><strong>Partial file cleanup.</strong> Operation <code>' + escHtml(res.cleanup_operation_id) + '</code>. ' +
                        '<button type="button" class="btn btn-sm btn-warning" onclick="retryClearStudentFiles(\'' + escHtml(res.cleanup_operation_id) + '\')"><i class="bi bi-arrow-clockwise me-1"></i>Retry file cleanup</button></div>';
                }
            } else {
                previewClearStudentData(false);
            }

            if (typeof loadDashboardStats === 'function') { try { loadDashboardStats(); } catch (e) {} }
            if (typeof refreshAttendance === 'function') { try { refreshAttendance(); } catch (e) {} }
            return true;
        }

        // A rejected or failed deletion is never reported as success.
        showSettingsNotification(' ' + (res.message || 'Failed'), 'error');
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'clearFailureModal',
                title: 'Student Data Not Cleared',
                status: 'No deletion confirmed',
                message: res.message || 'The clear operation could not be completed.',
                note: 'The data may still be present. Check the message above and try again. Do not assume the records were deleted.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        return false;
    }).catch(function (e) {
        showSettingsNotification('Error: ' + e.message, 'error');
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'clearFailureModal',
                title: 'Student Data Not Cleared',
                status: 'Request failed',
                message: e && e.message ? e.message : 'The clear operation could not be completed.',
                note: 'The data may still be present. Check your connection and try again. Do not assume the records were deleted.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        return false;
    });
}

function showPartialCleanupModal(ops) {
    if (window.ModalUI) window.ModalUI.close('partialCleanupModal');

    var rows = (ops || []).map(function (o) {
        var files = (o.files || []).map(function (f) { return f.key; }).join(', ').slice(0, 180);
        return '<tr>' +
            '<td><code>' + escHtml(o.operation_id) + '</code></td>' +
            '<td style="font-weight:700;">' + escHtml(o.pending_files) + '</td>' +
            '<td style="font-size:.74rem;">' + escHtml(files) + '</td>' +
            '<td><button type="button" class="as-btn as-btn--warning" style="min-height:30px;padding:4px 10px;font-size:.74rem;" onclick="retryClearStudentFiles(\'' + escHtml(o.operation_id) + '\')">Retry</button></td>' +
            '</tr>';
    }).join('');

    var table = '<div class="as-modal__scroll" style="max-height:260px;">' +
        '<table class="table table-sm mb-0"><thead><tr><th>Operation</th><th>Pending</th><th>Files</th><th></th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table></div>';

    window.ModalUI.warning({
        id: 'partialCleanupModal',
        size: 'lg',
        title: 'Partial File Cleanup Requires Attention',
        status: 'Database cleared, files pending',
        message: 'Previous Clear Student Data operations left file cleanup incomplete. Database records were already deleted; only file artifacts remain.',
        content: table,
        note: 'Retry each operation until every pending file is removed. The clear operation is not fully complete until then.',
        backdropDismiss: false,
        actions: [{ label: 'Close', variant: 'secondary', value: false, autofocus: true }]
    });
}
window.showPartialCleanupModal = showPartialCleanupModal;

function loadPendingCleanups() {
    var area = document.getElementById('pendingCleanupArea');
    if (!area) return;
    fetch(APP.BACKEND + 'settings_api.php?action=list_clear_student_data_cleanups', {
        method: 'POST', credentials: 'include', headers: {'Content-Type':'application/json'}, body: '{}'
    }).then(function(r){return r.json();}).then(function(res){
        if (!res.success) { area.style.display='none'; return; }
        var ops = (res.data && res.data.operations) || [];
        var partial = ops.filter(function(o){return o.status === 'partial';});
        if (!partial.length) { area.style.display='none'; area.innerHTML=''; return; }
        var html = '<div class="fw-bold text-warning mb-1"><i class="bi bi-exclamation-triangle me-1"></i>Pending file cleanup from previous Clear Student Data operations</div>';
        partial.forEach(function(o){
            html += '<div class="py-1 border-top"><strong>'+escHtml(o.operation_id)+'</strong> — '+o.pending_files+' of '+o.total_files+' file(s) pending';
            html += ' <button type="button" class="btn btn-sm btn-warning ms-2" onclick="retryClearStudentFiles(\''+escHtml(o.operation_id)+'\')"><i class="bi bi-arrow-clockwise me-1"></i>Retry</button>';
            var reasons = o.files.slice(0,3).map(function(f){return escHtml(f.key)+' ('+(f.attempts||0)+' attempts)';}).join(', ');
            if (reasons) html += '<div class="small text-muted">'+reasons+'</div>';
            html += '</div>';
        });
        area.innerHTML = html; area.style.display='block';
        if (!document.getElementById('partialCleanupModal')) showPartialCleanupModal(partial);
    }).catch(function(){ area.style.display='none'; });
}
window.loadPendingCleanups = loadPendingCleanups;

function retryClearStudentFiles(operationId) {
    if (!operationId) { showSettingsNotification('Missing cleanup operation identifier.', 'warning'); return; }
    var area = document.getElementById('clearPreviewArea');
    if (area) area.innerHTML = '<span class="text-muted">Retrying file cleanup...</span>';
    document.querySelectorAll('button[onclick*="' + operationId + '"]').forEach(function(b){
        b.disabled = true; b.dataset.retryOriginal = b.innerHTML; b.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Retrying...';
    });
    fetch(APP.BACKEND + 'settings_api.php?action=retry_clear_student_data_files', {
        method: 'POST', credentials: 'include', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ operation_id: operationId, confirm_text: 'RETRY FILE CLEANUP' })
    }).then(function(r){return r.json();}).then(function(res){
        var d = res.data || {};
        var still = (d.files || []).filter(function(f){return f.status !== 'success';}).length;
        var msg = (res.success ? 'File cleanup verified. All pending files deleted.' :
            (still ? still + ' file(s) still pending. Retry again after resolving the storage error.' : 'File cleanup partially verified.')) +
            ' Metadata remaining: ' + ((d.metadata_remaining != null) ? d.metadata_remaining : 'unavailable');
        document.querySelectorAll('button[onclick*="' + operationId + '"]').forEach(function(b){
            b.disabled = false; if (b.dataset.retryOriginal) b.innerHTML = b.dataset.retryOriginal;
        });
        showClearResultModal(Object.assign({}, res, { cleanup_operation_id: operationId }), true);
        if (area) area.innerHTML = '<span>'+escHtml(msg)+'</span>' + (still ? ' <button type="button" class="btn btn-sm btn-warning" onclick="retryClearStudentFiles(\''+escHtml(operationId)+'\')">Retry again</button>' : '');
        loadPendingCleanups();
    }).catch(function(e){
        document.querySelectorAll('button[onclick*="' + operationId + '"]').forEach(function(b){
            b.disabled = false; if (b.dataset.retryOriginal) b.innerHTML = b.dataset.retryOriginal;
        });
        showSettingsNotification('Retry failed: '+e.message, 'error'); loadPendingCleanups();
    });
}
window.retryClearStudentFiles = retryClearStudentFiles;

function triggerSystemBackup() {
    var btn=document.getElementById('backupSystemBtn');
    var statusArea=document.getElementById('backupStatusArea');
    if (!btn) return;
    var orig=btn.innerHTML;
    btn.disabled=true;
    btn.innerHTML='<span class="spinner-border spinner-border-sm me-1"></span> Creating Backup...';
    if (statusArea) { statusArea.style.display='block'; statusArea.innerHTML='<span class="text-muted">Preparing backup, please wait...</span>'; }
    fetch(APP.BACKEND + 'settings_api.php?action=backup', {
        // POST, not GET: creating a backup is a state-changing operation, so
        // settings_api.php requires POST + a CSRF token. The fetch interceptor
        // in js/core/utils.js attaches X-CSRF-Token automatically for POST.
        // The ZIP is still consumed as a blob below, so the download is
        // unaffected by the method change.
        method:'POST',
        credentials:'include'
    }).then(function(response){
        if (!response.ok) {
            return response.json().then(function(data){
                throw new Error(data.message || 'Backup failed with status '+response.status);
            }).catch(function(){
                throw new Error('Backup failed with status '+response.status);
            });
        }
        var disp=response.headers.get('Content-Disposition') || '';
        var filename='AttendSync_Backup.zip';
        var match=disp.match(/filename="?([^"]+)"?/);
        if (match) filename=match[1];
        // Check if response is JSON error (when backup fails it returns JSON, not ZIP)
        var ctype=response.headers.get('Content-Type') || '';
        if (ctype.indexOf('application/json')!==-1) {
            return response.json().then(function(data){ throw new Error(data.message||'Backup failed'); });
        }
        return response.blob().then(function(blob){ return {blob:blob, filename:filename}; });
    }).then(function(result){
        if (!result || !result.blob) throw new Error('Invalid backup response');
        var url=window.URL.createObjectURL(result.blob);
        var a=document.createElement('a');
        a.href=url;
        a.download=result.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        btn.disabled=false; btn.innerHTML=orig;
        if (statusArea) statusArea.innerHTML='<span style="color:#16a34a;"><i class="bi bi-check-circle me-1"></i> Backup downloaded: '+result.filename+' ('+(result.blob.size/1024/1024).toFixed(2)+' MB)</span>';
        showSettingsNotification(' Backup downloaded: '+result.filename, 'success');
    }).catch(function(e){
        btn.disabled=false; btn.innerHTML=orig;
        if (statusArea) statusArea.innerHTML='<span style="color:#dc2626;"><i class="bi bi-exclamation-triangle me-1"></i> Backup failed: '+e.message+'</span>';
        showSettingsNotification(' Backup failed: '+e.message, 'error');
    });
}

// Patch initAdminSettings to also init clear feature
var _origInitAdminSettings = initAdminSettings;
initAdminSettings = function() {
    _origInitAdminSettings();
    setTimeout(initClearStudentData, 500);
};

// ============================================
// SCHOOL CALENDAR VERIFICATION
// ============================================
// Automatic absence marking stays OFF until the official calendar is imported
// and verified here. All requests go to the native API; the fetch interceptor
// attaches X-CSRF-Token automatically.
function loadCalendarStatus() {
    var ids = ['calVerifyBadge','calStatusText','calVerifiedAt','calVerifiedBy','calVerifiedNote',
               'calTodayDate','calTodayType','calTodayAuthorized','calTodayReason','calStatusMessage'];
    var el = function(id){ return document.getElementById(id); };

    fetch('/api/calendar/status', { credentials: 'include' })
        .then(function(r){ return r.json(); })
        .then(function(res){
            if (!res || res.success === false || !res.data) return;
            var d = res.data;
            var badge = el('calVerifyBadge');
            var msg = el('calStatusMessage');
            var verified = !!d.verified;

            if (badge) {
                badge.textContent = verified ? 'VERIFIED' : 'UNVERIFIED';
                badge.className = 'badge ' + (verified ? 'bg-success' : 'bg-danger');
            }
            if (msg) {
                msg.className = 'alert small ' + (verified ? 'alert-success' : 'alert-warning');
                msg.innerHTML = verified
                    ? '<strong><i class="bi bi-shield-check me-1"></i> Attendance processing is armed.</strong><br>The verified calendar is the authority for absence marking. Unauthorized dates (weekends, holidays, suspended classes) will still never be marked.'
                    : '<strong><i class="bi bi-exclamation-triangle me-1"></i> Attendance processing is disabled.</strong><br>Import the official school calendar below, or press <em>Mark Calendar Verified</em> after confirming the existing rows are official. Unauthorized dates will never be marked Absent.';
            }
            var set = function(id, v){ var e = el(id); if (e) e.textContent = (v === null || v === undefined || v === '') ? '—' : String(v); };
            set('calStatusText', verified ? 'verified' : 'unverified');
            set('calVerifiedAt', d.verified_at ? new Date(d.verified_at).toLocaleString() : '—');
            set('calVerifiedBy', d.verified_by ? ('user #' + d.verified_by) : '—');
            set('calVerifiedNote', d.note);
            var t = d.today || {};
            set('calTodayDate', t.date);
            set('calTodayType', t.day_type || 'no_calendar_entry');
            set('calTodayAuthorized', t.authorized ? 'yes' : 'no');
            set('calTodayReason', t.authorization_reason);
            return d;
        })
        .catch(function(e){
            var msg = el('calStatusMessage');
            if (msg) { msg.className = 'alert alert-danger small'; msg.innerHTML = '<strong>Calendar status unavailable.</strong> ' + (e && e.message ? e.message : ''); }
        });
}

function parseCalendarImportText(text) {
    var rows = [];
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line || line.charAt(0) === '#') continue;
        var parts = line.split(',');
        var date = (parts[0] || '').trim();
        var dayType = (parts[1] || '').trim();
        var notes = parts.slice(2).join(',').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Line ' + (i+1) + ': invalid date "' + date + '" (expected YYYY-MM-DD).' };
        if (['school_day','makeup_class','weekend','holiday','suspended','no_classes'].indexOf(dayType) === -1) {
            return { error: 'Line ' + (i+1) + ': invalid day_type "' + dayType + '".' };
        }
        rows.push({ date: date, day_type: dayType, notes: notes || null });
    }
    if (!rows.length) return { error: 'Nothing to import — paste at least one YYYY-MM-DD,day_type,notes line.' };
    return { rows: rows };
}

function importCalendarFromUI() {
    var ta = document.getElementById('calImportText');
    var parsed = parseCalendarImportText(ta && ta.value);
    if (parsed.error) { showSettingsNotification(parsed.error, 'error'); return; }

    var btn = document.getElementById('calImportBtn');
    if (btn) btn.disabled = true;
    // Import NEVER verifies the calendar. It upserts the rows and clears
    // verification (fail closed). A separate, explicit Verify step — with an
    // official-source note — is required before absence marking can run.
    fetch('/api/calendar/import', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: parsed.rows, verified: false })
    })
    .then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }); })
    .then(function(out) {
        if (btn) btn.disabled = false;
        if (!out.data || out.data.success === false) {
            showSettingsNotification((out.data && (out.data.message || out.data.error)) || 'Import failed', 'error');
            return;
        }
        showSettingsNotification('Imported ' + (out.data.data && out.data.data.imported) + ' rows. Verification cleared — review the calendar, then press "Mark Calendar Verified".', 'warning');
        if (ta) ta.value = '';
        loadCalendarStatus();
    })
    .catch(function(e){
        if (btn) btn.disabled = false;
        showSettingsNotification('Import failed: ' + (e && e.message ? e.message : e), 'error');
    });
}

function verifyCalendarFromUI() {
    var el = document.getElementById('calVerifyNote');
    var note = (el && el.value ? el.value : '').trim();
    if (!note) { showSettingsNotification('A note stating the official source is required to verify.', 'error'); return; }

    var btn = document.getElementById('calVerifyBtn');
    if (btn) btn.disabled = true;
    fetch('/api/calendar/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note })
    })
    .then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }); })
    .then(function(out) {
        if (btn) btn.disabled = false;
        if (!out.data || out.data.success === false) {
            showSettingsNotification((out.data && out.data.message) || 'Verification failed', 'error');
            return;
        }
        var noteEl = document.getElementById('calVerifyNote');
        if (noteEl) noteEl.value = '';
        showSettingsNotification('Calendar marked as verified — absence marking is armed.', 'success');
        loadCalendarStatus();
    })
    .catch(function(e){
        if (btn) btn.disabled = false;
        showSettingsNotification('Verification failed: ' + (e && e.message ? e.message : e), 'error');
    });
}

function unverifyCalendarFromUI() {
    var el = document.getElementById('calVerifyNote');
    var note = (el && el.value ? el.value : '').trim();

    var btn = document.getElementById('calUnverifyBtn');
    if (btn) btn.disabled = true;
    fetch('/api/calendar/unverify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note })
    })
    .then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }); })
    .then(function(out) {
        if (btn) btn.disabled = false;
        showSettingsNotification('Absence marking paused.', 'warning');
        loadCalendarStatus();
    })
    .catch(function(e){
        if (btn) btn.disabled = false;
        showSettingsNotification('Could not pause: ' + (e && e.message ? e.message : e), 'error');
    });
}

function initCalendarVerification() {
    var refresh = document.getElementById('calRefreshBtn');
    if (refresh) refresh.addEventListener('click', loadCalendarStatus);
    var imp = document.getElementById('calImportBtn');
    if (imp) imp.addEventListener('click', importCalendarFromUI);
    var ver = document.getElementById('calVerifyBtn');
    if (ver) ver.addEventListener('click', verifyCalendarFromUI);
    var unv = document.getElementById('calUnverifyBtn');
    if (unv) unv.addEventListener('click', unverifyCalendarFromUI);
    loadCalendarStatus();
}

// ============================================
// ATTENDANCE AUTOMATION PANEL
// ============================================
// Master control for automatic absence processing + guardian notifications.
// Cron always runs; these switches decide what it does. The source of truth
// is the server (settings table) — the browser never holds the authoritative
// state. Every mutation requires an Admin session and a confirmation modal.

var pendingAutomationToggle = null;

function manilaMinutesOfDay() {
    try {
        var str = new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' });
        var d = new Date(str);
        return d.getHours() * 60 + d.getMinutes();
    } catch (e) {
        var d2 = new Date();
        return d2.getHours() * 60 + d2.getMinutes();
    }
}
function cutoffMinutes() {
    var s = (window.adminSettingsData && window.adminSettingsData.time_in_end) || '08:00';
    var parts = String(s).split(':');
    return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
}
function isTodayCutoffPassed() { return manilaMinutesOfDay() >= cutoffMinutes(); }

function bindAutomationToggleButtons() {
    var onAbs = document.getElementById('attAutoAbsenceEnableBtn');
    var offAbs = document.getElementById('attAutoAbsenceDisableBtn');
    var onNotif = document.getElementById('attAutoNotifyEnableBtn');
    var offNotif = document.getElementById('attAutoNotifyDisableBtn');

    if (onAbs) onAbs.addEventListener('click', function(){ askAttendanceAutomationToggle('absence_automation_enabled', '1'); });
    if (offAbs) offAbs.addEventListener('click', function(){ askAttendanceAutomationToggle('absence_automation_enabled', '0'); });
    if (onNotif) onNotif.addEventListener('click', function(){ askAttendanceAutomationToggle('absence_notifications_enabled', '1'); });
    if (offNotif) offNotif.addEventListener('click', function(){ askAttendanceAutomationToggle('absence_notifications_enabled', '0'); });
}

function askAttendanceAutomationToggle(key, value) {
    var on = String(value) === '1';
    var isAbsence = key === 'absence_automation_enabled';
    var isNotif = key === 'absence_notifications_enabled';
    var currentlyPassedCutoff = isAbsence && on && isTodayCutoffPassed();

    var title, body, acceptLabel, danger;
    if (isAbsence && on) {
        title = 'Enable automatic absence processing?';
        body = 'Cron will mark every active student without a valid scan for today as <strong>Absent</strong>, once today&apos;s Time-In cutoff has passed. '
             + 'Students with no scan at all will be marked every day. If the attendance window already closed for today, '
             + 'students already missed today will be marked on the next cron tick. This is the global switch — including future dates only.';
        acceptLabel = 'Enable absence processing';
        danger = true;
    } else if (isAbsence && !on) {
        title = 'Pause automatic absence processing?';
        body = 'Cron will continue to run (for calendar checks, time-out reminders, half-day conversion, etc.) but <strong>no Absent rows are created</strong> until you enable again.';
        acceptLabel = 'Pause absence processing';
        danger = false;
    } else if (isNotif && on) {
        title = 'Enable guardian notifications?';
        body = 'Guardians linked to students will receive the finalized <strong>Absent</strong> or <strong>Half-Day</strong> notification for those marked today. Notifications are finalized — not sent at 08:00 morning cutoff.';
        acceptLabel = 'Enable guardian notifications';
        danger = true;
    } else {
        title = 'Pause guardian notifications?';
        body = 'Cron will not send Absent or Half-Day messages to guardians until you enable again. Absence rows are still created if automation is enabled.';
        acceptLabel = 'Pause guardian notifications';
        danger = false;
    }

    var modalBody = document.getElementById('attAutoConfirmBody');
    if (modalBody) modalBody.innerHTML = body;
    var titleEl = document.getElementById('attAutoConfirmTitle');
    if (titleEl) titleEl.textContent = title;
    var warn = document.getElementById('attAutoConfirmWarn');
    if (warn && currentlyPassedCutoff) {
        warn.innerHTML = '<i class="bi bi-exclamation-triangle me-1"></i><strong>Today&apos;s cutoff has passed.</strong> Students already unscanned today will be marked Absent on the very next tick — this affects today.';
        warn.style.display = '';
    } else if (warn) {
        warn.style.display = 'none';
    }
    var icon = document.getElementById('attAutoConfirmIcon');
    if (icon) icon.className = 'bi ' + (on && danger ? 'bi-exclamation-triangle-fill' : 'bi-info-circle') + ' me-2';
    var accept = document.getElementById('attAutoConfirmAcceptBtn');
    var acceptLabelEl = document.getElementById('attAutoConfirmAcceptLabel');
    if (acceptLabelEl) acceptLabelEl.textContent = acceptLabel;
    if (accept) accept.className = 'btn btn-sm ' + (danger && on ? 'btn-danger' : 'btn-primary');

    pendingAutomationToggle = { key: key, value: String(value) };
    try {
        var modal = new bootstrap.Modal(document.getElementById('attAutoConfirmModal'));
        modal.show();
    } catch (e) {
        console.error('attendance automation modal failed', e);
        commitAttendanceAutomationToggle();
    }
}

function commitAttendanceAutomationToggle() {
    if (!pendingAutomationToggle) return;
    var payload = {};
    payload[pendingAutomationToggle.key] = pendingAutomationToggle.value;
    var btns = ['attAutoAbsenceEnableBtn','attAutoAbsenceDisableBtn','attAutoNotifyEnableBtn','attAutoNotifyDisableBtn'];
    btns.forEach(function(id){ var b = document.getElementById(id); if (b) b.disabled = true; });
    fetch('/api/automation/toggle', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
        .then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }); })
        .then(function(out) {
            btns.forEach(function(id){ var b = document.getElementById(id); if (b) b.disabled = false; });
            if (!out.data || out.data.success === false) {
                showSettingsNotification((out.data && (out.data.message || out.data.error)) || 'Failed to save automation switch.', 'error');
                return;
            }
            try { var m = bootstrap.Modal.getInstance(document.getElementById('attAutoConfirmModal')); if (m) m.hide(); } catch (e) {}
            showSettingsNotification('Attendance automation settings updated.', 'success');
            refreshAttendanceAutomationPanel();
        })
        .catch(function(e) {
            btns.forEach(function(id){ var b = document.getElementById(id); if (b) b.disabled = false; });
            showSettingsNotification('Toggle failed: ' + (e && e.message ? e.message : e), 'error');
        });
}

function refreshAttendanceAutomationPanel() {
    fetch('/api/automation/status', { credentials: 'include' })
        .then(function(r){ return r.json(); })
        .then(function(res) {
            var el = function(id){ return document.getElementById(id); };
            var d = (res && res.success && res.data) ? res.data : null;

            var badge = el('attAutoCronBadge');
            var absBadge = el('attAutoAbsenceBadge');
            var notifBadge = el('attAutoNotifyBadge');
            var alert = el('attAutoAlert');
            var cutoff = el('attAutoCutoff');
            var t = window.adminSettingsData && window.adminSettingsData.time_in_end;
            if (cutoff) cutoff.textContent = t ? String(t) : (d && d.absence_processing && d.today ? '08:00' : '08:00');

            var absEnabled = !!(d && d.absence_processing && d.absence_processing.absence_automation_enabled);
            var notifEnabled = !!(d && d.absence_processing && d.absence_processing.absence_notifications_enabled);
            var calStatus = d && d.absence_processing ? String(d.absence_processing.calendar_status || 'unverified') : 'unverified';
            var today = d && d.absence_processing ? (d.absence_processing.today || {}).date : null;
            var dayType = d && d.absence_processing ? (d.absence_processing.today || {}).day_type : null;
            var lastRun = d && d.last_run ? d.last_run : null;
            var lastError = d ? d.last_error : null;
            var hb = d && d.heartbeat ? d.heartbeat : { ok: false, age_seconds: null, at: null };

            if (badge) {
                badge.textContent = 'CRON ACTIVE';
                badge.className = 'badge bg-success';
            }

            // Badges
            if (absBadge) {
                absBadge.textContent = absEnabled ? 'ENABLED' : 'DISABLED';
                absBadge.className = 'badge ' + (absEnabled ? 'bg-success' : 'bg-secondary');
            }
            if (notifBadge) {
                notifBadge.textContent = notifEnabled ? 'ENABLED' : 'DISABLED';
                notifBadge.className = 'badge ' + (notifEnabled ? 'bg-success' : 'bg-secondary');
            }
            // Enable/disable buttons match state
            setBtnDisabled('attAutoAbsenceEnableBtn', absEnabled);
            setBtnDisabled('attAutoAbsenceDisableBtn', !absEnabled);
            setBtnDisabled('attAutoNotifyEnableBtn', notifEnabled);
            setBtnDisabled('attAutoNotifyDisableBtn', !notifEnabled);

            // Main alert
            if (alert) {
                if (absEnabled && notifEnabled) {
                    alert.className = 'alert alert-success small';
                    alert.innerHTML = '<i class="bi bi-shield-check me-1"></i><strong>Automation is ON.</strong> Cron will mark unscanned students Absent after the Time-In cutoff and guardians will receive the finalized notification.';
                } else if (absEnabled && !notifEnabled) {
                    alert.className = 'alert alert-warning small';
                    alert.innerHTML = '<i class="bi bi-megaphone me-1"></i><strong>Absent marking ON, guardian notifications OFF.</strong> Cron marks eligible students Absent after the cutoff. No guardian message is sent.';
                } else if (!absEnabled && notifEnabled) {
                    alert.className = 'alert alert-warning small';
                    alert.innerHTML = '<i class="bi bi-pause-circle me-1"></i><strong>Absent marking PAUSED, notifications armed.</strong> Cron will run, but no Absent rows are created. If you enable absence processing later, notifications will fire.';
                } else {
                    alert.className = 'alert alert-secondary small';
                    alert.innerHTML = '<i class="bi bi-pause-circle me-1"></i><strong>Automation fully paused.</strong> Cron still runs and checks are still performed; no Absent rows and no guardian notifications.';
                }
            }

            // Monitoring rows
            setText('attAutoCalendar', (calStatus === 'verified') ? 'verified' : 'unverified');
            setText('attAutoLastRun', lastRun && lastRun.at ? new Date(lastRun.at).toLocaleString() : 'never run since deploy');
            setText('attAutoEvaluated', lastRun && lastRun.evaluated != null ? String(lastRun.evaluated) : '—');
            setText('attAutoMarked', lastRun && lastRun.marked_absent != null ? String(lastRun.marked_absent) : '—');
            setText('attAutoHalfDay', lastRun && lastRun.half_day != null ? String(lastRun.half_day) : '—');
            setText('attAutoSent', lastRun && lastRun.notifications ? String(lastRun.notifications.sent || 0) : '—');
            setText('attAutoLastErrors', lastRun && lastRun.errors != null ? String(lastRun.errors) : '0');
            setText('attAutoLastError', lastError ? String(lastError).slice(0, 200) : 'none');
            var usage = (d && d.usage) ? d.usage : null;
            var usageText;
            if (usage && usage.today != null) usageText = (Number(usage.today).toLocaleString() + ' rows (app estimate)');
            else if (usage && usage.source === 'provider-authoritative') usageText = 'see Cloudflare dashboard (provider-authoritative)';
            else usageText = '—';
            setText('attAutoUsage', usageText);
            var kinds = (usage && usage.byKind) ? usage.byKind : null;
            var kindsText = '';
            if (kinds) {
                var parts = [];
                var labels = { cron: 'cron', dashboard: 'dashboard', login: 'login', scanner: 'scanner', report: 'reports/SF2/SF4', handover: 'handover', other: 'other' };
                Object.keys(labels).forEach(function(k){ if (Number(kinds[k] || 0) > 0) parts.push(labels[k] + ': ' + Number(kinds[k]).toLocaleString()); });
                kindsText = parts.length ? ('Breakdown (est.): ' + parts.join(' · ')) : 'Breakdown (est.): no instrumented rows yet today';
            } else kindsText = 'Breakdown (est.): unavailable';
            var derr = (usage && usage.login_d1_errors != null) ? Number(usage.login_d1_errors) : null;
            if (derr && derr > 0) kindsText += ' | Login D1 errors today: ' + derr;
            var psb = usage && usage.provider_since_boot ? usage.provider_since_boot : null;
            if (psb && psb.rows_read != null) {
                kindsText += ' | Provider D1 meta (since boot): reads ' + Number(psb.rows_read).toLocaleString() + ' · writes ' + Number(psb.rows_written).toLocaleString();
            } else if (psb) {
                kindsText += ' | Provider D1 meta: unavailable in this runtime';
            }
            setText('attAutoUsageKinds', kindsText);
            setText('attAutoToday', today ? String(today) : '—');
            setText('attAutoDayType', dayType ? String(dayType) : 'unknown');
            if (hb) {
                var hbText = hb.at
                  ? (hb.ok ? 'alive (' + String(Math.max(0, parseInt(hb.age_seconds || 0, 10))) + 's ago)' : 'stale')
                  : 'never';
                setText('attAutoHeartbeat', hbText);
            }
        })
        .catch(function(){});
}

function setBtnDisabled(id, disabled) { var b = document.getElementById(id); if (b) b.disabled = !!disabled; }
function setText(id, v) { var e = document.getElementById(id); if (e) e.textContent = (v === null || v === undefined) ? '—' : String(v); }

function initAttendanceAutomation() {
    bindAutomationToggleButtons();
    var accept = document.getElementById('attAutoConfirmAcceptBtn');
    if (accept) accept.addEventListener('click', commitAttendanceAutomationToggle);
    refreshAttendanceAutomationPanel();
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.initAdminSettings = initAdminSettings;
window.setupSettingsTabs = setupSettingsTabs;
window.loadAdminSettings = loadAdminSettings;
window.populateSettings = populateSettings;
window.showLoadingState = showLoadingState;
window.setupAdminSettingsEvents = setupAdminSettingsEvents;
window.saveQRSettings = saveQRSettings;
window.saveSchoolInfo = saveSchoolInfo;
window.saveTelegramMessages = saveTelegramMessages;
window.saveSystemPreferences = saveSystemPreferences;
window.saveUserSettings = saveUserSettings;
window.saveSettings = saveSettings;
window.showSettingsNotification = showSettingsNotification;
window.setupTimePickerValidation = setupTimePickerValidation;
window.validateTimeInput = validateTimeInput;
window.toggleDefaultPasswordVisibility = toggleDefaultPasswordVisibility;
window.previewClearStudentData = previewClearStudentData;
window.showClearWarningModal = showClearWarningModal;
window.executeClearStudentData = executeClearStudentData;
window.triggerSystemBackup = triggerSystemBackup;
window.initClearStudentData = initClearStudentData;
window.initCalendarVerification = initCalendarVerification;
window.initAttendanceAutomation = initAttendanceAutomation;
window.refreshAttendanceAutomationPanel = refreshAttendanceAutomationPanel;
window.loadCalendarStatus = loadCalendarStatus;

console.log(' Admin Settings orchestrator loaded successfully!');