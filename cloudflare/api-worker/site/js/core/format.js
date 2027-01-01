// ============================================
// CORE FORMATTING UTILITIES
// ============================================

/**
 * Format student name in "Lastname, Firstname M." format
 * 
 * @param {Object|string} student - Student object or student data
 * @param {string} student.first_name - First name
 * @param {string} student.middle_name - Middle name (optional)
 * @param {string} student.last_name - Last name
 * @param {string} student.full_name - Full name (fallback)
 * @param {string} name - Direct name string (fallback)
 * @returns {string} Formatted name: "Lastname, Firstname M." or "Lastname, Firstname"
 */
function formatStudentName(student) {
    // If student is a string, return as-is
    if (typeof student === 'string') {
        return student;
    }
    
    // If student is null or undefined
    if (!student) {
        return 'Unknown';
    }
    
    // Extract name parts
    const firstName = student.first_name || '';
    const middleName = student.middle_name || '';
    const lastName = student.last_name || '';
    
    // If we have structured data
    if (lastName && firstName) {
        // Format: Lastname, Firstname M.
        let formatted = lastName + ', ' + firstName;
        
        // Add middle initial if exists
        if (middleName && middleName.length > 0) {
            const initial = middleName.charAt(0).toUpperCase();
            formatted += ' ' + initial + '.';
        }
        
        return formatted;
    }
    
    // Fallback: use full_name if available
    if (student.full_name) {
        return student.full_name;
    }
    
    // Last resort
    return 'Unknown';
}

/**
 * Get student's last name for sorting
 * 
 * @param {Object} student - Student object
 * @returns {string} Last name
 */
function getStudentLastName(student) {
    if (!student) return '';
    return student.last_name || '';
}

/**
 * Get student's first name
 * 
 * @param {Object} student - Student object
 * @returns {string} First name
 */
function getStudentFirstName(student) {
    if (!student) return '';
    return student.first_name || '';
}

/**
 * Get student's middle initial (with period)
 * 
 * @param {Object} student - Student object
 * @returns {string} Middle initial with period, or empty string
 */
function getStudentMiddleInitial(student) {
    if (!student) return '';
    const middle = student.middle_name || '';
    if (middle.length > 0) {
        return middle.charAt(0).toUpperCase() + '.';
    }
    return '';
}

/**
 * Get display name for dropdowns and quick displays
 * Uses "Lastname, Firstname" format
 * 
 * @param {Object} student - Student object
 * @returns {string} Display name
 */
function getStudentDisplayName(student) {
    if (!student) return 'Unknown';
    
    // Try structured format first
    const firstName = student.first_name || '';
    const lastName = student.last_name || '';
    
    if (lastName && firstName) {
        return lastName + ', ' + firstName;
    }
    
    // Fallback to full_name
    if (student.full_name) {
        return student.full_name;
    }
    
    return 'Unknown';
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.formatStudentName = formatStudentName;
window.getStudentLastName = getStudentLastName;
window.getStudentFirstName = getStudentFirstName;
window.getStudentMiddleInitial = getStudentMiddleInitial;
window.getStudentDisplayName = getStudentDisplayName;

console.log(' Core formatting utilities loaded');