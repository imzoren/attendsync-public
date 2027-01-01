/**
 * AttendSync - Data Module
 * Provides real data from backend APIs instead of hardcoded data
 */

// ============================================
// CONSTANTS
// ============================================

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_ABBR = ['S', 'M', 'T', 'W', 'TH', 'F', 'S'];

// ============================================
// USER AUTHENTICATION & ROLE
// ============================================

/**
 * Get current user from sessionStorage
 */
function getCurrentUser() {
    const userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            return JSON.parse(userData);
        } catch (e) {
            console.error('Error parsing user data:', e);
            return null;
        }
    }
    return null;
}

/**
 * Get user role
 */
function getUserRole() {
    const user = getCurrentUser();
    return user ? user.role : 'Teacher';
}

/**
 * Check if user is Teacher
 */
function isTeacher() {
    return getUserRole() === 'Teacher';
}

/**
 * Check if user is Administrator
 */
function isAdmin() {
    return getUserRole() === 'Administrator';
}

// ============================================
// DASHBOARD STATISTICS
// ============================================

/**
 * Fetch dashboard statistics based on user role
 * Admin: All students | Teacher: Filtered by grade & section
 */
function fetchDashboardStats() {
    return new Promise((resolve, reject) => {
        const user = getCurrentUser();
        let url = APP.BACKEND + 'attendance_stats.php';
        
        // If teacher, add grade and section filters
        if (user && user.role === 'Teacher' && user.grade && user.section) {
            url += `?grade=${encodeURIComponent(user.grade)}&section=${encodeURIComponent(user.section)}`;
        }
        
        fetch(url, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data);
                } else {
                    reject(data.message || 'Failed to fetch dashboard stats');
                }
            })
            .catch(error => {
                console.error('Error fetching dashboard stats:', error);
                reject(error);
            });
    });
}

/**
 * Fetch student counts (for dashboard cards)
 */
function fetchStudentCounts() {
    return new Promise((resolve, reject) => {
        const user = getCurrentUser();
        let url = APP.BACKEND + 'students.php';
        
        // If teacher, add grade and section filters for count
        if (user && user.role === 'Teacher' && user.grade && user.section) {
            url += `?action=get_count&grade=${encodeURIComponent(user.grade)}&section=${encodeURIComponent(user.section)}`;
        } else {
            url += '?action=get_count';
        }
        
        fetch(url, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data || { total: 0 });
                } else {
                    reject(data.message || 'Failed to fetch student counts');
                }
            })
            .catch(error => {
                console.error('Error fetching student counts:', error);
                reject(error);
            });
    });
}

// ============================================
// ATTENDANCE DATA FUNCTIONS
// ============================================

/**
 * Fetch attendance for a specific date range
 */
function fetchAttendanceByDateRange(startDate, endDate, grade = null, section = null) {
    return new Promise((resolve, reject) => {
        const user = getCurrentUser();
        let url = APP.BACKEND + `attendance_api.php?action=get_range&start=${startDate}&end=${endDate}`;
        
        // If teacher and no grade/section provided, use teacher's assigned class
        if (!grade && user && user.role === 'Teacher') {
            grade = user.grade || '';
            section = user.section || '';
        }
        
        if (grade) url += `&grade=${encodeURIComponent(grade)}`;
        if (section) url += `&section=${encodeURIComponent(section)}`;
        
        fetch(url, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data || []);
                } else {
                    reject(data.message || 'Failed to fetch attendance data');
                }
            })
            .catch(error => {
                console.error('Error fetching attendance data:', error);
                reject(error);
            });
    });
}

/**
 * Fetch today's attendance summary
 */
function fetchTodayAttendance() {
    return new Promise((resolve, reject) => {
        const user = getCurrentUser();
        let url = APP.BACKEND + 'attendance_stats.php';
        
        // If teacher, add filters
        if (user && user.role === 'Teacher' && user.grade && user.section) {
            url += `?grade=${encodeURIComponent(user.grade)}&section=${encodeURIComponent(user.section)}`;
        }
        
        fetch(url, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data || {});
                } else {
                    reject(data.message || 'Failed to fetch today\'s attendance');
                }
            })
            .catch(error => {
                console.error('Error fetching today\'s attendance:', error);
                reject(error);
            });
    });
}

// ============================================
// STUDENT DATA FUNCTIONS
// ============================================

/**
 * Fetch students with optional filters
 */
function fetchStudents(filters = {}) {
    return new Promise((resolve, reject) => {
        const user = getCurrentUser();
        let url = APP.BACKEND + 'students.php?';
        const params = [];
        
        // If teacher, force grade and section from user data
        if (user && user.role === 'Teacher') {
            filters.grade = user.grade || '';
            filters.section = user.section || '';
        }
        
        if (filters.grade) params.push(`grade=${encodeURIComponent(filters.grade)}`);
        if (filters.section) params.push(`section=${encodeURIComponent(filters.section)}`);
        if (filters.limit) params.push(`limit=${filters.limit}`);
        if (filters.page) params.push(`page=${filters.page}`);
        if (filters.search) params.push(`search=${encodeURIComponent(filters.search)}`);
        
        url += params.join('&');
        
        fetch(url, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data || []);
                } else {
                    reject(data.message || 'Failed to fetch students');
                }
            })
            .catch(error => {
                console.error('Error fetching students:', error);
                reject(error);
            });
    });
}

/**
 * Get student by ID
 */
function fetchStudentById(id) {
    return new Promise((resolve, reject) => {
        fetch(APP.BACKEND + `student_api.php?action=get&id=${id}`, { credentials: 'include' })
            .then(response => {
                if (!response.ok) throw new Error('HTTP error: ' + response.status);
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    resolve(data.data || null);
                } else {
                    reject(data.message || 'Student not found');
                }
            })
            .catch(error => {
                console.error('Error fetching student:', error);
                reject(error);
            });
    });
}

// ============================================
// DASHBOARD COMPOSITE FUNCTIONS
// ============================================

/**
 * Get complete dashboard data in one call
 * Returns: { stats, students, attendance }
 */
function fetchDashboardData() {
    return new Promise((resolve, reject) => {
        Promise.all([
            fetchDashboardStats(),
            fetchStudentCounts(),
            fetchTodayAttendance()
        ])
        .then(([stats, counts, attendance]) => {
            resolve({
                stats: stats || {},
                counts: counts || {},
                attendance: attendance || {},
                user: getCurrentUser()
            });
        })
        .catch(error => {
            console.error('Error fetching dashboard data:', error);
            reject(error);
        });
    });
}

// ============================================
// EXPORT FUNCTIONS
// ============================================

window.getCurrentUser = getCurrentUser;
window.getUserRole = getUserRole;
window.isTeacher = isTeacher;
window.isAdmin = isAdmin;
window.fetchDashboardStats = fetchDashboardStats;
window.fetchStudentCounts = fetchStudentCounts;
window.fetchAttendanceByDateRange = fetchAttendanceByDateRange;
window.fetchTodayAttendance = fetchTodayAttendance;
window.fetchStudents = fetchStudents;
window.fetchStudentById = fetchStudentById;
window.fetchDashboardData = fetchDashboardData;