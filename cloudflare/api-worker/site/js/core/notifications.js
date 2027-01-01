/**
 * AttendSync - Notifications Module
 * Functional bell + dropdown + polling + role-scoped notifications
 */

(function() {
    let pollTimer = null;
    let isDropdownOpen = false;
    let lastUnreadCount = 0;
    const POLL_INTERVAL = 120000; // 2 minutes (quota-conscious)
    const POLL_INTERVAL_HIDDEN = 300000; // 5 minutes when tab hidden

    function getCurrentPollInterval() {
        return document.hidden ? POLL_INTERVAL_HIDDEN : POLL_INTERVAL;
    }

    function formatRelativeTime(dateStr) {
        if (!dateStr) return '';
        const now = new Date();
        const d = new Date(dateStr.replace(' ', 'T'));
        if (isNaN(d.getTime())) return dateStr;
        const diff = Math.floor((now - d) / 1000);
        if (diff < 60) return 'Just now';
        if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
        if (diff < 86400) return Math.floor(diff / 3600) + ' hour' + (Math.floor(diff/3600)>1?'s':'') + ' ago';
        if (diff < 172800) return 'Yesterday';
        const dd = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        return dd;
    }

    function getBellButton() {
        return document.getElementById('notificationBellBtn');
    }
    function getBadge() {
        return document.getElementById('notificationBadge');
    }
    function getDropdown() {
        return document.getElementById('notificationDropdown');
    }

    function updateBadge(count) {
        const badge = getBadge();
        if (!badge) return;
        const n = parseInt(count, 10) || 0;
        lastUnreadCount = n;
        if (n <= 0) {
            badge.style.display = 'none';
            badge.textContent = '';
        } else {
            badge.style.display = 'inline';
            if (n > 9) badge.textContent = '9+';
            else badge.textContent = String(n);
            badge.setAttribute('aria-label', n + ' unread notifications');
        }
    }

    function fetchUnreadCount() {
        const user = (typeof getCurrentUser === 'function') ? getCurrentUser() : null;
        if (!user) return Promise.resolve(0);
        return fetch(APP.BACKEND + 'notifications_api.php?action=get_count', { credentials: 'include' })
            .then(r => r.json())
            .then(data => {
                if (data && data.success) {
                    const newCount = data.count || 0;
                    const oldCount = lastUnreadCount;
                    updateBadge(newCount);
                    // Auto-refresh SF2 roster if teacher is viewing SF2 and a new approval arrived
                    if (newCount > oldCount && oldCount !== undefined && user.role === 'Teacher' && window.currentRoute === 'consolidated') {
                        try {
                            if (typeof refreshAttendanceTeacher === 'function' && user.grade && user.section) {
                                console.log(' New approved notification detected while on SF2  refreshing roster');
                                refreshAttendanceTeacher(user.grade, user.section);
                            } else if (typeof refreshAttendance === 'function') {
                                refreshAttendance();
                            }
                        } catch (e) { console.warn('Auto SF2 refresh failed', e); }
                    }
                    return newCount;
                }
                return 0;
            })
            .catch(err => {
                console.warn('notification count fetch failed', err);
                return 0;
            });
    }

    function fetchNotifications(limit) {
        limit = limit || 10;
        return fetch(APP.BACKEND + 'notifications_api.php?action=get_notifications&limit=' + limit, { credentials: 'include' })
            .then(r => r.json())
            .then(data => {
                if (data && data.success) {
                    updateBadge(data.unread_count || 0);
                    return data;
                }
                throw new Error(data.message || 'Failed to load notifications');
            });
    }

    function markRead(id) {
        return fetch(APP.BACKEND + 'notifications_api.php?action=mark_read', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: id })
        }).then(r => r.json()).then(data => {
            if (data && data.success) {
                // decrement badge optimistically
                const newCount = Math.max(0, lastUnreadCount - 1);
                updateBadge(newCount);
            }
            return data;
        });
    }

    function markAllRead() {
        return fetch(APP.BACKEND + 'notifications_api.php?action=mark_all_read', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        }).then(r => r.json()).then(data => {
            if (data && data.success) updateBadge(0);
            return data;
        });
    }

    function getNotificationIcon(type) {
        switch(type) {
            case 'REQUEST_SUBMITTED': return 'bi-inbox';
            case 'REQUEST_APPROVED': return 'bi-check-circle';
            case 'REQUEST_REJECTED': return 'bi-x-circle';
            case 'REQUEST_UPDATED': return 'bi-pencil-square';
            default: return 'bi-bell';
        }
    }
    function getNotificationIconBg(type) {
        switch(type) {
            case 'REQUEST_SUBMITTED': return '#fef3c7; color:#92400e';
            case 'REQUEST_APPROVED': return '#dcfce7; color:#065f46';
            case 'REQUEST_REJECTED': return '#fee2e2; color:#991b1b';
            default: return '#e0e7ff; color:#3730a3';
        }
    }

    function buildDropdownHTML(notifications, unreadCount) {
        let html = '';
        html += '<div class="notification-dropdown-header">';
        html += '<div class="notification-dropdown-title">Notifications</div>';
        if (unreadCount > 0) {
            html += '<button class="notification-markall-btn" id="notificationMarkAllBtn" type="button">Mark all as read</button>';
        }
        html += '</div>';
        html += '<div class="notification-dropdown-body" id="notificationDropdownBody">';

        if (!notifications || notifications.length === 0) {
            html += '<div class="notification-empty-state">';
            html += '<div class="notification-empty-icon"><i class="bi bi-bell-slash"></i></div>';
            html += '<div class="notification-empty-title">You\'re all caught up.</div>';
            html += '<div class="notification-empty-sub">No new notifications.</div>';
            html += '</div>';
        } else {
            notifications.forEach(n => {
                const isUnread = n.is_read == 0;
                const icon = getNotificationIcon(n.type);
                const bg = getNotificationIconBg(n.type);
                const rel = formatRelativeTime(n.created_at);
                html += '<button class="notification-item' + (isUnread ? ' unread' : '') + '" data-id="' + n.id + '" data-ref="' + (n.reference_id||'') + '" data-type="' + n.type + '" type="button">';
                html += '<div class="notification-item-icon" style="background:' + bg.split(';')[0].split(':')[1] + '; color:' + bg.split(';')[1].split(':')[1] + '"><i class="bi ' + icon + '"></i></div>';
                html += '<div class="notification-item-content">';
                html += '<div class="notification-item-title">' + escapeHtml(n.title) + (isUnread ? ' <span class="notification-dot"></span>' : '') + '</div>';
                html += '<div class="notification-item-message">' + escapeHtml(n.message) + '</div>';
                html += '<div class="notification-item-time">' + escapeHtml(rel) + '</div>';
                html += '</div>';
                html += '</button>';
            });
        }
        html += '</div>';
        html += '<div class="notification-dropdown-footer">';
        html += '<button class="notification-viewall-btn" id="notificationViewAllBtn" type="button">View All Notifications</button>';
        html += '</div>';
        return html;
    }

    function escapeHtml(str) {
        return String(str==null?'':str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');
    }

    function renderDropdownLoading() {
        const dropdown = getDropdown();
        if (!dropdown) return;
        dropdown.innerHTML = '<div class="notification-dropdown-header"><div class="notification-dropdown-title">Notifications</div></div><div class="notification-dropdown-body"><div class="notification-loading"><div class="spinner-border spinner-border-sm text-primary"></div> Loading...</div></div>';
    }

    function renderDropdownError(msg) {
        const dropdown = getDropdown();
        if (!dropdown) return;
        dropdown.innerHTML = '<div class="notification-dropdown-header"><div class="notification-dropdown-title">Notifications</div></div><div class="notification-dropdown-body"><div class="notification-error">' + escapeHtml(msg||'Failed to load') + '<br><button class="btn btn-sm btn-outline-primary mt-2" id="notificationRetryBtn" type="button">Retry</button></div></div>';
        const retry = document.getElementById('notificationRetryBtn');
        if (retry) retry.addEventListener('click', () => openDropdown());
    }

    // Keep the panel anchored under the bell on wide screens, and pinned inside
    // the viewport (never clipped off the left edge) on tablet / phone widths.
    // CSS owns the layout; JS only supplies the measured top offset.
    function positionDropdown() {
        const dropdown = getDropdown();
        const bell = getBellButton();
        if (!dropdown || !bell) return;
        const rect = bell.getBoundingClientRect();
        // visualViewport is the honest height when the on-screen keyboard is up;
        // innerHeight is the reliable one when device emulation is active.
        const visualH = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
        const viewportH = Math.min(window.innerHeight || visualH, visualH);
        const top = Math.round(rect.bottom + 10);
        // Leave room for one toast at the bottom of phones so a transient
        // notification never covers the panel's last item.
        const reserve = window.innerWidth <= 767.98 ? 100 : 32;
        const maxHeight = Math.max(200, Math.round(viewportH - top - reserve));
        dropdown.style.setProperty('--as-notif-top', top + 'px');
        dropdown.style.setProperty('--as-notif-max', maxHeight + 'px');
    }

    function onViewportChange() {
        if (isDropdownOpen) positionDropdown();
    }

    function openDropdown() {
        const dropdown = getDropdown();
        const bell = getBellButton();
        if (!dropdown || !bell) return;
        isDropdownOpen = true;
        positionDropdown();
        dropdown.style.display = 'block';
        dropdown.setAttribute('aria-hidden', 'false');
        bell.setAttribute('aria-expanded', 'true');
        renderDropdownLoading();
        fetchNotifications(10).then(data => {
            const html = buildDropdownHTML(data.data || [], data.unread_count || 0);
            dropdown.innerHTML = html;
            bindDropdownEvents(data.data || []);
        }).catch(err => {
            renderDropdownError(err.message);
        });
        document.addEventListener('click', onDocumentClick);
        document.addEventListener('keydown', onDocumentKey);
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('scroll', onViewportChange, true);
    }

    function closeDropdown() {
        const dropdown = getDropdown();
        if (!dropdown) return;
        isDropdownOpen = false;
        dropdown.style.display = 'none';
        dropdown.setAttribute('aria-hidden', 'true');
        const bell = getBellButton();
        if (bell) bell.setAttribute('aria-expanded', 'false');
        document.removeEventListener('click', onDocumentClick);
        document.removeEventListener('keydown', onDocumentKey);
        window.removeEventListener('resize', onViewportChange);
        window.removeEventListener('scroll', onViewportChange, true);
    }

    function toggleDropdown(e) {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        if (isDropdownOpen) closeDropdown();
        else openDropdown();
    }

    function onDocumentClick(e) {
        const dropdown = getDropdown();
        const bell = getBellButton();
        if (!dropdown || !bell) return;
        if (dropdown.contains(e.target) || bell.contains(e.target)) return;
        closeDropdown();
    }
    function onDocumentKey(e) {
        if (e.key === 'Escape') closeDropdown();
    }

    function bindDropdownEvents(notifications) {
        const markAll = document.getElementById('notificationMarkAllBtn');
        if (markAll) {
            markAll.addEventListener('click', (e) => {
                e.stopPropagation();
                markAll.disabled = true;
                markAll.textContent = 'Marking...';
                markAllRead().then(() => {
                    // re-render: all items become read
                    notifications.forEach(n => n.is_read = 1);
                    const dropdown = getDropdown();
                    const html = buildDropdownHTML(notifications, 0);
                    dropdown.innerHTML = html;
                    bindDropdownEvents(notifications);
                }).catch(() => {
                    markAll.disabled = false;
                    markAll.textContent = 'Mark all as read';
                });
            });
        }
        const viewAll = document.getElementById('notificationViewAllBtn');
        if (viewAll) {
            viewAll.addEventListener('click', (e) => {
                e.stopPropagation();
                closeDropdown();
                navigateToReports();
            });
        }
        // Item clicks
        document.querySelectorAll('.notification-item').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = parseInt(el.getAttribute('data-id'), 10);
                const refId = el.getAttribute('data-ref');
                const type = el.getAttribute('data-type');
                const isUnread = el.classList.contains('unread');
                if (isUnread && id) {
                    markRead(id).then(() => {
                        el.classList.remove('unread');
                        const dot = el.querySelector('.notification-dot');
                        if (dot) dot.remove();
                    });
                }
                closeDropdown();
                handleNotificationNavigation(type, refId);
            });
        });
    }

    function navigateToReports() {
        if (typeof loadPage === 'function') {
            loadPage('reports');
            setTimeout(() => {
                if (typeof switchReportsTab === 'function') switchReportsTab('requests');
            }, 400);
        } else {
            window.location.hash = '#/reports';
        }
    }

    function handleNotificationNavigation(type, referenceId) {
        // Preserve reference id for destination to highlight
        if (referenceId) {
            try { sessionStorage.setItem('notifications_target_request_id', String(referenceId)); } catch(e) {}
        }
        // All notification types currently navigate to Teacher Requests area
        // Admin: REQUEST_SUBMITTED -> requests tab where admin can handle
        // Teacher: APPROVED/REJECTED -> requests tab where teacher can see status
        navigateToReports();
        // After navigation, try to highlight/open the request if still present
        if (referenceId) {
            setTimeout(() => {
                try {
                    if (typeof viewRequest === 'function') {
                        viewRequest(parseInt(referenceId, 10));
                    }
                } catch(e) { console.warn('viewRequest navigation failed', e); }
            }, 900);
        }
    }

    function bindBell() {
        const bell = getBellButton();
        if (!bell) return false;
        if (bell._notificationBound) return true;
        bell._notificationBound = true;
        bell.addEventListener('click', toggleDropdown);
        return true;
    }

    function startPolling() {
        stopPolling();
        // immediate fetch
        fetchUnreadCount();
        function scheduleNext() {
            const interval = getCurrentPollInterval();
            pollTimer = setTimeout(() => {
                fetchUnreadCount().finally(scheduleNext);
            }, interval);
        }
        // visibility handling: pause aggressive polling when hidden is already handled via interval
        document.addEventListener('visibilitychange', () => {
            // when becoming visible, refresh immediately
            if (!document.hidden) fetchUnreadCount();
        });
        scheduleNext();
    }

    function stopPolling() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
        closeDropdown();
    }

    function initNotifications() {
        if (!bindBell()) {
            // retry shortly (router may not have injected layout yet)
            let retries = 0;
            const iv = setInterval(() => {
                retries++;
                if (bindBell() || retries > 20) clearInterval(iv);
            }, 200);
        }
        startPolling();
        // expose for testing
        window.__notificationsDebug = {
            fetchUnreadCount,
            fetchNotifications,
            markRead,
            markAllRead,
            updateBadge
        };
    }

    // Cleanup on page change
    window.addEventListener('beforeunload', stopPolling);

    // Expose globally
    window.initNotifications = initNotifications;
    window.stopNotificationsPolling = stopPolling;
    window.fetchNotificationCount = fetchUnreadCount;
    window.toggleNotificationDropdown = toggleDropdown;
    window.closeNotificationDropdown = closeDropdown;

})();
