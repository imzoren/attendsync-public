// ============================================
// USERS TABLE & STATS MODULE
// ============================================

// HTML-escape user-controlled values before innerHTML (stabilization
// 2026-12-15). Prefer the shared escapeHtml from core/utils.js; the local
// fallback is a REAL escaper, never identity.
function escHtml(v) {
    if (typeof escapeHtml === 'function') return escapeHtml(v);
    return String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function loadUsers() {
    const tbody = document.getElementById('usersTableBody');
    const roleFilter = document.getElementById('roleFilter')?.value || '';
    
    if (!tbody) {
        console.error('usersTableBody not found');
        return;
    }
    
    tbody.innerHTML = typeof Loading !== 'undefined'
        ? '<tr><td colspan="6">' + Loading.tableSkeleton(6, 6) + '</td></tr>'
        : `<tr>
            <td colspan="6" class="text-center text-muted py-3">
                <span class="spinner-border spinner-border-sm me-2"></span> Loading users...
            </td>
        </tr>`;
    
    let url = APP.BACKEND + 'user_api.php?action=list';
    if (roleFilter) {
        url += `&role=${encodeURIComponent(roleFilter)}`;
    }
    
    fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) {
                throw new Error('Network response was not ok: ' + response.status);
            }
            return response.json();
        })
        .then(data => {
            if (data.success) {
                renderUsers(data.data);
                updateStats(data.data);
            } else {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="6" class="text-center text-danger py-3">
                            <i class="bi bi-exclamation-triangle me-1"></i> ${escHtml(data.message || 'Failed to load users')}
                        </td>
                    </tr>
                `;
            }
        })
        .catch(error => {
            console.error('Error loading users:', error);
            tbody.innerHTML = `
                <tr>
                    <td colspan="6" class="text-center text-danger py-3">
                        <i class="bi bi-exclamation-triangle me-1"></i> Connection error. Please refresh.
                    </td>
                </tr>
            `;
        });
}

function renderUsers(users) {
    const tbody = document.getElementById('usersTableBody');
    
    if (!tbody) return;
    
    if (!users || users.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="p-0">
                    <div class="empty-state-users">
                        <i class="bi bi-people empty-icon"></i>
                        <div class="empty-title">No Users Found</div>
                        <div class="empty-subtitle">There are no users matching your criteria.</div>
                    </div>
                </td>
            </tr>
        `;
        return;
    }
    
    let html = '';
    users.forEach(user => {
        const roleClass = user.role === 'Administrator' ? 'administrator' :
                         user.role === 'Teacher' ? 'teacher' : 'guard';
        
        const nameForAttr = escHtml(String(user.display_name || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));

        html += `
            <tr>
                <td><strong>${escHtml(user.display_name || '')}</strong></td>
                <td><code>${escHtml(user.username || '')}</code></td>
                <td><span class="badge-role ${roleClass}">${escHtml(user.role || '')}</span></td>
                <td><small>${escHtml(user.assigned_class || '')}</small></td>
                <td>${presenceCell(user)}</td>
                <td>
                    <div class="actions-group">
                        <button class="btn btn-outline-primary" onclick="openEditUserModal(${Number(user.id) || 0})" title="Edit">
                            <i class="bi bi-pencil"></i>
                        </button>
                        <button class="btn btn-outline-warning" onclick="openResetPassword(${Number(user.id) || 0}, '${nameForAttr}')" title="Reset Password">
                            <i class="bi bi-key"></i>
                        </button>
                        <button class="btn btn-outline-danger" onclick="openDeleteModal(${Number(user.id) || 0}, '${nameForAttr}')" title="Delete">
                            <i class="bi bi-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    });
    
    tbody.innerHTML = html;
}

function presenceCell(user) {
    const online = !!user.is_online;
    const cls = online ? 'risk-badge-low' : 'text-muted';
    const dot = online ? 'background:#16a34a' : 'background:#9ca3af';
    const label = online ? 'Online' : 'Offline';
    const last = formatLastActive(user.last_seen_at);
    return `<span class="badge ${cls}" style="display:inline-flex;align-items:center;gap:.35rem;"><span style="width:.5rem;height:.5rem;border-radius:50%;${dot};"></span>${label}</span><div class="small text-muted">${last}</div>`;
}

function formatLastActive(ts) {
    if (!ts) return 'Last active: never';
    const t = Date.parse(String(ts).replace(' ', 'T') + 'Z');
    if (!Number.isFinite(t)) return 'Last active: never';
    const diff = Date.now() - t;
    if (diff < 45000) return 'Active now';
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `Last active ${mins} minute${mins === 1 ? '' : 's'} ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `Last active ${hrs} hour${hrs === 1 ? '' : 's'} ago`;
    return 'Last active yesterday';
}

function updateStats(users) {
    const count = users ? users.length : 0;
    const badge = document.getElementById('userCountBadge');
    if (badge) {
        badge.textContent = count + ' User' + (count !== 1 ? 's' : '');
    }
}

// Expose globally
window.loadUsers = loadUsers;
window.renderUsers = renderUsers;
window.updateStats = updateStats;