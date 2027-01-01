// guard-ui.js

function updateGuardClock() {
    const el = document.getElementById('currentDateTime');
    if (!el) return;
    const now = new Date();
    el.textContent = now.toLocaleString('en-US', { 
        month: 'short', 
        day: 'numeric', 
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function renderGuardScans(scans) {
    var container = document.getElementById('scanList');
    if (!container) return;
    
    if (!scans || scans.length === 0) {
        container.innerHTML = `
            <div class="scan-empty">
                <i class="bi bi-inbox"></i>
                No scans recorded today
            </div>
        `;
        return;
    }
    
    var html = '';
    scans.slice(0, 20).forEach(function(scan) {
        var initials = getInitialsFromName(scan.student_name);
        var statusClass = scan.status ? scan.status.toLowerCase() : 'present';
        var statusIcon = scan.status === 'Present' ? '' : 
                         scan.status === 'Late' ? '' : 
                         scan.status === 'Absent' ? '' : '';
        
        var timeIn = scan.time_in ? formatTimeDisplay(scan.time_in) : '--:--';
        var timeOut = scan.time_out ? formatTimeDisplay(scan.time_out) : '--:--';
        
        var timeDisplay = timeIn;
        if (timeOut && timeOut !== '--:--') {
            timeDisplay = timeIn + '  ' + timeOut;
        }
        
        // Build avatar with photo fallback
        var avatarHTML = '';
        if (scan.photo && scan.photo !== '' && scan.photo !== null) {
            var photoPath = APP.BASE_PATH + scan.photo;
            avatarHTML = '<img src="' + escapeHtml(photoPath) + '" alt="' + escapeHtml(scan.student_name || '') + '" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';">' +
                '<span style="display:none;">' + escapeHtml(initials) + '</span>';
        } else {
            avatarHTML = escapeHtml(initials);
        }
        
        html += `
            <div class="scan-item">
                <div class="avatar">${avatarHTML}</div>
                <div class="info">
                    <div class="name">${escapeHtml(scan.student_name || 'Unknown')}</div>
                    <div class="detail">
                        <span>${escapeHtml(scan.grade || 'N/A')} - ${escapeHtml(scan.section || 'N/A')}</span>
                        <span class="badge-status ${statusClass}">${statusIcon} ${escapeHtml(scan.status || 'Scanned')}</span>
                    </div>
                </div>
                <div class="time">${timeDisplay}</div>
            </div>
        `;
    });
    
    container.innerHTML = html;
}

// ============================================
// GUARD SCAN RESULT OVERLAY (matches Teacher/Admin pattern)
// ============================================

function showGuardScanResultOverlay(type, title, name, details, sub) {
    var overlay = document.getElementById('scanResultOverlay');
    var iconEl = document.getElementById('scanResultOverlayIcon');
    var titleEl = document.getElementById('scanResultOverlayTitle');
    var nameEl = document.getElementById('scanResultOverlayName');
    var detailsEl = document.getElementById('scanResultOverlayDetails');
    var subEl = document.getElementById('scanResultOverlaySub');
    if (!overlay) return;

    var icons = {
        'success': '\u2713',
        'warning': '\u26A0',
        'danger': '\u2717',
        'info': '\u2022'
    };

    overlay.className = 'guard-scan-result-overlay type-' + (type || 'info');
    if (iconEl) iconEl.textContent = icons[type] || '\u2022';
    if (titleEl) titleEl.textContent = title || '';
    if (nameEl) {
        // Success: show name; errors: hide name (modal shows it)
        nameEl.textContent = (type === 'success' || type === 'warning') ? (name || '') : '';
        nameEl.style.display = (type === 'success' || type === 'warning') && name ? 'block' : 'none';
    }
    if (detailsEl) {
        detailsEl.textContent = details || '';
        detailsEl.style.display = details ? 'block' : 'none';
    }
    if (subEl) {
        subEl.textContent = sub || '';
        subEl.style.display = sub ? 'block' : 'none';
    }

    overlay.classList.remove('d-none');
    void overlay.offsetWidth;
    overlay.classList.add('show');

    clearTimeout(window.guardScanResultOverlayTimeout);
    // Success: brief flash (2s); errors: longer (5s)
    var duration = (type === 'success') ? 2000 : (type === 'warning' ? 4000 : 5500);
    window.guardScanResultOverlayTimeout = setTimeout(function() {
        hideGuardScanResultOverlay();
    }, duration);
}

function hideGuardScanResultOverlay() {
    var overlay = document.getElementById('scanResultOverlay');
    if (!overlay) return;
    overlay.classList.remove('show');
    clearTimeout(window.guardScanResultOverlayTimeout);
    setTimeout(function() {
        if (!overlay.classList.contains('show')) {
            overlay.classList.add('d-none');
        }
    }, 350);
}

// Close button handler (delegated)
(function() {
    if (window._guardScanOverlayCloseBound) return;
    window._guardScanOverlayCloseBound = true;
    document.addEventListener('click', function(e) {
        if (e.target && e.target.id === 'scanResultOverlayClose') {
            hideGuardScanResultOverlay();
        }
    });
})();

function showGuardStudentInfo(data, type) {
    var existing = document.querySelector('.guard-student-info');
    if (existing) existing.remove();
    
    var studentName = data.student_name || 'Unknown Student';
    var grade = data.grade || 'N/A';
    var section = data.section || 'N/A';
    var studentId = data.student_id || 'N/A';
    var session = (data.session || '').charAt(0).toUpperCase() + (data.session || '').slice(1);
    
    var statusText = 'SCANNED';
    var statusColor = '#3b82f6';
    var statusDetail = '';
    
    if (type === 'time_in') {
        statusColor = '#10b981';
        if (data.status === 'Late') {
            statusText = 'TIME IN RECORDED';
            statusDetail = 'Late' + (session ? ' \u2022 ' + session : '');
            statusColor = '#f59e0b';
        } else {
            statusText = 'TIME IN RECORDED';
            statusDetail = (session || 'Morning');
        }
    } else if (type === 'time_out') {
        statusText = 'TIME OUT RECORDED';
        statusDetail = session || '';
        statusColor = '#3b82f6';
    } else if (data.status === 'Late') {
        statusText = 'LATE';
        statusDetail = session || '';
        statusColor = '#f59e0b';
    }
    
    var timeIn = data.time_in ? formatTimeDisplay(data.time_in) : '\u2014';
    var timeOut = data.time_out ? formatTimeDisplay(data.time_out) : '\u2014';
    
    var initials = getInitialsFromName(studentName);
    
    // Large centered photo (130px)
    var photoSize = 130;
    var photoHTML = '';
    if (data.photo && data.photo !== '' && data.photo !== null) {
        var photoPath = (typeof APP !== 'undefined' && APP.photoUrl) ? APP.photoUrl(data.photo) : '';
        photoHTML = '<img src="' + escapeHtml(photoPath) + '" alt="' + escapeHtml(studentName) + '" ' +
            'style="width:' + photoSize + 'px; height:' + photoSize + 'px; border-radius:50%; object-fit:cover; border:3px solid ' + statusColor + '; box-shadow:0 6px 24px rgba(0,0,0,0.35); display:block;" ' +
            'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';">' +
            '<div style="width:' + photoSize + 'px; height:' + photoSize + 'px; border-radius:50%; background:linear-gradient(135deg,' + statusColor + ',' + statusColor + 'bb); display:none; align-items:center; justify-content:center; font-size:2.6rem; font-weight:700; color:white; border:3px solid ' + statusColor + '; box-shadow:0 6px 24px rgba(0,0,0,0.35);">' + escapeHtml(initials) + '</div>';
    } else {
        photoHTML = '<div style="width:' + photoSize + 'px; height:' + photoSize + 'px; border-radius:50%; background:linear-gradient(135deg,' + statusColor + ',' + statusColor + 'bb); display:flex; align-items:center; justify-content:center; font-size:2.6rem; font-weight:700; color:white; border:3px solid ' + statusColor + '; box-shadow:0 6px 24px rgba(0,0,0,0.35);">' + escapeHtml(initials) + '</div>';
    }
    
    var infoDiv = document.createElement('div');
    infoDiv.className = 'guard-student-info';
    infoDiv.style.cssText = [
        'position:fixed',
        'top:50%',
        'left:50%',
        'transform:translate(-50%,-50%)',
        'background:rgba(10,15,30,0.95)',
        'backdrop-filter:blur(20px)',
        'border:1px solid rgba(255,255,255,0.08)',
        'border-top:3px solid ' + statusColor,
        'border-radius:20px',
        'padding:32px 36px 28px',
        'z-index:99998',
        'width:360px',
        'max-width:92vw',
        'box-shadow:0 24px 80px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.04)',
        'text-align:center',
        'font-family:inherit'
    ].join(';');
    
    infoDiv.innerHTML = [
        // Photo
        '<div style="display:flex; justify-content:center; margin-bottom:20px;">',
            photoHTML,
        '</div>',
        
        // Name
        '<div style="color:#f1f5f9; font-size:1.3rem; font-weight:700; letter-spacing:-0.01em; margin-bottom:4px; line-height:1.3;">' + escapeHtml(studentName) + '</div>',
        // Student ID
        '<div style="color:#64748b; font-size:0.8rem; margin-bottom:20px; letter-spacing:0.02em;">ID: ' + escapeHtml(studentId) + '</div>',
        
        // Grade & Section
        '<div style="display:flex; justify-content:center; gap:10px; margin-bottom:14px;">',
            '<div style="flex:1; background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.06); border-radius:12px; padding:10px 8px;">',
                '<div style="color:#475569; font-size:0.6rem; text-transform:uppercase; letter-spacing:0.8px; margin-bottom:4px;">Grade</div>',
                '<div style="color:#e2e8f0; font-weight:600; font-size:0.95rem;">' + escapeHtml(grade) + '</div>',
            '</div>',
            '<div style="flex:1; background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.06); border-radius:12px; padding:10px 8px;">',
                '<div style="color:#475569; font-size:0.6rem; text-transform:uppercase; letter-spacing:0.8px; margin-bottom:4px;">Section</div>',
                '<div style="color:#e2e8f0; font-weight:600; font-size:0.95rem;">' + escapeHtml(section) + '</div>',
            '</div>',
        '</div>',
        
        // Time In / Time Out
        '<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:18px;">',
            '<div style="background:rgba(16,185,129,0.08); border:1px solid rgba(16,185,129,0.12); border-radius:12px; padding:12px 8px;">',
                '<div style="color:#475569; font-size:0.6rem; text-transform:uppercase; letter-spacing:0.8px; margin-bottom:4px;">Time In</div>',
                '<div style="color:#34d399; font-weight:700; font-size:1.05rem;">' + timeIn + '</div>',
            '</div>',
            '<div style="background:rgba(59,130,246,0.08); border:1px solid rgba(59,130,246,0.12); border-radius:12px; padding:12px 8px;">',
                '<div style="color:#475569; font-size:0.6rem; text-transform:uppercase; letter-spacing:0.8px; margin-bottom:4px;">Time Out</div>',
                '<div style="color:#60a5fa; font-weight:700; font-size:1.05rem;">' + timeOut + '</div>',
            '</div>',
        '</div>',
        
        // Divider + Status
        '<div style="border-top:1px solid rgba(255,255,255,0.06); padding-top:16px;">',
            '<div style="color:' + statusColor + '; font-weight:700; font-size:0.85rem; letter-spacing:1px; text-transform:uppercase;">' + escapeHtml(statusText) + '</div>',
            statusDetail ? '<div style="color:#64748b; font-size:0.75rem; margin-top:4px; text-transform:uppercase; letter-spacing:0.5px;">' + escapeHtml(statusDetail) + '</div>' : '',
        '</div>'
    ].join('');
    
    document.body.appendChild(infoDiv);
    
    setTimeout(function() {
        if (infoDiv.parentElement) {
            infoDiv.style.opacity = '0';
            infoDiv.style.transition = 'opacity 0.25s ease';
            setTimeout(function() {
                if (infoDiv.parentElement) infoDiv.remove();
            }, 250);
        }
    }, 3500);
}

function showGuardNotification(message, type) {
    // ============================================
    // COOLDOWN: Prevent duplicate notifications
    // ============================================
    var now = Date.now();
    if (now - AttendSync.Guard.scanner.state.lastNotificationTime < AttendSync.Guard.scanner.state.GUARD_NOTIFICATION_COOLDOWN) {
        // If it's the same type of message, update existing toast
        var existingToast = document.querySelector('.guard-notification-toast');
        if (existingToast) {
            existingToast.textContent = message;
            clearTimeout(existingToast._timeout);
            existingToast._timeout = setTimeout(function() {
                if (existingToast.parentElement) {
                    existingToast.style.opacity = '0';
                    existingToast.style.transition = 'opacity 0.3s ease';
                    setTimeout(function() {
                        if (existingToast.parentElement) existingToast.remove();
                    }, 300);
                }
            }, 2500);
            return;
        }
        // If different message but within cooldown, queue it
        setTimeout(function() {
            showGuardNotification(message, type);
        }, AttendSync.Guard.scanner.state.GUARD_NOTIFICATION_COOLDOWN - (now - AttendSync.Guard.scanner.state.lastNotificationTime) + 100);
        return;
    }
    
    AttendSync.Guard.scanner.state.lastNotificationTime = now;
    
    var colors = {
        'success': '#10b981',
        'info': '#3b82f6',
        'warning': '#f59e0b',
        'error': '#ef4444'
    };
    var icons = {
        'success': '',
        'info': '',
        'warning': '',
        'error': ''
    };
    var bgColor = colors[type] || '#1a1a2e';
    
    // Remove any existing toast
    var existingToasts = document.querySelectorAll('.guard-notification-toast');
    existingToasts.forEach(function(toast) {
        toast.remove();
    });
    
    var toast = document.createElement('div');
    toast.className = 'guard-notification-toast';
    toast.style.cssText = `
        position: fixed;
        bottom: 30px;
        left: 50%;
        transform: translateX(-50%);
        background: ${bgColor};
        color: white;
        padding: 12px 24px;
        border-radius: 10px;
        font-weight: 500;
        font-size: 0.85rem;
        box-shadow: 0 8px 30px rgba(0,0,0,0.5);
        z-index: 99999;
        max-width: 90%;
        animation: slideUp 0.3s ease;
        border: 1px solid rgba(255,255,255,0.1);
        text-align: center;
        transition: opacity 0.3s ease;
    `;
    toast.innerHTML = (icons[type] || '') + ' ' + escapeHtml(message);
    document.body.appendChild(toast);
    
    toast._timeout = setTimeout(function() {
        if (toast.parentElement) {
            toast.style.opacity = '0';
            setTimeout(function() {
                if (toast.parentElement) toast.remove();
            }, 300);
        }
    }, 3000);
}

function getInitialsFromName(name) {
    if (!name) return '??';
    var parts = name.split(' ');
    if (parts.length >= 2) {
        return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
    } else if (parts.length === 1) {
        return parts[0].charAt(0).toUpperCase();
    }
    return '??';
}

function formatTimeDisplay(timeStr) {
    if (!timeStr) return '--:--';
    if (timeStr === '--:--' || timeStr === '--') return '--:--';

    // Already in AM/PM format  passthrough
    if (typeof timeStr === 'string' && /^\d{1,2}:\d{2}\s?(AM|PM)$/i.test(timeStr)) {
        return timeStr;
    }

    // Try HH:MM:SS or HH:MM string (manual parse  fast, no timezone shift)
    if (typeof timeStr === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(timeStr)) {
        var parts = timeStr.split(':');
        var hour = parseInt(parts[0], 10);
        var minute = parts[1];
        var ampm = hour >= 12 ? 'PM' : 'AM';
        hour = hour % 12 || 12;
        return hour + ':' + minute + ' ' + ampm;
    }

    // Try parsing as Date (ISO strings, etc.)
    try {
        var date = new Date(timeStr);
        if (!isNaN(date.getTime())) {
            return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
        }
    } catch (e) { /* fall through */ }

    return timeStr || '--:--';
}

function generateDisplayName(firstName, middleName, lastName, suffix) {
    var name = lastName || '';
    if (firstName) name += ', ' + firstName;
    if (middleName) name += ' ' + (middleName || '').charAt(0) + '.';
    if (suffix) name += ' ' + suffix;
    return name || 'Unknown';
}

