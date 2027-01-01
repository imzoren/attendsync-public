// ============================================
// ATTENDSYNC STUDENT TABLE & PAGINATION MODULE
// ============================================

// ============================================
// PHOTO HELPERS
// ============================================

function getStudentPhotoHTML(student) {
    if (student.photo && student.photo !== '' && student.photo !== null) {
        let photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(student.photo) : '';
        let fullName = getFullName(student);
        return `<img class="student-avatar" 
                      src="${escapeHtml(photoPath)}" 
                      alt="${escapeHtml(fullName)}" 
                      data-student-id="${student.id}"
                      onerror="handleImageError(this, '${student.id}')">`;
    } else {
        return getInitialsHTML(student);
    }
}

function handleImageError(imgElement, studentId) {
    const student = AttendSync.Students.list.state.studentsData.find(s => s.id == studentId);
    if (!student) {
        imgElement.outerHTML = `<span class="student-avatar-placeholder">?</span>`;
        return;
    }
    const initials = getInitials(student.first_name, student.middle_name, student.last_name);
    imgElement.outerHTML = `<span class="student-avatar-placeholder">${escapeHtml(initials)}</span>`;
}

function getInitialsHTML(student) {
    const initials = getInitials(student.first_name, student.middle_name, student.last_name);
    return `<span class="student-avatar-placeholder">${escapeHtml(initials)}</span>`;
}

// ============================================
// RENDER PAGINATION
// ============================================

function renderPagination() {
    const paginationControls = document.getElementById('paginationControls');
    const paginationInfo = document.getElementById('paginationInfo');
    
    if (!paginationControls) return;
    
    if (AttendSync.Students.list.state.totalPages <= 1) {
        paginationControls.innerHTML = `
            <li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-left"></i></a></li>
            <li class="page-item active"><a class="page-link" href="#">1</a></li>
            <li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-right"></i></a></li>
        `;
        if (paginationInfo) {
            const start = ((AttendSync.Students.list.state.currentPage - 1) * AttendSync.Students.list.state.itemsPerPage) + 1;
            const end = Math.min(AttendSync.Students.list.state.currentPage * AttendSync.Students.list.state.itemsPerPage, AttendSync.Students.list.state.totalStudents);
            paginationInfo.textContent = `Showing ${start}-${end} of ${AttendSync.Students.list.state.totalStudents} students`;
        }
        return;
    }
    
    let html = '';
    
    if (AttendSync.Students.list.state.currentPage > 1) {
        html += `<li class="page-item"><a class="page-link" href="#" data-page="${AttendSync.Students.list.state.currentPage - 1}"><i class="bi bi-chevron-left"></i></a></li>`;
    } else {
        html += `<li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-left"></i></a></li>`;
    }
    
    let startPage = Math.max(1, AttendSync.Students.list.state.currentPage - 2);
    let endPage = Math.min(AttendSync.Students.list.state.totalPages, AttendSync.Students.list.state.currentPage + 2);
    
    if (AttendSync.Students.list.state.currentPage <= 3) {
        endPage = Math.min(AttendSync.Students.list.state.totalPages, 5);
    }
    
    if (AttendSync.Students.list.state.currentPage >= AttendSync.Students.list.state.totalPages - 2) {
        startPage = Math.max(1, AttendSync.Students.list.state.totalPages - 4);
    }
    
    if (startPage > 1) {
        html += `<li class="page-item"><a class="page-link" href="#" data-page="1">1</a></li>`;
        if (startPage > 2) {
            html += `<li class="page-item disabled"><a class="page-link" href="#">...</a></li>`;
        }
    }
    
    for (let i = startPage; i <= endPage; i++) {
        if (i === AttendSync.Students.list.state.currentPage) {
            html += `<li class="page-item active"><a class="page-link" href="#">${i}</a></li>`;
        } else {
            html += `<li class="page-item"><a class="page-link" href="#" data-page="${i}">${i}</a></li>`;
        }
    }
    
    if (endPage < AttendSync.Students.list.state.totalPages) {
        if (endPage < AttendSync.Students.list.state.totalPages - 1) {
            html += `<li class="page-item disabled"><a class="page-link" href="#">...</a></li>`;
        }
        html += `<li class="page-item"><a class="page-link" href="#" data-page="${AttendSync.Students.list.state.totalPages}">${AttendSync.Students.list.state.totalPages}</a></li>`;
    }
    
    if (AttendSync.Students.list.state.currentPage < AttendSync.Students.list.state.totalPages) {
        html += `<li class="page-item"><a class="page-link" href="#" data-page="${AttendSync.Students.list.state.currentPage + 1}"><i class="bi bi-chevron-right"></i></a></li>`;
    } else {
        html += `<li class="page-item disabled"><a class="page-link" href="#"><i class="bi bi-chevron-right"></i></a></li>`;
    }
    
    paginationControls.innerHTML = html;
    
    paginationControls.querySelectorAll('a[data-page]').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const page = parseInt(this.dataset.page);
            if (page !== AttendSync.Students.list.state.currentPage) {
                loadStudents(page);
            }
        });
    });
    
    if (paginationInfo) {
        const start = ((AttendSync.Students.list.state.currentPage - 1) * AttendSync.Students.list.state.itemsPerPage) + 1;
        const end = Math.min(AttendSync.Students.list.state.currentPage * AttendSync.Students.list.state.itemsPerPage, AttendSync.Students.list.state.totalStudents);
        paginationInfo.textContent = `Showing ${start}-${end} of ${AttendSync.Students.list.state.totalStudents} students (Page ${AttendSync.Students.list.state.currentPage} of ${AttendSync.Students.list.state.totalPages})`;
    }
}

// ============================================
// PHASE 5.0: RENDER ACTIONS DROPDOWN
// ============================================

function renderActionsDropdown(student) {
    var studentId = Number.isFinite(Number(student.id)) ? Number(student.id) : 0;
    var fullName = getFullName(student);
    var studentIdStr = student.student_id || '';
    // For onclick attributes: escapeHtml converts ' to &#039; but HTML parser
    // decodes it back to ' before JS execution. Use \x27 for JS-safe escaping.
    var nameForOnclick = escapeHtml(fullName).replace(/&#039;/g, '\\x27');
    var idForOnclick = escapeHtml(studentIdStr).replace(/&#039;/g, '\\x27');
    var gradeSection = escapeHtml((student.grade || '') + '-' + (student.section || ''));
    
    return `
        <div class="dropdown">
            <button class="btn btn-outline-secondary btn-sm" type="button" 
                    data-bs-toggle="dropdown" aria-expanded="false" title="Actions">
                <i class="bi bi-three-dots-vertical"></i>
            </button>
            <ul class="dropdown-menu dropdown-menu-end">
                <li>
                    <a class="dropdown-item" href="#" onclick="window.viewStudent(${studentId}); return false;">
                        <i class="bi bi-eye me-2"></i> View
                    </a>
                </li>
                <li>
                    <a class="dropdown-item" href="#" onclick="window.editStudent(${studentId}); return false;">
                        <i class="bi bi-pencil me-2"></i> Edit
                    </a>
                </li>
                <li><hr class="dropdown-divider"></li>
                <li>
                    <a class="dropdown-item" href="#" onclick="window.printStudentQR('${nameForOnclick}', '${gradeSection}', '${idForOnclick}', 'Student'); return false;">
                        <i class="bi bi-printer me-2"></i> Print Student QR
                    </a>
                </li>
                <li>
                    <a class="dropdown-item" href="#" onclick="window.printGuardianQR('${nameForOnclick}', '${idForOnclick}', '${gradeSection}'); return false;">
                        <i class="bi bi-telegram me-2"></i> Print Guardian QR
                    </a>
                </li>
                <li>
                    <a class="dropdown-item" href="#" onclick="window.printBothQRsFromModal('${nameForOnclick}', '${idForOnclick}'); return false;">
                        <i class="bi bi-printer me-2"></i> Print Student + Guardian QR
                    </a>
                </li>
                <li>
                    <a class="dropdown-item" href="#" onclick="window.downloadQR(${studentId}); return false;">
                        <i class="bi bi-download me-2"></i> Download QR
                    </a>
                </li>
                <li><hr class="dropdown-divider"></li>
                <li>
                    <a class="dropdown-item text-danger" href="#" onclick="if(confirm('Are you sure you want to delete ${nameForOnclick}?')) { window.deleteStudent(${studentId}); } return false;">
                        <i class="bi bi-trash me-2"></i> Delete
                    </a>
                </li>
            </ul>
        </div>
    `;
}

// ============================================
// RENDER TABLE - PHASE 5.0 (With Dropdown Actions)
// ============================================

function renderTable() {
    const tbody = document.getElementById('studentsTableBody');
    if (!tbody) {
        console.warn(' Table body not found');
        return;
    }
    
    const students = AttendSync.Students.list.state.studentsData.length > 0 ? AttendSync.Students.list.state.studentsData : AttendSync.Students.list.state.filteredStudents;
    
    console.log(' Rendering table with', students.length, 'students');
    
    if (students.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="11" class="text-center py-4 text-muted">
                    <i class="bi bi-inbox display-6 d-block mb-2"></i>
                    No students match your filters
                </td>
            </tr>
        `;
        return;
    }
    
    let html = '';
    students.forEach((student, index) => {
        const fullName = getFullName(student);
        const grade = student.grade || 'N/A';
        const section = student.section || 'N/A';
        const parentName = student.guardian_name || student.father_name || student.mother_name || 'N/A';
        const contact = student.guardian_contact || 'N/A';
        const status = student.status || 'pending';
        const studentId = student.student_id || 'N/A';
        
        if (index === 0) {
            console.log(' First student being rendered:', {
                name: fullName,
                grade: grade,
                section: section,
                raw: student
            });
        }
        
        const telegramStatus = student.telegram_status || 'Pending';
        const isTelegramLinked = student.has_telegram === true || (String(telegramStatus).toLowerCase() === 'linked') || Boolean(student.telegram_chat_id && String(student.telegram_chat_id).trim() !== '' && String(student.telegram_chat_id) !== '0');
        // Three states: linked, link issued but not opened, no link issued at all.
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
        
        const hasQR = student.qr_code && student.qr_code !== '';
        const qrIconClass = hasQR ? 'text-primary' : 'text-muted';
        const qrTitle = hasQR ? 'QR Code available' : 'No QR Code';
        
        const photoHTML = getStudentPhotoHTML(student);
        
        html += `
            <tr data-student-id="${student.id || index}">
                <td class="col-check text-center"><input type="checkbox" class="form-check-input student-check" data-student-id="${student.id}" aria-label="Select ${escapeHtml(fullName)}"></td>
                <td class="col-id"><strong>${escapeHtml(studentId)}</strong></td>
                <td class="col-photo text-center">${photoHTML}</td>
                <td class="col-name">
                    <a href="#" class="text-decoration-none text-dark" onclick="window.viewStudent(${student.id}); return false;" aria-label="View details for ${escapeHtml(fullName)}">
                        <strong>${escapeHtml(fullName)}</strong>
                    </a>
                </td>
                <td class="col-grade text-center">${escapeHtml(grade)}</td>
                <td class="col-section"><span class="badge bg-secondary">${escapeHtml(section)}</span></td>
                <td class="col-parent">${escapeHtml(parentName)}</td>
                <td class="col-contact">${escapeHtml(contact)}</td>
                <td class="col-qr text-center">
                    <i class="bi bi-qr-code ${qrIconClass}" style="font-size:1.2rem; cursor:pointer;" role="button" tabindex="0" title="${escapeHtml(qrTitle)}" onclick="window.viewQR(${student.id})"></i>
                </td>
                <td class="col-status">
                    <span class="badge ${getStatusBadge(status)}">${escapeHtml(status.charAt(0).toUpperCase() + status.slice(1))}</span>
                    <span class="badge ${telegramBadgeClass} d-block mt-1" style="font-size:0.65rem;" title="${telegramTitle}">${telegramLabel}</span>
                </td>
                <td class="col-actions text-center">
                    ${renderActionsDropdown(student)}
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
    console.log(' Table rendered with', students.length, 'students');
    
    // Sync Select All state
    if (typeof window.updateSelectedCount === 'function') {
        window.updateSelectedCount();
    }

    // Check for pending student focus from Global Header Search
    if (typeof window.checkAndFocusPendingStudent === 'function') {
        window.checkAndFocusPendingStudent();
    }
}

// ============================================
// PHASE 5.0: DYNAMIC ROW ACTION HANDLER
// ============================================

/**
 * Handle action from dropdown menu
 * @param {string} action - The action to perform
 * @param {number} studentId - The student ID
 */
function handleStudentAction(action, studentId) {
    console.log('[ACTION] Performing', action, 'on student', studentId);
    
    var student = AttendSync.Students.list.state.studentsData  .find(function(s) { return s.id == studentId; });
    if (!student) {
        showNotification('Student not found', 'error');
        return;
    }
    
    switch(action) {
        case 'view':
            viewStudent(studentId);
            break;
        case 'edit':
            editStudent(studentId);
            break;
        case 'print_qr':
            var fullName = getFullName(student);
            printStudentQR(fullName, student.grade + '-' + student.section, student.student_id, 'Student');
            break;
        case 'print_guardian_qr':
            var fullName = getFullName(student);
            printGuardianQR(fullName, student.student_id, student.grade + '-' + student.section);
            break;
        case 'download_qr':
            downloadQR(studentId);
            break;
        case 'delete':
            if (confirm('Are you sure you want to delete ' + getFullName(student) + '?')) {
                deleteStudent(studentId);
            }
            break;
        default:
            console.warn('[ACTION] Unknown action:', action);
    }
}

// Expose to Namespace
AttendSync.Students.list.table.renderTable = renderTable;
AttendSync.Students.list.table.renderPagination = renderPagination;
AttendSync.Students.list.table.getStudentPhotoHTML = getStudentPhotoHTML;
AttendSync.Students.list.table.handleImageError = handleImageError;
AttendSync.Students.list.table.getInitialsHTML = getInitialsHTML;
AttendSync.Students.list.table.renderActionsDropdown = renderActionsDropdown;
AttendSync.Students.list.actions.handleStudentAction = handleStudentAction;

// Expose globally for compatibility (e.g. handleStudentAction used in generated HTML)
window.renderTable = renderTable;
window.renderPagination = renderPagination;
window.getStudentPhotoHTML = getStudentPhotoHTML;
window.handleImageError = handleImageError;
window.getInitialsHTML = getInitialsHTML;
window.renderActionsDropdown = renderActionsDropdown;
window.handleStudentAction = handleStudentAction;

console.log(' table.js loaded - Phase 5.0 Actions Dropdown Ready');
