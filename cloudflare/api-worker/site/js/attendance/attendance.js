// Consolidated Attendance Module - Modern Automatic Refresh
console.log(' attendance.js loaded successfully!');

// ============================================
// APP CONFIG - FIXED
// ============================================

if (typeof APP === 'undefined') {
    var APP = {
        BACKEND: '/backend/'  //  FIXED: Correct path
    };
    console.log(' APP object was undefined, created default:', APP);
}

// ============================================
// ATTENDANCE STATE MANAGEMENT
// ============================================

const AttendanceState = {
    students: [],
    currentGrade: '',
    currentSection: '',
    currentMonth: 0,
    currentYear: 0,
    currentStudentId: null,
    isTeacher: false,
    sf4Cache: {},
    isLoading: false,
    
    setStudents(data) {
        this.students = data;
    },
    
    getStudent(id) {
        return this.students.find(s => s.id == id);
    },
    
    getStudentByName(name) {
        return this.students.find(s => s.full_name === name);
    },
    
    getStudentByStudentId(studentId) {
        return this.students.find(s => s.student_id === studentId);
    },
    
    setCurrentClass(grade, section) {
        this.currentGrade = grade;
        this.currentSection = section;
    },
    
    setCurrentMonth(month) {
        this.currentMonth = month;
    },
    
    setCurrentYear(year) {
        this.currentYear = year;
    },
    
    setIsTeacher(isTeacher) {
        this.isTeacher = isTeacher;
    },
    
    getAttendanceForDate(studentId, date) {
        const student = this.getStudent(studentId);
        if (!student) return null;
        return student.attendance.find(a => a.date === date);
    },
    
    clearStudents() {
        this.students = [];
        console.log(' AttendanceState cleared');
    },
    
    cacheSF4Data(grade, section, data) {
        const key = grade + '|' + section;
        this.sf4Cache[key] = data;
        console.log(' Cached SF4 data for', key);
    },
    
    getCachedSF4Data(grade, section) {
        const key = grade + '|' + section;
        return this.sf4Cache[key] || null;
    },
    
    clearSF4Cache() {
        this.sf4Cache = {};
        console.log(' SF4 cache cleared');
    },
    
    setLoading(loading) {
        this.isLoading = loading;
    },
    
    isLoading() {
        return this.isLoading;
    }
};

// ============================================
// ROLE DETECTION HELPER
// ============================================

function getUserRole() {
    const userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            const user = JSON.parse(userData);
            return user.role || 'Teacher';
        } catch (e) {
            console.error('Error parsing user data:', e);
            return 'Teacher';
        }
    }
    return 'Teacher';
}

function isTeacher() {
    return getUserRole() === 'Teacher';
}

function isAdmin() {
    return getUserRole() === 'Administrator';
}

// ============================================
// RESEND TELEGRAM NOTIFICATION
// ============================================

function resendTelegram(attendanceId) {
    if (!attendanceId) {
        showNotification('No attendance record to resend.', 'warning');
        return;
    }
    
    if (!confirm('Resend Telegram notification to the parent/guardian?')) {
        return;
    }
    
    var btn = document.querySelector('.btn-resend-telegram[onclick*="' + attendanceId + '"]');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="bi bi-hourglass-split"></i>';
    }
    
    fetch(APP.BACKEND + 'attendance_api.php?action=resend_telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            attendance_id: parseInt(attendanceId)
        })
    })
    .then(function(response) { return response.json(); })
    .then(function(data) {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-telegram"></i>';
        }
        
        if (data.success) {
            showNotification('Telegram notification sent successfully!', 'success');
        } else {
            showNotification('Error: ' + data.message, 'danger');
        }
    })
    .catch(function(error) {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-telegram"></i>';
        }
        showNotification('Error: ' + error.message, 'danger');
    });
}

// ============================================
// GET TODAY DATE HELPER
// ============================================

function getToday() {
    var today = new Date();
    return today.getFullYear() + '-' + 
        String(today.getMonth() + 1).padStart(2, '0') + '-' + 
        String(today.getDate()).padStart(2, '0');
}

// ============================================
// RENDER ATTENDANCE SHEET - SYMBOLS ONLY + FUTURE DATE CHECK
//  FIXED: No automatic Absent - only displays "" when no record exists
//  FIXED: Removed (N) from total display - shows only present count
// ============================================

// ============================================
// EDIT STUDENT / DROP STUDENT FROM ATTENDANCE
// Implemented in js/attendance/requests.js
// (editStudentFromAttendance -> teacher edit REQUEST modal,
//  dropStudentFromAttendance -> drop request modal).
// Do NOT redefine them here - this file loads after requests.js
// and would override the real implementations.
// ============================================
// ============================================
// UPDATE ATTENDANCE SUMMARY - WITH NO RECORD
// ============================================

function updateAttendanceSummary(totalPresent, totalAbsent, totalLate, totalHalfDay, totalExcused, totalNoRecord, totalStudents, daysInMonth) {
    const footer = document.querySelector('.table-footer-official');
    if (!footer) return;
    
    const totalDays = daysInMonth || 31;
    const totalPossible = totalStudents * totalDays;
    const presentPercentage = totalPossible > 0 ? Math.round((totalPresent / totalPossible) * 100) : 0;
    
    footer.innerHTML = `
        <span>
            <strong>Summary:</strong> 
            Present: <span class="summary-present">${totalPresent}</span> | 
            Late: <span class="summary-late">${totalLate}</span> | 
            Half-Day: <span class="summary-half">${totalHalfDay}</span> | 
            Absent: <span class="summary-absent">${totalAbsent}</span> | 
            Excused: <span class="summary-excused">${totalExcused}</span> | 
            Attendance Rate: <span class="summary-rate">${presentPercentage}%</span>
        </span>
        <span>Total Students: ${totalStudents}</span>
    `;
}

// ============================================
// CANONICAL "TODAY" IN THE CONFIGURED SYSTEM TIMEZONE
// Never use toISOString() here  it is UTC and disagrees with
// Asia/Manila between 00:00 and 08:00 Manila time.
// ============================================

function manilaTodayISO() {
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila',
            year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(new Date()); // en-CA  YYYY-MM-DD
    } catch (e) {
        // Fallback: server-agnostic local date (still not UTC-shifted)
        var d = new Date();
        return d.getFullYear() + '-' +
            String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }
}
window.manilaTodayISO = manilaTodayISO;

// ============================================
// SF2 CELL — immediate DOM + in-memory sync after a manual save
// Additive only: refreshAttendance() remains the source of truth and is
// guaranteed to run after a save (see refresh queue above). This keeps the
// cell honest even while a re-render is in flight.
// ============================================

var _STATUS_CELL = {
    'Present':  { symbol: '\u2713', cls: 'status-present' },
    'Late':     { symbol: 'L',      cls: 'status-late' },
    'Half-Day': { symbol: '\u00BD', cls: 'status-halfday' },
    'Absent':   { symbol: '\u00D7', cls: 'status-absent' },
    'Excused':  { symbol: 'E',      cls: 'status-excused' },
    'Missing Time Out': { symbol: '!?', cls: 'status-missing' },
    'No Record':{ symbol: '\u2014', cls: 'status-norecord' }
};

function applyAttendanceCellToDOM(studentId, date, status) {
    try {
        var spec = _STATUS_CELL[status] || _STATUS_CELL['No Record'];
        var sid = String(parseInt(studentId, 10) || 0);
        var cell = document.querySelector('#matrixBody td.col-date[data-student-id="' + sid + '"][data-date="' + date + '"]');
        if (cell) {
            cell.textContent = spec.symbol;
            cell.className = cell.className
                .replace(/\bstatus-[a-z-]+\b/g, '')
                .replace(/\s{2,}/g, ' ')
                .trim() + ' ' + spec.cls;
        }
        // Keep the in-memory student record consistent so re-opening the
        // popover / modal shows the new status immediately.
        if (typeof AttendanceState !== 'undefined' && AttendanceState.getStudent) {
            var st = AttendanceState.getStudent(parseInt(studentId, 10) || studentId);
            if (st) {
                st.attendance = st.attendance || [];
                var idx = -1;
                for (var i = 0; i < st.attendance.length; i++) { if (st.attendance[i].date === date) { idx = i; break; } }
                if (idx >= 0) st.attendance[idx].status = status;
                else st.attendance.push({ date: date, status: status, session: 'computed', remarks: '' });
            }
        }
    } catch (e) { console.warn('applyAttendanceCellToDOM failed (non-fatal):', e); }
}

function notificationNote(n, legacyNote, status) {
    var s = n && n.status ? n.status : null;
    if (s === 'sent') return { text: 'Attendance updated to ' + status + '. Guardian notified.', kind: 'success' };
    if (s === 'partial') return { text: 'Attendance updated to ' + status + '. Guardian PARTIALLY notified — check records.', kind: 'warning' };
    if (s === 'failed') return { text: 'Attendance updated to ' + status + '. Guardian notification FAILED — check records.', kind: 'warning' };
    if (s === 'skipped' && n && n.reason === 'absence_notifications_disabled') return { text: 'Attendance updated to ' + status + '. Guardian notifications are off (no message sent).', kind: 'success' };
    if (s === 'skipped') return { text: 'Attendance updated to ' + status + '. No guardian message sent (' + ((n && n.reason) || 'skipped') + ').', kind: 'warning' };
    if (s === 'unchanged') return { text: 'Attendance already recorded as ' + status + '.', kind: 'success' };
    if (legacyNote) return { text: 'Attendance updated to ' + status + '. ' + legacyNote, kind: 'warning' };
    return { text: 'Attendance updated to ' + status + '.', kind: 'success' };
}

// ============================================
// OPEN QUICK POPOVER - TEACHER ONLY
// ============================================

function openQuickPopover(studentId, date) {
    // Only teachers can update attendance (admins read-only)
    if (!isTeacher()) {
        showNotification('Read-only mode. Only teachers can update attendance.', 'warning');
        return;
    }
    
    // Only ONE attendance modal at a time
    if (typeof closeDailyActionsModal === 'function') closeDailyActionsModal();
    
    // DATE VALIDATION (mirrors backend rule; Asia/Manila):
    // future dates must NOT open edit controls at all.
    if (date > manilaTodayISO()) {
        showNotification('Attendance cannot be recorded for a future date.', 'warning');
        return;
    }
    
    const student = AttendanceState.getStudent(studentId);
    if (!student) {
        showNotification('Student not found.', 'danger');
        return;
    }
    
    window.quickPopoverStudentId = studentId;
    window.quickPopoverDate = date;
    
    const popover = document.getElementById('quickPopover');
    if (!popover) return;
    
    // Identity + date
    document.getElementById('popoverStudentName').textContent =
        student.full_name || formatStudentName(student) || 'Student';
    var idEl = document.getElementById('popoverStudentId');
    if (idEl) idEl.textContent = student.student_id || '\u2014';
    document.getElementById('popoverDate').textContent = formatDate(date);
    
    // Current status from loaded matrix data (canonical backend result)
    const record = student.attendance ? student.attendance.find(function(a) {
        return a.date === date;
    }) : null;
    const currentStatus = record ? (record.status || 'No Record') : 'No Record';
    var curEl = document.getElementById('popoverCurrentStatus');
    if (curEl) curEl.textContent = currentStatus;
    
    // Reset selection highlight: show current status, none "chosen" yet.
    window._individualEditSelection = null;
    window._individualEditBusy = false;
    document.querySelectorAll('.quick-action').forEach(function(btn) {
        btn.classList.remove('active');
        btn.disabled = false;
        if (btn.dataset.status === currentStatus) {
            btn.classList.add('active');
        }
    });
    
    // Centered modal presentation (tablet friendly)
    popover.classList.add('quick-edit-modal');
    popover.style.display = 'flex';
}

// ============================================
// HANDLE QUICK ACTION  INSTANT SAVE
// Selecting a status immediately commits it through the canonical
// update_teacher_attendance endpoint. No Save/Confirm step: one decision,
// one tap. On failure the previous status stays and the error is shown.
// ============================================

function handleQuickAction(status) {
    const studentId = window.quickPopoverStudentId;
    const date = window.quickPopoverDate;
    
    if (!studentId || !date) {
        showNotification('Error: Missing student or date.', 'danger');
        return;
    }
    if (window._individualEditBusy) return; // one request at a time
    
    // DATE VALIDATION (client-side guard; backend enforces too)
    if (date > manilaTodayISO()) {
        showNotification('Attendance cannot be recorded for a future date.', 'warning');
        closeQuickPopover();
        return;
    }
    
    // EXCUSED requires proof flow: show reason + upload/camera instead of instant save
    if (status === 'Excused') {
        showExcusedProofForm(studentId, date);
        return;
    }
    submitQuickAction(studentId, date, status, null);
}

// ============================================
// EXCUSED PROOF FLOW (image proof, upload + camera, reusable security)
// ============================================
var _excuseProofFile = null; // File object selected or captured
var _excuseProofDataUrl = null;
var _excuseCameraStream = null;

function showExcusedProofForm(studentId, date) {
    var section = document.getElementById('excusedProofSection');
    if (!section) { submitQuickAction(studentId, date, 'Excused', null); return; }
    section.style.display = 'block';
    // Pre-fill reason from existing record if any
    var student = AttendanceState.getStudent(studentId);
    var rec = student && student.attendance ? student.attendance.find(function(a){return a.date===date;}) : null;
    var reasonInput = document.getElementById('excuseReasonInput');
    if (reasonInput) reasonInput.value = (rec && rec.remarks) ? rec.remarks : '';
    // Show existing proof preview if present
    clearExcuseProof();
    if (rec && rec.has_proof && rec.proof_path) {
        var previewWrap = document.getElementById('excuseProofPreviewWrap');
        var img = document.getElementById('excuseProofPreviewImg');
        var nameEl = document.getElementById('excuseProofFileName');
        var link = document.getElementById('excuseProofViewLink');
        if (rec.proof_mime && rec.proof_mime.indexOf('image')===0) {
            img.src = APP.BACKEND + 'attendance_api.php?action=get_excuse_proof&student_id=' + studentId + '&attendance_date=' + date;
            img.style.display = 'block';
            link.href = img.src;
            link.style.display = 'inline';
        }
        if (nameEl) nameEl.textContent = rec.proof_path ? ('Existing: ' + rec.proof_path.split('/').pop()) : '';
        if (previewWrap) previewWrap.style.display = 'block';
    }
    // Highlight Excused button
    document.querySelectorAll('.quick-action').forEach(function(btn){
        btn.classList.toggle('active', btn.dataset.status === 'Excused');
    });
}

function handleExcuseFileSelect(input) {
    var file = input.files && input.files[0];
    if (!file) return;
    // Validate type/size client-side (backend will re-validate)
    var allowed = ['image/jpeg','image/jpg','image/png','image/webp'];
    if (allowed.indexOf(file.type) === -1) {
        showNotification('Only JPG, PNG, WEBP images allowed.', 'warning');
        input.value = '';
        return;
    }
    if (file.size > 5*1024*1024) {
        showNotification('File too large. Max 5MB.', 'warning');
        input.value = '';
        return;
    }
    _excuseProofFile = file;
    _excuseProofDataUrl = null;
    var reader = new FileReader();
    reader.onload = function(e){
        var img = document.getElementById('excuseProofPreviewImg');
        var wrap = document.getElementById('excuseProofPreviewWrap');
        var nameEl = document.getElementById('excuseProofFileName');
        if (img) { img.src = e.target.result; img.style.display='block'; }
        if (wrap) wrap.style.display='block';
        if (nameEl) nameEl.textContent = file.name + ' (' + (file.size/1024).toFixed(1) + ' KB)';
        var link = document.getElementById('excuseProofViewLink');
        if (link) link.style.display='none';
    };
    reader.readAsDataURL(file);
}

function clearExcuseProof() {
    _excuseProofFile = null;
    _excuseProofDataUrl = null;
    var input = document.getElementById('excuseProofFile');
    if (input) input.value = '';
    var img = document.getElementById('excuseProofPreviewImg');
    var wrap = document.getElementById('excuseProofPreviewWrap');
    var nameEl = document.getElementById('excuseProofFileName');
    var link = document.getElementById('excuseProofViewLink');
    if (img) { img.src=''; img.style.display='none'; }
    if (nameEl) nameEl.textContent='';
    if (link) link.style.display='none';
    // keep wrap hidden unless existing proof shown by caller
    if (wrap && !wrap.dataset.keep) wrap.style.display='none';
    closeExcuseCamera();
}

function openExcuseCamera() {
    var video = document.getElementById('excuseCameraVideo');
    var wrap = document.getElementById('excuseCameraWrap');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        // Fallback: trigger file input with capture
        var fileInput = document.getElementById('excuseProofFile');
        if (fileInput) fileInput.click();
        return;
    }
    wrap.style.display='block';
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio:false })
        .then(function(stream){
            _excuseCameraStream = stream;
            video.srcObject = stream;
            video.play();
        })
        .catch(function(err){
            showNotification('Camera not available: ' + err.message, 'warning');
            wrap.style.display='none';
            // Fallback to file input
            var fileInput = document.getElementById('excuseProofFile');
            if (fileInput) fileInput.click();
        });
}

function closeExcuseCamera() {
    var wrap = document.getElementById('excuseCameraWrap');
    if (wrap) wrap.style.display='none';
    if (_excuseCameraStream) {
        _excuseCameraStream.getTracks().forEach(function(t){ t.stop(); });
        _excuseCameraStream = null;
    }
    var video = document.getElementById('excuseCameraVideo');
    if (video) video.srcObject = null;
}

function captureExcusePhoto() {
    var video = document.getElementById('excuseCameraVideo');
    var canvas = document.getElementById('excuseCameraCanvas');
    if (!video || !canvas || video.videoWidth===0) {
        showNotification('Camera not ready', 'warning');
        return;
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(function(blob){
        if (!blob) return;
        _excuseProofFile = new File([blob], 'camera_capture.jpg', {type:'image/jpeg'});
        _excuseProofDataUrl = canvas.toDataURL('image/jpeg', 0.85);
        var img = document.getElementById('excuseProofPreviewImg');
        var wrap = document.getElementById('excuseProofPreviewWrap');
        var nameEl = document.getElementById('excuseProofFileName');
        if (img) { img.src = _excuseProofDataUrl; img.style.display='block'; }
        if (wrap) wrap.style.display='block';
        if (nameEl) nameEl.textContent = 'camera_capture.jpg (' + (blob.size/1024).toFixed(1) + ' KB)  captured';
        closeExcuseCamera();
    }, 'image/jpeg', 0.85);
}

function submitExcusedWithProof() {
    var studentId = window.quickPopoverStudentId;
    var date = window.quickPopoverDate;
    if (!studentId || !date) {
        showNotification('Missing student or date', 'danger');
        return;
    }
    var reason = (document.getElementById('excuseReasonInput')||{}).value || '';
    // Use FormData to support file + fields (reuses student photo pattern)
    var fd = new FormData();
    fd.append('student_id', parseInt(studentId));
    fd.append('attendance_date', date);
    fd.append('status', 'Excused');
    fd.append('remarks', reason);
    fd.append('notes', '');
    fd.append('time_in', '');
    fd.append('time_out', '');
    if (_excuseProofFile) {
        fd.append('excuse_proof', _excuseProofFile);
    }
    window._individualEditBusy = true;
    document.querySelectorAll('.quick-action').forEach(function(btn){ btn.disabled=true; });
    fetch(APP.BACKEND + 'attendance_api.php?action=update_teacher_attendance', {
        method: 'POST',
        credentials: 'include',
        body: fd
    })
    .then(function(response){
        return response.json().catch(function(){ return { success: false, message: 'HTTP error: ' + response.status }; }).then(function(j){ j.__httpOk = response.ok; j.__httpStatus = response.status; return j; });
    })
    .then(function(result){
        if (result && result.success) {
            if (typeof applyAttendanceCellToDOM === 'function') applyAttendanceCellToDOM(studentId, date, 'Excused');
            var dNot = (result.data && result.data.notification) || null;
            var note = typeof notificationNote === 'function' ? notificationNote(dNot, null, 'Excused') : { text: 'Excused attendance saved.', kind: 'success' };
            showNotification(note.text, note.kind);
            closeQuickPopover();
            clearExcuseProof();
            var sec = document.getElementById('excusedProofSection'); if (sec) sec.style.display='none';
            window._individualEditBusy = false;
            refreshAttendance();
        } else {
            window._individualEditBusy = false;
            document.querySelectorAll('.quick-action').forEach(function(btn){ btn.disabled=false; });
            showNotification('Not saved: ' + ((result && result.message) || ('HTTP ' + (result && result.__httpStatus))), 'danger');
        }
    })
    .catch(function(error){
        window._individualEditBusy = false;
        document.querySelectorAll('.quick-action').forEach(function(btn){ btn.disabled=false; });
        showNotification('Error: ' + error.message, 'danger');
    });
}

// Override close to also clear proof section and camera
var _origCloseQuickPopover = closeQuickPopover;
closeQuickPopover = function() {
    var sec = document.getElementById('excusedProofSection');
    if (sec) sec.style.display='none';
    clearExcuseProof();
    if (typeof _origCloseQuickPopover === 'function') _origCloseQuickPopover();
    else {
        var popover = document.getElementById('quickPopover');
        if (popover) popover.style.display='none';
        window.quickPopoverStudentId=null; window.quickPopoverDate=null;
        window._individualEditBusy=false;
    }
};

// ============================================
// EXCUSED DETAILS MODAL (view proof)
// ============================================
function openExcusedDetailsModal(studentId, date) {
    var student = AttendanceState.getStudent(studentId);
    if (!student) { showNotification('Student not found','danger'); return; }
    var rec = student.attendance ? student.attendance.find(function(a){return a.date===date;}) : null;
    if (!rec || rec.status!=='Excused') {
        // Fallback to server fetch for fresh proof info
        fetch(APP.BACKEND + 'attendance_api.php?action=get_excuse_details&student_id=' + studentId + '&attendance_date=' + date, {credentials:'include'})
            .then(function(r){return r.json();})
            .then(function(res){
                if (res.success) renderExcusedDetailsModal(student, date, res.data);
                else showNotification(res.message||'No excused record','warning');
            });
        return;
    }
    // Use cached data plus fetch to ensure proof_path freshness
    fetch(APP.BACKEND + 'attendance_api.php?action=get_excuse_details&student_id=' + studentId + '&attendance_date=' + date, {credentials:'include'})
        .then(function(r){return r.json();})
        .then(function(res){
            if (res.success) renderExcusedDetailsModal(student, date, res.data);
            else renderExcusedDetailsModal(student, date, {student_name:student.full_name, attendance_date:date, status:rec.status, remarks:rec.remarks, has_proof:rec.has_proof, proof_path:rec.proof_path, proof_mime:rec.proof_mime});
        })
        .catch(function(){ renderExcusedDetailsModal(student, date, {student_name:student.full_name, attendance_date:date, status:rec.status, remarks:rec.remarks, has_proof:rec.has_proof, proof_path:rec.proof_path, proof_mime:rec.proof_mime}); });
}

function renderExcusedDetailsModal(student, date, data) {
    var modal = document.getElementById('excusedDetailsModal');
    if (!modal) return;
    document.getElementById('excusedDetailStudent').textContent = data.student_name || student.full_name;
    document.getElementById('excusedDetailDate').textContent = formatDate(data.attendance_date || date);
    document.getElementById('excusedDetailReason').textContent = data.remarks || '';
    var img = document.getElementById('excusedDetailProofImg');
    var docWrap = document.getElementById('excusedDetailProofDoc');
    var docName = document.getElementById('excusedDetailProofDocName');
    var docLink = document.getElementById('excusedDetailProofDocLink');
    var noProof = document.getElementById('excusedDetailNoProof');
    var viewLink = document.getElementById('excusedDetailViewLink');
    // Reset
    img.style.display='none'; docWrap.style.display='none'; noProof.style.display='none'; viewLink.style.display='none';
    if (data.has_proof && data.proof_path) {
        var proofUrl = APP.BACKEND + 'attendance_api.php?action=get_excuse_proof&student_id=' + student.id + '&attendance_date=' + date;
        viewLink.href = proofUrl; viewLink.style.display='inline';
        if (data.proof_mime && data.proof_mime.indexOf('image')===0) {
            img.src = proofUrl;
            img.style.display='block';
        } else {
            docWrap.style.display='block';
            docName.textContent = (data.proof_path||'').split('/').pop();
            docLink.href = proofUrl;
        }
    } else {
        noProof.style.display='block';
    }
    // store for edit
    modal.dataset.studentId = student.id;
    modal.dataset.date = date;
    modal.style.display='flex';
    document.body.style.overflow='hidden';
    // Viewport-level adopt
    if (typeof getAttendanceModalRoot==='function') {
        var root = getAttendanceModalRoot();
        if (modal.parentElement!==root) root.appendChild(modal);
    }
}

function closeExcusedDetailsModal() {
    var modal = document.getElementById('excusedDetailsModal');
    if (modal) modal.style.display='none';
    document.body.style.overflow='';
}

function editExcusedFromDetails() {
    var modal = document.getElementById('excusedDetailsModal');
    var sid = modal ? modal.dataset.studentId : null;
    var d = modal ? modal.dataset.date : null;
    closeExcusedDetailsModal();
    if (sid && d) openQuickPopover(sid, d);
    setTimeout(function(){
        showExcusedProofForm(sid, d);
    }, 100);
}

window.openExcusedDetailsModal = openExcusedDetailsModal;
window.closeExcusedDetailsModal = closeExcusedDetailsModal;
window.editExcusedFromDetails = editExcusedFromDetails;
window.handleExcuseFileSelect = handleExcuseFileSelect;
window.openExcuseCamera = openExcuseCamera;
window.closeExcuseCamera = closeExcuseCamera;
window.captureExcusePhoto = captureExcusePhoto;
window.clearExcuseProof = clearExcuseProof;
window.submitExcusedWithProof = submitExcusedWithProof;
window.showExcusedProofForm = showExcusedProofForm;

// ============================================
// SUBMIT QUICK ACTION
// ============================================

function submitQuickAction(studentId, date, status, reason) {
    const data = {
        student_id: parseInt(studentId),
        attendance_date: date,
        // SESSION-SPECIFIC: backend detects the current session from the
        // real server clock (att_detectSessionForDate).  No scope:day
        // mirror  only the active session is written.
        status: status,
        time_in: null,
        time_out: null,
        remarks: reason || '',
        notes: ''
    };

    window._individualEditBusy = true;
    document.querySelectorAll('.quick-action').forEach(function(btn) {
        btn.disabled = true;
        btn.classList.toggle('active', btn.dataset.status === status);
    });

    fetch(APP.BACKEND + 'attendance_api.php?action=update_teacher_attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(data)
    })
    .then(function(response) {
        return response.json().catch(function(){ return { success: false, message: 'HTTP error: ' + response.status }; });
    })
    .then(function(result) {
        if (result && result.success) {
            var d = result.data || {};
            // Attendance update and notification are reported SEPARATELY:
            // an unlinked guardian is not an attendance failure.
            if (typeof applyAttendanceCellToDOM === 'function') applyAttendanceCellToDOM(studentId, date, status);
            var nn = typeof notificationNote === 'function' ? notificationNote(d.notification, d.telegram_note, status)
                     : { text: 'Attendance updated to ' + status + '.', kind: 'success' };
            showNotification(nn.text, nn.kind);
            closeQuickPopover();

            if (window.ModalUI) {
                var details = [
                    { label: 'Date', value: date },
                    { label: 'Status', value: status, tone: 'success' }
                ];
                if (d.notification) {
                    details.push({
                        label: 'Guardian notification',
                        value: d.notification.status || 'not sent',
                        tone: d.notification.status === 'failed' ? 'warning' : 'success'
                    });
                }

                var isPartial = d.notification && (d.notification.status === 'failed' || d.notification.status === 'partial');
                window.ModalUI.open({
                    id: 'attendanceSavedModal',
                    type: isPartial ? 'warning' : 'success',
                    title: isPartial ? 'Attendance Saved — Notification Issue' : 'Attendance Saved',
                    status: isPartial ? 'Saved, guardian not fully notified' : 'Saved successfully',
                    message: isPartial
                        ? 'The attendance record was saved, but the guardian notification did not fully send.'
                        : 'The attendance record was saved successfully.',
                    details: details,
                    actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
                });
            }

            refreshAttendance();
        } else {
            // Failure: keep previous status, re-enable buttons, show error.
            window._individualEditBusy = false;
            document.querySelectorAll('.quick-action').forEach(function(btn) {
                btn.disabled = false;
                btn.classList.remove('active');
            });
            showNotification('Not saved: ' + (result.message || 'update failed.'), 'danger');
            if (window.ModalUI) {
                window.ModalUI.error({
                    id: 'attendanceSaveFailedModal',
                    title: 'Attendance Not Saved',
                    status: 'Previous status kept',
                    message: result.message || 'The attendance update failed.',
                    details: [
                        { label: 'Date', value: date },
                        { label: 'Attempted status', value: status }
                    ],
                    note: 'The attendance record was not changed. Please try again.',
                    actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
                });
            }
        }
    })
    .catch(function(error) {
        window._individualEditBusy = false;
        document.querySelectorAll('.quick-action').forEach(function(btn) {
            btn.disabled = false;
            btn.classList.remove('active');
        });
        showNotification('Error: ' + error.message, 'danger');
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'attendanceSaveFailedModal',
                title: 'Attendance Not Saved',
                status: 'Request failed',
                message: error && error.message ? error.message : 'The attendance update failed.',
                note: 'The attendance record was not changed. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        }
    });
}

// ============================================
// CLOSE QUICK POPOVER
// ============================================

function closeQuickPopover() {
    const popover = document.getElementById('quickPopover');
    if (popover) popover.style.display = 'none';
    window.quickPopoverStudentId = null;
    window.quickPopoverDate = null;
    window._individualEditSelection = null;
    window._individualEditBusy = false;
    document.querySelectorAll('.quick-action').forEach(function(btn) {
        btn.disabled = false;
        btn.classList.remove('active');
    });
}

// ============================================
// FORMAT DATE HELPER
// ============================================

function formatDate(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ============================================
// SHOW NO DATA MESSAGE
// ============================================

function showNoDataMessage(message) {
    const noData = document.getElementById('noDataMessage');
    if (!noData) return;
    
    noData.style.display = 'block';
    noData.innerHTML = `
        <i class="bi bi-info-circle" style="font-size:2rem; color:#8b5cf6;"></i>
        <p style="margin-top:8px;">${message || 'No data available.'}</p>
    `;
}

// ============================================
// SHOW TABLE LOADING
// ============================================

function showTableLoading(show) {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) {
        overlay.style.display = show ? 'flex' : 'none';
    }
}

// ============================================

// ============================================
// LOAD GRADES - ALLOWS ADMIN TO VIEW
// ============================================

function loadGrades() {
    console.log(' Loading grades from attendance_api.php...');
    
    const gradeFilter = document.getElementById('gradeFilter');
    if (!gradeFilter) {
        console.error(' gradeFilter element not found!');
        return;
    }
    
    gradeFilter.innerHTML = '<option value="">Loading grades...</option>';
    
    fetch(APP.BACKEND + 'attendance_api.php?action=get_grades', { credentials: 'same-origin' })
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(function(data) {
            console.log(' Grades received:', data);
            
            if (data.success && data.data && data.data.length > 0) {
                var grades = data.data.map(function(item) {
                    return item.grade || item;
                });
                
                var sortedGrades = [...new Set(grades)].sort(function(a, b) { return a - b; });
                
                gradeFilter.innerHTML = '<option value="">Select Grade</option>';
                sortedGrades.forEach(function(grade) {
                    var option = document.createElement('option');
                    option.value = grade;
                    option.textContent = 'Grade ' + grade;
                    gradeFilter.appendChild(option);
                });
                
                // Auto-select grade: prefer target grade from Risk Management / deep link if present
                var targetGrade = sessionStorage.getItem('sf2HighlightGrade');
                var selectedGrade = null;
                if (targetGrade) {
                    selectedGrade = sortedGrades.find(function(g) {
                        return String(g).trim() === String(targetGrade).trim();
                    });
                }
                if (!selectedGrade) {
                    selectedGrade = sortedGrades[0];
                }
                
                if (selectedGrade) {
                    gradeFilter.value = selectedGrade;
                    console.log(' Auto-selected grade:', selectedGrade);
                    loadSections(selectedGrade);
                } else {
                    gradeFilter.innerHTML = '<option value="">No grades found</option>';
                    showNoDataMessage('No grades found. Please add students first.');
                }
            } else {
                gradeFilter.innerHTML = '<option value="">No grades found</option>';
                showNoDataMessage('No grades found. Please add students first.');
            }
        })
        .catch(function(error) {
            console.error(' Error loading grades:', error);
            gradeFilter.innerHTML = '<option value="">Error loading grades</option>';
            showNoDataMessage('Unable to load grades. Please try again.');
            showNotification('Error loading grades: ' + error.message, 'danger');
        });
}

function loadSections(grade) {
    console.log(' loadSections called with grade:', grade);
    
    const sectionFilter = document.getElementById('sectionFilter');
    if (!sectionFilter) {
        console.error(' sectionFilter element not found!');
        return;
    }
    
    if (!grade) {
        grade = document.getElementById('gradeFilter')?.value;
    }
    
    if (!grade || grade === '' || grade === 'Select Grade' || grade === 'Loading grades...') {
        sectionFilter.innerHTML = '<option value="">Select grade first</option>';
        showNoDataMessage('Please select a grade first.');
        return;
    }
    
    console.log(' Loading sections for grade:', grade);
    sectionFilter.innerHTML = '<option value="">Loading sections...</option>';
    
    fetch(APP.BACKEND + 'attendance_api.php?action=get_sections&grade=' + encodeURIComponent(grade), { credentials: 'same-origin' })
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(function(data) {
            console.log(' Sections received:', data);
            
            if (data.success && data.data && data.data.length > 0) {
                var sections = data.data.map(function(item) {
                    return item.section || item;
                });
                
                var sortedSections = sections.sort(function(a, b) {
                    var aNum = parseInt(a);
                    var bNum = parseInt(b);
                    if (!isNaN(aNum) && !isNaN(bNum)) {
                        return aNum - bNum;
                    }
                    return a.localeCompare(b);
                });
                
                sectionFilter.innerHTML = '<option value="">Select Section</option>';
                sortedSections.forEach(function(section) {
                    var option = document.createElement('option');
                    option.value = section;
                    option.textContent = section;
                    sectionFilter.appendChild(option);
                });
                
                // Auto-select section: prefer target section from Risk Management / deep link if present
                var targetSection = sessionStorage.getItem('sf2HighlightSection');
                var selectedSection = null;
                if (targetSection) {
                    selectedSection = sortedSections.find(function(s) {
                        return String(s).trim().toLowerCase() === String(targetSection).trim().toLowerCase();
                    });
                }
                if (!selectedSection) {
                    selectedSection = sortedSections[0];
                }
                
                if (selectedSection) {
                    sectionFilter.value = selectedSection;
                    console.log(' Auto-selected section:', selectedSection);
                    setTimeout(function() {
                        reloadActiveAttendanceView();
                    }, 300);
                } else {
                    sectionFilter.innerHTML = '<option value="">No sections found</option>';
                    showNoDataMessage('No sections found for Grade ' + grade);
                }
            } else {
                sectionFilter.innerHTML = '<option value="">No sections found</option>';
                showNoDataMessage('No sections found for Grade ' + grade);
            }
        })
        .catch(function(error) {
            console.error(' Error loading sections:', error);
            sectionFilter.innerHTML = '<option value="">Error loading sections</option>';
            showNotification('Error loading sections: ' + error.message, 'danger');
        });
}

// ============================================
// SETUP ATTENDANCE EVENT LISTENERS
// SINGLE OWNER of the filter change events (the duplicate copy that lived
// in filters.js was removed). Changes route to whichever SF tab is active:
// SF2 re-fetches the matrix; SF4 (Admin) re-runs the monthly summary 
// both from the database, so neither view can go stale.
// ============================================

function activeAttendanceTab() {
    var sf4Content = document.getElementById('sf4Content');
    return (sf4Content && sf4Content.classList.contains('active')) ? 'sf4' : 'sf2';
}

function reloadActiveAttendanceView() {
    if (activeAttendanceTab() === 'sf4' && typeof loadSF4Data === 'function') {
        loadSF4Data();
    } else if (typeof refreshAttendance === 'function') {
        refreshAttendance();
    }
}
window.reloadActiveAttendanceView = reloadActiveAttendanceView;

function setupAttendanceEventListeners() {
    console.log(' Setting up attendance event listeners...');
    
    const gradeFilter = document.getElementById('gradeFilter');
    const sectionFilter = document.getElementById('sectionFilter');
    const monthFilter = document.getElementById('monthFilter');
    const schoolYearFilter = document.getElementById('schoolYearFilter');
    const excelBtn = document.getElementById('excelBtn');
    
    if (gradeFilter) {
        gradeFilter.onchange = function() {
            var grade = this.value;
            console.log(' Grade changed to:', grade);
            if (grade && grade !== '' && grade !== 'Select Grade' && grade !== 'Loading grades...') {
                loadSections(grade);
            } else {
                var sectionFilterEl = document.getElementById('sectionFilter');
                if (sectionFilterEl) {
                    sectionFilterEl.innerHTML = '<option value="">Select grade first</option>';
                }
                showNoDataMessage('Please select a grade.');
            }
        };
        console.log(' Grade change event attached');
    }
    
    if (sectionFilter) {
        sectionFilter.onchange = function() {
            var section = this.value;
            var grade = document.getElementById('gradeFilter')?.value;
            console.log(' Section changed to:', section, 'Grade:', grade);
            
            if (grade && section && grade !== '' && grade !== 'Select Grade' && grade !== 'Loading grades...') {
                console.log(' Both grade and section selected, refreshing view...');
                reloadActiveAttendanceView();
            } else {
                showNoDataMessage('Please select both grade and section.');
            }
        };
        console.log(' Section change event attached');
    }
    
    if (monthFilter) {
        monthFilter.onchange = function() {
            console.log(' Month changed to:', this.value);
            reloadActiveAttendanceView();
        };
        console.log(' Month change event attached');
    }
    
    if (schoolYearFilter) {
        schoolYearFilter.onchange = function() {
            console.log(' School Year changed to:', this.value);
            reloadActiveAttendanceView();
        };
        console.log(' School Year change event attached');
    }
    
    if (excelBtn) {
        // SF2 direct download  must use exportSF2Excel (current filters). Fallback kept for compat.
        excelBtn.onclick = function(e) {
            e.preventDefault();
            if (typeof exportSF2Excel === 'function') {
                exportSF2Excel();
            } else if (typeof window.exportSF2Excel === 'function') {
                window.exportSF2Excel();
            } else {
                exportAttendanceExcel();
            }
        };
        console.log(' Excel button event attached (SF2 direct)');
    }
    
    console.log(' Attendance event listeners setup complete');
}
window.setupAttendanceEventListenersCanonical = setupAttendanceEventListeners;

// ============================================
// EXPORT ATTENDANCE EXCEL
// ============================================

function exportAttendanceExcel() {
    // SF2 direct: legacy alias must trigger same flow as Export button
    if (typeof exportSF2Excel === 'function') {
        return exportSF2Excel();
    }
    if (typeof window.exportSF2Excel === 'function') {
        return window.exportSF2Excel();
    }
    var gradeFilter = document.getElementById('gradeFilter');
    var sectionFilter = document.getElementById('sectionFilter');
    var monthFilter = document.getElementById('monthFilter');
    var schoolYearFilter = document.getElementById('schoolYearFilter');
    
    var hiddenGrade = document.getElementById('hiddenGrade');
    var hiddenSection = document.getElementById('hiddenSection');
    
    var grade = gradeFilter ? gradeFilter.value : '';
    var section = sectionFilter ? sectionFilter.value : '';
    
    if (hiddenGrade && hiddenSection && (!grade || grade === 'Select Grade')) {
        grade = hiddenGrade.value;
        section = hiddenSection.value;
    }
    
    var month = monthFilter ? monthFilter.value : '';
    var schoolYear = schoolYearFilter ? schoolYearFilter.value : '';
    
    if (!grade || !section) {
        showNotification('Please select grade and section first.', 'warning');
        return;
    }
    
    var exportYear = APP.syCalendarYear(schoolYear, month);
    window.location.href = APP.BACKEND + 'excel_export.php?grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section) + '&month=' + month + '&year=' + exportYear + '&school_year=' + encodeURIComponent(schoolYear);
}

// ============================================
// INIT SF4 DISPLAY MODE
// ============================================

function initSF4DisplayMode() {
    console.log(' Initializing SF4 display mode');
    if (typeof loadSF4Data === 'function') {
        loadSF4Data();
    }
}

// ============================================
// LOAD SF4 DATA
// ============================================




// ============================================
// VIEWPORT-LEVEL MODAL ROOT (single canonical layer)
// ============================================
// All attendance modals (individual quick editor, full teacher editor,
// bulk date-header actions) are adopted into this body-level container,
// so they can never be positioned by  or clipped/stacked inside  the
// sidebar, the SF2 table wrapper, or any #page-content ancestor.
// The router wipes #page-content on every SPA navigation; modals living
// here survive that and are de-duplicated on re-entry by
// adoptAttendanceModal() below.

function getAttendanceModalRoot() {
    var root = document.getElementById('attendance-modal-root');
    if (!root || !root.isConnected) {
        root = document.createElement('div');
        root.id = 'attendance-modal-root';
        document.body.appendChild(root);
    }
    return root;
}

/**
 * Move a page-embedded modal into the viewport-level root.
 * On SPA re-entry a FRESH copy of the modal arrives inside the newly
 * injected page HTML while a stale copy may still sit in the root;
 * the stale copy is removed first, so there is always exactly ONE node
 * per id, freshly adopted from the current page markup.
 */
function adoptAttendanceModal(id) {
    var root = getAttendanceModalRoot();
    var scope = document.getElementById('page-content') || document;
    var fresh = scope.querySelector('#' + id);
    var existing = root.querySelector('#' + id);

    if (existing && existing !== fresh) {
        existing.remove(); // stale node from a previous visit
    }
    var node = fresh || existing;
    if (node && node.parentElement !== root) {
        root.appendChild(node);
    }
    return node || null;
}

window.getAttendanceModalRoot = getAttendanceModalRoot;
window.adoptAttendanceModal = adoptAttendanceModal;

// ============================================
// INITIALIZATION - SF4 ONLY FOR ADMIN
// ============================================

function initAttendancePage() {
    console.log(' initAttendancePage called!');

    // Viewport-level modal architecture: hoist both page-embedded modals
    // into the body-level root BEFORE any click handlers can open them.
    adoptAttendanceModal('quickPopover');
    adoptAttendanceModal('teacherModal');

    var userRole = getUserRole();
    console.log(' User role:', userRole);
    AttendanceState.setIsTeacher(userRole === 'Teacher');
    
    var sf4Tab = document.querySelector('.sf-tab[data-tab="sf4"]');
    var sf4Content = document.getElementById('sf4Content');
    var sf2Tab = document.querySelector('.sf-tab[data-tab="sf2"]');
    var sf2Content = document.getElementById('sf2Content');
    
    var isAdminUser = userRole === 'Administrator';
    var isTeacherUser = userRole === 'Teacher';
    
    if (isTeacherUser) {
        console.log(' Teacher mode - Showing only SF2 (SF4 is Admin-only)');
        var maaBtn = document.getElementById('markAllAbsentBtn');
        if (maaBtn) maaBtn.style.display = '';
        if (sf4Tab) sf4Tab.style.display = 'none';
    } else if (isAdminUser) {
        console.log(' Admin mode - Showing both SF2 and SF4');
        // SF2 is the default view; the SF4 tab stays available.
        if (sf2Tab) sf2Tab.classList.add('active');
        if (sf2Content) sf2Content.classList.add('active');
        if (sf4Tab) { sf4Tab.classList.add('visible'); sf4Tab.style.display = ''; }
        if (sf4Content) { sf4Content.classList.add('visible'); }
    } else {
        console.log(' Unknown role - Showing only SF2');
        if (sf2Tab) sf2Tab.classList.add('active');
        if (sf2Content) sf2Content.classList.add('active');
        if (sf4Tab) sf4Tab.classList.remove('visible');
        if (sf4Tab) sf4Tab.style.display = 'none';
        if (sf4Content) sf4Content.classList.remove('visible');
        if (sf4Content) sf4Content.style.display = 'none';
    }
    
    var monthFilter = document.getElementById('monthFilter');
    if (monthFilter) {
        var currentMonth = new Date().getMonth() + 1;
        var optionExists = false;
        for (var i = 0; i < monthFilter.options.length; i++) {
            if (parseInt(monthFilter.options[i].value) === currentMonth) {
                optionExists = true;
                break;
            }
        }
        if (optionExists) {
            monthFilter.value = currentMonth;
            console.log(' Month filter set to current month:', currentMonth);
        } else if (monthFilter.options.length > 0) {
            monthFilter.value = monthFilter.options[0].value;
        }
    }
    
    var schoolYearFilter = document.getElementById('schoolYearFilter');
    if (schoolYearFilter) {
        var currentYear = new Date().getFullYear();
        var defaultYear = currentYear + '-' + (currentYear + 1);
        var optionExists = false;
        for (var i = 0; i < schoolYearFilter.options.length; i++) {
            if (schoolYearFilter.options[i].value === defaultYear) {
                optionExists = true;
                break;
            }
        }
        if (optionExists) {
            schoolYearFilter.value = defaultYear;
        } else if (schoolYearFilter.options.length > 0) {
            schoolYearFilter.value = schoolYearFilter.options[0].value;
        }
    }
    
    AttendanceState.clearStudents();
    AttendanceState.clearSF4Cache();
    
    var thead = document.getElementById('matrixHead');
    var tbody = document.getElementById('matrixBody');
    if (thead) thead.innerHTML = '';
    if (tbody) tbody.innerHTML = '';
    
    var noData = document.getElementById('noDataMessage');
    if (noData) {
        noData.style.display = 'block';
        var p = noData.querySelector('p');
        if (p) p.textContent = 'Loading grades...';
    }
    
    setTimeout(function() {
        var userData = sessionStorage.getItem('currentUser');
        var isTeacherUser2 = false;
        var teacherGrade = '';
        var teacherSection = '';
        
        if (userData) {
            try {
                var user = JSON.parse(userData);
                isTeacherUser2 = user.role === 'Teacher';
                teacherGrade = user.grade || '';
                teacherSection = user.section || '';
            } catch (e) {
                console.error('Error parsing user data:', e);
            }
        }
        
        if (isTeacherUser2 && teacherGrade && teacherSection) {
            console.log(' Teacher mode detected. Auto-loading Grade', teacherGrade, 'Section', teacherSection);
            loadTeacherClass(teacherGrade, teacherSection);
            setupAttendanceEventListeners();
        } else {
            console.log(' Admin mode detected - showing all grades/sections (read-only)');
            loadGrades();
            setupAttendanceEventListeners();
        }
        
        if (isAdminUser) {
            setTimeout(function() {
                initSF4DisplayMode();
                if (typeof initSF4Filters === 'function') initSF4Filters();
            }, 500);
        }
        
    }, 100);
}

// ============================================
// LOAD TEACHER CLASS
// ============================================

function loadTeacherClass(grade, section) {
    var gradeFilter = document.getElementById('gradeFilter');
    var sectionFilter = document.getElementById('sectionFilter');
    
    if (gradeFilter) {
        gradeFilter.style.display = 'none';
        var hiddenGrade = document.getElementById('hiddenGrade');
        if (!hiddenGrade) {
            hiddenGrade = document.createElement('input');
            hiddenGrade.type = 'hidden';
            hiddenGrade.id = 'hiddenGrade';
            gradeFilter.parentNode.appendChild(hiddenGrade);
        }
        hiddenGrade.value = grade;
    }
    
    if (sectionFilter) {
        sectionFilter.style.display = 'none';
        var hiddenSection = document.getElementById('hiddenSection');
        if (!hiddenSection) {
            hiddenSection = document.createElement('input');
            hiddenSection.type = 'hidden';
            hiddenSection.id = 'hiddenSection';
            sectionFilter.parentNode.appendChild(hiddenSection);
        }
        hiddenSection.value = section;
    }
    
    var toolbar = document.querySelector('.attendance-toolbar');
    if (toolbar) {
        var oldBanner = toolbar.querySelector('.teacher-class-banner');
        if (oldBanner) oldBanner.remove();
        
        var banner = document.createElement('div');
        banner.className = 'teacher-class-banner';
        banner.style.cssText = 'display:flex; align-items:center; gap:10px; padding:6px 16px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; font-size:0.8rem; color:#334155; font-weight:500; flex-shrink:0;';
        banner.innerHTML = '<i class="bi bi-person-badge" style="font-size:1rem; color:#64748b;"></i><span style="font-weight:400; color:#94a3b8;">Current Class:</span><span style="font-weight:600; color:#1e293b;">Grade ' + escapeHtml(grade) + ' <span style="color:#94a3b8; margin:0 4px;"></span> Section ' + escapeHtml(section) + '</span>';
        toolbar.insertBefore(banner, toolbar.firstChild);
    }
    
    refreshAttendanceTeacher(grade, section);
}

// ============================================
// REFRESH ATTENDANCE TEACHER - ALLOWS ADMIN VIEW
// ============================================

function refreshAttendanceTeacher(grade, section) {
    var monthFilter = document.getElementById('monthFilter');
    var schoolYearFilter = document.getElementById('schoolYearFilter');
    
    var month = monthFilter ? parseInt(monthFilter.value) : new Date().getMonth() + 1;
    var schoolYear = schoolYearFilter ? schoolYearFilter.value.trim() : '2026-2027';
    
    console.log('Refreshing teacher attendance:', { grade: grade, section: section, month: month, schoolYear: schoolYear });
    
    // Set AttendanceState so populateSF2PrintElements() can read grade/section
    AttendanceState.setCurrentClass(grade, section);
    AttendanceState.setCurrentMonth(month);
    var year = APP.syCalendarYear(schoolYear, month);
    AttendanceState.setCurrentYear(year);
    
    updateBadges(grade, section, month, schoolYear);
    showTableLoading(true);

    if (refreshInProgress) { refreshPending = true; console.log(' Refresh already in progress; teacher refresh queued.'); return; }
    refreshInProgress = true;
    var apiUrl = APP.BACKEND + 'attendance_api.php?action=get_matrix&grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section) + '&month=' + month + '&year=' + year;

    fetch(apiUrl, { credentials: 'same-origin', cache: 'no-store' })
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.text();
        })
        .then(function(text) {
            var data = parseApiResponse(text);
            console.log('Attendance data received:', data);
            showTableLoading(false);
            
            if (data.success && data.data && data.data.length > 0) {
                var advEl = document.getElementById('sf2Adviser');
 if (advEl) advEl.textContent = data.adviser_name || '\u2014';
renderAttendanceSheet(data.data, month, year, data.days_in_month || 31, data.school_days);
highlightStudentFromRisk();
            } else if (data.success && data.data && data.data.length === 0) {
                showNoDataMessage('No students found for your assigned class.');
            } else {
                showNoDataMessage(data.message || 'Error loading attendance data.');
                console.error('API returned error:', data);
            }
            refreshInProgress = false;
            if (refreshPending) { refreshPending = false; console.log(' Pending queued refresh starting (teacher).'); refreshAttendanceTeacher(grade, section); }
        })
        .catch(function(error) {
            console.error('Error refreshing attendance:', error);
            showTableLoading(false);
            refreshInProgress = false;
            if (refreshPending) { refreshPending = false; refreshAttendanceTeacher(grade, section); }
            // DATA-LOADING FIX: resolve the matrix placeholder  it stayed at
            // "Loading grades..." from page init forever on failure.
            showNoDataMessage('Unable to load attendance data: ' + error.message);
            showNotification('Error loading attendance: ' + error.message, 'danger');
        });
}

// ============================================
// REFRESH ATTENDANCE - ALLOWS ADMIN VIEW
// ============================================

var refreshInProgress = false;
// Post-save refresh queue: a refresh requested while one is in flight is
// deferred (runs right after the current one) instead of being silently dropped.
// Silently dropping left the SF2 cell showing the stale symbol after a
// successful manual edit until a full page reload.
var refreshPending = false;

/** API responses must be JSON; an HTML/error page must fail with a clear,
    non-crashing message instead of "Unexpected token '<'". */
function parseApiResponse(text) {
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new Error('The server returned an invalid response. Please try again.');
    }
}

function refreshAttendance() {
    if (refreshInProgress) {
        refreshPending = true;
        console.log(' Refresh already in progress; queued to run after it.');
        return;
    }
    
    var gradeFilter = document.getElementById('gradeFilter');
    var sectionFilter = document.getElementById('sectionFilter');
    var monthFilter = document.getElementById('monthFilter');
    var schoolYearFilter = document.getElementById('schoolYearFilter');
    
    var hiddenGrade = document.getElementById('hiddenGrade');
    var hiddenSection = document.getElementById('hiddenSection');
    
    var grade = gradeFilter ? gradeFilter.value.trim() : '';
    var section = sectionFilter ? sectionFilter.value.trim() : '';
    
    if (hiddenGrade && hiddenSection) {
        grade = hiddenGrade.value;
        section = hiddenSection.value;
    }
    
    var month = monthFilter ? parseInt(monthFilter.value) : new Date().getMonth() + 1;
    var schoolYear = schoolYearFilter ? schoolYearFilter.value.trim() : '2026-2027';
    
    console.log(' Refreshing attendance:', { grade: grade, section: section, month: month, schoolYear: schoolYear });
    
    if (!grade || grade === '' || grade === 'Select Grade' || grade === 'Loading grades...') {
        console.log(' Invalid grade selected:', grade);
        refreshInProgress = false;
        showNoDataMessage('Please select a valid grade.');
        return;
    }
    
    if (!section || section === '' || section === 'Select section' || section === 'Select grade first' || section === 'Loading sections...') {
        console.log(' Invalid section selected:', section);
        refreshInProgress = false;
        showNoDataMessage('Please select a valid section.');
        return;
    }
    
    var requestedGrade = grade;
    var requestedSection = section;
    
    AttendanceState.clearStudents();
    
    var thead = document.getElementById('matrixHead');
    var tbody = document.getElementById('matrixBody');
    if (thead) thead.innerHTML = '';
    if (tbody) tbody.innerHTML = '';
    
    AttendanceState.setCurrentClass(grade, section);
    AttendanceState.setCurrentMonth(month);
    
    updateBadges(grade, section, month, schoolYear);
    showTableLoading(true);
    
    var year = APP.syCalendarYear(schoolYear, month);
    AttendanceState.setCurrentYear(year);
    
    var apiUrl = APP.BACKEND + 'attendance_api.php?action=get_matrix&grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section) + '&month=' + month + '&year=' + year;
    console.log(' API Request URL:', apiUrl);
    
    refreshInProgress = true;
    
    fetch(apiUrl, { credentials: 'same-origin', cache: 'no-store' })
        .then(function(response) {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.text();
        })
        .then(function(text) {
            var data = parseApiResponse(text);
            console.log(' API Response:', data);
            showTableLoading(false);
            
            if (data.success && data.data && data.data.length > 0) {
                var firstStudent = data.data[0];
                console.log(' First student in response:', firstStudent);
                
                var mismatchedStudents = data.data.filter(function(s) { return String(s.grade) !== String(requestedGrade); });
                if (mismatchedStudents.length > 0) {
                    console.warn(' Found students with different grades in response:', mismatchedStudents.length);
                    data.data = data.data.filter(function(s) { return String(s.grade) === String(requestedGrade); });
                    console.log(' Filtered to', data.data.length, 'students with grade', requestedGrade);
                }
                
                if (data.data.length === 0) {
                    showNoDataMessage('No students found for Grade ' + requestedGrade + ' - Section ' + requestedSection);
                    refreshInProgress = false;
                    if (refreshPending) { refreshPending = false; refreshAttendance(); }
                    return;
                }
                
                var advEl = document.getElementById('sf2Adviser');
if (advEl) advEl.textContent = data.adviser_name || '\u2014';
renderAttendanceSheet(data.data, month, year, data.days_in_month || 31, data.school_days);
highlightStudentFromRisk();
            } else if (data.success && data.data && data.data.length === 0) {
                showNoDataMessage('No students found for Grade ' + requestedGrade + ' - Section ' + requestedSection);
            } else {
                showNoDataMessage(data.message || 'Error loading attendance data.');
                console.error('API returned error:', data);
            }
            // Set refreshInProgress = false ONLY AFTER renderAttendanceSheet completes
            // so printSF2() never sees a stale empty table
            refreshInProgress = false;
            if (refreshPending) { refreshPending = false; console.log(' Pending queued refresh starting.'); refreshAttendance(); }
        })
        .catch(function(error) {
            console.error('Error refreshing attendance:', error);
            showTableLoading(false);
            refreshInProgress = false;
            if (refreshPending) { refreshPending = false; refreshAttendance(); }
            showNotification('Error loading attendance: ' + error.message, 'danger');
        });
}

// ============================================
// UPDATE BADGES
// ============================================

function updateBadges(grade, section, month, schoolYear) {
    var displayGrade = document.getElementById('displayGrade');
    var displaySection = document.getElementById('displaySection');
    var displayMonth = document.getElementById('displayMonth');
    var displayYear = document.getElementById('displayYear');
    var displayDate = document.getElementById('displayDate');
    
    console.log(' Updating badges with:', { grade: grade, section: section, month: month, schoolYear: schoolYear });
    
    if (displayGrade) displayGrade.textContent = 'Grade ' + grade;
    if (displaySection) displaySection.textContent = 'Section ' + section;
    if (displayMonth) {
        var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        displayMonth.textContent = monthNames[month - 1];
    }
    if (displayYear) displayYear.textContent = schoolYear.split('-')[0];
    
    if (displayDate) {
        var now = new Date();
        var options = { year: 'numeric', month: 'long', day: 'numeric' };
        displayDate.textContent = now.toLocaleDateString('en-US', options);
    }
    
    // Populate print-only SF2 header/footer elements
    if (typeof populateSF2PrintElements === 'function') populateSF2PrintElements();
    if (typeof populateSF2PrintFooter === 'function') populateSF2PrintFooter();
}

// ============================================
// ADMIN READ-ONLY INDICATOR
// ============================================

var adminIndicatorAdded = false;

function addAdminReadOnlyIndicator() {
    if (isTeacher()) return;
    
    removeAdminReadOnlyIndicator();
    
    var legend = document.querySelector('.legend-official');
    if (legend) {
        var indicator = document.createElement('span');
        indicator.id = 'adminReadOnlyIndicator';
        indicator.className = 'legend-item admin-readonly-badge';
        indicator.innerHTML = '<i class="bi bi-eye" style="font-size:0.8rem;"></i><span>Read-Only Mode</span>';
        legend.appendChild(indicator);
        adminIndicatorAdded = true;
    }
    
    var tableWrapper = document.querySelector('.table-wrapper-official');
    if (tableWrapper) {
        tableWrapper.classList.add('table-admin-readonly');
    }
}

function removeAdminReadOnlyIndicator() {
    var indicator = document.getElementById('adminReadOnlyIndicator');
    if (indicator) {
        indicator.remove();
        adminIndicatorAdded = false;
    }
    
    var tableWrapper = document.querySelector('.table-wrapper-official');
    if (tableWrapper) {
        tableWrapper.classList.remove('table-admin-readonly');
    }
}

// ============================================
// KEYBOARD SHORTCUTS
// ============================================

document.addEventListener('keydown', function(e) {
    if (e.ctrlKey && e.shiftKey && e.key === 'F') {
        e.preventDefault();
        if (isTeacher()) {
            toggleSearchInput();
            var input = document.getElementById('studentSearchInput');
            if (input) setTimeout(function() { input.focus(); }, 100);
        }
    }
    if (e.key === 'Escape') {
        closeDropConfirmModal();
        closeTeacherModal();
        closeQuickPopover();
    }
});

// ============================================
// NOTIFICATION HELPER
// Canonical implementation lives in js/core/ui.js (single owner).
// This module previously shadowed it with a local variant that silently
// replaced the app toast for every module loaded after this file.
// ============================================

// ============================================
// SF2 / SF4 TAB SWITCHING - TEACHERS CANNOT ACCESS SF4
// ============================================

function switchTab(tab) {
    console.log(' Switching to tab:', tab);
    
    if (tab === 'sf4' && !isAdmin()) {
        showNotification('SF4 is only available for Administrators.', 'warning');
        return;
    }
    
    var tabButton = document.querySelector('.sf-tab[data-tab="' + tab + '"]');
    if (!tabButton) {
        console.warn(' Tab not found:', tab);
        return;
    }
    
    document.querySelectorAll('.sf-tab').forEach(function(btn) {
        btn.classList.remove('active');
        if (btn.dataset.tab === tab) {
            btn.classList.add('active');
        }
    });
    
    document.querySelectorAll('.tab-content').forEach(function(content) {
        content.classList.remove('active');
    });
    
    var attendanceToolbar = document.getElementById('attendanceToolbar');
    var sf4Toolbar = document.getElementById('sf4Toolbar');
    
    if (tab === 'sf2') {
        if (attendanceToolbar) attendanceToolbar.classList.remove('hidden-toolbar');
        if (sf4Toolbar) sf4Toolbar.classList.add('hidden-toolbar');
        var sf2Content = document.getElementById('sf2Content');
        if (sf2Content) {
            sf2Content.classList.add('active');
            var tbody = document.getElementById('matrixBody');
            var hasData = tbody && tbody.children.length > 0;
            
            if (!hasData) {
                console.log(' SF2 tab activated - loading attendance data');
                var grade = document.getElementById('gradeFilter')?.value;
                var section = document.getElementById('sectionFilter')?.value;
                if (grade && section && grade !== '' && grade !== 'Select Grade' && section !== '') {
                    refreshAttendance();
                } else {
                    showNoDataMessage('Please select a grade and section.');
                }
            } else {
                console.log(' SF2 tab activated - data already loaded');
            }
        }
    } else if (tab === 'sf4') {
        if (!isAdmin()) {
            console.warn(' Teacher attempted to access SF4 - blocked');
            return;
        }
        
        if (attendanceToolbar) attendanceToolbar.classList.add('hidden-toolbar');
        if (sf4Toolbar) sf4Toolbar.classList.remove('hidden-toolbar');
        
        var sf4Content = document.getElementById('sf4Content');
        if (sf4Content) {
            sf4Content.classList.add('active');
            var sf4Area = document.getElementById('sf4ContentArea');
            try {
                if (typeof loadSF4Data === 'function') {
                    loadSF4Data();
                } else {
                    // SF4 module failed to load  never leave a blank container
                    if (sf4Area) {
                        sf4Area.innerHTML = '<div class="alert alert-danger">' +
                            '<i class="bi bi-exclamation-triangle-fill me-2"></i>' +
                            'SF4 module could not be loaded. Please refresh the page.' +
                            '</div>';
                    }
                }
            } catch (e) {
                console.error(' SF4 initialization error:', e);
                if (sf4Area) {
                    sf4Area.innerHTML = '<div class="alert alert-danger d-flex justify-content-between align-items-center">' +
                        '<span><i class="bi bi-exclamation-triangle-fill me-2"></i>SF4 failed to load: ' +
                        String(e.message || e) + '</span>' +
                        '<button class="btn btn-sm btn-outline-primary ms-3" onclick="loadSF4Data()">Retry</button>' +
                        '</div>';
                }
            }
        }
    }
}

// ============================================
// CLOSE TEACHER MODAL
// ============================================

function closeTeacherModal() {
    var modal = document.getElementById('teacherModal');
    if (modal) modal.style.display = 'none';
    // modals.js owns the teacher-modal state (selectedStatus/currentModalStudent);
    // it loads before this file and overwrites window.closeTeacherModal, but keep
    // this implementation safe if called directly and ensure body overflow is reset.
    if (typeof window._modalsResetTeacherModal === 'function') window._modalsResetTeacherModal();
    else document.body.style.overflow = '';
}

// ============================================
// CLOSE DROP CONFIRM MODAL
// ============================================

function closeDropConfirmModal() {
    var modal = document.getElementById('dropConfirmModal');
    if (modal) modal.style.display = 'none';
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

// ============================================
// MARK ALL ABSENT  canonical-safe bulk action
// Applies to the LATEST FINALIZED SCHOOL DAY within the selected month for
// the currently selected class. The backend enforces every rule (school
// calendar, finalization, scoping, skip-if-any-record); this handler only
// picks the date, confirms, and refreshes the sheet.
// ============================================


window.initAttendancePage = initAttendancePage;
window.refreshAttendance = refreshAttendance;
window.loadTeacherClass = loadTeacherClass;
window.refreshAttendanceTeacher = refreshAttendanceTeacher;
window.AttendanceState = AttendanceState;
window.isTeacher = isTeacher;
window.isAdmin = isAdmin;
window.getUserRole = getUserRole;
window.switchTab = switchTab;
window.loadSF4Data = loadSF4Data || function() {};
window.exportSF4Excel = exportSF4Excel || function() {};
window.printSF4 = printSF4 || function() {};
window.resendTelegram = resendTelegram;
window.openQuickPopover = openQuickPopover;
window.handleQuickAction = handleQuickAction;
window.closeQuickPopover = closeQuickPopover;
window.showNoDataMessage = showNoDataMessage;
window.showTableLoading = showTableLoading;
window.toggleSearchInput = toggleSearchInput;
window.loadGrades = loadGrades;
window.loadSections = loadSections;
window.updateBadges = updateBadges;
window.renderAttendanceSheet = renderAttendanceSheet;
window.updateAttendanceSummary = updateAttendanceSummary;
window.formatDate = formatDate;
window.submitQuickAction = submitQuickAction;
window.closeTeacherModal = closeTeacherModal;
window.closeDropConfirmModal = closeDropConfirmModal;
window.exportAttendanceExcel = exportAttendanceExcel;
window.addAdminReadOnlyIndicator = addAdminReadOnlyIndicator;
window.removeAdminReadOnlyIndicator = removeAdminReadOnlyIndicator;

// ============================================
// SF2 PRINT  guarantees attendance data is loaded
// ============================================

// Generation counter: incremented every time renderAttendanceSheet() completes.
// Prevents printing a stale/empty DOM from a prior (or in-progress) load.
var _sf2RenderGeneration = 0;

function incrementSF2RenderGeneration() {
    _sf2RenderGeneration++;
}

function hasActualAttendanceContent() {
    var cells = document.querySelectorAll('#matrixBody td.col-date');
    if (cells.length === 0) return false;
    for (var i = 0; i < cells.length; i++) {
        var txt = cells[i].textContent.trim();
        if (txt !== '' && txt !== '' && txt !== '') return true;
    }
    return false;
}

function printSF2() {
    var gen = _sf2RenderGeneration;
    var hasStudents = AttendanceState && AttendanceState.students && AttendanceState.students.length > 0;
    var hasContent = hasActualAttendanceContent();

    if (hasStudents && hasContent) {
        doPrintSF2();
        return;
    }

    // Data not ready  ensure we trigger a load if needed
    if (!hasStudents || !hasContent) {
        var grade = document.getElementById('gradeFilter')?.value || '';
        var section = document.getElementById('sectionFilter')?.value || '';
        if (grade && section && grade !== '' && section !== '') {
            if (typeof refreshAttendance === 'function') refreshAttendance();
        }
    }

    console.log(' Print waiting for attendance data...');
    waitForSF2DataReady(gen, function() {
        doPrintSF2();
    });
}

function doPrintSF2() {
    if (typeof populateSF2PrintElements === 'function') populateSF2PrintElements();
    if (typeof populateSF2PrintFooter === 'function') populateSF2PrintFooter();
    // Double-rAF: first flushes DOM mutations, second waits for paint
    requestAnimationFrame(function() {
        requestAnimationFrame(function() {
            window.print();
        });
    });
}

function waitForSF2DataReady(startGen, callback, maxWait) {
    maxWait = maxWait || 15000;
    var start = Date.now();
    var check = setInterval(function() {
        var genChanged = _sf2RenderGeneration !== startGen;
        var hasStudents = AttendanceState && AttendanceState.students && AttendanceState.students.length > 0;
        var hasContent = hasActualAttendanceContent();
        var stillLoading = typeof refreshInProgress !== 'undefined' && refreshInProgress;

        if (hasStudents && hasContent && !stillLoading) {
            clearInterval(check);
            console.log(' Attendance data ready (gen ' + _sf2RenderGeneration + ')  printing');
            callback();
        } else if (Date.now() - start > maxWait) {
            clearInterval(check);
            console.warn(' Waited ' + maxWait + 'ms for attendance data  printing anyway');
            callback();
        }
    }, 100);
}

// Legacy alias (kept for any external callers)
function waitForAttendanceData(callback, maxWait) {
    waitForSF2DataReady(_sf2RenderGeneration, callback, maxWait);
}

window.printSF2 = printSF2;
window.incrementSF2RenderGeneration = incrementSF2RenderGeneration;

// ============================================
// DAILY ATTENDANCE ACTIONS MODAL
// Entry point: clicking a school-day DATE HEADER (teacher only).
// Shows the canonical summary for that date (attendance_stats.php 
// attendance_logic.php) and offers immediate bulk actions for all five
// canonical statuses.
//
// SAFETY (enforced server-side by mark_day_absent):
//    no future dates  school day only  finalized sessions only
//    class-scoped  only students with NO record that day are filled in 
//     existing Present/Late/Half-Day/Excused rows are never overwritten.
// The result message reflects the real database outcome (marked/skipped).
// ============================================

var _dailyModalState = { date: null, grade: null, section: null, summary: null };

function openDailyActionsModal(dateStr) {
    if (!isTeacher()) return;
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    
    // Only ONE attendance modal at a time
    if (typeof closeQuickPopover === 'function') closeQuickPopover();
    
    // DATE VALIDATION (Asia/Manila): future dates must not open actions.
    if (dateStr > manilaTodayISO()) {
        showNotification('Attendance cannot be recorded for a future date.', 'warning');
        return;
    }
    
    var grade = AttendanceState.currentGrade
        || (document.getElementById('hiddenGrade') || {}).value || '';
    var section = AttendanceState.currentSection
        || (document.getElementById('hiddenSection') || {}).value || '';
    
    if (!grade || !section) {
        showNotification('Select a grade and section first.', 'warning');
        return;
    }
    
    _dailyModalState = { date: dateStr, grade: String(grade), section: String(section), summary: null };
    
    var overlay = document.getElementById('dailyActionsOverlay');
    if (!overlay || !overlay.isConnected) {
        overlay = buildDailyActionsModal();
        // Viewport-level layer under <body>  never inside #page-content,
        // so SPA navigation / page scroll / table scroll cannot affect it.
        getAttendanceModalRoot().appendChild(overlay);
    }

    var d = new Date(dateStr + 'T00:00:00');
    document.getElementById('daDate').textContent =
        d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    document.getElementById('daClass').textContent =
        'Grade ' + grade + ' \u2022 Section ' + section;

    // Compact state line; bulk actions stay disabled until finalized.
    var noteEl = document.getElementById('daNote');
    noteEl.textContent = 'Checking\u2026';
    noteEl.style.display = 'block';
    document.getElementById('daActions').style.display = 'none';
    overlay.style.display = 'flex';
    
    // Canonical summary for this date (attendance_stats  attendance_logic).
    fetch(APP.BACKEND + 'attendance_stats.php?action=get_report&date=' + dateStr +
          '&grade=' + encodeURIComponent(grade) + '&section=' + encodeURIComponent(section),
          { credentials: 'include' })
        .then(function (r) {
            if (!r.ok) throw new Error('HTTP error: ' + r.status);
            return r.json();
        })
        .then(function (res) {
            var data = res && res.data ? res.data : {};
            var stats = data.stats || {};
            _dailyModalState.summary = stats;
            
            var canAct = data.is_school_day !== false && !!data.day_finalized;
            if (data.is_school_day === false) {
                noteEl.textContent = 'Non-school day. Bulk actions are disabled.';
                noteEl.style.display = 'block';
            } else if (!canAct) {
                noteEl.textContent = 'Not finalized yet. The Time-In window is still open.';
                noteEl.style.display = 'block';
            } else {
                noteEl.style.display = 'none';
            }
            
            document.getElementById('daStudents').textContent =
                (stats.total || 0) + ' students';
            document.getElementById('daActions').style.display = canAct ? 'block' : 'none';
        })
        .catch(function (err) {
            noteEl.textContent = 'Unable to load: ' + err.message;
            noteEl.style.display = 'block';
        });
}

function closeDailyActionsModal() {
    var overlay = document.getElementById('dailyActionsOverlay');
    if (overlay) overlay.style.display = 'none';
}

function buildDailyActionsModal() {
    var overlay = document.createElement('div');
    overlay.id = 'dailyActionsOverlay';
    overlay.className = 'modal-overlay da-modal-overlay';
    overlay.innerHTML = `
        <div class="da-modal">
            <div class="da-date" id="daDate"></div>
            <div class="da-meta"><span id="daClass"></span>  <span id="daStudents"></span></div>
            <div id="daNote" class="da-note" style="display:none;"></div>
            <div class="da-actions" id="daActions" style="display:none;">
                <button class="btn btn-sm da-b da-b-present" onclick="executeDailyBulk('Present')">Mark All Present</button>
                <button class="btn btn-sm da-b da-b-late" onclick="executeDailyBulk('Late')">Mark All Late</button>
                <button class="btn btn-sm da-b da-b-halfday" onclick="executeDailyBulk('Half-Day')">Mark All Half-Day</button>
                <button class="btn btn-sm da-b da-b-excused" onclick="executeDailyBulk('Excused')">Mark All Excused</button>
                <button class="btn btn-sm da-b da-b-absent" onclick="executeDailyBulk('Absent')">Mark All Absent</button>
                <button class="btn btn-sm da-cancel" onclick="closeDailyActionsModal()">Close</button>
            </div>
        </div>
    `;
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) closeDailyActionsModal();
    });
    return overlay;
}

/**
 * Bulk action  executes IMMEDIATELY on tap (no Save/Confirm step).
 * EXPLICIT teacher action: every finalized enabled session of the date is
 * set to the chosen status (UPDATE existing rows, INSERT missing rows).
 * Server-side safety still applies: school day only, finalized sessions
 * only, class-scoped, future dates rejected. The result message reflects
 * the real database outcome; the sheet is then re-fetched from the
 * database so SF2 shows the authoritative state.
 */
function executeDailyBulk(status) {
    var st = _dailyModalState;
    
    // Disable all bulk buttons while the request runs (one at a time).
    document.querySelectorAll('#dailyActionsOverlay .da-b').forEach(function (b) {
        b.disabled = true;
    });
    var noteEl = document.getElementById('daNote');
    noteEl.textContent = 'Saving\u2026';
    noteEl.style.display = 'block';
    
    fetch(APP.BACKEND + 'attendance_api.php?action=mark_day_absent', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attendance_date: st.date, grade: st.grade, section: st.section, status: status })
    })
    .then(function (r) {
        if (!r.ok) throw new Error('HTTP error: ' + r.status);
        return r.json();
    })
    .then(function (res) {
        document.querySelectorAll('#dailyActionsOverlay .da-b').forEach(function (b) {
            b.disabled = false;
        });
        
        if (res.success) {
            var marked = (typeof res.marked === 'number') ? res.marked : ((res.updated || 0) + (res.inserted || 0));
            var msg;
            if (marked > 0) {
                msg = marked + ' student' + (marked === 1 ? '' : 's') + ' marked ' + status + '.';
            } else {
                msg = 'No students were updated. No eligible students found for this date.';
            }
            closeDailyActionsModal();
            showNotification(msg, marked > 0 ? 'success' : 'warning');
            
            // Re-fetch from the database so SF2 shows the authoritative state.
            if (typeof refreshAttendanceTeacher === 'function') {
                refreshAttendanceTeacher(st.grade, st.section);
            } else if (typeof refreshAttendance === 'function') {
                refreshAttendance();
            }
        } else {
            noteEl.textContent = res.message || 'Bulk action failed.';
            noteEl.style.display = 'block';
            document.getElementById('daActions').style.display = 'none';
        }
    })
    .catch(function (err) {
        document.querySelectorAll('#dailyActionsOverlay .da-b').forEach(function (b) {
            b.disabled = false;
        });
        noteEl.textContent = 'Unable to save: ' + err.message;
        noteEl.style.display = 'block';
    });
}

window.executeDailyBulk = executeDailyBulk;
window.confirmDailyBulk = executeDailyBulk; // legacy alias  no separate confirm step anymore

window.openDailyActionsModal = openDailyActionsModal;
window.closeDailyActionsModal = closeDailyActionsModal;

// ============================================
// STUDENT HIGHLIGHT FROM RISK MANAGEMENT
// ============================================
function highlightStudentFromRisk() {
    var studentId = sessionStorage.getItem('sf2HighlightStudentId');
    var studentName = sessionStorage.getItem('sf2HighlightStudentName');
    var studentCode = sessionStorage.getItem('sf2HighlightStudentCode');
    // Consume the highlight request once.
    sessionStorage.removeItem('sf2HighlightStudentId');
    sessionStorage.removeItem('sf2HighlightStudentCode');
    sessionStorage.removeItem('sf2HighlightGrade');
    sessionStorage.removeItem('sf2HighlightSection');
    sessionStorage.removeItem('sf2HighlightStudentName');
    sessionStorage.removeItem('sf2HighlightNonce');

    if (!studentId) return;

    // Clear any previous highlight so it "moves" to the new target.
    var prev = document.querySelectorAll('.sf2-student-highlight');
    for (var i = 0; i < prev.length; i++) prev[i].classList.remove('sf2-student-highlight');

    var attempts = 0;
    var maxAttempts = 60; // ~ up to ~6s of polling for slow renders
    var timer = null;

    function tryHighlight() {
        attempts++;
        var row = document.querySelector('#matrixBody tr[data-student-id="' + String(studentId).replace(/"/g, '\\"') + '"]');
        if (row) {
            // Wait one frame so layout is stable before measuring.
            requestAnimationFrame(function() {
                requestAnimationFrame(function() {
                    row.classList.add('sf2-student-highlight');

                    // Scroll the ACTUAL table scroll container, not the whole page.
                    var container = row.closest('.table-scroll-official');
                    if (!container) {
                        // Fallback: nearest scrollable ancestor
                        var el = row.parentElement;
                        while (el && el !== document.body) {
                            var st = window.getComputedStyle(el);
                            if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
                                container = el; break;
                            }
                            el = el.parentElement;
                        }
                    }
                    if (container) {
                        var header = container.querySelector('thead') || container.querySelector('.attendance-official thead');
                        var headerHeight = header ? header.getBoundingClientRect().height : 0;
                        var containerRect = container.getBoundingClientRect();
                        var rowRect = row.getBoundingClientRect();
                        var offset = 16; // breathing room below sticky header
                        var targetTop = container.scrollTop + (rowRect.top - containerRect.top) - headerHeight - offset;
                        if (targetTop < 0) targetTop = 0;
                        try {
                            container.scrollTo({ top: targetTop, behavior: 'smooth' });
                        } catch (e) {
                            container.scrollTop = targetTop;
                        }
                        // Keep the name column visible for wide (horizontally scrolled) tables.
                        if (container.scrollLeft > 0) {
                            try { container.scrollTo({ left: 0, behavior: 'smooth' }); } catch (e) { container.scrollLeft = 0; }
                        }
                    } else {
                        try { row.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
                    }

                    // Remove highlight after ~5s (fade handled by CSS animation).
                    if (timer) clearTimeout(timer);
                    timer = setTimeout(function() {
                        row.classList.remove('sf2-student-highlight');
                    }, 5000);
                });
            });
            return true;
        }
        if (attempts < maxAttempts) {
            setTimeout(tryHighlight, 100);
            return false;
        }
        // Not found after polling: inform the user instead of silently doing nothing.
        var msg = 'Student' + (studentName ? ' "' + studentName + '"' : (studentCode ? ' (' + studentCode + ')' : '')) +
                  ' was not found in the selected grade/section for this month.';
        if (typeof showNotification === 'function') {
            showNotification(msg, 'warning');
        } else {
            console.warn(msg);
        }
        return false;
    }

    tryHighlight();
}

window.highlightStudentFromRisk = highlightStudentFromRisk;

console.log('\u2705 Attendance.js fully loaded with Half-Day and Resend Telegram support');
console.log(' FIXED: No automatic Absent - only displays "" when no record exists');
console.log(' FIXED: Removed (N) from total display');