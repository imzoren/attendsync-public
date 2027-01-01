// ============================================
// ATTENDANCE MODALS & QUICK POPOVER MODULE
// ============================================

// ============================================
// TEACHER ATTENDANCE MODAL
// ============================================

let selectedStatus = '';
let currentModalStudent = null;

function attachTeacherAttendanceEvents() {
    if (typeof isTeacher === 'function' && !isTeacher()) {
        console.log(' Admin mode - skipping teacher event attachment');
        return;
    }
    
    console.log(' Attaching teacher attendance events');
    
    const tbody = document.getElementById('matrixBody');
    if (tbody) {
        tbody.removeEventListener('click', handleStudentNameClick);
        tbody.addEventListener('click', handleStudentNameClick);
    }
}

function handleStudentNameClick(e) {
    const cell = e.target.closest('.col-name.student-name');
    if (!cell) return;
    
    if (typeof isTeacher === 'function' && !isTeacher()) {
        console.log(' Admin clicked - ignoring');
        return;
    }
    
    // Canonical lookup: by student id carried on the cell/row (rendered by
    // sheet.js). Name text is only a fallback  display names are formatted
    // ("Last, First M.") and do NOT match AttendanceState.full_name.
    let student = null;
    const studentId = cell.dataset.studentId ||
        (cell.closest('tr') || {}).dataset?.studentId;
    if (studentId && typeof AttendanceState !== 'undefined' &&
        typeof AttendanceState.getStudent === 'function') {
        student = AttendanceState.getStudent(studentId);
    }
    if (!student) {
        const studentName = cell.textContent.trim();
        student = typeof AttendanceState !== 'undefined' && typeof AttendanceState.getStudentByName === 'function' 
            ? AttendanceState.getStudentByName(studentName) 
            : null;
    }
    
    if (!student) {
        console.error('Student not found:', studentId || cell.textContent.trim());
        if (typeof showNotification === 'function') {
            showNotification('Student not found in data.', 'danger');
        }
        return;
    }
    
    openTeacherAttendanceModal(student);
}

function openTeacherAttendanceModal(student) {
    currentModalStudent = student;
    selectedStatus = '';
    
    const avatar = document.getElementById('modalStudentAvatar');
    const name = document.getElementById('modalStudentName');
    const id = document.getElementById('modalStudentId');
    const classInfo = document.getElementById('modalStudentClass');
    
    if (avatar) {
        const initials = student.full_name
            .split(' ')
            .map(n => n[0])
            .join('')
            .toUpperCase()
            .slice(0, 2);
        avatar.textContent = initials;
    }
    if (name) name.textContent = student.full_name;
    if (id) id.textContent = 'ID: ' + student.student_id;
    if (classInfo) classInfo.textContent = 'Grade ' + student.grade + ' - Section ' + student.section;
    
    const dateInput = document.getElementById('modalAttendanceDate');
    if (dateInput) {
        const dateStr = (typeof manilaTodayISO === 'function') ? manilaTodayISO() : new Date().toLocaleDateString('en-CA');
        dateInput.value = dateStr;
    }
    
    const today = dateInput ? dateInput.value : manilaTodayISO();
    const existingRecord = student.attendance ? student.attendance.find(a => a.date === today) : null;
    
    document.querySelectorAll('.status-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    
    if (existingRecord) {
        const statusMap = {
            'Present': 'Present',
            'Late': 'Late', 
            'Absent': 'Absent',
            'Excused': 'Excused'
        };
        if (existingRecord.status && statusMap[existingRecord.status]) {
            selectedStatus = existingRecord.status;
            const btn = document.querySelector(`.status-btn[data-status="${selectedStatus}"]`);
            if (btn) btn.classList.add('active');
        }
        
        if (existingRecord.time_in) {
            document.getElementById('modalTimeIn').value = existingRecord.time_in;
        }
        if (existingRecord.time_out) {
            document.getElementById('modalTimeOut').value = existingRecord.time_out;
        }
        if (existingRecord.remarks) {
            document.getElementById('modalRemarks').value = existingRecord.remarks;
        }
        if (existingRecord.notes) {
            document.getElementById('modalNotes').value = existingRecord.notes;
        }
    } else {
        const timeInEl = document.getElementById('modalTimeIn');
        const timeOutEl = document.getElementById('modalTimeOut');
        const remarksEl = document.getElementById('modalRemarks');
        const notesEl = document.getElementById('modalNotes');
        if (timeInEl) timeInEl.value = '';
        if (timeOutEl) timeOutEl.value = '';
        if (remarksEl) remarksEl.value = '';
        if (notesEl) notesEl.value = '';
    }
    
    const modal = document.getElementById('teacherModal');
    if (modal) {
        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden';
    }
}

function selectStatus(status) {
    selectedStatus = status;
    document.querySelectorAll('.status-btn').forEach(btn => {
        btn.classList.remove('active');
        if (btn.dataset.status === status) {
            btn.classList.add('active');
        }
    });
}

function resetTeacherModalState() {
    selectedStatus = '';
    currentModalStudent = null;
    document.body.style.overflow = '';
}
window._modalsResetTeacherModal = resetTeacherModalState;

function closeTeacherModal() {
    const modal = document.getElementById('teacherModal');
    if (modal) {
        modal.style.display = 'none';
    }
    resetTeacherModalState();
}

function submitTeacherAttendance() {
    if (!currentModalStudent) {
        if (typeof showNotification === 'function') {
            showNotification('No student selected.', 'danger');
        }
        return;
    }
    
    if (!selectedStatus) {
        if (typeof showNotification === 'function') {
            showNotification('Please select a status (Present, Late, Absent, or Excused).', 'warning');
        }
        return;
    }
    
    const dateInput = document.getElementById('modalAttendanceDate');
    const timeIn = document.getElementById('modalTimeIn')?.value || null;
    const timeOut = document.getElementById('modalTimeOut')?.value || null;
    const remarks = document.getElementById('modalRemarks')?.value.trim() || '';
    const notes = document.getElementById('modalNotes')?.value.trim() || '';
    
    const attendanceData = {
        student_id: currentModalStudent.id,
        attendance_date: dateInput ? dateInput.value : manilaTodayISO(),
        status: selectedStatus,
        time_in: timeIn,
        time_out: timeOut,
        remarks: remarks,
        notes: notes
    };
    
    const submitBtn = document.querySelector('.modal-actions .btn-primary');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Saving...';
    }
    
    fetch(APP.BACKEND + 'attendance_api.php?action=update_teacher_attendance', {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(attendanceData)
    })
    .then(response => {
        return response.json().catch(function(){ return { success: false, message: 'HTTP error: ' + response.status }; }).then(function(j){
            if (!response.ok && (!j || !j.message || /^HTTP error:/.test(j.message))) {
                if (response.status === 401) j.message = 'Session expired. Please login again.';
                else if (response.status === 403) j.message = j.message || 'Unauthorized. You do not have permission for this student.';
                else if (!j.message) j.message = 'HTTP error: ' + response.status;
            }
            j._httpStatus = response.status; j._httpOk = response.ok; return j;
        });
    })
    .then(data => {
        if (data && data.success) {
            if (typeof applyAttendanceCellToDOM === 'function' && currentModalStudent) {
                applyAttendanceCellToDOM(currentModalStudent.id, attendanceData.attendance_date, attendanceData.status);
            }

            var n = data.notification || (data.data && data.data.notification) || null;
            var notificationStatus = n ? (n.status || 'not sent') : 'not requested';
            var notificationTone = (n && (n.status === 'failed' || n.status === 'partial')) ? 'warning' : 'success';
            var extra = n ? (n.status === 'sent' ? ' Guardian notified.'
                : (n.status === 'skipped' && n.reason === 'absence_notifications_disabled') ? ' Guardian notifications are off.'
                : (' Guardian notification ' + (n.status || 'not sent') + '.')) : '';

            if (typeof showNotification === 'function') {
                showNotification(' Attendance updated successfully!' + extra, (n && (n.status === 'failed' || n.status === 'partial')) ? 'warning' : 'success');
            }

            var studentName = currentModalStudent ? currentModalStudent.full_name : 'Student';
            closeTeacherModal();

            if (window.ModalUI) {
                var isPartial = n && (n.status === 'failed' || n.status === 'partial');
                window.ModalUI.open({
                    id: 'attendanceSavedModal',
                    type: isPartial ? 'warning' : 'success',
                    title: isPartial ? 'Attendance Saved — Notification Issue' : 'Attendance Saved',
                    status: isPartial ? 'Saved, guardian not fully notified' : 'Saved successfully',
                    message: isPartial
                        ? 'Attendance for ' + studentName + ' was saved, but the guardian notification did not fully send.'
                        : 'Attendance for ' + studentName + ' was saved successfully.',
                    details: [
                        { label: 'Student', value: studentName },
                        { label: 'Date', value: attendanceData.attendance_date },
                        { label: 'Status', value: attendanceData.status, tone: 'success' },
                        { label: 'Guardian notification', value: notificationStatus, tone: notificationTone }
                    ],
                    actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
                });
            }

            setTimeout(() => {
                if (typeof refreshAttendance === 'function') {
                    refreshAttendance();
                }
            }, 300);
        } else {
            if (typeof showNotification === 'function') {
                showNotification(' ' + (data.message || 'Failed to update attendance.'), 'danger');
            }
            if (window.ModalUI) {
                window.ModalUI.error({
                    id: 'attendanceSaveFailedModal',
                    title: 'Attendance Not Saved',
                    status: 'No changes applied',
                    message: data.message || 'Failed to update attendance.',
                    details: [
                        { label: 'Student', value: currentModalStudent ? currentModalStudent.full_name : 'Student' },
                        { label: 'Date', value: attendanceData.attendance_date },
                        { label: 'Attempted status', value: attendanceData.status }
                    ],
                    note: 'The attendance record was not changed. Please try again.',
                    actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
                });
            }
        }
    })
    .catch(error => {
        console.error('Error saving attendance:', error);
        if (typeof showNotification === 'function') {
            showNotification(' Error: ' + error.message, 'danger');
        }
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'attendanceSaveFailedModal',
                title: 'Attendance Not Saved',
                status: 'Request failed',
                message: error && error.message ? error.message : 'Failed to update attendance.',
                note: 'The attendance record was not changed. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
        if (error.message.includes('Session expired')) {
            setTimeout(() => {
                if (window.ModalUI) {
                    window.ModalUI.confirm({
                        title: 'Session Expired',
                        message: 'Your session has expired. Please log in again.',
                        confirmLabel: 'Go to Login',
                        cancelLabel: 'Stay Here',
                        danger: false,
                        backdropDismiss: false
                    }).then(function (go) {
                        if (go) {
                            sessionStorage.clear();
                            window.location.href = 'login.html';
                        }
                    });
                } else if (confirm('Your session has expired. Please login again.')) {
                    sessionStorage.clear();
                    window.location.href = 'login.html';
                }
            }, 2000);
        }
    })
    .finally(() => {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="bi bi-check-circle"></i> Save Attendance';
        }
    });
}

function showModalToast(message) {
    const toast = document.createElement('div');
    toast.className = 'modal-toast';
    toast.innerHTML = '<i class="bi bi-check-circle-fill me-2"></i> ' + message;
    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add('toast-fade');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

document.addEventListener('click', function(event) {
    const modal = document.getElementById('teacherModal');
    if (modal && modal.style.display === 'flex') {
        if (event.target === modal) {
            closeTeacherModal();
        }
    }
});

document.addEventListener('keydown', function(event) {
    if (event.key === 'Escape') {
        const modal = document.getElementById('teacherModal');
        if (modal && modal.style.display === 'flex') {
            closeTeacherModal();
        }
    }
});

// ============================================
// QUICK ATTENDANCE POPOVER
// ============================================

let quickPopoverState = {
    isOpen: false,
    studentId: null,
    dateStr: null,
    currentCell: null,
    currentStatus: null
};

function attachQuickAttendanceEvents() {
    if (typeof isTeacher === 'function' && !isTeacher()) {
        console.log(' Admin mode - skipping quick attendance events');
        return;
    }
    
    console.log(' Attaching quick attendance popover events');
    
    const tbody = document.getElementById('matrixBody');
    if (tbody) {
        tbody.removeEventListener('click', handleDateCellClick);
        tbody.addEventListener('click', handleDateCellClick);
    }
}

function handleDateCellClick(e) {
    const cell = e.target.closest('.col-date:not(.weekend)');
    if (!cell) {
        if (window.quickPopoverStudentId) {
            closeQuickPopover();
        }
        // Also close excused details if clicking outside
        var detailsModal = document.getElementById('excusedDetailsModal');
        if (detailsModal && detailsModal.style.display==='flex' && !e.target.closest('#excusedDetailsModal .modal-container')) {
            // keep open if clicking inside modal
        }
        return;
    }
    
    const row = cell.closest('tr');
    if (!row) return;
    const studentId = row.dataset.studentId;
    if (!studentId) return;
    
    const dateStr = cell.dataset.date;
    if (!dateStr) return;

    // If clicking an existing EXCUSED cell, show Excused Details modal with proof
    try {
        if (typeof AttendanceState !== 'undefined' && AttendanceState.getStudent) {
            var stu = AttendanceState.getStudent(studentId);
            if (stu && stu.attendance) {
                var rec = stu.attendance.find(function(a){return a.date===dateStr;});
                if (rec && rec.status === 'Excused') {
                    // Close any quick popover and open details
                    if (typeof closeQuickPopover==='function') closeQuickPopover();
                    if (typeof openExcusedDetailsModal==='function') {
                        openExcusedDetailsModal(studentId, dateStr);
                        return;
                    }
                }
            }
        }
    } catch(err) { /* fallback to quick popover */ }
    
    // Toggle closed when clicking the same cell again.
    // State ownership: attendance.js canonical openQuickPopover sets
    // window.quickPopoverStudentId / window.quickPopoverDate.
    const popoverEl = document.getElementById('quickPopover');
    const isOpen = popoverEl && popoverEl.style.display !== 'none' && popoverEl.style.display !== '';
    // Respect both 'flex' and 'block' displays
    var displayStyle = popoverEl ? window.getComputedStyle(popoverEl).display : 'none';
    var isVisible = displayStyle !== 'none';
    if (isVisible &&
        window.quickPopoverStudentId === studentId && 
        window.quickPopoverDate === dateStr) {
        closeQuickPopover();
        return;
    }
    
    // Canonical signature (attendance.js): openQuickPopover(studentId, date)
    openQuickPopover(studentId, dateStr);
}

// NOTE: The quick-attendance popover implementation is owned by attendance.js
// (openQuickPopover / handleQuickAction / submitQuickAction /
// closeQuickPopover). The duplicate copies that previously lived here were removed
// because later-loaded attendance.js silently overrode them.

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.attachTeacherAttendanceEvents = attachTeacherAttendanceEvents;
window.openTeacherAttendanceModal = openTeacherAttendanceModal;
window.closeTeacherModal = closeTeacherModal;
window.selectStatus = selectStatus;
window.submitTeacherAttendance = submitTeacherAttendance;

window.attachQuickAttendanceEvents = attachQuickAttendanceEvents;
// NOTE: handleQuickAction / closeQuickPopover are owned
// by attendance.js (loaded after this file), which already exposes them on
// window. Re-assigning them here threw a ReferenceError at load time because
// they are not declared yet when this script evaluates.