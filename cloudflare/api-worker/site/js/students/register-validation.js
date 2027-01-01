// ============================================
// VALIDATION FUNCTIONS (UPDATED)
// ============================================

/**
 * Validate School ID format
 * ACCEPTS: ASNHS-2026-0001, SID-2026-0001, numbers only
 * UPDATED: Now accepts any school prefix (2-6 letters)
 */
function validateSchoolId(value) {
    var patterns = [
        // Updated: Accept any school prefix (ASNHS, SID, etc.)
        /^[A-Z]{2,6}-\d{4}-\d{4,6}$/i,
        // Also accept numeric only (legacy)
        /^\d+$/
    ];
    return patterns.some(function(pattern) { return pattern.test(value.trim()); });
}

function validatePhoneNumber(value) {
    var cleaned = value.replace(/[\s\-()]/g, '');
    return /^\+?\d{10,13}$/.test(cleaned);
}

/**
 * Validate Name format
 * UPDATED: Now allows periods (.) for initials like "W.", "M.", etc.
 * Also allows letters, spaces, hyphens, apostrophes
 */
function validateName(value) {
    return /^[a-zA-Z\s\-\.']+$/.test(value.trim());
}

function validateAddress(value) {
    return /^[a-zA-Z0-9\s\-.,/#]+$/.test(value.trim());
}

/**
 * Validate section - only check that it's non-empty
 * No A/B validation, no regex whitelist
 */
function validateSection(value) {
    return value !== undefined && value !== null && value.trim() !== '';
}

function getValidationError(fieldName, value) {
    switch(fieldName) {
        case 'school_id':
            if (!validateSchoolId(value)) {
                return 'School ID must be in format: ASNHS-2026-0001 or numbers only';
            }
            break;
        case 'first_name':
        case 'middle_name':
        case 'last_name':
        case 'guardian_name':
        case 'father_name':
        case 'mother_name':
            if (value && !validateName(value)) {
                return 'Name should contain only letters, spaces, hyphens, apostrophes, and periods (for initials)';
            }
            break;
        case 'guardian_contact':
            if (!validatePhoneNumber(value)) {
                return 'Please enter a valid phone number (e.g., 09123456789 or +639123456789)';
            }
            break;
        case 'address':
            if (value && !validateAddress(value)) {
                return 'Address contains invalid characters';
            }
            break;
        case 'section':
            if (!validateSection(value)) {
                return 'Please enter a valid section';
            }
            break;
    }
    return null;
}

// showNotification: canonical implementation lives in js/core/ui.js (single owner).

// ============================================
// EXPOSE REGISTRATION VALIDATION FUNCTIONS
// ============================================

AttendSync.Students.registration.validation.validateSchoolId = validateSchoolId;
AttendSync.Students.registration.validation.validatePhoneNumber = validatePhoneNumber;
AttendSync.Students.registration.validation.validateName = validateName;
AttendSync.Students.registration.validation.validateAddress = validateAddress;
AttendSync.Students.registration.validation.validateSection = validateSection;
AttendSync.Students.registration.validation.getValidationError = getValidationError;

// Legacy global compatibility for inline HTML
window.validateSchoolId = validateSchoolId;
window.validatePhoneNumber = validatePhoneNumber;
window.validateName = validateName;
window.validateAddress = validateAddress;
window.validateSection = validateSection;
window.getValidationError = getValidationError;

console.log('? register-validation.js loaded');
