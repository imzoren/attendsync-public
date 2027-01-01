// ============================================
// ATTENDSYNC UI HELPERS MODULE
// ============================================

function showToast(message, type = 'success', duration, options) {
    // Support the richer object form: showToast({ title, message, type })
    if (message && typeof message === 'object') {
        options = message;
        message = options.message;
        type = options.type || type;
        duration = options.duration != null ? options.duration : duration;
    }
    options = options || {};

    if (!message) return;

    // Legacy/one-off toast elements outside the shared region are retired so a
    // page never shows two differently-positioned toast styles at once.
    document.querySelectorAll(
        '.settings-notification-toast, .reports-toast, .guard-notification-toast, #settingsNotificationContainer > div'
    ).forEach(t => {
        if (t._dismissTimer) clearTimeout(t._dismissTimer);
        t.remove();
    });

    // Toasts live in ONE fixed region (bottom-right on desktop, bottom-inset on
    // phones) so they can never sit over the topbar, the notification bell or
    // the sidebar. A new toast replaces an identical older one, and the stack
    // is capped so repeated actions cannot fill the screen.
    let region = document.getElementById('asToastRegion');
    if (!region) {
        region = document.createElement('div');
        region.id = 'asToastRegion';
        region.className = 'as-toast-region';
        region.setAttribute('role', 'region');
        region.setAttribute('aria-label', 'System notifications');
        document.body.appendChild(region);
    }

    region.querySelectorAll('.toast-notification').forEach(t => {
        if (t._toastMessage === message) {
            if (t._dismissTimer) clearTimeout(t._dismissTimer);
            t.remove();
        }
    });
    const liveToasts = region.querySelectorAll('.toast-notification');
    if (liveToasts.length >= 3) {
        const oldest = liveToasts[0];
        if (oldest._dismissTimer) clearTimeout(oldest._dismissTimer);
        oldest.remove();
    }

    // Normalize type
    const normType = (type === 'error' || type === 'danger') ? 'danger'
                   : (type === 'warning') ? 'warning'
                   : (type === 'info' || type === 'primary') ? 'info'
                   : (type === 'pending') ? 'pending'
                   : 'success';

    // Set intelligent auto-dismiss duration if not explicitly provided
    const autoDuration = (typeof duration === 'number' && duration > 0)
        ? duration
        : (normType === 'danger' || normType === 'warning') ? 5000 : 3500;

    // Clean leading emojis and redundant status icons from message string
    let cleanMessage = (typeof message === 'string') ? message : String(message);
    cleanMessage = cleanMessage.replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]+/u, '').trim();

    const toast = document.createElement('div');
    toast.className = `toast-notification toast-${normType}`;
    toast.setAttribute('role', normType === 'danger' ? 'alert' : 'status');
    toast.setAttribute('aria-live', normType === 'danger' ? 'assertive' : 'polite');
    toast.style.setProperty('--toast-duration', autoDuration + 'ms');

    const icons = {
        success: 'bi-check-lg',
        danger: 'bi-exclamation-triangle-fill',
        warning: 'bi-exclamation-triangle-fill',
        info: 'bi-info-circle-fill',
        pending: 'bi-clock-history'
    };

    const iconClass = icons[normType] || icons.info;

    const iconEl = document.createElement('i');
    iconEl.className = `bi ${iconClass} toast-icon`;
    iconEl.setAttribute('aria-hidden', 'true');

    const contentEl = document.createElement('div');
    contentEl.className = 'toast-content';

    if (options.title) {
        const titleEl = document.createElement('div');
        titleEl.className = 'toast-title';
        titleEl.textContent = String(options.title);
        contentEl.appendChild(titleEl);
    }

    const messageEl = document.createElement('span');
    messageEl.className = 'toast-message';
    messageEl.textContent = cleanMessage;
    contentEl.appendChild(messageEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Close notification');
    closeBtn.innerHTML = '&times;';
    closeBtn.addEventListener('click', function() {
        dismissToast(toast);
    });

    toast.appendChild(iconEl);
    toast.appendChild(contentEl);
    toast.appendChild(closeBtn);
    toast._toastMessage = message;

    region.appendChild(toast);

    function dismissToast(el) {
        if (!el || !el.parentElement) return;
        if (el._dismissTimer) clearTimeout(el._dismissTimer);
        el.style.opacity = '0';
        el.style.transform = 'translateX(24px)';
        el.style.pointerEvents = 'none';
        setTimeout(() => {
            if (el.parentElement) el.remove();
        }, 220);
    }

    toast._dismissTimer = setTimeout(() => {
        dismissToast(toast);
    }, autoDuration);
}

function showNotification(message, type = 'success', duration) {
    showToast(message, type, duration);
}

function getInitials(firstName, middleName, lastName) {
    if (typeof middleName === 'undefined' && typeof lastName === 'undefined') {
        const name = firstName || '';
        const parts = name.trim().split(' ');
        if (parts.length >= 2) {
            return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
        } else if (parts.length === 1 && parts[0] !== '') {
            return parts[0].charAt(0).toUpperCase();
        }
        return '?';
    }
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

// Expose globally for backward compatibility
window.showToast = showToast;
window.showNotification = showNotification;
window.getInitials = getInitials;
window.getStatusBadge = getStatusBadge;
