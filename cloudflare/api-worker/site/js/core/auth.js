// ============================================
// CORE AUTH & SESSION MANAGEMENT MODULE
// ============================================

function initLogin() {
    const loginForm = document.getElementById('loginForm');
    const alertBox = document.getElementById('loginAlert');
    const alertMsg = document.getElementById('alertMessage');
    const toggleBtn = document.getElementById('togglePassword');
    const passwordInput = document.getElementById('password');
    const passwordIcon = document.getElementById('passwordIcon');

    if (toggleBtn) {
        toggleBtn.addEventListener('click', function() {
            if (passwordInput.type === 'password') {
                passwordInput.type = 'text';
                passwordIcon.className = 'bi bi-eye-slash';
            } else {
                passwordInput.type = 'password';
                passwordIcon.className = 'bi bi-eye';
            }
        });
    }

    if (loginForm) {
        loginForm.addEventListener('submit', function(e) {
            e.preventDefault();
            
            const username = document.getElementById('username').value.trim();
            const password = document.getElementById('password').value.trim();

            if (!username || !password) {
                alertMsg.textContent = 'Please enter both username and password.';
                alertBox.style.display = 'block';
                alertBox.classList.add('show');
                return;
            }

            const submitBtn = loginForm.querySelector('.btn-login');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Signing in...';

            fetch(APP.BACKEND + 'login.php', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password })
            })
            .then(response => response.json())
            .then(data => {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard';
                
                if (data.success) {
                    sessionStorage.setItem('currentUser', JSON.stringify(data.data));
                    sessionStorage.setItem('session_active', 'true');
                    if (data.data.csrf_token) {
                        sessionStorage.setItem('csrfToken', data.data.csrf_token);
                    }
                    // A previous logout broadcast must not make the other tabs
                    // treat this fresh login as logged out.
                    try { localStorage.removeItem('attendsync:auth:logout'); } catch (e) {}
                    alertBox.classList.remove('show');
                    
                    // ============================================
                    // FIX: Redirect based on user role
                    // ============================================
                    const user = data.data;
                    if (user.role === 'Guard') {
                        // Guards go to guard dashboard
                        window.location.href = 'pages/guard-dashboard.html';
                    } else {
                        // Admin and Teachers go to main dashboard
                        window.location.href = 'index.html';
                    }
                } else {
                    alertMsg.textContent = data.message || 'Invalid credentials.';
                    alertBox.classList.add('show');
                }
            })
            .catch(error => {
                console.error('Login error:', error);
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard';
                alertMsg.textContent = 'Connection error. Please try again.';
                alertBox.style.display = 'block';
                alertBox.classList.add('show');
            });
        });
    }
}

function logout() {
    if (typeof saveCameraState === 'function') {
        saveCameraState();
    }
    
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'logoutModalOverlay';
    
    overlay.innerHTML = `
        <div class="modal-container">
            <div class="modal-header">
                <h4 style="color: #1e293b;">
                    <i class="bi bi-box-arrow-right" style="color: #dc2626;"></i> Logout Confirmation
                </h4>
                <button class="modal-close" onclick="closeLogoutModal()">&times;</button>
            </div>
            <div class="modal-body text-center">
                <div class="logout-icon-wrapper">
                    <i class="bi bi-box-arrow-right"></i>
                </div>
                <h5 style="font-weight: 600; margin-bottom: 4px;">Are you sure?</h5>
                <p style="color: var(--text-muted); font-size: 0.9rem; margin: 0;">
                    You will need to log in again to access your account.
                </p>
                <div class="logout-session-pill">
                    <div><small class="text-muted">User</small><div style="font-weight: 600; font-size: 0.9rem;" id="logoutUserInfo">User</div></div>
                    <div><small class="text-muted">Session</small><div style="font-weight: 600; font-size: 0.9rem;" id="logoutSessionTime">Active</div></div>
                </div>
            </div>
            <div class="modal-actions">
                <button class="btn btn-secondary" onclick="closeLogoutModal()">Cancel</button>
                <button class="btn btn-danger" onclick="confirmLogout()">
                    <i class="bi bi-box-arrow-right me-1"></i> Logout
                </button>
            </div>
        </div>
    `;
    
    document.body.appendChild(overlay);
    
    const userData = sessionStorage.getItem('currentUser');
    if (userData) {
        try {
            const user = JSON.parse(userData);
            document.getElementById('logoutUserInfo').textContent = user.full_name || user.username || 'User';
            const now = new Date();
            const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            document.getElementById('logoutSessionTime').textContent = `Active since ${timeStr}`;
        } catch (e) {}
    }
    
    document.addEventListener('keydown', handleLogoutEscape);
}

function closeLogoutModal() {
    const overlay = document.getElementById('logoutModalOverlay');
    if (overlay) overlay.remove();
    document.removeEventListener('keydown', handleLogoutEscape);
}

function handleLogoutEscape(e) {
    if (e.key === 'Escape') closeLogoutModal();
}

function confirmLogout() {
    if (typeof clearCameraState === 'function') {
        clearCameraState();
    }
    
    const confirmBtn = document.querySelector('#logoutModalOverlay .btn-danger');
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Logging out...';
    }
    
    // Destroy the server-side session so the old cookie stops authenticating
    const doLogout = () => {
        try { if (typeof stopNotificationsPolling === 'function') stopNotificationsPolling(); } catch(e) {}
        try { if (typeof stopPresenceHeartbeat === 'function') stopPresenceHeartbeat(); } catch(e) {}
        sessionStorage.clear();
        currentUser = null;
        currentUserRole = '';
        // Tell every other tab (localStorage is shared, sessionStorage is not)
        // that this browser's session was logged out.
        try { localStorage.setItem('attendsync:auth:logout', String(Date.now())); } catch(e) {}
        try { if (window.attendsyncResetSessionCache) window.attendsyncResetSessionCache(); } catch(e) {}
        closeLogoutModal();
        // replace(): the authenticated page must not remain the Forward target.
        window.location.replace('/login.html');
    };

    fetch(APP.BACKEND + 'logout.php', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-CSRF-Token': sessionStorage.getItem('csrfToken') || '' }
    })
    .catch(() => {}) // best-effort: still clear client state on network errors
    .then(doLogout);
}

// getCurrentUser() canonical implementation lives in js/core/data.js

function toggleSidebar() {
    document.getElementById('sidebar')?.classList.toggle('open');
}

// Expose globally
window.initLogin = initLogin;
window.logout = logout;
window.closeLogoutModal = closeLogoutModal;
window.handleLogoutEscape = handleLogoutEscape;
window.confirmLogout = confirmLogout;
window.toggleSidebar = toggleSidebar;
