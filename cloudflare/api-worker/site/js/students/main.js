// ============================================
// STUDENTS MAIN MODULE - Core Functions
// ============================================

window.AttendSync = window.AttendSync || {};

// ============================================
// NAMESPACE SEEDING (root-cause fix)
// camera-state.js loads BEFORE this file and creates a bare
// AttendSync.Students = {}  so a simple "|| {state...}" fallback never
// applied and AttendSync.Students.state / .utils stayed undefined.
// That crashed this module at load ("Cannot set properties of undefined")
// and later crashed teacher-register initialization inside
// initPhotoUpload() ("Failed to initialize Register").
// Seed every container defensively instead.
// ============================================
window.AttendSync.Students = window.AttendSync.Students || {};
(function (ns) {
    ns.state = ns.state || { photoFile: null };
    ns.utils = ns.utils || {};
    ns.qr = ns.qr || {};
    ns.qr.camera = ns.qr.camera || {};
    ns.qr.generator = ns.qr.generator || {};
    ns.qr.ui = ns.qr.ui || {};
    ns.registration = ns.registration || {};
    ns.list = ns.list || {
        state: {
            studentsData: [],
            filteredStudents: [],
            currentPage: 1,
            totalPages: 1,
            totalStudents: 0,
            itemsPerPage: 10,
            isLoading: false
        },
        data: {},
        table: {},
        actions: {},
        filters: {}
    };
})(window.AttendSync.Students);

// Provide backward compatibility for existing un-refactored code (like qr.js, filters.js)
// by exposing the state properties on the window object.
Object.defineProperties(window, {
    studentsData: { get: () => AttendSync.Students.list.state.studentsData, set: (v) => AttendSync.Students.list.state.studentsData = v },
    filteredStudents: { get: () => AttendSync.Students.list.state.filteredStudents, set: (v) => AttendSync.Students.list.state.filteredStudents = v },
    currentPage: { get: () => AttendSync.Students.list.state.currentPage, set: (v) => AttendSync.Students.list.state.currentPage = v },
    totalPages: { get: () => AttendSync.Students.list.state.totalPages, set: (v) => AttendSync.Students.list.state.totalPages = v },
    totalStudents: { get: () => AttendSync.Students.list.state.totalStudents, set: (v) => AttendSync.Students.list.state.totalStudents = v },
    itemsPerPage: { get: () => AttendSync.Students.list.state.itemsPerPage, set: (v) => AttendSync.Students.list.state.itemsPerPage = v },
    isLoading: { get: () => AttendSync.Students.list.state.isLoading, set: (v) => AttendSync.Students.list.state.isLoading = v }
});

// ============================================
// LOAD STUDENTS - UPDATED WITH PHASE 5.0 FILTERS
// ============================================

function loadStudents(page = 1) {
    console.log(' loadStudents called with page:', page);
    
    if (AttendSync.Students.list.state.isLoading) {
        console.log(' Already loading, skipping...');
        return;
    }
    AttendSync.Students.list.state.isLoading = true;
    
    const loadingIndicator = document.getElementById('loadingIndicator');
    const errorMessage = document.getElementById('errorMessage');
    const noDataMessage = document.getElementById('noDataMessage');
    const tableContainer = document.getElementById('tableContainer');
    const studentsTableBody = document.getElementById('studentsTableBody');
    
    if (loadingIndicator) {
        loadingIndicator.style.display = 'block';
        if (typeof Loading !== 'undefined') {
            loadingIndicator.innerHTML = Loading.inline('Loading students...');
        } else {
            loadingIndicator.innerHTML = '<div class="spinner-border text-primary" role="status"><span class="visually-hidden">Loading...</span></div><p class="mt-2">Loading students...</p>';
        }
    }
    if (errorMessage) errorMessage.classList.add('d-none');
    if (noDataMessage) noDataMessage.classList.add('d-none');
    if (tableContainer) tableContainer.style.display = 'none';
    
    if (studentsTableBody) {
        if (typeof Loading !== 'undefined') {
            studentsTableBody.innerHTML = '<tr><td colspan="11">' + Loading.tableSkeleton(8, 8) + '</td></tr>';
        } else {
            studentsTableBody.innerHTML = `
                <tr>
                    <td colspan="11" class="text-center py-4">
                        <div class="spinner-border text-primary spinner-border-sm me-2" role="status">
                            <span class="visually-hidden">Loading...</span>
                        </div>
                        Loading students...
                    </td>
                </tr>
            `;
        }
    }
    
    AttendSync.Students.list.state.currentPage = page;
    
    // Get all filter values
    const searchTerm = document.getElementById('searchInput')?.value || '';
    const gradeFilter = document.getElementById('gradeFilter')?.value || '';
    const sectionFilter = document.getElementById('sectionFilter')?.value || '';
    const telegramFilter = document.getElementById('telegramFilter')?.value || '';
    const registrationFilter = document.getElementById('registrationFilter')?.value || '';
    const statusFilter = document.getElementById('statusFilter')?.value || '';
    
    let url = APP.BACKEND + `students.php?page=${page}&limit=${AttendSync.Students.list.state.itemsPerPage}`;
    if (searchTerm) url += `&search=${encodeURIComponent(searchTerm)}`;
    if (gradeFilter) url += `&grade=${encodeURIComponent(gradeFilter)}`;
    if (sectionFilter) url += `&section=${encodeURIComponent(sectionFilter)}`;
    if (telegramFilter) url += `&telegram=${encodeURIComponent(telegramFilter)}`;
    if (registrationFilter) url += `&registration=${encodeURIComponent(registrationFilter)}`;
    if (statusFilter) url += `&status=${encodeURIComponent(statusFilter)}`;
    
    console.log(' Fetching with filters:', {
        search: searchTerm,
        grade: gradeFilter,
        section: sectionFilter,
        telegram: telegramFilter,
        registration: registrationFilter,
        status: statusFilter
    });
    
    fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('Network response was not ok: ' + response.status);
            return response.json();
        })
        .then(data => {
            console.log(' Data received:', data);
            
            AttendSync.Students.list.state.isLoading = false;
            if (loadingIndicator) loadingIndicator.style.display = 'none';

            if (data.success && data.data && data.data.length > 0) {
                AttendSync.Students.list.state.studentsData = data.data;
                AttendSync.Students.list.state.filteredStudents = [...AttendSync.Students.list.state.studentsData];
                AttendSync.Students.list.state.totalPages = data.pagination.total_pages || 1;
                AttendSync.Students.list.state.totalStudents = data.pagination.total || 0;
                
                console.log(' Students loaded:', AttendSync.Students.list.state.studentsData.length);
                console.log(' Total pages:', AttendSync.Students.list.state.totalPages);
                console.log(' Total students:', AttendSync.Students.list.state.totalStudents);

                updateStudentStats();

                if (typeof window.renderTable === 'function') {
                    window.renderTable();
                } else if (typeof renderTable === 'function') {
                    renderTable();
                } else {
                    renderTableFallback();
                }
                
                renderPaginationDirect();
                
                if (tableContainer) tableContainer.style.display = 'block';
            } else {
                console.log(' No data found');
                if (noDataMessage) {
                    noDataMessage.classList.remove('d-none');
                    noDataMessage.innerHTML = `
                        <i class="bi bi-inbox display-4 d-block mb-3 text-muted"></i>
                        <h5>No Students Found</h5>
                        <p class="text-muted">Try adjusting your filters or add new students.</p>
                    `;
                }
                AttendSync.Students.list.state.studentsData = [];
                AttendSync.Students.list.state.filteredStudents = [];
                AttendSync.Students.list.state.totalStudents = 0;
                AttendSync.Students.list.state.totalPages = 1;
                
                if (studentsTableBody) {
                    studentsTableBody.innerHTML = `
                        <tr>
                            <td colspan="11" class="text-center py-4 text-muted">
                                <i class="bi bi-inbox display-6 d-block mb-2"></i>
                                No students found
                            </td>
                        </tr>
                    `;
                }
                
                updateStudentStats();
                renderPaginationDirect();
            }
        })
        .catch(error => {
            console.error(' Error fetching students:', error);
            AttendSync.Students.list.state.isLoading = false;
            if (loadingIndicator) loadingIndicator.style.display = 'none';
            if (errorMessage) {
                errorMessage.classList.remove('d-none');
                errorMessage.innerHTML = `
                    <i class="bi bi-exclamation-triangle-fill me-2"></i>
                    Error loading students: ${error.message}
                `;
            }
            if (window.ModalUI) { window.ModalUI.error({ title: 'Student Directory Error', status: 'Could not load students', message: String(error.message || 'Error loading students.'), note: 'No student data was changed. Retry after checking your connection.', actions: [{ label: 'Retry', variant: 'primary', value: true, autofocus: true, onClick: function () { loadStudents(AttendSync.Students.list.state.currentPage); } }, { label: 'Close', variant: 'secondary', value: false }] }); }
        });
}

// ============================================
// FALLBACK: Render Table Manually
// ============================================

function renderTableFallback() {
    console.log(' Using fallback table renderer');
    const tbody = document.getElementById('studentsTableBody');
    if (!tbody) return;
    
    const students = AttendSync.Students.list.state.studentsData;
    
    if (!students || students.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="11" class="text-center py-4 text-muted">
                    <i class="bi bi-inbox display-6 d-block mb-2"></i>
                    No students found
                </td>
            </tr>
        `;
        return;
    }
    
    let html = '';
    students.forEach((student) => {
        //  UPDATED: Use centralized formatStudentName
        const fullName = formatStudentName(student);
        const grade = student.grade || 'N/A';
        const section = student.section || 'N/A';
        const parentName = student.guardian_name || student.father_name || student.mother_name || 'N/A';
        const contact = student.guardian_contact || 'N/A';
        const status = student.status || 'pending';
        const studentId = student.student_id || 'N/A';
        const telegramStatus = student.telegram_status || 'Pending';
        const isTelegramLinked = student.has_telegram === true || (String(telegramStatus).toLowerCase() === 'linked') || Boolean(student.telegram_chat_id && String(student.telegram_chat_id).trim() !== '' && String(student.telegram_chat_id) !== '0');
        // Three states: linked, link issued but not opened, no link issued at all.
        const hasLinkToken = Boolean(student.telegram_token && String(student.telegram_token).trim() !== '') || student.guardian_qr_exists === true || student.guardian_id != null;
        const telegramBadgeClass = isTelegramLinked ? 
            'bg-success bg-opacity-10 text-success' : 
            'bg-warning bg-opacity-10 text-warning';
        const telegramLabel = isTelegramLinked
            ? '<i class="bi bi-circle-fill me-1" style="font-size:0.5rem;"></i> Linked'
            : (hasLinkToken ? '<i class="bi bi-clock me-1"></i> Pending' : '<i class="bi bi-person-plus me-1"></i> No Link');
        const telegramTitle = isTelegramLinked
            ? 'Guardian is receiving Telegram notifications'
            : (hasLinkToken ? 'Link issued - guardian has not opened it yet' : 'No Telegram link issued yet');
        
        let photoHTML = '';
        if (student.photo && student.photo !== '' && student.photo !== null) {
            let photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(student.photo) : '';
            photoHTML = `<img src="${escapeHtml(photoPath)}" alt="${escapeHtml(fullName)}" style="width:40px; height:40px; border-radius:50%; object-fit:cover;" onerror="this.style.display='none';this.parentElement.innerHTML='<span class=\\'student-avatar-placeholder\\'>${escapeHtml(getInitials(student.first_name, student.middle_name, student.last_name))}</span>'">`;
        } else {
            photoHTML = `<span class="student-avatar-placeholder">${escapeHtml(getInitials(student.first_name, student.middle_name, student.last_name))}</span>`;
        }
        
        const safeId = Number.isFinite(Number(student.id)) ? Number(student.id) : 0;
        html += `
            <tr data-student-id="${safeId}">
                <td class="col-check text-center"><input type="checkbox" class="form-check-input student-check" data-student-id="${safeId}"></td>
                <td class="col-id"><strong>${escapeHtml(studentId)}</strong></td>
                <td class="col-photo text-center">${photoHTML}</td>
                <td class="col-name"><strong>${escapeHtml(fullName)}</strong></td>
                <td class="col-grade text-center">${escapeHtml(grade)}</td>
                <td class="col-section"><span class="badge bg-secondary">${escapeHtml(section)}</span></td>
                <td class="col-parent">${escapeHtml(parentName)}</td>
                <td class="col-contact">${escapeHtml(contact)}</td>
                <td class="col-qr text-center">
                    <button class="btn btn-sm btn-outline-primary" onclick="window.printStudentParentQR()" title="Print QR">
                        <i class="bi bi-qr-code"></i>
                    </button>
                </td>
                <td class="col-status">
                    <span class="badge ${escapeHtml(getStatusBadge(status))}">${escapeHtml(status.charAt(0).toUpperCase() + status.slice(1))}</span>
                    <span class="badge ${escapeHtml(telegramBadgeClass)} d-block mt-1" style="font-size:0.65rem;" title="${escapeHtml(telegramTitle)}">${telegramLabel}</span>
                </td>
                <td class="col-actions text-center">
                    ${typeof window.renderActionsDropdown === 'function' ? 
                        window.renderActionsDropdown(student) : 
                        `
                        <div class="btn-group btn-group-sm" role="group">
                            <button class="btn btn-outline-primary" title="View" onclick="window.viewStudent(${safeId})"><i class="bi bi-eye"></i></button>
                            <button class="btn btn-outline-secondary" title="Edit" onclick="window.editStudent(${safeId})"><i class="bi bi-pencil"></i></button>
                            <button class="btn btn-outline-danger" title="Delete" onclick="window.deleteStudent(${safeId})"><i class="bi bi-trash"></i></button>
                        </div>
                        `
                    }
                </td>
            </tr>
        `;
    });
    
    tbody.innerHTML = html;
    console.log(' Fallback table rendered with', students.length, 'students');
    if (typeof window.checkAndFocusPendingStudent === 'function') {
        window.checkAndFocusPendingStudent();
    }
}

// ============================================
// RENDER PAGINATION
// ============================================

function renderPaginationDirect() {
    console.log(' Rendering pagination...');
    
    const paginationControls = document.getElementById('paginationControls');
    const paginationInfo = document.getElementById('paginationInfo');
    
    if (!paginationControls) return;
    
    if (paginationInfo) {
        if (AttendSync.Students.list.state.totalStudents === 0) {
            paginationInfo.textContent = 'Showing 0 of 0 students';
        } else {
            const start = ((AttendSync.Students.list.state.currentPage - 1) * AttendSync.Students.list.state.itemsPerPage) + 1;
            const end = Math.min(AttendSync.Students.list.state.currentPage * AttendSync.Students.list.state.itemsPerPage, AttendSync.Students.list.state.totalStudents);
            paginationInfo.textContent = `Showing ${start}-${end} of ${AttendSync.Students.list.state.totalStudents} students (Page ${AttendSync.Students.list.state.currentPage} of ${AttendSync.Students.list.state.totalPages})`;
        }
    }
    
    if (AttendSync.Students.list.state.totalPages <= 1) {
        paginationControls.innerHTML = `
            <li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-left"></i></a></li>
            <li class="page-item active"><a class="page-link" href="#">1</a></li>
            <li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-right"></i></a></li>
        `;
        return;
    }
    
    let html = '';
    
    if (AttendSync.Students.list.state.currentPage > 1) {
        html += `<li class="page-item"><a class="page-link pagination-link" href="#" data-page="${AttendSync.Students.list.state.currentPage - 1}"><i class="bi bi-chevron-left"></i></a></li>`;
    } else {
        html += `<li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-left"></i></a></li>`;
    }
    
    if (AttendSync.Students.list.state.currentPage > 3) {
        html += `<li class="page-item"><a class="page-link pagination-link" href="#" data-page="1">1</a></li>`;
        if (AttendSync.Students.list.state.currentPage > 4) {
            html += `<li class="page-item disabled"><a class="page-link" href="#">...</a></li>`;
        }
    }
    
    let startPage = Math.max(1, AttendSync.Students.list.state.currentPage - 2);
    let endPage = Math.min(AttendSync.Students.list.state.totalPages, AttendSync.Students.list.state.currentPage + 2);
    
    if (AttendSync.Students.list.state.currentPage <= 3) {
        endPage = Math.min(AttendSync.Students.list.state.totalPages, 5);
    }
    if (AttendSync.Students.list.state.currentPage >= AttendSync.Students.list.state.totalPages - 2) {
        startPage = Math.max(1, AttendSync.Students.list.state.totalPages - 4);
    }
    
    for (let i = startPage; i <= endPage; i++) {
        if (i === AttendSync.Students.list.state.currentPage) {
            html += `<li class="page-item active"><a class="page-link" href="#">${i}</a></li>`;
        } else {
            html += `<li class="page-item"><a class="page-link pagination-link" href="#" data-page="${i}">${i}</a></li>`;
        }
    }
    
    if (AttendSync.Students.list.state.currentPage < AttendSync.Students.list.state.totalPages - 2) {
        if (AttendSync.Students.list.state.currentPage < AttendSync.Students.list.state.totalPages - 3) {
            html += `<li class="page-item disabled"><a class="page-link" href="#">...</a></li>`;
        }
        html += `<li class="page-item"><a class="page-link pagination-link" href="#" data-page="${AttendSync.Students.list.state.totalPages}">${AttendSync.Students.list.state.totalPages}</a></li>`;
    }
    
    if (AttendSync.Students.list.state.currentPage < AttendSync.Students.list.state.totalPages) {
        html += `<li class="page-item"><a class="page-link pagination-link" href="#" data-page="${AttendSync.Students.list.state.currentPage + 1}"><i class="bi bi-chevron-right"></i></a></li>`;
    } else {
        html += `<li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-right"></i></a></li>`;
    }
    
    paginationControls.innerHTML = html;
    
    document.querySelectorAll('.pagination-link').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const page = parseInt(this.dataset.page);
            if (page && page !== AttendSync.Students.list.state.currentPage) {
                loadStudents(page);
            }
        });
    });
    
    addPageSizeSelector();
}

// ============================================
// ADD PAGE SIZE SELECTOR
// ============================================

function addPageSizeSelector() {
    const paginationContainer = document.getElementById('paginationContainer');
    if (!paginationContainer) return;
    if (document.getElementById('pageSizeSelector')) return;
    
    const sizeSelector = document.createElement('div');
    sizeSelector.className = 'd-flex align-items-center gap-2 ms-3';
    sizeSelector.id = 'pageSizeSelector';
    sizeSelector.innerHTML = `
        <label for="pageSizeSelect" class="text-muted small mb-0">Show:</label>
        <select id="pageSizeSelect" class="form-select form-select-sm" style="width: auto;">
            <option value="5">5</option>
            <option value="10" selected>10</option>
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
        </select>
    `;
    
    const controlsWrapper = paginationContainer.querySelector('.d-flex') || paginationContainer;
    controlsWrapper.appendChild(sizeSelector);
    
    document.getElementById('pageSizeSelect').addEventListener('change', function() {
        AttendSync.Students.list.state.itemsPerPage = parseInt(this.value);
        loadStudents(1);
    });
}

// ============================================
// UPDATE STUDENT STATS
// ============================================

function updateStudentStats() {
    const total = AttendSync.Students.list.state.totalStudents || AttendSync.Students.list.state.studentsData.length || 0;
    const infoEl = document.getElementById('paginationInfo');
    if (infoEl) {
        if (total === 0) {
            infoEl.textContent = 'Showing 0 of 0 students';
        } else {
            const start = ((AttendSync.Students.list.state.currentPage - 1) * AttendSync.Students.list.state.itemsPerPage) + 1;
            const end = Math.min(AttendSync.Students.list.state.currentPage * AttendSync.Students.list.state.itemsPerPage, total);
            infoEl.textContent = `Showing ${start}-${end} of ${total} students (Page ${AttendSync.Students.list.state.currentPage} of ${AttendSync.Students.list.state.totalPages})`;
        }
    }
}

// ============================================
// ATTACH STUDENTS EVENTS
// ============================================

function attachStudentsEvents() {
    console.log(' Attaching students events...');
    
    if (typeof window.initFilters === 'function') {
        console.log(' Initializing Phase 5.0 filters...');
        window.initFilters();
    } else {
        console.warn(' initFilters not available');
    }
    
    // Phase 5: Fix Reset button
    const resetBtn = document.getElementById('resetFiltersBtn');
    if (resetBtn) {
        resetBtn.addEventListener('click', function() {
            console.log(' Resetting filters...');
            const gradeFilter = document.getElementById('gradeFilter');
            const sectionFilter = document.getElementById('sectionFilter');
            const telegramFilter = document.getElementById('telegramFilter');
            const registrationFilter = document.getElementById('registrationFilter');
            const statusFilter = document.getElementById('statusFilter');
            const searchInput = document.getElementById('searchInput');

            if (gradeFilter) gradeFilter.value = '';
            if (sectionFilter) {
                sectionFilter.innerHTML = '<option value="">All Sections</option>';
                sectionFilter.value = '';
            }
            if (telegramFilter) telegramFilter.value = '';
            if (registrationFilter) registrationFilter.value = '';
            if (statusFilter) statusFilter.value = '';
            if (searchInput) searchInput.value = '';

            loadStudents(1);
        });
        console.log(' Reset filters event attached');
    }
    // Search input
    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
        let searchTimeout;
        searchInput.addEventListener('input', function() {
            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => {
                console.log(' Searching...');
                loadStudents(1);
            }, 300);
        });
        console.log(' Search event attached');
    }
    
    // Grade filter
    const gradeFilter = document.getElementById('gradeFilter');
    if (gradeFilter) {
        gradeFilter.addEventListener('change', function() {
            const selectedGrade = this.value;
            console.log(' Grade filter changed to:', selectedGrade || 'All');
            
            if (typeof window.populateStudentSectionFilter === 'function') {
                console.log(' Calling window.populateStudentSectionFilter with:', selectedGrade);
                window.populateStudentSectionFilter(selectedGrade);
            }
            
            if (typeof window.populateBulkSectionSelect === 'function') {
                window.populateBulkSectionSelect(selectedGrade);
            }
            
            const sectionFilter = document.getElementById('sectionFilter');
            if (sectionFilter) {
                sectionFilter.value = '';
            }
            
            loadStudents(1);
        });
        console.log(' Grade filter event attached');
    }
    
    // Section filter
    const sectionFilter = document.getElementById('sectionFilter');
    if (sectionFilter) {
        sectionFilter.addEventListener('change', function() {
            console.log(' Section filter changed to:', this.value || 'All');
            const bulkSelect = document.getElementById('bulkSectionSelect');
            if (bulkSelect) {
                bulkSelect.value = this.value;
            }
            loadStudents(1);
        });
        console.log(' Section filter event attached');
    }
    
    // Telegram filter
    const telegramFilter = document.getElementById('telegramFilter');
    if (telegramFilter) {
        telegramFilter.addEventListener('change', function() {
            console.log(' Telegram filter changed to:', this.value || 'All');
            loadStudents(1);
        });
        console.log(' Telegram filter event attached');
    }
    
    // Registration filter
    const registrationFilter = document.getElementById('registrationFilter');
    if (registrationFilter) {
        registrationFilter.addEventListener('change', function() {
            console.log(' Registration filter changed to:', this.value || 'All');
            loadStudents(1);
        });
        console.log(' Registration filter event attached');
    }
    
    // Status filter
    const statusFilter = document.getElementById('statusFilter');
    if (statusFilter) {
        statusFilter.addEventListener('change', function() {
            console.log(' Status filter changed to:', this.value || 'All');
            loadStudents(1);
        });
        console.log(' Status filter event attached');
    }
    
    // Bulk section select
    const bulkSelect = document.getElementById('bulkSectionSelect');
    if (bulkSelect) {
        bulkSelect.addEventListener('change', function() {
            console.log(' Bulk section changed to:', this.value || 'All');
            const sectionFilter = document.getElementById('sectionFilter');
            if (sectionFilter) {
                sectionFilter.value = this.value;
            }
            loadStudents(1);
        });
        console.log(' Bulk section event attached');
    }
    
    addPageSizeSelector();
    
    // Bulk actions
    const selectAllBtn = document.getElementById('selectAllBtn');
    const selectAllCheckbox = document.getElementById('selectAllCheckbox');
    const bulkActionsBar = document.getElementById('bulkActionsBar');
    const selectedCountDisplay = document.getElementById('selectedCountDisplay');
    const clearSelectionBtn = document.getElementById('clearSelectionBtn');
    const exportSelectedBtn = document.getElementById('exportSelectedBtn');
    const printSelectedBtn = document.getElementById('printSelectedBtn');
    
    // Change event for checkboxes is now handled in the SPA safe delegation block below.
    
    function updateSelectedCount() {
        const checkboxes = document.querySelectorAll('.student-check');
        const checkedBoxes = document.querySelectorAll('.student-check:checked');
        const count = checkedBoxes.length;
        const total = checkboxes.length;
        
        const bulkActionsBar = document.getElementById('bulkActionsBar');
        const selectedCountDisplay = document.getElementById('selectedCountDisplay');
        const selectAllCheckbox = document.getElementById('selectAllCheckbox');
        const selectAllBtn = document.getElementById('selectAllBtn');
        
        if (bulkActionsBar && selectedCountDisplay) {
            if (count > 0) {
                bulkActionsBar.classList.remove('d-none');
                selectedCountDisplay.textContent = count;
                
                // Highlight rows
                checkboxes.forEach(cb => {
                    const tr = cb.closest('tr');
                    if (tr) {
                        if (cb.checked) {
                            tr.style.backgroundColor = 'rgba(201, 168, 76, 0.1)'; // Subtle gold highlight
                        } else {
                            tr.style.backgroundColor = '';
                        }
                    }
                });
            } else {
                bulkActionsBar.classList.add('d-none');
                
                // Remove highlight
                checkboxes.forEach(cb => {
                    const tr = cb.closest('tr');
                    if (tr) tr.style.backgroundColor = '';
                });
            }
        }
        
        if (selectAllCheckbox) {
            if (count === 0) {
                selectAllCheckbox.checked = false;
                selectAllCheckbox.indeterminate = false;
            } else if (count === total && total > 0) {
                selectAllCheckbox.checked = true;
                selectAllCheckbox.indeterminate = false;
            } else {
                selectAllCheckbox.checked = false;
                selectAllCheckbox.indeterminate = true;
            }
        }
        
        if (selectAllBtn) {
            const allChecked = (count === total && total > 0);
            selectAllBtn.innerHTML = allChecked ? '<i class="bi bi-x-square" aria-hidden="true"></i> <span>Clear Selection</span>' : '<i class="bi bi-check2-square" aria-hidden="true"></i> <span>Select All</span>';
        }
    }
    window.updateSelectedCount = updateSelectedCount;

    
    // ==========================================
    // SPA SAFE EVENT DELEGATION
    // ==========================================
    if (!window._studentsDelegationAttached) {
        
        // Handle all document-level clicks
        document.addEventListener('click', function(e) {
            
            // Whole-row click to View Student
            const row = e.target.closest('.students-table tbody tr');
            if (row) {
                // Ignore interactive elements
                if (!e.target.closest('button, a, input, select, [role="button"], .dropdown-menu, label')) {
                    const studentId = row.dataset.studentId;
                    if (studentId && typeof window.viewStudent === 'function') {
                        e.preventDefault();
                        window.viewStudent(studentId);
                        return;
                    }
                }
            }
            // Select All button toggle
            const selectAllBtnTarget = e.target.closest('#selectAllBtn');
            if (selectAllBtnTarget) {
                e.preventDefault();
                const checkboxes = document.querySelectorAll('.student-check');
                const checkedBoxes = document.querySelectorAll('.student-check:checked');
                const allChecked = (checkboxes.length > 0 && checkboxes.length === checkedBoxes.length);
                
                checkboxes.forEach(cb => {
                    cb.checked = !allChecked;
                });
                updateSelectedCount();
                return;
            }
            
            // Clear Selection button
            const clearSelectionBtnTarget = e.target.closest('#clearSelectionBtn');
            if (clearSelectionBtnTarget) {
                e.preventDefault();
                const checkboxes = document.querySelectorAll('.student-check');
                checkboxes.forEach(cb => cb.checked = false);
                updateSelectedCount();
                return;
            }
            
            // Export Selected button
            const exportSelectedBtnTarget = e.target.closest('#exportSelectedBtn');
            if (exportSelectedBtnTarget) {
                e.preventDefault();
                const checkedBoxes = document.querySelectorAll('.student-check:checked');
                if (checkedBoxes.length === 0) return;
                
                const ids = Array.from(checkedBoxes).map(cb => cb.dataset.studentId);
                triggerExport('selected', ids);
                return;
            }
            
            // Print Selected button
            const printSelectedBtnTarget = e.target.closest('#printSelectedBtn');
            if (printSelectedBtnTarget) {
                e.preventDefault();
                if (typeof printSelectedQR === 'function') {
                    printSelectedQR();
                } else {
                    console.warn(' printSelectedQR not available');
                }
                return;
            }
        });
        
        // Handle all document-level changes (checkboxes)
        document.addEventListener('change', function(e) {
            // Individual row checkbox change
            if (e.target.classList && e.target.classList.contains('student-check')) {
                updateSelectedCount();
                return;
            }
            
            // Header Checkbox change
            if (e.target && e.target.id === 'selectAllCheckbox') {
                const isChecked = e.target.checked;
                const checkboxes = document.querySelectorAll('.student-check');
                checkboxes.forEach(cb => {
                    cb.checked = isChecked;
                });
                updateSelectedCount();
                return;
            }
        });
        
        window._studentsDelegationAttached = true;
        console.log(' SPA document-level student events attached');
    }
    
    
    function triggerExport(scope, selectedIds = []) {
        const searchTerm = document.getElementById('searchInput')?.value || '';
        const gradeFilter = document.getElementById('gradeFilter')?.value || '';
        const sectionFilter = document.getElementById('sectionFilter')?.value || '';
        const telegramFilter = document.getElementById('telegramFilter')?.value || '';
        const registrationFilter = document.getElementById('registrationFilter')?.value || '';
        const statusFilter = document.getElementById('statusFilter')?.value || '';
        
        let url = APP.BACKEND + `export_students.php?scope=${encodeURIComponent(scope)}`;
        if (searchTerm) url += `&search=${encodeURIComponent(searchTerm)}`;
        if (gradeFilter) url += `&grade=${encodeURIComponent(gradeFilter)}`;
        if (sectionFilter) url += `&section=${encodeURIComponent(sectionFilter)}`;
        if (telegramFilter) url += `&telegram=${encodeURIComponent(telegramFilter)}`;
        if (registrationFilter) url += `&registration=${encodeURIComponent(registrationFilter)}`;
        if (statusFilter) url += `&status=${encodeURIComponent(statusFilter)}`;
        
        if (scope === 'selected' && selectedIds.length > 0) {
            url += `&ids=${encodeURIComponent(selectedIds.join(','))}`;
        }
        
        window.location.href = url;
    }
    
    if (exportSelectedBtn) {
        exportSelectedBtn.addEventListener('click', function() {
            const checkedBoxes = document.querySelectorAll('.student-check:checked');
            if (checkedBoxes.length === 0) return;
            
            const ids = Array.from(checkedBoxes).map(cb => cb.dataset.studentId);
            triggerExport('selected', ids);
        });
    }
    
    window.exportCurrentStudents = function() {
        triggerExport('filtered');
    };
    
    if (printSelectedBtn) {
        printSelectedBtn.addEventListener('click', function() {
            if (typeof printSelectedQR === 'function') {
                printSelectedQR();
            } else {
                console.warn(' printSelectedQR not available');
            }
        });
        console.log(' Print Selected event attached');
    }
    
    updateSelectedCount();
    console.log(' All students events attached');
}

// ============================================
// LOAD STUDENT STATS (Dashboard)
// ============================================

function loadStudentStats() {
    console.log(' Loading student stats...');
    const statsContainer = document.querySelector('.student-stats');
    if (!statsContainer) return;
    
    fetch(APP.BACKEND + 'student_stats.php')
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            if (data.success) {
                renderStats(data.data);
                console.log(' Stats loaded');
            } else {
                renderStatsError(new Error(data.message || 'Failed to load statistics'));
            }
        })
        .catch(error => {
            // DATA-LOADING FIX: previously only logged  the stats cards kept
            // their initial "Loading stats..." spinner forever on failure.
            console.error(' Error loading stats:', error);
            renderStatsError(error);
        });
}

/** Honest error state for the student stats cards (never a stuck spinner). */
function renderStatsError(error) {
    const container = document.querySelector('.student-stats');
    if (!container) return;
    container.innerHTML = `
        <div class="alert alert-danger d-flex align-items-center justify-content-between" role="alert">
            <span><i class="bi bi-exclamation-triangle-fill me-2"></i>Unable to load statistics: ${error.message || 'unknown error'}</span>
            <button class="btn btn-sm btn-outline-danger" onclick="loadStudentStats()">
                <i class="bi bi-arrow-clockwise me-1"></i> Retry
            </button>
        </div>
    `;
}

function renderStats(stats) {
    const container = document.querySelector('.student-stats');
    if (!container) return;
    
    let html = `
        <div class="row g-2 mb-3">
            <div class="col-md-3">
                <div class="card bg-primary bg-opacity-10 border-0">
                    <div class="card-body text-center">
                        <h3 class="fw-bold text-primary mb-0">${stats.total || 0}</h3>
                        <small class="text-muted">Total Students</small>
                    </div>
                </div>
            </div>
            <div class="col-md-3">
                <div class="card bg-success bg-opacity-10 border-0">
                    <div class="card-body text-center">
                        <h3 class="fw-bold text-success mb-0">${stats.recent || 0}</h3>
                        <small class="text-muted">New This Week</small>
                    </div>
                </div>
            </div>
            <div class="col-md-6">
                <div class="card bg-light border-0">
                    <div class="card-body">
                        <div class="row">
                            ${(stats.by_status || []).map(s => `
                                <div class="col-6">
                                    <small class="text-muted">${s.status}</small>
                                    <h6 class="fw-bold mb-0">${s.count}</h6>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;
    
    container.innerHTML = html;
}

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Get full name in "Lastname, Firstname M." format
 * Uses centralized formatStudentName from core/format.js
 * 
 * @param {Object} student - Student object
 * @returns {string} Formatted name
 */
function getFullName(student) {
    //  UPDATED: Use centralized formatter
    return formatStudentName(student);
}

function getInitials(firstName, middleName, lastName) {
    let initials = '';
    if (firstName) initials += firstName.charAt(0);
    if (middleName) initials += middleName.charAt(0);
    if (lastName) initials += lastName.charAt(0);
    return initials.toUpperCase() || '?';
}

function getStatusBadge(status) {
    const statusMap = {
        'active': 'bg-success bg-opacity-10 text-success',
        'pending': 'bg-warning bg-opacity-10 text-warning',
        'inactive': 'bg-danger bg-opacity-10 text-danger',
        'suspended': 'bg-secondary bg-opacity-10 text-secondary'
    };
    return statusMap[status?.toLowerCase()] || 'bg-secondary bg-opacity-10 text-secondary';
}

// showNotification: canonical implementation lives in js/core/ui.js (single owner).

// ============================================
// INITIALIZE STUDENTS PAGE
// ============================================

function initializeStudentsPage() {
    console.log(' Initializing Students Page...');
    
    const studentsTableBody = document.getElementById('studentsTableBody');
    const studentForm = document.getElementById('studentForm');
    
    if (studentForm) {
        console.log(' Registration page detected');
        if (typeof initRegisterStudent === 'function') {
            initRegisterStudent();
        }
        return;
    }
    
    if (studentsTableBody) {
        console.log(' Students list page detected');
        
        if (typeof loadFiltersData === 'function') {
            console.log(' Loading filter data...');
            loadFiltersData();
        } else {
            console.warn(' loadFiltersData not available');
        }
        
        if (typeof initFilters === 'function') {
            console.log(' Initializing filters...');
            initFilters();
        } else {
            console.warn(' initFilters not available');
        }
        
        if (typeof addResetFiltersButton === 'function') {
            addResetFiltersButton();
        }
        
        if (typeof attachStudentsEvents === 'function') {
            console.log(' Attaching events...');
            attachStudentsEvents();
        } else {
            console.warn(' attachStudentsEvents not available');
        }
        
        if (typeof loadStudentStats === 'function') {
            console.log(' Loading student stats...');
            loadStudentStats();
        }
        
        if (typeof loadStudents === 'function') {
            console.log(' Loading students...');
            loadStudents(1);
        } else {
            console.warn(' loadStudents not available');
        }
        
        // SPA LIFECYCLE FIX: Recent Imports must start loading immediately on
        // page entry. Previously nothing triggered it here, so the table sat
        // at "Loading recent imports..." until a window focus/visibilitychange
        // event happened to re-invoke the loader. stopLiveRecentImports() is
        // already invoked by the router's students cleanup on leave.
        if (typeof startLiveRecentImports === 'function') {
            startLiveRecentImports();
        } else {
            console.warn(' startLiveRecentImports not available');
        }
        
        console.log(' Students Page initialization complete');
    } else {
        console.log(' No students list or registration form found - skipping initialization');
    }
}

// ============================================
// EXPOSE FUNCTIONS TO NAMESPACE
// ============================================

console.log(' Exposing students main functions to namespace...');

AttendSync.Students.list.data.loadStudents = loadStudents;
AttendSync.Students.list.data.loadStudentStats = loadStudentStats;
AttendSync.Students.list.table.renderPaginationDirect = renderPaginationDirect;
AttendSync.Students.list.table.renderTableFallback = renderTableFallback;
AttendSync.Students.list.table.addPageSizeSelector = addPageSizeSelector;
AttendSync.Students.list.actions.attachStudentsEvents = attachStudentsEvents;
AttendSync.Students.utils.getFullName = getFullName;
AttendSync.Students.utils.getInitials = getInitials;
AttendSync.Students.utils.getStatusBadge = getStatusBadge;
AttendSync.Students.utils.showNotification = window.showNotification;
AttendSync.Students.list.data.updateStudentStats = updateStudentStats;

// Legacy global compatibility for inline HTML and other modules
window.loadStudents = loadStudents;
window.attachStudentsEvents = attachStudentsEvents;
window.loadStudentStats = loadStudentStats;
window.renderPaginationDirect = renderPaginationDirect;
window.renderTableFallback = renderTableFallback;
window.getFullName = getFullName;
window.getInitials = getInitials;
window.getStatusBadge = getStatusBadge;
// window.showNotification: canonical owner is js/core/ui.js  do not override.
window.updateStudentStats = updateStudentStats;
window.addPageSizeSelector = addPageSizeSelector;
window.initializeStudentsPage = initializeStudentsPage;

console.log(' Students main functions exposed');
