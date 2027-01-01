/**
 * AttendSync - Reports Core Module & Orchestrator
 *
 * v2.0 - Converted to Tab-based Navigation
 * - Added switchReportsTab() for tab switching
 * - Removed toggleTeacherRequests() dependency (now handled by tabs)
 * - Preserved all existing functionality
 */

// ============================================
// VARIABLES
// ============================================

let reportsData = [];
let reportsCurrentPage = 1;
let reportsTotalPages = 1;
let reportsTotalItems = 0;
const reportsItemsPerPage = 20;
let reportsCurrentFilter = 'all';
let currentSelectedGrade = 'all';
let currentReportsTab = 'attendance';

// Search and Date Filter Variables
let requestGradeFilter = 'all';
let requestStatusFilter = 'all';
let requestDateFilter = 'all'; // 'all', 'today', 'week', 'month', 'old'
let requestSearchTerm = '';

// ============================================
// GET USER ROLE & DATA
// ============================================

function getReportsUserRole() {
    try {
        const userData = sessionStorage.getItem('currentUser');
        if (userData) {
            const user = JSON.parse(userData);
            return user.role || 'Teacher';
        }
    } catch (e) {
        console.error('Error reading user role:', e);
    }
    return 'Teacher';
}

// getCurrentUser(): canonical implementation lives in js/core/data.js

function getTeacherGrade() {
    const user = getCurrentUser();
    if (user && user.role === 'Teacher') {
        return user.grade || null;
    }
    return null;
}

function getTeacherSection() {
    const user = getCurrentUser();
    if (user && user.role === 'Teacher') {
        return user.section || null;
    }
    return null;
}

function getTeacherFullName() {
    const user = getCurrentUser();
    if (user) {
        return `${user.first_name || ''} ${user.last_name || ''}`.trim() || 'Teacher';
    }
    return 'Teacher';
}

// ============================================
// TOAST NOTIFICATION
// ============================================

function reportsShowNotification(message, type) {
    console.log(' Notification:', message, type);
    
    if (typeof window.showToast === 'function') {
        window.showToast(message, type);
        return;
    }
    if (typeof showToast === 'function') {
        showToast(message, type);
        return;
    }
    
    document.querySelectorAll('.reports-toast').forEach(el => el.remove());
    
    const toast = document.createElement('div');
    toast.className = `reports-toast toast-${type || 'info'}`;
    
    const icons = {
        success: '',
        info: '',
        warning: '',
        danger: ''
    };
    
    toast.innerHTML = `<span style="font-size:1.3rem;">${icons[type] || ''}</span> ${message}`;
    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add('toast-slide-out');
        setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, 350);
    }, 4000);
}

// ============================================
// TAB SWITCHING
// ============================================

function switchReportsTab(tab) {
    console.log('Switching to tab:', tab);
    
    currentReportsTab = tab;
    
    // Update tab buttons
    document.querySelectorAll('.reports-tab').forEach(btn => {
        const isActive = btn.dataset.tab === tab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    
    // Get elements
    const attendanceSection = document.getElementById('attendanceReportSection');
    const requestsSection = document.getElementById('teacherRequestsSection');
    const gradeTabs = document.getElementById('gradeTabsContainer');
    const sectionCards = document.getElementById('sectionCardsContainer');
    const teacherBadge = document.getElementById('teacherAdvisoryBadge');
    const titleEl = document.getElementById('reportsPageTitle');
    const subtitle = document.getElementById('reportsSubtitle');
    
    if (tab === 'requests') {
        // Show Teacher Requests
        if (attendanceSection) attendanceSection.style.display = 'none';
        if (requestsSection) requestsSection.style.display = 'block';
        if (gradeTabs) gradeTabs.style.display = 'none';
        if (sectionCards) sectionCards.style.display = 'none';
        if (teacherBadge) teacherBadge.style.display = 'none';
        if (titleEl) titleEl.textContent = 'Teacher Requests';
        if (subtitle) subtitle.innerHTML = 'Review and manage teacher requests from teachers';
        
        // Build the requests UI
        try {
            if (typeof buildReportsUI === 'function') {
                const userRole = getReportsUserRole();
                buildReportsUI(userRole);
            }
        } catch (e) {
            console.error('buildReportsUI error:', e);
        }
        
        // Verify reportsContent has content; if empty, force-rebuild
        var rc = document.getElementById('reportsContent');
        if (rc && rc.innerHTML.trim().length < 50) {
            rc.innerHTML = '<div id="reportsPagination" class="d-flex justify-content-between align-items-center mt-3"></div>';
            try { buildReportsUI(getReportsUserRole()); } catch(e) { console.error('fallback buildReportsUI failed:', e); }
        }
        
        // Load requests data
        if (typeof loadReportsData === 'function') {
            loadReportsData(1);
        }
        
        // Update stats badge
        if (typeof loadStats === 'function') {
            loadStats();
        }
        
    } else {
        // Show Attendance Reports
        if (attendanceSection) attendanceSection.style.display = 'block';
        if (requestsSection) requestsSection.style.display = 'none';
        
        const userRole = getReportsUserRole();
        if (userRole === 'Administrator') {
            if (gradeTabs) gradeTabs.style.display = 'block';
        }
        if (titleEl) titleEl.textContent = 'Attendance Reports';
        if (subtitle) {
            subtitle.innerHTML = 'View attendance organized by grade level';
        }
        
        // Generate report if not already shown
        if (typeof generateReport === 'function') {
            generateReport();
        }
    }
}

// ============================================
// INITIALIZE REPORTS PAGE
// ============================================

function initializeReportsPage() {
    console.log('Initializing Reports page...');
    
    try {
        const userRole = getReportsUserRole();
        
        // Build UI based on role
        if (typeof buildReportsUI === 'function') {
            buildReportsUI(userRole);
        }
        
        // Initialize UI
        if (typeof initReportsUI === 'function') {
            initReportsUI();
        }
        
        // Default to attendance tab
        switchReportsTab('attendance');
        
        console.log('Reports page initialized successfully');
    } catch (error) {
        console.error('Reports initialization error:', error);
        const container = document.getElementById('reportsContent');
        if (container) {
            container.innerHTML = `
                <div class="alert alert-danger">
                    <i class="bi bi-exclamation-triangle-fill me-2"></i>
                    Failed to initialize reports. Please refresh the page.
                    <br><small class="text-muted">Error: ${error.message}</small>
                </div>
            `;
        }
    }
}

// ============================================
// ATTENDANCE REPORT STATUS FILTER
// ============================================

function filterReportStatus(status) {
    console.log('filterReportStatus called with:', status);
    
    reportsCurrentFilter = status;
    
    // Update card active states
    document.querySelectorAll('.stat-card-reports').forEach(card => {
        card.classList.remove('active-filter');
    });
    
    // Highlight the clicked card
    const cards = document.querySelectorAll('.stat-card-reports');
    const filterMap = { 'all': 0, 'present': 1, 'late': 2, 'absent': 3, 'half_day': 4 };
    const idx = filterMap[status];
    if (typeof idx === 'number' && cards[idx]) {
        cards[idx].classList.add('active-filter');
    }
    
    // Get cached payload
    const payload = window._lastReportPayload;
    
    if (!payload || !payload.students || payload.students.length === 0) {
        console.warn('No report data cached yet');
        renderReport({ students: [], stats: {} }, status);
        return;
    }
    
    // Status note
    const noteEl = document.getElementById('reportStateNote');
    
    if (status === 'all') {
        if (noteEl) noteEl.style.display = 'none';
        renderReport(payload);
    } else {
        const displayLabel = { present: 'Present', late: 'Late', absent: 'Absent', half_day: 'Half-Day' }[status] || status;
        if (noteEl) {
            noteEl.innerHTML = '<i class="bi bi-funnel-fill me-2"></i><strong>Filtered:</strong> Showing ' + displayLabel + ' students only.';
            noteEl.style.display = 'block';
        }
        renderReport(payload, status);
    }
    
    if (typeof updateReportsTimestamp === 'function') {
        updateReportsTimestamp();
    }
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.initializeReportsPage = initializeReportsPage;
window.switchReportsTab = switchReportsTab;
window.filterReportStatus = filterReportStatus;

window.initReportsUI = typeof initReportsUI !== 'undefined' ? initReportsUI : window.initReportsUI;
window.generateReport = typeof generateReport !== 'undefined' ? generateReport : window.generateReport;
window.filterByGrade = typeof filterByGrade !== 'undefined' ? filterByGrade : window.filterByGrade;
window.resetFilters = typeof resetFilters !== 'undefined' ? resetFilters : window.resetFilters;
window.exportReportPDF = typeof exportReportPDF !== 'undefined' ? exportReportPDF : window.exportReportPDF;
window.exportReportExcel = typeof exportReportExcel !== 'undefined' ? exportReportExcel : window.exportReportExcel;
window.updateReportsTimestamp = typeof updateReportsTimestamp !== 'undefined' ? updateReportsTimestamp : window.updateReportsTimestamp;
window.renderReport = typeof renderReport !== 'undefined' ? renderReport : window.renderReport;
window.fetchReportData = typeof fetchReportData !== 'undefined' ? fetchReportData : window.fetchReportData;
window.loadReportsData = typeof loadReportsData !== 'undefined' ? loadReportsData : window.loadReportsData;
window.viewRequest = typeof viewRequest !== 'undefined' ? viewRequest : window.viewRequest;
window.closeRequestModal = typeof closeRequestModal !== 'undefined' ? closeRequestModal : window.closeRequestModal;
window.showRejectModal = typeof showRejectModal !== 'undefined' ? showRejectModal : window.showRejectModal;
window.closeRejectModal = typeof closeRejectModal !== 'undefined' ? closeRejectModal : window.closeRejectModal;
window.confirmReject = typeof confirmReject !== 'undefined' ? confirmReject : window.confirmReject;
window.reportsShowNotification = reportsShowNotification;
window.getReportsUserRole = getReportsUserRole;
window.getTeacherGrade = getTeacherGrade;
window.getTeacherSection = getTeacherSection;
window.getTeacherFullName = getTeacherFullName;
window.showApproveModal = typeof showApproveModal !== 'undefined' ? showApproveModal : window.showApproveModal;
window.closeApproveModal = typeof closeApproveModal !== 'undefined' ? closeApproveModal : window.closeApproveModal;
window.confirmApprove = typeof confirmApprove !== 'undefined' ? confirmApprove : window.confirmApprove;
window.updateRequestBadge = typeof updateRequestBadge !== 'undefined' ? updateRequestBadge : window.updateRequestBadge;
window.searchRequests = typeof searchRequests !== 'undefined' ? searchRequests : window.searchRequests;
window.clearSearch = typeof clearSearch !== 'undefined' ? clearSearch : window.clearSearch;
window.filterRequestsByDate = typeof filterRequestsByDate !== 'undefined' ? filterRequestsByDate : window.filterRequestsByDate;
