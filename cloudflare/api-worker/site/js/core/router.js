// ============================================
// APPLICATION ROUTER & NAVIGATION MODULE
// ============================================

// ============================================
// HASH SYNC  keeps location.hash in step with the SPA route
// without re-triggering navigation (hashchange handler in main.js
// ignores hashes that match window.currentRoute)
// ============================================
function syncHash(pageName) {
    const target = '#/' + pageName;
    if (window.location.hash !== target) {
        try {
            history.replaceState(null, '', target);
        } catch (e) {
            window.location.hash = target;
        }
    }
}

function loadPage(pageName) {
    const currentPageContent = document.getElementById('page-content');
    if (currentPageContent && window.currentRoute) {
        if (typeof PAGE_REGISTRY !== 'undefined' && PAGE_REGISTRY[window.currentRoute] && typeof PAGE_REGISTRY[window.currentRoute].cleanup === 'function') {
            console.log(` Running cleanup for: ${window.currentRoute}`);
            try {
                PAGE_REGISTRY[window.currentRoute].cleanup();
            } catch (e) {
                console.error(` Cleanup failed for ${window.currentRoute}:`, e);
            }
        }
    }

    // Show school crest loader for page transitions (no artificial delay)
    if (typeof Loading !== 'undefined') {
        Loading.show('Loading ' + pageName + '...');
    }

    const app = document.getElementById('app');

    if (pageName === 'login') {
        syncHash('login');
        fetch('login.html')
            .then(response => response.text())
            .then(html => {
                app.innerHTML = html;
                if (typeof Loading !== 'undefined') {
                    Loading.hide();
                }
                if (typeof initLogin === 'function') {
                    initLogin();
                }
            })
            .catch(error => {
                console.error('Error loading login:', error);
                if (typeof Loading !== 'undefined') {
                    Loading.hide();
                }
                if (typeof showToast === 'function') {
                    showToast('Failed to load login page. Please refresh.', 'error');
                }
            });
        return;
    }

    if (!currentUser) {
        const userData = sessionStorage.getItem('currentUser');
        if (userData) {
            try { currentUser = JSON.parse(userData); } catch(e) {}
        }
    }

    let layoutFile = '';
    let teacherGrade = '';
    let teacherSection = '';
    
    if (currentUser) {
        if (currentUser.role === 'Administrator') {
            layoutFile = 'pages/dashboard-layout-admin.html';
        } else {
            layoutFile = 'pages/dashboard-layout-teacher.html';
            teacherGrade = currentUser.grade || '';
            teacherSection = currentUser.section || '';
        }
    } else {
        loadPage('login');
        return;
    }

    // Role-based route access control & route mapping
    let cleanReq = (pageName || '').replace('.html', '').replace(/^#\/?/, '').trim();
    const userRole = currentUser ? currentUser.role : 'Teacher';

    if (userRole === 'Teacher') {
        // Teacher access restrictions
        if (cleanReq === 'students') {
            console.warn(' Access Denied: Teacher cannot access Admin Students page. Redirecting to Classroom Attendance.');
            if (typeof showToast === 'function') {
                showToast('Access restricted: Student records management is for Administrators only.', 'warning');
            }
            pageName = 'consolidated';
            cleanReq = 'consolidated';
        } else if (cleanReq === 'users') {
            console.warn(' Access Denied: Teacher cannot access Admin Users page. Redirecting to Dashboard.');
            if (typeof showToast === 'function') {
                showToast('Access restricted: User management is for Administrators only.', 'warning');
            }
            pageName = 'dashboard';
            cleanReq = 'dashboard';
        } else if (cleanReq === 'fingerprint') {
            pageName = 'teacher-qr-scanner';
            cleanReq = 'teacher-qr-scanner';
        } else if (cleanReq === 'register-student') {
            pageName = 'teacher-register';
            cleanReq = 'teacher-register';
        } else if (cleanReq === 'messages') {
            pageName = 'teacher-messages';
            cleanReq = 'teacher-messages';
        }
    } else if (userRole === 'Administrator') {
        if (cleanReq === 'teacher-qr-scanner') {
            pageName = 'fingerprint';
            cleanReq = 'fingerprint';
        } else if (cleanReq === 'teacher-register') {
            pageName = 'register-student';
            cleanReq = 'register-student';
        } else if (cleanReq === 'teacher-messages') {
            pageName = 'messages';
            cleanReq = 'messages';
        }
    }

    fetch(layoutFile)
        .then(response => response.text())
        .then(layoutHtml => {
            if (currentUser) {
                layoutHtml = layoutHtml.replace(/{{USER_INITIALS}}/g, currentUser.initials || 'U');
                layoutHtml = layoutHtml.replace(/{{USER_ROLE}}/g, currentUser.role || 'User');
                layoutHtml = layoutHtml.replace(/{{TEACHER_GRADE}}/g, teacherGrade);
                layoutHtml = layoutHtml.replace(/{{TEACHER_SECTION}}/g, teacherSection);
            }
            app.innerHTML = layoutHtml;
            if (window.AttendSyncSchool && typeof window.AttendSyncSchool.apply === 'function') {
                window.AttendSyncSchool.apply();
            }
            // Initialize notifications bell for this layout (idempotent)
            setTimeout(() => {
                try { if (typeof initNotifications === 'function') initNotifications(); } catch(e) { console.warn('initNotifications failed', e); }
                try { if (typeof initGlobalSearch === 'function') initGlobalSearch(); } catch(e) { console.warn('initGlobalSearch failed', e); }
            }, 100);
            
            let pageToLoad = cleanReq;
            if (cleanReq === 'settings') {
                pageToLoad = userRole === 'Administrator' ? 'admin-settings' : 'teacher-settings';
            }
            
            return fetch(`pages/${pageToLoad}.html?t=${Date.now()}`);
        })
        .then(response => {
            if (!response.ok) throw new Error(`Page ${pageName} not found`);
            return response.text();
        })
        .then(pageHtml => {
            const pageContent = document.getElementById('page-content');
            if (pageContent) {
                pageContent.innerHTML = pageHtml;
                if (window.AttendSyncSchool && typeof window.AttendSyncSchool.apply === 'function') {
                    window.AttendSyncSchool.apply();
                }
                pageContent.style.opacity = '0';
                pageContent.style.transition = 'opacity 0.3s ease';
                // Trigger reflow then transition
                void pageContent.offsetWidth; 
                pageContent.style.opacity = '1';
            }
            
            let cleanPageName = cleanReq;
            if (cleanPageName === 'settings') {
                cleanPageName = currentUser.role === 'Administrator' ? 'admin-settings' : 'teacher-settings';
            }
            window.currentRoute = cleanPageName;

            // Keep URL hash in sync so refresh / back-forward restore this exact page
            syncHash(cleanPageName);

            // Set Navigation Active State
            document.querySelectorAll('.nav-link').forEach(link => {
                link.classList.remove('active');
                if (link.dataset.page === pageName || link.dataset.page === cleanPageName || link.dataset.page === cleanReq) {
                    link.classList.add('active');
                }
            });
            
            // Update Title
            const topbarTitleEl = document.getElementById('topbarPageTitle');
            if (topbarTitleEl && typeof PAGE_REGISTRY !== 'undefined' && PAGE_REGISTRY[cleanPageName]) {
                topbarTitleEl.textContent = PAGE_REGISTRY[cleanPageName].title || 'Administration';
            }
            
            updateClock();
            if (!window.clockInterval) {
                window.clockInterval = setInterval(updateClock, 1000);
            }
            updateDate();
            
            // Execute Page Initialization sequentially
            if (typeof PAGE_REGISTRY !== 'undefined' && PAGE_REGISTRY[cleanPageName]) {
                console.log(` Initializing page: ${cleanPageName}`);
                try {
                    PAGE_REGISTRY[cleanPageName].init();
                } catch (error) {
                    console.error(` Error initializing ${cleanPageName}:`, error);
                    if (typeof showToast === 'function') {
                        showToast(`Failed to initialize ${PAGE_REGISTRY[cleanPageName].title || 'module'}. Please refresh.`, 'error');
                    }
                }
            } else {
                console.warn(` No registry entry found for: ${cleanPageName}`);
            }

            // Hide the school crest loader after page is ready
            if (typeof Loading !== 'undefined') {
                Loading.hide();
            }
        })
        .catch(error => {
            console.error('Error:', error);
            // Hide loader on error
            if (typeof Loading !== 'undefined') {
                Loading.hide();
            }
            const pageContent = document.getElementById('page-content');
            if (pageContent) {
                pageContent.innerHTML = `
                    <div class="text-center py-5">
                        <i class="bi bi-exclamation-triangle" style="font-size: 3rem; color: #f59e0b;"></i>
                        <h3 class="mt-3 text-danger">Page Not Found</h3>
                        <p class="text-muted">The page "${pageName}" could not be loaded.</p>
                    </div>
                `;
                return;
            }
            // SPA LIFECYCLE: the layout itself failed to load (network/server
            // error). Without this branch #app keeps the full-screen loading
            // spinner FOREVER. Render an honest retry state instead.
            const app = document.getElementById('app');
            if (app) {
                app.innerHTML = `
                    <div class="d-flex align-items-center justify-content-center" style="min-height:100vh;">
                        <div class="text-center">
                            <i class="bi bi-wifi-off" style="font-size: 3rem; color: #f59e0b;"></i>
                            <h3 class="mt-3 text-danger">Unable to load the application</h3>
                            <p class="text-muted">The page layout could not be fetched: ${error.message || 'unknown error'}</p>
                            <button class="btn btn-primary mt-2" onclick="window.location.reload()">
                                <i class="bi bi-arrow-clockwise me-1"></i> Retry
                            </button>
                        </div>
                    </div>
                `;
            }
        });
}

// ============================================
// SETUP MESSAGES PAGE EVENTS - Reuses telegram.js functions
// ============================================
function setupMessagesPageEvents() {
    console.log(' Setting up Messages page events (delegating to workspace setup)...');
    // Avoid cloning elements here: cloning removes listeners set by settings/telegram.js
    // (attachments, composer behavior, fixed send/history). Delegate to canonical workspace setup.
    if (typeof setupMessagesWorkspaceEvents === 'function') {
        try { setupMessagesWorkspaceEvents(); } catch (e) { console.warn('setupMessagesWorkspaceEvents failed', e); }
    }
    if (typeof setupAttachmentHandlers === 'function') {
        try { setupAttachmentHandlers(); } catch (e) {}
    }
    if (typeof setupMessageFilters === 'function') {
        try { setupMessageFilters(); } catch (e) {}
    }
    // Ensure send/refresh still work even if workspace setup differs
    var sendBtn = document.getElementById('modalSendBtn');
    if (sendBtn && !sendBtn._routerSendBound) {
        sendBtn.addEventListener('click', function(){ if (typeof window.sendModalMessage === 'function') window.sendModalMessage(); });
        sendBtn._routerSendBound = true;
    }
    var refreshBtn = document.getElementById('refreshStudentsBtn');
    if (refreshBtn && !refreshBtn._routerRefreshBound) {
        refreshBtn.addEventListener('click', function(){ if (typeof window.loadModalStudents === 'function') window.loadModalStudents(); });
        refreshBtn._routerRefreshBound = true;
    }
}

function updateClock() {
    const now = new Date();
    let h = now.getHours();
    let m = now.getMinutes();
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    const timeStr = `${h}:${m < 10 ? '0' : ''}${m} ${ampm}`;
    const timeEl = document.getElementById('currentTime');
    if (timeEl) timeEl.textContent = timeStr;
}

function updateDate() {
    const todayDate = document.getElementById('todayDate');
    if (todayDate) {
        const now = new Date();
        todayDate.textContent = now.toLocaleDateString('en-US', { 
            weekday: 'short', 
            month: 'short', 
            day: 'numeric', 
            year: 'numeric' 
        });
    }
}

// New function to bind teacher class data
function bindTeacherClassData() {
    const userData = sessionStorage.getItem('currentUser');
    if (!userData) return;
    
    try {
        const user = JSON.parse(userData);
        if (user.role !== 'Teacher') return;
        
        const gradeEl = document.getElementById('teacherGradeScanDisplay') || document.getElementById('teacherGradeDisplay');
        const sectionEl = document.getElementById('teacherSectionScanDisplay') || document.getElementById('teacherSectionDisplay');
        
        if (gradeEl && user.grade) {
            gradeEl.textContent = user.grade;
        } else if (gradeEl) {
            gradeEl.textContent = '';
        }
        
        if (sectionEl && user.section) {
            sectionEl.textContent = user.section;
        } else if (sectionEl) {
            sectionEl.textContent = '';
        }
        
        // Also update the topbar displays if they are empty or have placeholders
        const topGradeEl = document.getElementById('teacherGradeDisplayTop');
        const topSectionEl = document.getElementById('teacherSectionDisplayTop');
        if (topGradeEl && user.grade && (topGradeEl.textContent === '{{TEACHER_GRADE}}' || topGradeEl.textContent === '')) {
            topGradeEl.textContent = user.grade;
        }
        if (topSectionEl && user.section && (topSectionEl.textContent === '{{TEACHER_SECTION}}' || topSectionEl.textContent === '')) {
            topSectionEl.textContent = user.section;
        }
    } catch (e) {
        console.warn('Could not bind teacher class data:', e);
        // Show fallback
        document.querySelectorAll('#teacherGradeScanDisplay, #teacherSectionScanDisplay, #teacherGradeDisplay, #teacherSectionDisplay').forEach(el => {
            el.textContent = '';
        });
    }
}

// Expose globally
window.loadPage = loadPage;
window.updateClock = updateClock;
window.updateDate = updateDate;
window.setupMessagesPageEvents = setupMessagesPageEvents;
window.bindTeacherClassData = bindTeacherClassData;
