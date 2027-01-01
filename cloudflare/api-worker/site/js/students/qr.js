function qrNotify(message){ if (window.ModalUI) { window.ModalUI.warning({ title: 'QR Card', status: 'Could not complete', message: String(message || ''), actions: [{ label: 'OK', variant: 'primary', value: true, autofocus: true }] }); } else { alert(message); } }
window.AttendSync = window.AttendSync || {};
window.AttendSync.Students = window.AttendSync.Students || {};
window.AttendSync.Students.qr = window.AttendSync.Students.qr || {};
window.AttendSync.Students.qr.generator = {};
window.AttendSync.Students.qr.ui = {};

// ============================================
// QR IMAGE URL BUILDER (deployment hardening)
// QR PNGs embed guardian Telegram deep-link tokens, so they are now
// served through the authenticated endpoint backend/serve_qr.php
// instead of direct static URLs. Filenames and generation unchanged.
//
// Print windows (about:blank) cannot resolve relative URLs, so the URLs
// here are made ABSOLUTE against the current origin. Relative URLs used
// to produce broken <img> tags (blank QR cells) in every print/PDF path.
// ============================================
function qrAbsoluteUrl(query) {
    var backend = (window.APP && window.APP.BACKEND) ? window.APP.BACKEND : 'backend/';
    try {
        return new URL(backend + 'serve_qr.php?' + query, window.location.origin).href;
    } catch (e) {
        return window.location.origin + '/' + backend.replace(/^\/+/, '') + 'serve_qr.php?' + query;
    }
}

function qrImageUrl(type, studentId) {
    return qrAbsoluteUrl('f=' + encodeURIComponent(type + '_' + studentId) + '.png');
}

function guardianImageUrl(guardianId) {
    return qrAbsoluteUrl('g=' + encodeURIComponent(guardianId));
}

/** Minimal HTML escaping for values interpolated into print/PDF markup. */
function escHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
}

function isAdminUser() {
    try {
        var u = JSON.parse(sessionStorage.getItem('currentUser') || 'null');
        return u && String(u.role || '') === 'Administrator';
    } catch (e) {
        return false;
    }
}

// ============================================
// GUARDIAN QR STATE (data driven, never derived from image load)
//   'registration' -> no guardian record yet: the backend renders a per-student
//                     registration QR that opens the secure registration flow.
//   'ambiguous'    -> more than one guardian record matches: the operator must
//                     link the correct one (never pick arbitrarily).
//   'ok'           -> a guardian record is linked or unambiguously matched:
//                     request the guardian QR image; if that request fails it is
//                     a real delivery failure ("Guardian QR Unavailable")
//   'unknown'      -> student not in the loaded list: request the image anyway
// ============================================
function guardianQRState(studentId) {
    const dataSource = window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [];
    const rec = (dataSource || []).find(s => s && s.student_id === studentId);
    if (!rec) return 'unknown';
    if (rec.guardian_ambiguous || rec.guardian_qr_type === 'ambiguous') return 'ambiguous';
    if (rec.guardian_qr_type === 'registration') return 'registration';
    if (rec.guardian_id || rec.guardian_qr_exists) return 'ok';
    if (rec.guardian_qr_available === true) return 'registration';
    return 'none';
}

function guardianStateLabel(state) {
    if (state === 'ambiguous') return 'Multiple guardians match - link the correct one';
    if (state === 'registration') return 'Guardian Registration QR';
    return 'Guardian Registration Required';
}

function guardianIsRegistration(state) {
    return state === 'registration' || state === 'none';
}

function guardianTelegramLinked(studentId) {
    const dataSource = window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [];
    const rec = (dataSource || []).find(s => s && s.student_id === studentId);
    return rec ? String(rec.telegram_status || '').toLowerCase() === 'linked' : false;
}

// ============================================
// ATTENDSYNC QR MODULE - COMPLETE
// All QR Related Functions
// ============================================

// ============================================
// DOWNLOAD QR FUNCTIONS (JPEG export)
// Student QR downloads must be JPEG (not SVG). QR payload/EC preserved server-side;
// conversion renders the authenticated SVG with white background + quiet zone.
// ============================================

function sanitizeFilenamePart(value, fallback) {
    const s = String(value == null ? '' : value)
        .replace(/\s+/g, '_')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    return s || fallback;
}

function getStudentDisplayName(student) {
    if (!student || typeof student !== 'object') return '';
    const direct = String(student.full_name || student.student_name || '').trim();
    if (direct) return direct;
    return [student.first_name, student.middle_name, student.last_name, student.suffix]
        .map(function (v) { return String(v == null ? '' : v).trim(); })
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function studentQrJpegFilename(student) {
    const sidRaw = student && (student.student_id != null ? student.student_id : (student.school_id != null ? student.school_id : student.id));
    const sid = sanitizeFilenamePart(sidRaw, 'UNKNOWN_ID');
    const name = sanitizeFilenamePart(getStudentDisplayName(student), 'STUDENT');
    return `${name}_${sid}_QR.jpg`;
}

function qrJpegFilename(studentId, prefix) {
    const raw = String(studentId == null ? '' : studentId).trim();
    const safe = raw.replace(/[^A-Za-z0-9._-]+/g, '_') || 'STUDENT';
    return prefix ? `${prefix}_${safe}_QR.jpg` : `${safe}_QR.jpg`;
}

async function downloadQrAsJpeg(url, filename, opts) {
    opts = opts || {};
    const targetPx = Math.max(512, Math.min(4096, Number(opts.sizePx) || 1200));
    const quality = typeof opts.quality === 'number' ? opts.quality : 0.95;
    const marginModules = typeof opts.marginModules === 'number' ? opts.marginModules : 4;
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) {
        let msg = 'QR code unavailable.';
        try { const j = await res.json(); if (j && j.message) msg = j.message; } catch (_) {}
        throw new Error(msg);
    }
    const svgText = await res.text();
    if (!svgText || svgText.indexOf('<svg') === -1) {
        throw new Error('QR image is not available in the expected format.');
    }
    // Preserve server QR geometry/EC; add a proper quiet zone in the JPEG render.
    let moduleCount = 0;
    const vb = /viewBox\s*=\s*["']\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*["']/i.exec(svgText);
    if (vb) moduleCount = Math.max(1, Number(vb[3]) || 0);
    if (!moduleCount) moduleCount = 33; // safe fallback
    const totalModules = moduleCount + marginModules * 2;
    const scale = targetPx / totalModules;
    const qrPx = Math.max(1, Math.round(moduleCount * scale));
    const canvasSize = Math.max(qrPx, Math.round(totalModules * scale));
    const offset = Math.round((canvasSize - qrPx) / 2);

    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    try {
        const img = await new Promise(function (resolve, reject) {
            const i = new Image();
            i.onload = function () { resolve(i); };
            i.onerror = function () { reject(new Error('Failed to render QR image.')); };
            i.decoding = 'async';
            i.src = svgUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = canvasSize;
        canvas.height = canvasSize;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas is not supported in this browser.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvasSize, canvasSize);
        ctx.imageSmoothingEnabled = false; // keep QR modules sharp
        ctx.drawImage(img, offset, offset, qrPx, qrPx);

        const blob = await new Promise(function (resolve) {
            if (canvas.toBlob) {
                canvas.toBlob(function (b) {
                    if (b) resolve(b);
                    else resolve(dataUrlToBlob(canvas.toDataURL('image/jpeg', quality)));
                }, 'image/jpeg', quality);
            } else {
                resolve(dataUrlToBlob(canvas.toDataURL('image/jpeg', quality)));
            }
        });
        if (!blob || !blob.size) throw new Error('Failed to create JPEG file.');
        const outUrl = URL.createObjectURL(blob);
        try {
            const link = document.createElement('a');
            link.href = outUrl;
            link.download = filename;
            link.rel = 'noopener';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } finally {
            URL.revokeObjectURL(outUrl);
        }
        return { mime: blob.type || 'image/jpeg', size: blob.size, filename: filename };
    } finally {
        URL.revokeObjectURL(svgUrl);
    }
}

function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(',');
    const mime = /:(.*?);/.exec(parts[0] || '')?.[1] || 'image/jpeg';
    const bin = atob(parts[1] || '');
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: mime });
}

async function downloadStudentQR(id) {
    const student = (window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [])?.find(s => s.id == id);
    if (!student) {
        qrNotify('Student not found');
        return;
    }
    try {
        // Student QR only (never guardian). Filename includes student name + ID.
        await downloadQrAsJpeg(qrImageUrl('student', student.student_id), studentQrJpegFilename(student));
    } catch (e) {
        console.error('Student QR JPEG download failed:', e);
        qrNotify(e && e.message ? e.message : 'Error downloading Student QR.');
    }
}

async function downloadGuardianQR(id) {
    const student = (window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [])?.find(s => s.id == id);
    if (!student) {
        qrNotify('Student not found');
        return;
    }
    const state = guardianQRState(student.student_id);
    if (state === 'ambiguous') {
        qrNotify(guardianStateLabel(state));
        return;
    }
    // Guardian/registration QR only (separate from student QR download).
    const imageUrl = qrImageUrl('guardian', student.student_id);
    const filename = qrJpegFilename(student.student_id, state === 'registration' ? 'guardian_registration' : 'guardian');
    try {
        const head = await fetch(imageUrl, { method: 'HEAD', credentials: 'include', cache: 'no-store' });
        if (!head.ok) {
            qrNotify('Guardian QR unavailable. Please reload the student list and try again.');
            return;
        }
        await downloadQrAsJpeg(imageUrl, filename);
    } catch (e) {
        console.error('Guardian QR JPEG download failed:', e);
        qrNotify(e && e.message ? e.message : 'Error downloading Guardian QR.');
    }
}

async function downloadQR(id) {
    // Student-management/profile "Download QR" must use the selected student's own QR.
    // Never fall back to a Guardian QR/token.
    const student = (window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [])?.find(s => s.id == id);
    if (!student) {
        qrNotify('Student not found');
        return;
    }
    try {
        await downloadQrAsJpeg(qrImageUrl('student', student.student_id), studentQrJpegFilename(student));
    } catch (e) {
        console.error('Student QR JPEG download failed:', e);
        qrNotify(e && e.message ? e.message : 'Error downloading Student QR.');
    }
}

function downloadImage(url, filename) {
    // Legacy fallback (non-QR or direct file links). QR downloads use downloadQrAsJpeg.
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

function viewQR(id) {
    const dataSource = window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || [];
    const student = dataSource.find(s => s.id == id);
    if (!student) {
        qrNotify('Student not found');
        return;
    }
    if (typeof window.viewStudent === 'function') {
        window.viewStudent(id);
    }
}

// ============================================
// SINGLE QR PRINT MODAL
// ============================================

function printStudentQR(name, section, id, type) {
    const qrType = type || 'Student';
    const modal = document.getElementById('qrPrintModal');
    if (!modal) {
        createQRPrintModal();
    }
    
    const studentNameEl = document.getElementById('qrStudentName');
    const studentIdEl = document.getElementById('qrStudentId');
    const studentSectionEl = document.getElementById('qrStudentSection');
    const qrPrintType = document.getElementById('qrPrintType');
    const qrPrintFooter = document.getElementById('qrPrintFooter');
    const qrPrintImageContainer = document.getElementById('qrPrintImageContainer');
    const qrTelegramStatus = document.getElementById('qrTelegramStatus');
    
    if (qrPrintType) qrPrintType.textContent = qrType;
    
    if (studentNameEl) studentNameEl.textContent = name;
    if (studentIdEl) studentIdEl.textContent = 'ID: ' + id;
    if (studentSectionEl) studentSectionEl.textContent = 'Grade ' + section;
    
    if (qrTelegramStatus) {
        qrTelegramStatus.style.display = qrType === 'Guardian' ? 'block' : 'none';
    }
    
    if (qrPrintFooter) {
        if (qrType === 'Guardian') {
            qrPrintFooter.textContent = guardianIsRegistration(guardianQRState(id))
                ? 'Scan to register this student\'s guardian'
                : 'Scan with Telegram app to link account';
        } else {
            qrPrintFooter.textContent = 'Scan to verify attendance';
        }
    }
    
    if (qrPrintImageContainer) {
        if (qrType === 'Guardian' && guardianQRState(id) === 'ambiguous') {
            // Legitimate state: an ambiguous match the operator must resolve.
            qrPrintImageContainer.innerHTML = '<div style="padding:24px;color:#666;font-size:14px;">' + escHtml(guardianStateLabel(guardianQRState(id))) + '</div>';
        } else if (qrType === 'Guardian') {
            const guardianPath = qrImageUrl('guardian', id);
            qrPrintImageContainer.innerHTML = `<img src="${guardianPath}" alt="Guardian QR" style="max-width:150px; height:auto; padding:10px; background:white; border-radius:8px; border:1px solid #ddd;" onerror="this.parentElement.innerHTML='<div style=\\'padding:24px;color:#666;font-size:14px;\\'>Guardian QR Unavailable</div>'">`;
        } else {
            const imgPath = qrImageUrl('student', id);
            qrPrintImageContainer.innerHTML = `<img src="${imgPath}" alt="${qrType} QR" style="max-width:150px; height:auto; padding:10px; background:white; border-radius:8px; border:1px solid #ddd;" onerror="this.parentElement.innerHTML='<i class=\\'bi bi-qr-code\\' style=\\'font-size:4rem; color:var(--school-red);\\'></i>'">`;
        }
    }
    
    const modalInstance = new bootstrap.Modal(document.getElementById('qrPrintModal'));
    modalInstance.show();
}

function createQRPrintModal() {
    const modalHTML = `
        <div class="modal fade" id="qrPrintModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header border-0">
                        <h5 class="modal-title fw-bold" style="color:var(--school-red);">
                            <i class="bi bi-qr-code me-2"></i>QR Code
                        </h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body text-center">
                        <h6 class="fw-bold" id="qrStudentName">Student Name</h6>
                        <p class="text-muted small" id="qrStudentId">ID: STU-000001</p>
                        <p class="text-muted small" id="qrStudentSection">Grade 7-A</p>
                        <div class="bg-light p-3 rounded-3" style="border:1px solid #ddd;">
                            <div id="qrPrintImageContainer">
                                <i class="bi bi-qr-code" style="font-size:4rem; color:var(--school-red);"></i>
                            </div>
                        </div>
                        <p class="text-muted small mt-2" id="qrPrintFooter">Scan to verify attendance</p>
                        <div id="qrTelegramStatus" style="display:none;" class="mt-2">
                            <span class="badge bg-warning bg-opacity-10 text-warning">
                                <i class="bi bi-telegram"></i> Scan to link Telegram
                            </span>
                        </div>
                        <span class="badge bg-primary bg-opacity-10 text-primary" id="qrPrintType">Student</span>
                    </div>
                    <div class="modal-footer border-0 justify-content-center">
                        <button class="btn btn-primary" onclick="window.printQRCode()">
                            <i class="bi bi-printer me-1"></i> Print
                        </button>
                        <button class="btn btn-secondary" data-bs-dismiss="modal">Close</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function printQRCode() {
    const printWindow = window.open('', '_blank');
    printWindow.document.write(`
        <html><head><title>QR Code Print</title>
        <style>
            body {  font-family: Arial, sans-serif; text-align: center; padding: 40px; }
            .container { max-width: 400px; margin: 0 auto; }
            @page { size: 11in 8.5in; margin: 0.4in; }
            .qr-image { max-width: 200px; height: auto; padding: 10px; background: white; border-radius: 8px; }
            .badge { display: inline-block; padding: 4px 12px; border-radius: 4px; font-size: 12px; }
            .badge-primary { background: #e7f1ff; color: #0d6efd; }
            .badge-warning { background: #fff3cd; color: #856404; }
            .footer { margin-top: 20px; font-size: 12px; color: #666; }
        </style>
        </head>
        <body>
            <div class="container">
                <h3>${escHtml(document.getElementById('qrStudentName')?.textContent || 'Student')}</h3>
                <p>${escHtml(document.getElementById('qrStudentId')?.textContent || '')}</p>
                <p>${escHtml(document.getElementById('qrStudentSection')?.textContent || '')}</p>
                <div class="bg-light p-3 rounded-3">
                    ${document.querySelector('#qrPrintImageContainer')?.innerHTML || ''}
                </div>
                <p class="footer">${document.getElementById('qrPrintFooter')?.textContent || ''}</p>
                <span class="badge badge-primary">${document.getElementById('qrPrintType')?.textContent || 'Student'}</span>
                <div class="footer">Printed on: ${new Date().toLocaleString()}</div>
            </div>
            <script>
                setTimeout(function() { window.print(); }, 300);
            <\/script>
        </body>
        </html>
    `);
    printWindow.document.close();
}

function printGuardianQR(name, id, section) {
    printStudentQR(name, section, id, 'Guardian');
}

function printBothQRsFromModal(studentName, studentId) {
    const studentQRPath = qrImageUrl('student', studentId);
    const guardianQRPath = qrImageUrl('guardian', studentId);
    const safeName = escHtml(studentName);
    const safeSid = escHtml(studentId);
    // Data decides the guardian state; an image request only ever reports a
    // delivery failure, never a linking state.
    const guardianState = guardianQRState(studentId);
    const guardianLinked = guardianTelegramLinked(studentId);
    const guardianBadge = (guardianState === 'ambiguous' || guardianState === 'none')
        ? ''
        : (guardianState === 'registration'
            ? '<span class="badge badge-warning">Registration QR</span>'
            : (guardianLinked
                ? '<span class="badge badge-success">Telegram Linked</span>'
                : '<span class="badge badge-warning"> Pending Linking</span>'));
    const guardianBody = guardianState === 'ambiguous'
        ? '<div class="qr-empty">Multiple guardians match - link the correct one from the student record</div>'
        : (guardianState === 'none'
            ? '<div class="qr-empty">Guardian Registration Required</div>'
            : `<img src="${guardianQRPath}" alt="${guardianState === 'registration' ? 'Guardian Registration QR' : 'Guardian QR'}" onerror="if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display='none';var s=this.nextElementSibling;if(s){s.style.display='block';}"><div class="qr-empty-slot">Guardian QR Unavailable</div>`);

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
        qrNotify('Please allow popups.');
        return;
    }

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        ${PRINT_IMG_RETRY_HEAD}
        <title>QR Codes - ${safeName}</title>
        <style>
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body {  font-family: Arial, sans-serif; background: white; padding: 40px; }
            .container { max-width: 800px; margin: 0 auto; }
            .header { text-align: center; margin-bottom: 30px; padding-bottom: 20px; border-bottom: 3px solid #c9a84c; }
            .header h2 { color: #8b1a1a; }
            .header p { color: #666; }
            .qr-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 30px; margin-top: 20px; }
            .qr-item { text-align: center; border: 1px solid #ddd; border-radius: 8px; padding: 20px; background: #f8f9fa; }
            .qr-item h4 { margin-bottom: 10px; }
            .qr-item .student-title { color: #0d6efd; }
            .qr-item .guardian-title { color: #0dcaf0; }
            .qr-item img { max-width: 180px; height: auto; background: white; padding: 15px; border-radius: 8px; border: 1px solid #ddd; }
            .qr-item .label { margin-top: 10px; font-size: 12px; color: #666; }
            .qr-empty { display: flex; align-items: center; justify-content: center; max-width: 180px; height: 180px; margin: 0 auto; background: #f8f9fa; border: 1px dashed #ccc; border-radius: 8px; font-size: 13px; color: #999; text-align: center; padding: 10px; }
            .qr-empty-slot { display: none; margin-top: 8px; font-size: 12px; color: #999; }
            .footer { text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 12px; color: #666; }
            .badge { display: inline-block; padding: 4px 12px; border-radius: 4px; font-size: 11px; font-weight: bold; }
            .badge-success { background: #d4edda; color: #155724; }
            .badge-warning { background: #fff3cd; color: #856404; }
            @page {
                size: 11in 8.5in;
                margin: 0.4in;
            }
            @media print {
                body {  padding: 20px; }
                .no-print { display: none; }
            }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <h2>${escHtml(window.getSchoolName ? window.getSchoolName() : "School Name")}</h2>
                <p>Student &amp; Guardian QR Cards</p>
            </div>
            <div style="text-align:center;margin-bottom:20px;">
                <h3>${safeName}</h3>
                <p style="color:#666;">${safeSid}</p>
            </div>
            <div class="qr-grid">
                <div class="qr-item">
                    <h4 class="student-title">Student QR</h4>
                    <img src="${studentQRPath}" alt="Student QR" onerror="if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display='none';this.parentElement.querySelector('.student-slot').style.display='block';">
                    <div class="qr-empty-slot student-slot">Student QR Unavailable</div>
                    <div class="label">Used daily for attendance</div>
                    <div style="margin-top:8px;"><span class="badge badge-success">Attendance QR Ready</span></div>
                </div>
                <div class="qr-item">
                    <h4 class="guardian-title">Guardian QR</h4>
                    ${guardianBody}
                    <div class="label">Scan once to link Telegram</div>
                    <div style="margin-top:8px;">${guardianBadge}</div>
                </div>
            </div>
            <div class="footer">
                Printed on: ${new Date().toLocaleString()} | AttendSync QR System
            </div></div><div class="no-print" style="text-align:center;margin-top:20px;">
                <button onclick="window.print()" style="padding:10px 30px;background:#8b1a1a;color:white;border:none;border-radius:5px;cursor:pointer;font-size:16px;">
                    <i class="bi bi-printer"></i> Print
                </button>
                <button onclick="window.close()" style="padding:10px 30px;background:#6c757d;color:white;border:none;border-radius:5px;cursor:pointer;font-size:16px;margin-left:10px;">
                    Close
                </button>
            </div>
        </div>
        <script>
            (function() {
                var imgs = Array.prototype.slice.call(document.images);
                var pending = imgs.length;
                var printed = false;
                var pageLoaded = document.readyState === 'complete';

                function printOnce() {
                    if (printed) return;
                    printed = true;
                    window.print();
                }

                function tryPrint() {
                    if (pending > 0 || !pageLoaded) return;
                    printOnce();
                }

                window.addEventListener('load', function() {
                    pageLoaded = true;
                    tryPrint();
                });

                imgs.forEach(function(img) {
                    function settled() {
                        pending -= 1;
                        tryPrint();
                    }
                    if (img.complete) {
                        settled();
                    } else {
                        img.addEventListener('load', settled, { once: true });
                        img.addEventListener('error', settled, { once: true });
                    }
                });

                tryPrint();

                setTimeout(printOnce, 5000);
            })();
        <\/script>
    </body>
    </html>
    `;

    printWindow.document.write(html);
    printWindow.document.close();
}

// ============================================
// PRINT ALL QR
// ============================================

function printAllQR() {
    // Open the print window synchronously (inside the click handler) so popup
    // blockers cannot intercept it; fill it once the student list arrives.
    var printWindow = openPrintWindow('All Student QR Codes');
    if (!printWindow) { qrNotify('Please allow popups to print the QR cards.'); return; }
    fetch(APP.BACKEND + 'students.php?limit=1000', { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (!data.success || !data.data || data.data.length === 0) {
                failPrintWindow(printWindow, 'No students found to print.');
                return;
            }
            
            var allStudents = data.data;
            var totalStudents = allStudents.length;
            
            var sorted = allStudents.slice().sort(function(a, b) {
                var ga = parseInt(a.grade) || 0, gb = parseInt(b.grade) || 0;
                if (ga !== gb) return ga - gb;
                var sa = (a.section || '').localeCompare(b.section || '');
                if (sa !== 0) return sa;
                return formatStudentName(a).localeCompare(formatStudentName(b));
            });
            
            var gradeMap = {};
            var gradeOrder = [];
            sorted.forEach(function(s) {
                var g = s.grade || 'Ungraded';
                if (!gradeMap[g]) { gradeMap[g] = {}; gradeOrder.push(g); }
                var sec = s.section || 'Unsectioned';
                if (!gradeMap[g][sec]) gradeMap[g][sec] = [];
                gradeMap[g][sec].push(s);
            });
            
            gradeOrder.sort(function(a, b) { return (parseInt(a) || 0) - (parseInt(b) || 0); });

            var schoolName = window.getSchoolName ? window.getSchoolName() : 'School Name';
            var schoolLogo = window.getSchoolLogo ? window.getSchoolLogo() : 'assets/school-logo.png';
            try { schoolLogo = new URL(schoolLogo, window.location.origin + APP.BASE_PATH).href; } catch (e) { /* keep relative */ }
            var escSchoolLogo = schoolLogo.replace(/"/g, '&quot;');
            
            var html = '<!DOCTYPE html><html><head><title>All Student QR Codes</title>';
            html += '<style>';
            html += '* { margin:0; padding:0; box-sizing:border-box; }';
            html += 'body { font-family:Arial,sans-serif; background:#fff; }';
            html += '@page { size:11in 8.5in; margin:0.4in; }';
            html += '.print-page { width:10.2in; min-height:7.7in; margin:0 auto; padding:4mm 5mm; page-break-after:always; background:#fff; }';
            html += '.print-page:last-child { page-break-after:avoid; }';
            html += '.school-header { text-align:center; padding-bottom:8px; border-bottom:2px solid #c9a84c; margin-bottom:10px; }';
            html += '.school-header .name { font-size:12px; font-weight:800; color:#8b1a1a; }';
            html += '.school-header .sub { font-size:8px; color:#666; }';
            html += '.grade-header { background:#8b1a1a; color:#fff; padding:4px 10px; font-size:11px; font-weight:800; text-transform:uppercase; margin:8px 0 4px 0; border-radius:3px; }';
            html += '.section-header { background:#c9a84c; color:#fff; padding:3px 10px; font-size:9px; font-weight:700; text-transform:uppercase; margin:6px 0 4px 0; border-radius:3px; }';
            html += '.qr-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; margin:4px 0; }';
            html += '.qr-item { border:1px solid #ddd; border-radius:6px; padding:10px; text-align:center; background:#fff; page-break-inside:avoid; }';
            html += '.qr-item .qr-img { width:1.4in; height:1.4in; margin:0 auto 6px; background:#f8f9fa; border:1px dashed #ccc; border-radius:4px; display:flex; align-items:center; justify-content:center; }';
            html += '.qr-item .qr-img img { width:1.2in; height:1.2in; object-fit:contain; padding:2px; }';
            html += '.qr-item .sname { font-weight:700; font-size:8px; margin-bottom:1px; line-height:1.2; }';
            html += '.qr-item .sid { font-size:7px; color:#666; }';
            html += '.qr-item .sgrade { font-size:7px; color:#888; }';
            html += '.page-footer { text-align:center; font-size:7px; color:#999; margin-top:6px; padding-top:4px; border-top:1px solid #eee; }';
            html += '.no-print { text-align:center; margin:10px 0; }';
            html += '.no-print button { padding:8px 24px; margin:0 4px; border:none; border-radius:5px; cursor:pointer; font-size:13px; font-weight:600; color:#fff; }';
            html += '.no-print .btn-print { background:#8b1a1a; }';
            html += '.no-print .btn-close { background:#6c757d; }';
            html += '@media print { .no-print { display:none!important; } }';
            html += '</style></head><body>';
            
            var studentsOnPage = 0;
            var CARDS_PER_PAGE = 16;
            var pageCounter = 1;
            var isFirstPage = true;
            
            function openPage(title) {
                if (!isFirstPage) {
                    html += '</div><div class="page-footer">Page ' + pageCounter + ' | ' + totalStudents + ' students | QR Attendance System</div></div>';
                    pageCounter++;
                }
                html += '<div class="print-page">';
                html += '<div class="school-header">';
                html += '<img src="' + escSchoolLogo + '" alt="" style="width:40px;height:40px;object-fit:contain;margin-bottom:3px;" onerror="this.style.display=\'none\'">';
                html += '<div class="name">' + escHtml(String(schoolName).toUpperCase()) + '</div>';
                html += '<div class="sub">' + (title || 'ALL STUDENT QR CODES') + '</div>';
                html += '</div><div class="qr-grid">';
                studentsOnPage = 0;
                isFirstPage = false;
            }
            
            function ensureSpace(count) {
                if (studentsOnPage + count > CARDS_PER_PAGE) {
                    html += '</div></div>';
                    html += '<div class="page-footer">Page ' + pageCounter + ' | ' + totalStudents + ' students | QR Attendance System</div></div>';
                    pageCounter++;
                    html += '<div class="print-page">';
                    html += '<div class="school-header">';
                    html += '<img src="' + escSchoolLogo + '" alt="" style="width:40px;height:40px;object-fit:contain;margin-bottom:3px;" onerror="this.style.display=\'none\'">';
                    html += '<div class="name">' + escHtml(String(schoolName).toUpperCase()) + '</div>';
                    html += '<div class="sub">ALL STUDENT QR CODES</div>';
                    html += '</div><div class="qr-grid">';
                    studentsOnPage = 0;
                }
            }
            
            openPage('ALL STUDENT QR CODES');
            
            gradeOrder.forEach(function(grade) {
                var sections = gradeMap[grade];
                var sectionNames = Object.keys(sections).sort();
                var gradeCount = 0;
                sectionNames.forEach(function(sec) { gradeCount += sections[sec].length; });
                
                ensureSpace(1);
                html += '</div>';
                html += '<div class="grade-header">GRADE ' + escHtml(grade) + ' <span style="font-weight:400;font-size:9px;opacity:0.8;">(' + gradeCount + ' students)</span></div>';
                html += '<div class="qr-grid">';
                studentsOnPage = 0;
                
                sectionNames.forEach(function(section) {
                    var students = sections[section];
                    
                    ensureSpace(1);
                    html += '</div>';
                    html += '<div class="section-header">' + escHtml(section) + ' <span style="font-weight:400;font-size:8px;opacity:0.8;">(' + students.length + ')</span></div>';
                    html += '<div class="qr-grid">';
                    studentsOnPage = 0;
                    
                    students.forEach(function(student) {
                        ensureSpace(1);
                        var fullName = formatStudentName(student);
                        var sid = student.student_id || '';
                        var qrPath = qrImageUrl('student', sid);
                        
                        html += '<div class="qr-item">';
                        html += '<div class="qr-img"><img src="' + qrPath + '" alt="QR" onerror="if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display=\'none\';this.parentElement.innerHTML=\'<span style=\\\'font-size:2rem;color:#8b1a1a;\\\'>QR</span>\'"></div>';
                        html += '<div class="sname">' + escHtml(fullName) + '</div>';
                        html += '<div class="sid">' + escHtml(sid) + '</div>';
                        html += '<div class="sgrade">Grade ' + escHtml(student.grade || '') + ' - ' + escHtml(student.section || '') + '</div>';
                        html += '</div>';
                        studentsOnPage++;
                    });
                });
            });
            
            html += '</div>';
            html += '<div class="page-footer">Page ' + pageCounter + ' | ' + totalStudents + ' students | QR Attendance System</div>';
            html += '</div>';
            
            html += '<div class="no-print">';
            html += '<button class="btn-print" onclick="window.print()">Print</button>';
            html += '<button class="btn-close" onclick="window.close()">Close</button>';
            html += '</div>';

            writePrintDocument(printWindow, html);
        })
        .catch(function(error) {
            console.error('Error fetching all students:', error);
            failPrintWindow(printWindow, 'Error loading students: ' + (error && error.message ? error.message : String(error)));
        });
}

function printSelectedQR() {
    const selectedCheckboxes = document.querySelectorAll('.student-check:checked');
    if (selectedCheckboxes.length === 0) {
        qrNotify('Please select at least one student.');
        return;
    }
    
    const selectedIds = [];
    selectedCheckboxes.forEach(cb => {
        selectedIds.push(parseInt(cb.dataset.studentId));
    });
    
    var printWindow = openPrintWindow('Selected QR Codes - AttendSync');
    if (!printWindow) { qrNotify('Please allow popups to print the QR cards.'); return; }

    fetch(APP.BACKEND + 'students.php?limit=1000', { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (!data.success || !data.data) {
                failPrintWindow(printWindow, 'Failed to load student data.');
                return;
            }

            const allStudents = data.data;
            const selectedStudents = allStudents.filter(s => selectedIds.includes(s.id));

            if (selectedStudents.length === 0) {
                failPrintWindow(printWindow, 'No students found.');
                return;
            }

            var html = `
            <!DOCTYPE html>
            <html>
            <head>
                <title>Selected QR Codes - AttendSync</title>
                <style>
                    * { margin: 0; padding: 0; box-sizing: border-box; }
                    body {  font-family: Arial, sans-serif; background: white; padding: 0; }
                    .qr-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; margin: 0 auto; }
                    .qr-item { border: 1px solid #ddd; border-radius: 8px; padding: 15px; text-align: center; background: white; page-break-inside: avoid; }
                    .qr-item .qr-code { width: 160px; height: 160px; margin: 0 auto 10px; background: #f8f9fa; border: 2px dashed #dee2e6; border-radius: 4px; display: flex; align-items: center; justify-content: center; }
                    .qr-item .qr-code img { max-width: 100%; max-height: 100%; padding: 5px; }
                    .qr-item .card-name { font-weight: 700; font-size: 0.85rem; margin-bottom: 2px; }
                    .qr-item .student-id { font-size: 0.7rem; color: #666; }
                    .qr-item .student-section { font-size: 0.65rem; color: #888; }
                    .print-page { width: 10.2in; min-height: 7.7in; margin: 0 auto; padding: 4mm 5mm; page-break-after: always; } .print-page:last-child { page-break-after: avoid; } .school-header { text-align: center; margin-bottom: 25px; padding-bottom: 15px; border-bottom: 3px solid #c9a84c; }
                    .school-header img { width: 60px; height: 60px; object-fit: contain; margin-bottom: 5px; }
                    .school-header h4 { color: #8b1a1a; font-weight: 700; margin-bottom: 2px; }
                    .school-header small { color: #666; }
                    .print-footer { text-align: center; margin-top: 10px; font-size: 0.75rem; color: #666; border-top: 1px solid #ddd; padding-top: 15px; }
            @page {
                size: 11in 8.5in;
                margin: 0.4in;
            }
                    @media print { .qr-item { page-break-inside: avoid; } .no-print { display: none; } }
                </style>
            </head>
            <body>
                <div class="print-page">
                    <div class="school-header">
                        <img src="${(function(){try{return new URL(window.getSchoolLogo ? window.getSchoolLogo() : 'assets/school-logo.png', window.location.origin + APP.BASE_PATH).href;}catch(e){return 'assets/school-logo.png';}})()}" alt="School Logo" onerror="this.style.display='none'">
                        <h4>${escHtml(window.getSchoolName ? window.getSchoolName() : 'School Name')}</h4>
                        <small>QR Code Attendance System</small>
                    </div>
                    <div style="text-align:center;margin-bottom:20px;">
                        <h5 style="color:#8b1a1a;">Selected Students QR Codes</h5>
                        <small style="color:#666;">${selectedStudents.length} students selected</small>
                    </div>
                    <div class="qr-grid">
            `;
            
            selectedStudents.forEach(function(student) {
                //  UPDATED: Use formatStudentName
                const fullName = formatStudentName(student);
                const studentId = student.student_id || 'N/A';
                const grade = student.grade || '';
                const sectionName = student.section || '';
                const qrImagePath = qrImageUrl('student', student.student_id);
                
                html += `
                    <div class="qr-item">
                        <div class="qr-code">
                            <img src="${qrImagePath}" alt="QR Code" onerror="if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display='none';this.parentElement.innerHTML='<i class=\\'bi bi-qr-code\\' style=\\'font-size:3.5rem; color:#8b1a1a;\\'></i>'">
                        </div>
                        <div class="card-name">${escHtml(fullName)}</div>
                        <div class="student-id">${escHtml(studentId)}</div>
                        <div class="student-section">Grade ${escHtml(grade)} - ${escHtml(sectionName)}</div>
                    </div>
                `;
            });
            
            html += `
                </div>
                <div class="print-footer">
                    Printed on: ${new Date().toLocaleString()} | ${escHtml(window.getSchoolName ? window.getSchoolName() : "School")} QR Attendance System
                </div>
            </div>
            <div class="no-print" style="text-align:center;margin:10px 0;padding:10px 0;">
                <button onclick="window.print()" style="padding:8px 30px;background:#8b1a1a;color:#ffffff;border:none;border-radius:5px;cursor:pointer;font-size:13px;font-weight:700;margin:0 4px;">Print</button>
                <button onclick="window.close()" style="padding:8px 24px;background:#6c757d;color:#ffffff;border:none;border-radius:5px;cursor:pointer;font-size:13px;margin:0 4px;">Close</button>
            </div>
        </body>
        </html>
    `;

            writePrintDocument(printWindow, html.slice(0, html.lastIndexOf('</body>')));
            
        })
        .catch(error => {
            console.error('Error fetching students:', error);
            failPrintWindow(printWindow, 'Error loading students: ' + (error && error.message ? error.message : String(error)));
        });
}

// ============================================
// SHARED PRINT HELPERS (open-first popup, absolute URLs, image-settle print)
// ============================================
// The print document is written to a window opened synchronously from the
// click handler. Opening the window only AFTER an async fetch used to make
// Chrome block it (blank about:blank tab) and produced unstyled error pages.
function openPrintWindow(title) {
    var win = window.open('', '_blank');
    if (!win) return null;
    try {
        win.document.open();
        win.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + escHtml(title || 'Student & Guardian QR Attendance Cards') + '</title><style>body{font-family:Arial,sans-serif;padding:40px;color:#374151;background:#fff}h2{color:#8b1a1a;margin:0 0 12px}p{color:#6b7280}</style></head><body><h2>Preparing QR cards…</h2><p>Please wait while the student and guardian cards are rendered.</p></body></html>');
        win.document.close();
    } catch (e) { /* if about:blank cannot be written, the real page is written once data arrives */ }
    return win;
}

function failPrintWindow(win, message) {
    if (!win) return;
    try {
        win.document.open();
        win.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>QR Cards</title><style>body{font-family:Arial,sans-serif;padding:40px;color:#374151}h2{color:#8b1a1a}p{color:#6b7280}</style></head><body><h2>Unable to build the QR cards</h2><p>' + escHtml(message) + '</p><button onclick="window.close()" style="padding:8px 20px;background:#6c757d;color:#fff;border:none;border-radius:5px;cursor:pointer;">Close</button></body></html>');
        win.document.close();
    } catch (e) { /* window already gone */ }
}

// Waits for every <img> in the printed document to load or error before
// calling window.print(). Printing before images settle is what produced
// blank QR cells in the generated PDF.
// Inline <head> helper for printed documents: one automatic reload per QR
// <img> on error. Transient worker/connection failures otherwise produced
// permanent "QR Missing" holes in the printed cards and PDF.
var PRINT_IMG_RETRY_HEAD = '<script>window.__qrRetry=function(img){var n=+(img.dataset.retry||0);if(n>=1)return false;img.dataset.retry=String(n+1);img.src=img.src+(img.src.indexOf("?")>-1?"&":"?")+"r="+Date.now()+"-"+n;return true;};<\/script>';

var PRINT_SETTLE_SCRIPT = '<script>(function(){var imgs=Array.prototype.slice.call(document.images);var pending=imgs.length;var printed=false;var pageLoaded=document.readyState==="complete";function printOnce(){if(printed)return;printed=true;window.print();}function tryPrint(){if(pending>0||!pageLoaded)return;printOnce();}window.addEventListener("load",function(){pageLoaded=true;tryPrint();});imgs.forEach(function(img){function settled(){pending-=1;tryPrint();}if(img.complete){settled();}else{img.addEventListener("load",settled,{once:true});img.addEventListener("error",settled,{once:true});}});tryPrint();setTimeout(printOnce,5000);})();<\/script>';

function writePrintDocument(win, html) {
    try {
        var finalHtml = String(html);
        var headEnd = finalHtml.indexOf('</head>');
        finalHtml = headEnd !== -1
            ? finalHtml.slice(0, headEnd) + PRINT_IMG_RETRY_HEAD + finalHtml.slice(headEnd)
            : PRINT_IMG_RETRY_HEAD + finalHtml;
        win.document.open();
        win.document.write(finalHtml + PRINT_SETTLE_SCRIPT + '</body></html>');
        win.document.close();
    } catch (e) {
        console.error('print document write failed:', e);
        try { failPrintWindow(win, 'The browser could not render the print document.'); } catch (_) {}
    }
}

// ============================================
// STUDENT + PARENT QR - ULTRA TIGHT LAYOUT
// ============================================

function printStudentParentQR() {
    var win = openPrintWindow('Student & Guardian QR Attendance Cards');
    if (!win) { qrNotify('Please allow popups to print the QR cards.'); return; }
    fetchStudentsForPrint(win);
}

function fetchStudentsForPrint(win, url) {
    fetch(url || (APP.BACKEND + 'students.php?limit=1000'), { credentials: 'include' })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            var students = (data && data.success && Array.isArray(data.data)) ? data.data : [];
            var registryChain = isAdminUser()
                ? fetch((window.APP ? window.APP.BASE_PATH : '/') + 'api/guardians?limit=1000', { credentials: 'include' })
                    .then(function(r) { return r.json(); })
                    .then(function(d) { return (d && d.success && d.data && Array.isArray(d.data.guardians)) ? d.data.guardians : []; })
                    .catch(function() { return null; })
                : Promise.resolve(null);
            registryChain.then(function(guardians) {
                if (!students.length) { failPrintWindow(win, 'No students found to print.'); return; }
                renderStudentParentPrint(students, guardians, win);
            });
        })
        .catch(function(error) {
            console.error('Error fetching students:', error);
            failPrintWindow(win, 'Error loading students: ' + (error && error.message ? error.message : String(error)));
        });
}

function renderStudentParentPrint(allStudents, guardians, printWindow) {
    var students = Array.isArray(allStudents) ? allStudents : [];
    if (!students.length) {
        failPrintWindow(printWindow, 'No students found to print.');
        return;
    }
    if (!printWindow) {
        printWindow = openPrintWindow('Student & Guardian QR Attendance Cards');
        if (!printWindow) { qrNotify('Please allow popups to print the QR cards.'); return; }
    }

    var totalStudents = students.length;

    function getFullName(s) { return formatStudentName(s); }

    var sorted = students.slice().sort(function(a, b) {
        var ga = parseInt(a.grade) || 0, gb = parseInt(b.grade) || 0;
        if (ga !== gb) return ga - gb;
        var sa = (a.section || '').localeCompare(b.section || '');
        if (sa !== 0) return sa;
        return getFullName(a).localeCompare(getFullName(b));
    });

    var schoolName = window.getSchoolName ? window.getSchoolName() : 'School Name';
    var docTitle = 'Student & Guardian QR Attendance Cards';
    var studentsPerPage = 4;
    var totalPages = Math.ceil(totalStudents / studentsPerPage);

    // Appendix (Administrators only): EVERY registered guardian gets an
    // independent Guardian QR card, linked or not. Unlinked guardians sort
    // first (they are the ones missing from the student cards); linked ones
    // follow with their linked-student count.
    var registryGuardians = null;
    if (Array.isArray(guardians)) {
        registryGuardians = guardians.slice().sort(function (a, b) {
            var d = Number(a.student_links || 0) - Number(b.student_links || 0);
            return d !== 0 ? d : Number(a.id) - Number(b.id);
        });
    }
    var appendixPerPage = 6;
    // Non-admins get no appendix at all (the guardians fetch is admin-only);
    // the page totals must not lie about the page count either.
    var appendixPages = registryGuardians === null ? 0 : Math.max(1, Math.ceil(registryGuardians.length / appendixPerPage));
    var grandTotalPages = totalPages + appendixPages;
    var pageNo = 0;

    var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + escHtml(docTitle) + '</title>';
    html += '<style>';
    html += '* { margin:0; padding:0; box-sizing:border-box; }';
    html += 'body { font-family:Arial,sans-serif; background:#fff; }';
    html += '@page { size:11in 8.5in; margin:0.35in; }';
    html += '.print-page { width:10.3in; min-height:7.8in; margin:0 auto; padding:4mm 5mm; page-break-after:always; background:#fff; }';
    html += '.print-page:last-child { page-break-after:avoid; }';
    html += '.school-header { text-align:center; padding:2px 0 4px 0; border-bottom:2px solid #c9a84c; margin-bottom:6px; }';
    html += '.school-header .school-name { font-size:11px; font-weight:800; color:#8b1a1a; letter-spacing:0.5px; }';
    html += '.school-header .doc-title { font-size:8px; font-weight:700; color:#374151; letter-spacing:1px; margin-top:0; }';
    html += '.card-grid { display:grid; grid-template-columns:repeat(2,1fr); grid-auto-rows:auto; gap:0.2in 0.25in; }';
    html += '.student-card { display:flex; flex-direction:column; padding:0.12in 0.1in; border:1px dashed #ccc; border-radius:0.06in; page-break-inside:avoid; background:#fff; }';
    html += '.card-header { text-align:center; width:100%; margin-bottom:0.08in; padding-bottom:0.06in; border-bottom:1px solid #f0f0f0; }';
    html += '.card-name { font-size:12px; font-weight:800; color:#111827; text-align:center; line-height:1.2; margin-bottom:0.04in; }';
    html += '.card-meta { font-size:9px; color:#6b7280; text-align:center; margin-bottom:3px; }';
    html += '.grade-badge { background:#8b1a1a; color:#fff; padding:1px 6px; border-radius:3px; font-weight:700; font-size:8px; }';
    html += '.section-badge { background:#c9a84c; color:#fff; padding:1px 6px; border-radius:3px; font-weight:700; font-size:8px; }';
    html += '.qr-row { display:flex; flex-direction:row; gap:0.12in; margin:0 auto; align-items:flex-start; justify-content:center; }';
    html += '.qr-box { text-align:center; display:flex; flex-direction:column; align-items:center; padding:0; flex:1; max-width:1.6in; }';
    html += '.qr-box img { display:block; width:1.5in; height:1.5in; object-fit:contain; background:#fff; padding:2px; border:1px solid #e5e7eb; border-radius:4px; image-rendering:crisp-edges; }';
    html += '.qr-box .qr-placeholder { width:1.5in; height:1.5in; display:flex; flex-direction:column; align-items:center; justify-content:center; background:#f9fafb; border:1px dashed #d1d5db; border-radius:4px; font-size:8px; color:#6b7280; padding:6px; text-align:center; }';
    html += '.qr-label { display:block; font-size:5px; font-weight:700; text-transform:uppercase; letter-spacing:0.5px; color:#9ca3af; margin-bottom:1px; font-family:Arial,sans-serif; }';
    html += '.student-label { color:#1d4ed8; }';
    html += '.guardian-label { color:#0891b2; }';
    html += '.extra-guardians { font-size:6px; color:#6b7280; text-align:center; margin-top:1px; }';
    html += '.appendix-note { font-size:8px; color:#374151; background:#f9fafb; border:1px solid #e5e7eb; border-radius:4px; padding:6px 8px; margin-bottom:8px; }';
    html += '.guardian-card { display:flex; align-items:center; gap:10px; border:1px dashed #ccc; border-radius:6px; padding:8px; page-break-inside:avoid; background:#fff; }';
    html += '.guardian-card img { width:1.25in; height:1.25in; object-fit:contain; background:#fff; border:1px solid #e5e7eb; border-radius:4px; }';
    html += '.guardian-card .g-name { font-size:10px; font-weight:700; color:#111827; }';
    html += '.guardian-card .g-meta { font-size:8px; color:#6b7280; }';
    html += '.page-footer { text-align:center; font-size:7px; color:#999; margin-top:0.12in; padding-top:0.1in; border-top:1px solid #f0f0f0; }';
    html += '.no-print { text-align:center; margin:10px 0; }';
    html += '.no-print button { padding:8px 24px; margin:0 4px; border:none; border-radius:5px; cursor:pointer; font-size:13px; font-weight:600; color:#fff; }';
    html += '.btn-print { background:#8b1a1a; }';
    html += '.btn-close { background:#6c757d; }';
    html += '@media print { .no-print { display:none!important; } .qr-box img { width:1.5in; height:1.5in; } .qr-box .qr-placeholder { width:1.5in; height:1.5in; } }';
    html += '</style></head><body>';

    for (var p = 0; p < totalPages; p++) {
        pageNo++;
        html += '<div class="print-page">';
        html += '<div class="school-header">';
        html += '<div class="school-name">' + escHtml(String(schoolName).toUpperCase()) + '</div>';
        html += '<div class="doc-title">' + escHtml(docTitle) + '</div>';
        html += '</div>';
        html += '<div class="card-grid">';

        var pageStart = p * studentsPerPage;
        var pageEnd = Math.min(pageStart + studentsPerPage, totalStudents);

        for (var i = pageStart; i < pageEnd; i++) {
            var student = sorted[i];
            var fullName = getFullName(student);
            var grade = student.grade || '';
            var section = student.section || '';
            var sid = student.student_id || '';
            var studentQR = qrImageUrl('student', sid);
            var guardianQR = qrImageUrl('guardian', sid);

            var sOnerror = "if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display='none';this.parentElement.innerHTML='<div class=qr-placeholder>QR Missing</div>'";
            // Image failure is NOT a linking state: it is a delivery failure, and
            // the placeholder says so. "Guardian Registration Required" is only
            // ever shown when the data says no guardian record exists.
            var gOnerror = "if(window.__qrRetry&&window.__qrRetry(this))return;this.style.display='none';this.parentElement.innerHTML='<div class=qr-placeholder>Guardian QR Unavailable</div>'";
            var gAmbiguous = student.guardian_ambiguous === true || student.guardian_qr_type === 'ambiguous';
            var gType = student.guardian_qr_type
                || ((student.guardian_id || student.guardian_qr_exists) ? 'guardian' : 'registration');
            var isRegistration = !gAmbiguous && gType !== 'guardian';
            var isTelegramLinked = String(student.telegram_status || '').toLowerCase() === 'linked';
            // A student without a guardian still gets a printable, scannable
            // registration QR - never a bare text placeholder.
            var guardianCell = gAmbiguous
                ? '<div class="qr-placeholder">Multiple guardians match &mdash; link the correct one from the student record</div>'
                : '<img src="' + guardianQR + '" alt="' + (isRegistration ? 'Guardian Registration QR' : 'Guardian QR') + '" onerror="' + gOnerror + '">';
            var guardianState = gAmbiguous ? '' : (isRegistration ? ' (Register)' : (isTelegramLinked ? ' (Linked)' : ' (Pending)'));
            var extraGuardians = Number(student.guardian_extra_count || 0) > 0
                ? '<div class="extra-guardians">+ ' + Number(student.guardian_extra_count) + ' additional linked guardian(s)</div>'
                : '';

            html += '<div class="student-card">';
            html += '<div class="card-header">';
            html += '<div class="card-name">' + escHtml(fullName) + '</div>';
            html += '<div class="card-meta">';
            html += '<span class="grade-badge">Gr.' + escHtml(grade) + '</span> ';
            html += '<span class="section-badge">' + escHtml(section) + '</span>';
            html += '</div></div>';
            html += '<div class="qr-row">';
            html += '<div class="qr-box">';
            html += '<span class="qr-label student-label">Student</span>';
            html += '<img src="' + studentQR + '" alt="Student QR" onerror="' + sOnerror + '">';
            html += '</div>';
            html += '<div class="qr-box">';
            html += '<span class="qr-label guardian-label">Guardian' + guardianState + '</span>';
            html += guardianCell;
            html += extraGuardians;
            html += '</div>';
            html += '</div></div>';
        }

        html += '</div>';
        html += '<div class="page-footer">Page ' + pageNo + ' of ' + grandTotalPages + ' | ' + totalStudents + ' students | QR Attendance System</div>';
        html += '</div>';
    }

    // ---- Appendix (admins only): every registered guardian gets an
    // independent Guardian QR card, linked or not. Unlinked guardians sort
    // first (they are missing from the student cards); linked ones follow
    // with their linked-student count. No guardian is hidden, picked
    // arbitrarily, or silently assigned to a student.
    for (var ap = 0; ap < appendixPages; ap++) {
        pageNo++;
        html += '<div class="print-page">';
        html += '<div class="school-header">';
        html += '<div class="school-name">' + escHtml(String(schoolName).toUpperCase()) + '</div>';
        html += '<div class="doc-title">Guardian QR Register</div>';
        html += '</div>';
        if (ap === 0) {
            if (registryGuardians === null) {
                html += '<div class="appendix-note">Guardian registry unavailable in this printout. Open the printed student cards above; once an admin links a guardian, the guardian QR appears on the student card.</div>';
            } else if (registryGuardians.length === 0) {
                html += '<div class="appendix-note">No guardian records exist yet. Register a guardian from any student record (Guardian Link Tools); each new guardian gets an independent Guardian QR here automatically.</div>';
            } else {
                html += '<div class="appendix-note"><strong>' + registryGuardians.length + ' registered guardian(s).</strong> Each card carries an independent Guardian QR: scan it with the Telegram app to register/link the guardian account, then link the guardian to their child(ren) from the student record. Linking is a separate, authorized step — no student is assigned arbitrarily, and a scan alone never links a student.</div>';
            }
        }
        html += '<div class="card-grid">';
        if (registryGuardians && registryGuardians.length) {
            var apStart = ap * appendixPerPage;
            var apEnd = Math.min(apStart + appendixPerPage, registryGuardians.length);
            for (var gi = apStart; gi < apEnd; gi++) {
                var g = registryGuardians[gi];
                var gName = g.full_name || 'Guardian';
                var gPhone = g.phone_number || '';
                var gStatus = String(g.telegram_status || 'Pending');
                var gLinks = Number(g.student_links || 0);
                html += '<div class="guardian-card">';
                html += '<img src="' + guardianImageUrl(g.id) + '" alt="Guardian QR" onerror="if(window.__qrRetry&&window.__qrRetry(this))return;this.style.visibility=\'hidden\'">';
                html += '<div>';
                html += '<div class="g-name">' + escHtml(gName) + '</div>';
                html += '<div class="g-meta">' + (gPhone ? 'Contact: ' + escHtml(gPhone) + '<br>' : '');
                html += 'Status: ' + escHtml(gStatus) + ' · ' + gLinks + ' linked student(s)<br>';
                html += 'Guardian ID ' + escHtml(g.id) + '</div>';
                html += '</div></div>';
            }
        } else if (registryGuardians !== null && ap === 0) {
            html += '<div class="appendix-note">No registered guardians remain.</div>';
        }
        html += '</div>';
        html += '<div class="page-footer">Page ' + pageNo + ' of ' + grandTotalPages + ' | Guardian QR Register | QR Attendance System</div>';
        html += '</div>';
    }

    html += '<div class="no-print">';
    html += '<button class="btn-print" onclick="window.print()">Print</button>';
    html += '<button class="btn-close" onclick="window.close()">Close</button>';
    html += '</div>';

    writePrintDocument(printWindow, html);
}

// ============================================
// PRINT SECTION QR - Uses current filters
// ============================================

function printSectionQR() {
    console.log('printSectionQR called...');
    
    var gradeFilter = document.getElementById('gradeFilter')?.value || '';
    var sectionFilter = document.getElementById('sectionFilter')?.value || '';
    
    console.log('Current filters:', { grade: gradeFilter, section: sectionFilter });
    
    if (!gradeFilter || gradeFilter === '') {
        qrNotify('Please select a grade first.');
        return;
    }
    
    if (!sectionFilter || sectionFilter === '') {
        qrNotify('Please select a section first.');
        return;
    }
    
    var url = APP.BACKEND + 'students.php?limit=1000';
    url += '&grade=' + encodeURIComponent(gradeFilter);
    url += '&section=' + encodeURIComponent(sectionFilter);

    var win = openPrintWindow('Student & Guardian QR Attendance Cards');
    if (!win) { qrNotify('Please allow popups to print the QR cards.'); return; }
    fetchStudentsForPrint(win, url);
}

// ============================================
// PRINT BY GRADE QR
// ============================================

function printGradeQR() {
    console.log('printGradeQR called...');
    
    var gradeFilter = document.getElementById('gradeFilter')?.value || '';
    
    if (!gradeFilter || gradeFilter === '') {
        qrNotify('Please select a grade first.');
        return;
    }
    
    var url = APP.BACKEND + 'students.php?limit=1000&grade=' + encodeURIComponent(gradeFilter);

    var win = openPrintWindow('Student & Guardian QR Attendance Cards');
    if (!win) { qrNotify('Please allow popups to print the QR cards.'); return; }
    fetchStudentsForPrint(win, url);
}


// EXPOSE ALL QR FUNCTIONS GLOBALLY
// ============================================

console.log(' Exposing QR functions globally...');

AttendSync.Students.qr.generator.downloadQR = downloadQR;
window.downloadQR = downloadQR;
AttendSync.Students.qr.generator.downloadStudentQR = downloadStudentQR;
window.downloadStudentQR = downloadStudentQR;
AttendSync.Students.qr.generator.downloadGuardianQR = downloadGuardianQR;
window.downloadGuardianQR = downloadGuardianQR;
AttendSync.Students.qr.ui.viewQR = viewQR;
window.viewQR = viewQR;
AttendSync.Students.qr.generator.printStudentQR = printStudentQR;
window.printStudentQR = printStudentQR;
AttendSync.Students.qr.generator.printGuardianQR = printGuardianQR;
window.printGuardianQR = printGuardianQR;
AttendSync.Students.qr.generator.printBothQRsFromModal = printBothQRsFromModal;
window.printBothQRsFromModal = printBothQRsFromModal;
AttendSync.Students.qr.generator.printSectionQR = printSectionQR;
window.printSectionQR = printSectionQR;
AttendSync.Students.qr.generator.printAllQR = printAllQR;
window.printAllQR = printAllQR;
AttendSync.Students.qr.generator.printSelectedQR = printSelectedQR;
window.printSelectedQR = printSelectedQR;
AttendSync.Students.qr.generator.printStudentParentQR = printStudentParentQR;
window.printStudentParentQR = printStudentParentQR;
AttendSync.Students.qr.generator.printQRCode = printQRCode;
window.printQRCode = printQRCode;
AttendSync.Students.qr.generator.printGradeQR = printGradeQR;
window.printGradeQR = printGradeQR;

console.log(' QR functions exposed globally');

