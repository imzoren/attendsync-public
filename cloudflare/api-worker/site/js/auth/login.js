// js/auth/login.js - Authentication with Database

// ============================================
// INITIALIZATION
// ============================================

document.addEventListener('DOMContentLoaded', function() {
    const userData = sessionStorage.getItem('currentUser');
    
    // If already logged in and on login page, redirect to index
    if (userData && window.location.pathname.includes('login')) {
        window.location.href = 'index.html';
        return;
    }
    
    // If on login page, initialize login form
    // NOTE: the Worker redirects /login.html -> /login, so the old
    // includes('login.html') check never matched and the form was inert.
    if (window.location.pathname.includes('login')) {
        initLoginForm();
    }
});

// ============================================
// LOGIN LOGIC
// ============================================

function initLoginForm() {
    
    const loginForm = document.getElementById('loginForm');
    const alertBox = document.getElementById('loginAlert');
    const alertMsg = document.getElementById('alertMessage');
    const toggleBtn = document.getElementById('togglePassword');
    const passwordInput = document.getElementById('password');
    const passwordIcon = document.getElementById('passwordIcon');
    const usernameInput = document.getElementById('username');
    
    // Hide alert initially
    if (alertBox) alertBox.classList.remove('show');

    // Toggle password visibility
    if (toggleBtn) {
        toggleBtn.addEventListener('click', function() {
            if (passwordInput.type === 'password') {
                passwordInput.type = 'text';
                passwordIcon.className = 'bi bi-eye-slash';
                toggleBtn.setAttribute('aria-label', 'Hide password');
            } else {
                passwordInput.type = 'password';
                passwordIcon.className = 'bi bi-eye';
                toggleBtn.setAttribute('aria-label', 'Show password');
            }
        });
    }

    // Login form submission
    if (loginForm) {
        loginForm.addEventListener('submit', function(e) {
            e.preventDefault();
            
            const username = usernameInput.value.trim();
            const password = passwordInput.value.trim();

            if (!username || !password) {
                showLoginAlert('Please enter both username and password.');
                return;
            }

            // Disable button to prevent double submission
            const submitBtn = loginForm.querySelector('.btn-login');
            if (typeof Loading !== 'undefined') {
                Loading.buttonStart(submitBtn, 'Signing in...');
            } else {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Signing in...';
            }

            // Send login request to backend
            fetch(APP.BACKEND + 'login.php', {
                method: 'POST',
                credentials: 'include', // Send cookies
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ username, password })
            })
            .then(async response => {
                let data = null;
                try { data = await response.json(); } catch (e) { data = null; }
                if (!response.ok) {
                    // Map server-side failures to a safe, user-friendly message.
                    // Never surface raw "Internal server error." or stack traces.
                    const serverMsg = (data && typeof data.message === 'string') ? data.message : '';
                    const safe = response.status >= 500
                        ? 'We could not sign you in right now. Please try again in a moment.'
                        : (serverMsg || 'Invalid username or password.');
                    const err = new Error(safe);
                    err.status = response.status;
                    err.serverMessage = serverMsg;
                    throw err;
                }
                return data || {};
            })
            .then(data => {
                if (typeof Loading !== 'undefined') {
                    Loading.buttonEnd(submitBtn, '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard');
                } else {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard';
                }
                
                if (data.success) {
                    // Store user data in session
                    sessionStorage.setItem('currentUser', JSON.stringify(data.data));
                    
                    // Store session active flag
                    sessionStorage.setItem('session_active', 'true');
                    // Store CSRF token for subsequent requests
                    if (data.data.csrf_token) {
                        sessionStorage.setItem('csrfToken', data.data.csrf_token);
                    }
                    
                    // Show success message
                    showLoginAlert('Login successful! Redirecting...', 'success');
                    
                    // Redirect to dashboard
                    setTimeout(() => {
                        window.location.href = 'index.html';
                    }, 500);
                } else {
                    showLoginAlert(data.message || 'Invalid credentials. Please try again.');
                }
            })
            .catch(error => {
                console.error('Login error:', error);
                if (typeof Loading !== 'undefined') {
                    Loading.buttonEnd(submitBtn, '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard');
                } else {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="bi bi-box-arrow-in-right fs-5"></i> Sign In to Dashboard';
                }
                showLoginAlert(error && error.message ? error.message : 'Connection error. Please try again.');
            });
        });
    }

    // Enter key on username moves to password
    if (usernameInput) {
        usernameInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (passwordInput) passwordInput.focus();
            }
        });
    }

    // Enter key on password triggers login
    if (passwordInput) {
        passwordInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && loginForm) {
                e.preventDefault();
                loginForm.dispatchEvent(new Event('submit'));
            }
        });
    }
}

// ============================================
// UI HELPERS
// ============================================

function showLoginAlert(message, type) {
    const alertBox = document.getElementById('loginAlert');
    const alertMsg = document.getElementById('alertMessage');
    
    if (!alertBox || !alertMsg) return;
    
    alertMsg.textContent = message;
    alertBox.classList.remove('show');
    
    // Trigger reflow for animation
    void alertBox.offsetWidth;
    
    alertBox.classList.add('show');
    
    // Remove previous classes
    alertBox.classList.remove('alert-success', 'alert-danger');
    
    // Add appropriate class
    if (type === 'success') {
        alertBox.classList.add('alert-success');
    } else {
        alertBox.classList.add('alert-danger');
    }
}