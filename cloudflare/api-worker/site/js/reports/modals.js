// ============================================
// REPORTS MODALS MODULE (View, Approve, Reject)
// ============================================

// ============================================
// EDIT REQUEST DIFF (CURRENT vs REQUESTED)
// Real values from approval_requests.original_data / request_data
// ============================================

const EDIT_REQUEST_DIFF_FIELDS = [
    ['School ID', 'school_id'],
    ['First Name', 'first_name'],
    ['Middle Name', 'middle_name'],
    ['Last Name', 'last_name'],
    ['Gender', 'gender'],
    ['Specify Gender', 'other_gender'],
    ['Birthdate', 'birthdate'],
    ['Grade', 'grade'],
    ['Section', 'section'],
    ['Address', 'address'],
    ["Father's Name", 'father_name'],
    ["Mother's Name", 'mother_name'],
    ['Guardian Name', 'guardian_name'],
    ['Relationship', 'guardian_relationship'],
    ['Guardian Contact', 'guardian_contact']
];

function escapeDiffHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// SECURITY (XSS): single alias to the shared HTML encoder (js/core/utils.js)
// used for every request-data value rendered by the report modals. Approval
// request data is teacher-submitted and reviewed by admins (cross-user), so it
// is treated as untrusted. No ad-hoc sanitizer is used  this is the project's
// existing encoder, applied to text nodes and double-quoted attribute contexts.
function esc(value) {
    return escapeHtml(value);
}

function buildEditRequestDiff(request) {
    if (request.request_type !== 'edit') return '';

    let requested = typeof request.request_data === 'string'
        ? JSON.parse(request.request_data) : (request.request_data || {});
    let current = typeof request.original_data === 'string'
        ? JSON.parse(request.original_data) : (request.original_data);

    if (!current) return '';

    const val = (obj, key) => (obj[key] === null || obj[key] === undefined) ? '' : String(obj[key]).trim();

    let rows = '';
    let changedCount = 0;

    EDIT_REQUEST_DIFF_FIELDS.forEach(([label, key]) => {
        const currentVal = val(current, key);
        const requestedVal = val(requested, key);
        const changed = currentVal !== requestedVal;
        if (changed) changedCount++;
        if (!currentVal && !requestedVal) return;

        rows += `
            <tr style="${changed ? 'background:#fff7ed;' : ''}">
                <td style="padding:6px 10px; font-size:0.78rem; color:#475569;">${label}</td>
                <td style="padding:6px 10px; font-size:0.78rem; ${changed ? 'color:#b91c1c; text-decoration:line-through;' : 'color:#64748b;'}">${escapeDiffHtml(currentVal) || '<em>empty</em>'}</td>
                <td style="padding:6px 10px; font-size:0.78rem; font-weight:${changed ? '700' : '400'}; color:${changed ? '#15803d' : '#334155'};">${escapeDiffHtml(requestedVal) || '<em>empty</em>'}</td>
            </tr>
        `;
    });

    if (!rows) return '';

    return `
        <hr>
        <h6 class="text-muted mb-2">
            Requested Changes
            <span class="badge bg-warning text-dark ms-1">${changedCount} field${changedCount === 1 ? '' : 's'} changed</span>
        </h6>
        <div style="max-height:300px; overflow-y:auto; border:1px solid #e8ecf1; border-radius:8px;">
            <table class="table table-sm mb-0" style="font-size:0.78rem;">
                <thead style="position:sticky; top:0; background:#f8f9fa; z-index:1;">
                    <tr>
                        <th style="padding:6px 10px; font-size:0.72rem;">Field</th>
                        <th style="padding:6px 10px; font-size:0.72rem;">CURRENT (Database)</th>
                        <th style="padding:6px 10px; font-size:0.72rem;">REQUESTED</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

function showRequestModal(request) {
    // Check if this is a batch request
    const isBatch = request.is_batch == 1;
    const studentCount = request.student_count || 1;
    
    // Decode request data
    let requestData = request.request_data;
    if (typeof requestData === 'string') {
        requestData = JSON.parse(requestData);
    }
    
    const typeLabel = {
        'register': isBatch ? 'Register Batch' : 'Register Student',
        'edit': 'Edit Student',
        'drop': 'Drop Student'
    }[request.request_type] || request.request_type;
    
    const statusBadge = {
        'pending': 'bg-warning',
        'approved': 'bg-success',
        'rejected': 'bg-danger'
    }[request.status] || 'bg-secondary';
    
    let dataHtml = '';
    
    if (isBatch) {
        // ============================================
        // BATCH REQUEST: Show table of all students
        // ============================================
        const students = Array.isArray(requestData) ? requestData : [];
        
        dataHtml = `
            <div class="mb-3">
                <div class="d-flex justify-content-between align-items-center">
                    <span class="badge bg-primary">Batch Request</span>
                    <span class="badge bg-info">${esc(String(studentCount))} students</span>
                </div>
                <div class="mt-2">
                    <small class="text-muted">Teacher: <strong>${esc(request.teacher_name || 'Unknown')}</strong></small>
                    ${request.teacher_grade ? `<br><small class="text-muted">Grade: <strong>${esc(request.teacher_grade)}</strong></small>` : ''}
                    ${request.teacher_section ? `<small class="text-muted"> | Section: <strong>${esc(request.teacher_section)}</strong></small>` : ''}
                </div>
                ${request.batch_id ? `<div class="mt-1"><small class="text-muted">Batch ID: <code>${esc(request.batch_id)}</code></small></div>` : ''}
            </div>
            <hr>
            <h6 class="text-muted">Students (${esc(String(students.length))})</h6>
            <div class="batch-student-table-wrapper">
                <table class="batch-student-table">
                    <thead>
                        <tr>
                            <th>#</th>
                            <th>Photo</th>
                            <th>School ID</th>
                            <th>Name</th>
                            <th>Gender</th>
                            <th>Grade</th>
                            <th>Section</th>
                            <th>Guardian</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${students.map((student, index) => {
                            var p = student.photo ? String(student.photo).trim() : '';
                            var pSrc = p ? '/api/files/' + encodeURIComponent(p) : '';
                            var photoCell = pSrc
                                ? `<img src="${pSrc}" alt="Photo" style="width:36px;height:36px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;background:#f8fafc;" onerror="this.style.display='none';var s=this.nextElementSibling;if(s)s.style.display='inline-flex';"><span style="display:none;width:36px;height:36px;border-radius:6px;border:1px dashed #cbd5e1;background:#f8fafc;color:#94a3b8;font-size:.62rem;align-items:center;justify-content:center;">N/A</span>`
                                : '<span style="color:#94a3b8;font-size:.72rem;">No photo</span>';
                            return `
                            <tr>
                                <td>${index + 1}</td>
                                <td>${photoCell}</td>
                                <td><code>${esc(student.school_id || 'N/A')}</code></td>
                                <td>${esc(student.first_name || '')} ${student.middle_name ? esc(student.middle_name) + ' ' : ''}${esc(student.last_name || '')}</td>
                                <td>${esc(student.gender || 'N/A')}</td>
                                <td>${esc(student.grade || 'N/A')}</td>
                                <td>${esc(student.section || 'N/A')}</td>
                                <td>${esc(student.guardian_name || 'N/A')}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;
    } else {
        // ============================================
        // SINGLE REQUEST: Show individual data
        // ============================================
        var photoHtml = '';
        var reqPhoto = requestData && requestData.photo ? String(requestData.photo).trim() : '';
        if (reqPhoto) {
            var safePhotoSrc = '/api/files/' + encodeURIComponent(reqPhoto);
            photoHtml = `
                    <div class="col-12 mb-2">
                        <small class="text-muted d-block mb-1">Student Photo</small>
                        <img src="${safePhotoSrc}" alt="Student photo" style="width:96px;height:96px;object-fit:cover;border-radius:10px;border:1px solid #e2e8f0;background:#f8fafc;" onerror="this.style.display='none'; var fb=this.nextElementSibling; if(fb) fb.style.display='inline-flex';">
                        <span style="display:none;width:96px;height:96px;border-radius:10px;border:1px dashed #cbd5e1;background:#f8fafc;color:#64748b;font-size:.72rem;align-items:center;justify-content:center;text-align:center;padding:6px;">Photo unavailable</span>
                    </div>`;
        } else if (requestData && requestData.photo_filename) {
            photoHtml = `
                    <div class="col-12 mb-2">
                        <small class="text-muted d-block mb-1">Photo Filename</small>
                        <p class="mb-1"><strong>${esc(requestData.photo_filename)}</strong> <span class="text-muted small">(no stored photo)</span></p>
                    </div>`;
        }

        dataHtml = '<div class="row g-2">' + photoHtml;
        const fields = [
            ['School ID', 'school_id'],
            ['First Name', 'first_name'],
            ['Middle Name', 'middle_name'],
            ['Last Name', 'last_name'],
            ['Gender', 'gender'],
            ['Birthdate', 'birthdate'],
            ['Grade', 'grade'],
            ['Section', 'section'],
            ['Address', 'address'],
            ['Guardian Name', 'guardian_name'],
            ['Guardian Contact', 'guardian_contact']
        ];
        
        fields.forEach(([label, key]) => {
            if (requestData && requestData[key]) {
                dataHtml += `
                    <div class="col-md-6">
                        <small class="text-muted">${esc(label)}</small>
                        <p class="mb-1"><strong>${esc(requestData[key])}</strong></p>
                    </div>
                `;
            }
        });

        if (request.request_type === 'drop' && requestData && requestData.reason) {
            dataHtml += `
                <div class="col-12">
                    <small class="text-muted">Drop Reason</small>
                    <p class="mb-1"><strong>${esc(requestData.reason)}</strong></p>
                </div>
            `;
        }
        dataHtml += '</div>';
    }
    
    let originalHtml = buildEditRequestDiff(request);
    
    let logsHtml = '';
    if (request.logs && request.logs.length > 0) {
        logsHtml = `
            <hr>
            <h6 class="text-muted">Activity Log</h6>
            <div style="max-height:150px; overflow-y:auto;">
                ${request.logs.map(log => `
                    <div class="d-flex justify-content-between small py-1 border-bottom">
                        <span>${esc(String(log.action || '').toUpperCase())}</span>
                        <span class="text-muted">${esc(new Date(log.created_at).toLocaleString())}</span>
                    </div>
                `).join('')}
            </div>
        `;
    }
    
    const modalHtml = `
        <div class="modal-overlay" id="requestModal" style="display:flex; position:fixed; inset:0; background:rgba(0,0,0,0.5); backdrop-filter:blur(4px); align-items:center; justify-content:center; z-index:99999; padding:20px;">
            <div class="modal-container" style="background:white; border-radius:16px; max-width:${isBatch ? '900px' : '650px'}; width:100%; max-height:90vh; overflow-y:auto; box-shadow:0 20px 60px rgba(0,0,0,0.3);">
                <div class="modal-header" style="display:flex; justify-content:space-between; align-items:center; padding:16px 20px; border-bottom:1px solid #e8ecf1; background:#fafbfc; border-radius:16px 16px 0 0;">
                    <h4 style="margin:0; font-size:1rem; font-weight:600;">
                        <i class="bi ${isBatch ? 'bi-collection' : 'bi-file-text'}"></i> 
                        ${isBatch ? 'Batch Registration Request' : esc(typeLabel)}
                        ${isBatch ? `<span class="badge bg-primary ms-2">${esc(String(studentCount))} students</span>` : ''}
                    </h4>
                    <button class="modal-close" onclick="closeRequestModal()" style="background:none; border:none; font-size:1.5rem; color:#94a3b8; cursor:pointer; padding:0 8px;">&times;</button>
                </div>
                <div class="modal-body" style="padding:20px;">
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <span>Status: <span class="badge ${esc(statusBadge)}">${esc(String(request.status || '').toUpperCase())}</span></span>
                        <span class="text-muted small">${esc(request.teacher_name || 'Unknown Teacher')}</span>
                    </div>
                    ${dataHtml}
                    ${originalHtml}
                    ${logsHtml}
                    ${request.admin_remarks ? `
                        <hr>
                        <div class="alert alert-info">
                            <small class="text-muted">Admin Remarks</small>
                            <p class="mb-0">${esc(request.admin_remarks)}</p>
                        </div>
                    ` : ''}
                </div>
                <div class="modal-actions" style="padding:12px 20px; border-top:1px solid #e8ecf1; display:flex; justify-content:flex-end;">
                    <button class="btn-secondary" onclick="closeRequestModal()" style="padding:8px 20px; border:1px solid #e2e8f0; border-radius:8px; background:white; color:#475569; font-weight:500; cursor:pointer; font-size:0.85rem;">Close</button>
                </div>
            </div>
        </div>
    `;
    
    const existing = document.getElementById('requestModal');
    if (existing) existing.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function closeRequestModal() {
    const modal = document.getElementById('requestModal');
    if (modal) modal.remove();
}

function showApproveModal(id) {
    const safeId = Number.isFinite(Number(id)) ? Number(id) : 0;
    if (window.ModalUI) window.ModalUI.close('approveModal');

    fetch(APP.BACKEND + `approval_api.php?action=get_request&id=${encodeURIComponent(safeId)}`, { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (!data.success) {
                reportsShowNotification('Failed to load request details.', 'danger');
                return;
            }

            const request = data.data;
            const isBatch = request.is_batch == 1;
            const studentCount = request.student_count || 1;

            let requestData = request.request_data;
            if (typeof requestData === 'string') {
                try { requestData = JSON.parse(requestData); } catch (e) { requestData = null; }
            }

            const typeLabels = {
                register: isBatch ? 'Batch registration' : 'Student registration',
                edit: 'Student edit',
                drop: 'Student drop'
            };

            const details = [
                { label: 'Request type', value: typeLabels[request.request_type] || request.request_type || 'Registration' },
                { label: 'Submitted by', value: request.teacher_name || 'Teacher' }
            ];
            if (request.teacher_grade) details.push({ label: 'Grade', value: request.teacher_grade });
            if (request.teacher_section) details.push({ label: 'Section', value: request.teacher_section });

            let content = '';

            if (isBatch) {
                const students = Array.isArray(requestData) ? requestData : [];
                details.push({ label: 'Students in batch', value: String(students.length || studentCount) });
                if (request.batch_id) details.push({ label: 'Batch ID', value: request.batch_id, code: true });

                content += '<div class="as-modal__scroll" style="max-height:250px;">' +
                    '<table class="table table-sm table-hover mb-0"><thead><tr>' +
                    '<th>#</th><th>School ID</th><th>Name</th><th>Gender</th><th>Grade</th><th>Section</th><th>Guardian</th>' +
                    '</tr></thead><tbody>' +
                    students.map((student, index) => '<tr>' +
                        '<td>' + (index + 1) + '</td>' +
                        '<td><code>' + esc(student.school_id || 'N/A') + '</code></td>' +
                        '<td>' + esc((student.first_name || '') + ' ' + (student.last_name || '')) + '</td>' +
                        '<td>' + esc(student.gender || 'N/A') + '</td>' +
                        '<td>' + esc(student.grade || 'N/A') + '</td>' +
                        '<td>' + esc(student.section || 'N/A') + '</td>' +
                        '<td>' + esc(student.guardian_name || 'N/A') + '</td>' +
                    '</tr>').join('') +
                    '</tbody></table></div>';
            } else {
                const studentData = requestData || {};
                details.push({ label: 'Student', value: ((studentData.first_name || '') + ' ' + (studentData.last_name || '')).trim() || 'Student' });
                details.push({ label: 'School ID', value: studentData.school_id || 'N/A' });
                if (request.request_type !== 'edit') {
                    details.push({ label: 'Grade & Section', value: [studentData.grade, studentData.section].filter(Boolean).join(' - ') || 'N/A' });
                }
                details.push({ label: 'Guardian', value: studentData.guardian_name || 'N/A' });
                const editDiffHtml = buildEditRequestDiff(request);
                if (editDiffHtml) content += '<div class="as-modal__content">' + editDiffHtml + '</div>';
            }

            content += '<div class="as-modal__content mt-3">' +
                '<label for="approveRemarks" class="form-label fw-semibold" style="font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#64748b;">Admin remarks (optional)</label>' +
                '<textarea id="approveRemarks" class="form-control" rows="3" placeholder="Add any remarks (optional)..."></textarea>' +
                '<input type="hidden" id="approveRequestId" value="' + safeId + '">' +
                '</div>';

            window.ModalUI.open({
                id: 'approveModal',
                type: 'info',
                size: isBatch ? 'xl' : (request.request_type === 'edit' ? 'lg' : 'md'),
                title: isBatch ? 'Approve Registration Batch' : 'Approve Registration Request',
                status: 'Review before approving',
                message: isBatch
                    ? 'Approving will officially register all ' + (Array.isArray(requestData) && requestData.length ? requestData.length : studentCount) + ' students in this batch.'
                    : 'Approving will apply this request and make the change official.',
                details: details,
                content: content,
                note: 'Approved records become visible in the student list, attendance, SF2/SF4 and reports.',
                backdropDismiss: false,
                actions: [
                    { label: 'Cancel', variant: 'secondary', value: false },
                    {
                        label: isBatch ? 'Approve All' : 'Approve',
                        variant: 'success',
                        icon: 'bi-check2-circle',
                        autofocus: true,
                        onClick: function () { return window.confirmApprove(); }
                    }
                ]
            });
        })
        .catch(error => {
            console.error(' Error loading request:', error);
            reportsShowNotification('Error loading request details: ' + error.message, 'danger');
        });
}

function closeApproveModal() {
    if (window.ModalUI) window.ModalUI.close('approveModal');
}

function confirmApprove() {
    const idEl = document.getElementById('approveRequestId');
    const remarksEl = document.getElementById('approveRemarks');

    if (!idEl) {
        reportsShowNotification('Error: Request ID not found.', 'danger');
        return false;
    }

    const id = idEl.value;
    const remarks = remarksEl ? remarksEl.value.trim() : '';

    const data = {
        request_id: parseInt(id),
        admin_remarks: remarks || 'Approved'
    };

    return fetch(APP.BACKEND + 'approval_api.php?action=approve', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    })
    .then(async response => {
        // The endpoint answers 409 for a data conflict and 500 for an internal
        // fault; both still carry JSON, so the real reason reaches the admin
        // instead of being collapsed into a generic retry hint.
        let result = null;
        try {
            result = await response.json();
        } catch (parseError) {
            result = null;
        }
        if (!result) {
            throw new Error('The server returned an unreadable response (HTTP ' + response.status + '). Please try again.');
        }
        result._status = response.status;
        return result;
    })
    .then(result => {
        if (result.success) {
            const approvedCount = result.student_count || result.approved_count || (result.data && result.data.student_count) || null;
            const isBatch = !!result.is_batch;
            const resultDetails = [{ label: 'Request ID', value: '#' + id, code: true }];
            if (approvedCount) resultDetails.push({ label: 'Students approved', value: String(approvedCount) });
            resultDetails.push({ label: 'Visibility', value: 'Student list, attendance, SF2/SF4, reports', tone: 'success' });

            window.ModalUI.success({
                id: 'approveResultModal',
                title: 'Registration Approved Successfully!',
                status: 'Approved',
                message: isBatch
                    ? 'All ' + (approvedCount || '') + ' students in this batch are now officially registered.'
                    : 'The student record is now officially registered.',
                details: resultDetails,
                actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
            });
            // Post-approval live sync: requests queue + badge, dashboard,
            // students directory, SF2 roster, reports - no logout/login needed.
            refreshAdminDataAfterApproval();
            return true;
        }

        // Conflicts (409) are the actionable case: tell the admin exactly
        // what blocked the approval and keep the request pending.
        const detail = result.message || 'Failed to approve request';
        window.ModalUI.error({
            id: 'approveResultModal',
            title: 'Approval Failed',
            status: 'Request still pending',
            message: detail,
            note: 'No student records were created. The request remains pending, so you can fix the issue and try again.',
            actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
        });
        if (typeof loadReportsData === 'function') {
            try { loadReportsData(); } catch (e) { console.warn('queue refresh failed', e); }
        }
        return false;
    })
    .catch(error => {
        console.error(' Error:', error);
        window.ModalUI.error({
            id: 'approveResultModal',
            title: 'Approval Failed',
            status: 'Request still pending',
            message: error && error.message ? error.message : 'The approval request could not be completed.',
            note: 'The request remains pending. Please check your connection and try again.',
            actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
        });
        return false;
    });
}

function showRejectModal(id) {
    const safeId = Number.isFinite(Number(id)) ? Number(id) : 0;
    if (window.ModalUI) window.ModalUI.close('rejectModal');

    window.ModalUI.open({
        id: 'rejectModal',
        type: 'warning',
        title: 'Reject Registration Request',
        status: 'This action cannot be undone',
        message: 'The teacher will be notified and the submitted student records will not be created.',
        content: '<div class="as-modal__content">' +
            '<label for="rejectReason" class="form-label fw-semibold" style="font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#64748b;">Reason for rejection <span class="text-danger">*</span></label>' +
            '<textarea id="rejectReason" class="form-control" rows="3" placeholder="Enter the reason the teacher will see..."></textarea>' +
            '<div id="rejectReasonError" class="text-danger small mt-1" style="display:none;">Please provide a reason for rejection.</div>' +
            '<input type="hidden" id="rejectRequestId" value="' + safeId + '">' +
            '</div>',
        backdropDismiss: false,
        actions: [
            { label: 'Cancel', variant: 'secondary', value: false },
            {
                label: 'Reject Request',
                variant: 'danger',
                icon: 'bi-x-lg',
                autofocus: true,
                onClick: function () { return window.confirmReject(); }
            }
        ]
    });
}

function closeRejectModal() {
    if (window.ModalUI) window.ModalUI.close('rejectModal');
}

function confirmReject() {
    const idEl = document.getElementById('rejectRequestId');
    const reasonEl = document.getElementById('rejectReason');
    const errorEl = document.getElementById('rejectReasonError');

    if (!idEl || !reasonEl) {
        reportsShowNotification('Error: Form elements not found.', 'danger');
        return false;
    }

    const id = idEl.value;
    const reason = reasonEl.value.trim();

    if (!reason) {
        if (errorEl) errorEl.style.display = 'block';
        reasonEl.style.borderColor = '#dc2626';
        reasonEl.focus();
        return false;
    }
    if (errorEl) errorEl.style.display = 'none';
    reasonEl.style.borderColor = '';

    return fetch(APP.BACKEND + 'approval_api.php?action=reject', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            request_id: parseInt(id),
            admin_remarks: reason
        })
    })
    .then(response => response.json())
    .then(result => {
        if (result.success) {
            window.ModalUI.info({
                id: 'rejectResultModal',
                title: 'Request Rejected',
                status: 'Teacher notified',
                message: 'The registration request was rejected and the reason was saved.',
                details: [
                    { label: 'Request ID', value: '#' + id, code: true },
                    { label: 'Reason', value: reason }
                ],
                actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
            });
            // Post-rejection live sync: queue + badge, dashboard, students, SF2.
            refreshAdminDataAfterApproval();
            return true;
        }
        window.ModalUI.error({
            id: 'rejectResultModal',
            title: 'Rejection Failed',
            status: 'Request still pending',
            message: result.message || 'Failed to reject request',
            note: 'The request remains pending. Please try again.',
            actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
        });
        return false;
    })
    .catch(error => {
        console.error(' Error:', error);
        window.ModalUI.error({
            id: 'rejectResultModal',
            title: 'Rejection Failed',
            status: 'Request still pending',
            message: error && error.message ? error.message : 'The rejection could not be completed.',
            actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
        });
        return false;
    });
}

// Expose globally
window.showRequestModal = showRequestModal;
window.closeRequestModal = closeRequestModal;
window.showApproveModal = showApproveModal;
window.closeApproveModal = closeApproveModal;
window.confirmApprove = confirmApprove;
window.showRejectModal = showRejectModal;
window.closeRejectModal = closeRejectModal;
window.confirmReject = confirmReject;