// ============================================
// GLOBAL HEADER SEARCH MODULE
// Universal real-time student search across Admin & Teacher pages
// ============================================

(function() {
    'use strict';

    let studentsCache = null;
    let cacheTimestamp = 0;
    let isFetching = false;
    let fetchPromise = null;
    let activeResultIndex = -1;
    let currentResults = [];
    let searchDebounceTimer = null;
    const CACHE_TTL_MS = 180000; // 3 minutes

    function getBackendUrl() {
        if (typeof APP !== 'undefined' && APP.BACKEND) {
            return APP.BACKEND;
        }
        return 'backend/';
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function getStudentFullName(student) {
        if (!student) return 'Unknown Student';
        if (student.full_name && student.full_name.trim()) return student.full_name.trim();
        const parts = [student.first_name, student.middle_name, student.last_name].filter(Boolean);
        return parts.join(' ') || 'Unknown Student';
    }

    function getStudentInitials(student) {
        if (!student) return '?';
        const first = (student.first_name || '').trim();
        const last = (student.last_name || '').trim();
        if (first && last) {
            return (first.charAt(0) + last.charAt(0)).toUpperCase();
        }
        const full = getStudentFullName(student);
        return full.charAt(0).toUpperCase() || '?';
    }

    function getStudentAvatarHtml(student) {
        const fullName = getStudentFullName(student);
        const initials = getStudentInitials(student);

        let photoPath = (typeof APP !== 'undefined' && APP.photoUrl)
            ? APP.photoUrl(student.photo || student.photo_url || '')
            : '';

        if (photoPath) {
            const escapedPath = escapeHtml(photoPath);
            const escapedName = escapeHtml(fullName);
            const escapedInitials = escapeHtml(initials);
            return '<img class="global-search-avatar" src="' + escapedPath + '" alt="' + escapedName + '" onerror="this.onerror=null; this.parentElement.innerHTML=\'<div class=\\\'global-search-avatar-placeholder\\\'>' + escapedInitials + '</div>\';">';
        }

        return '<div class="global-search-avatar-placeholder">' + escapeHtml(initials) + '</div>';
    }

    /**
     * Fetches authorized student records for current session
     */
    function fetchStudents(forceRefresh = false) {
        const now = Date.now();
        if (!forceRefresh && studentsCache && (now - cacheTimestamp < CACHE_TTL_MS)) {
            return Promise.resolve(studentsCache);
        }

        if (isFetching && fetchPromise) {
            return fetchPromise;
        }

        isFetching = true;
        fetchPromise = fetch(getBackendUrl() + 'student_api.php?action=list', {
            credentials: 'include'
        })
        .then(function(res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        })
        .then(function(data) {
            isFetching = false;
            fetchPromise = null;
            if (data && data.success && Array.isArray(data.data)) {
                studentsCache = data.data;
                cacheTimestamp = Date.now();
                return studentsCache;
            }
            studentsCache = [];
            return [];
        })
        .catch(function(err) {
            isFetching = false;
            fetchPromise = null;
            console.warn('[GlobalSearch] Failed to fetch students:', err);
            return studentsCache || [];
        });

        return fetchPromise;
    }

    /**
     * Multi-field search matching
     */
    function matchStudent(student, query) {
        const q = query.toLowerCase().trim();
        if (!q) return false;

        const tokens = q.split(/\s+/).filter(Boolean);

        const fName = (student.first_name || '').toLowerCase();
        const mName = (student.middle_name || '').toLowerCase();
        const lName = (student.last_name || '').toLowerCase();
        const fullName = (student.full_name || (fName + ' ' + mName + ' ' + lName)).toLowerCase();
        const studentId = (student.student_id || '').toLowerCase();
        const schoolId = (student.school_id || '').toLowerCase();
        const guardian = (student.guardian_name || '').toLowerCase();
        const grade = (student.grade ? 'grade ' + student.grade : '').toLowerCase();
        const section = (student.section || '').toLowerCase();

        const combinedText = [fName, mName, lName, fullName, studentId, schoolId, guardian, grade, section].join(' ');

        // Every query token must match somewhere in student fields
        const allTokensMatch = tokens.every(function(token) {
            return combinedText.includes(token);
        });

        if (!allTokensMatch) return false;

        // Calculate score for ranking
        let score = 0;
        if (studentId === q || studentId.startsWith(q)) score += 100;
        if (lName === q || lName.startsWith(q)) score += 80;
        if (fName === q || fName.startsWith(q)) score += 70;
        if (fullName.startsWith(q)) score += 60;
        if (fullName.includes(q)) score += 40;
        if (guardian.includes(q)) score += 20;

        student._searchScore = score;
        student._isGuardianMatch = guardian.includes(q) && !fullName.includes(q);

        return true;
    }

    /**
     * Renders search results dropdown
     */
    function renderResults(results, query) {
        const dropdown = document.getElementById('globalSearchDropdown');
        if (!dropdown) return;

        currentResults = results;
        activeResultIndex = -1;

        if (results.length === 0) {
            dropdown.innerHTML = `
                <div class="global-search-empty">
                    <div class="empty-icon"><i class="bi bi-search"></i></div>
                    <div class="empty-title">No students found</div>
                    <div class="empty-desc">Try another name, Student ID, or guardian name</div>
                </div>
            `;
            dropdown.style.display = 'block';
            return;
        }

        let html = `
            <div class="global-search-header">
                <span><i class="bi bi-people me-1"></i> Students</span>
                <span class="global-search-count-badge">${results.length} found</span>
            </div>
            <div class="global-search-results-list" role="listbox">
        `;

        results.forEach(function(s, idx) {
            const fullName = getStudentFullName(s);
            const avatarHtml = getStudentAvatarHtml(s);
            const studentId = s.student_id || 'N/A';
            const grade = s.grade ? 'Grade ' + s.grade : '';
            const section = s.section || '';

            html += `
                <div class="global-search-item" data-index="${idx}" data-student-id="${s.id}" role="option" aria-selected="false">
                    <div class="global-search-avatar-wrap">
                        ${avatarHtml}
                    </div>
                    <div class="global-search-item-info">
                        <div class="global-search-item-name">${escapeHtml(fullName)}</div>
                        <div class="global-search-item-meta">
                            <span class="student-id-tag">${escapeHtml(studentId)}</span>
                            ${grade ? `<span>&bull;</span> <span>${escapeHtml(grade)}</span>` : ''}
                            ${section ? `<span>&bull;</span> <span>${escapeHtml(section)}</span>` : ''}
                        </div>
                        ${s._isGuardianMatch && s.guardian_name ? `
                            <div class="global-search-item-guardian">
                                <i class="bi bi-person"></i> Guardian: ${escapeHtml(s.guardian_name)}
                            </div>
                        ` : ''}
                    </div>
                    <div class="global-search-arrow">
                        <i class="bi bi-chevron-right"></i>
                    </div>
                </div>
            `;
        });

        html += '</div>';
        dropdown.innerHTML = html;
        dropdown.style.display = 'block';

        // Bind click events on items
        dropdown.querySelectorAll('.global-search-item').forEach(function(item) {
            item.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                const idx = parseInt(this.getAttribute('data-index'), 10);
                if (!isNaN(idx) && currentResults[idx]) {
                    selectStudent(currentResults[idx]);
                }
            });
        });
    }

    /**
     * Highlights the active item during keyboard navigation
     */
    function updateActiveResult() {
        const dropdown = document.getElementById('globalSearchDropdown');
        if (!dropdown) return;

        const items = dropdown.querySelectorAll('.global-search-item');
        items.forEach(function(item, idx) {
            if (idx === activeResultIndex) {
                item.classList.add('active');
                item.setAttribute('aria-selected', 'true');
                item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            } else {
                item.classList.remove('active');
                item.setAttribute('aria-selected', 'false');
            }
        });
    }

    /**
     * Executes student selection and triggers navigation/highlighting
     */
    function selectStudent(student) {
        if (!student) return;

        const input = document.getElementById('globalSearch');
        const dropdown = document.getElementById('globalSearchDropdown');

        if (dropdown) dropdown.style.display = 'none';
        if (input) {
            input.value = '';
            input.blur();
        }

        // Store target student in global & session storage for guaranteed cross-page pickup
        window.pendingGlobalSearchStudent = student;
        try {
            sessionStorage.setItem('pendingGlobalSearchStudent', JSON.stringify(student));
        } catch(e) {}

        let userRole = 'Teacher';
        if (typeof currentUser !== 'undefined' && currentUser && currentUser.role) {
            userRole = currentUser.role;
        } else {
            try {
                const u = JSON.parse(sessionStorage.getItem('currentUser'));
                if (u && u.role) userRole = u.role;
            } catch(e) {}
        }

        const targetRoute = userRole === 'Administrator' ? 'students' : 'consolidated';
        const currentRoute = window.currentRoute || '';

        if (currentRoute === targetRoute) {
            // Already on target page - focus immediately
            locateAndHighlightStudent(student);
        } else {
            // Navigate to appropriate role-scoped page
            if (typeof window.loadPage === 'function') {
                window.loadPage(targetRoute);
            } else {
                window.location.hash = '#/' + targetRoute;
            }
        }
    }

    /**
     * Locates the exact student row in the students table or attendance matrix and scrolls + highlights
     */
    function locateAndHighlightStudent(student) {
        if (!student) return;

        console.log('[GlobalSearch] Locating student:', student.student_id, student.full_name);

        function attemptHighlight() {
            const tableBody = document.getElementById('studentsTableBody') || document.getElementById('matrixBody');
            if (!tableBody) return false;

            // 1. Try to find row by data-student-id attribute matching database ID
            let row = tableBody.querySelector(`tr[data-student-id="${student.id}"]`);

            // 2. Try to find by student_id text inside row
            if (!row && student.student_id) {
                const rows = Array.from(tableBody.querySelectorAll('tr'));
                row = rows.find(function(r) {
                    return r.innerText.includes(student.student_id);
                });
            }

            // 3. Try to find by student name
            if (!row && student.last_name && student.first_name) {
                const rows = Array.from(tableBody.querySelectorAll('tr'));
                row = rows.find(function(r) {
                    const text = r.innerText.toLowerCase();
                    return text.includes(student.last_name.toLowerCase()) && text.includes(student.first_name.toLowerCase());
                });
            }

            if (row) {
                // Ensure table wrapper is visible
                const tableContainer = document.getElementById('tableContainer') || document.getElementById('attendanceMatrix');
                if (tableContainer) {
                    if (tableContainer.tagName === 'TABLE') {
                        tableContainer.style.display = 'table';
                    } else {
                        tableContainer.style.display = 'block';
                    }
                }

                const loadingIndicator = document.getElementById('loadingIndicator');
                if (loadingIndicator) loadingIndicator.style.display = 'none';

                // Scroll smoothly into view
                row.scrollIntoView({ behavior: 'smooth', block: 'center' });

                // Remove any previous highlight
                document.querySelectorAll('.highlight-student-row').forEach(function(r) {
                    r.classList.remove('highlight-student-row');
                });

                // Apply pulse highlight
                row.classList.add('highlight-student-row');

                // Clear pending search markers
                window.pendingGlobalSearchStudent = null;
                try { sessionStorage.removeItem('pendingGlobalSearchStudent'); } catch(e) {}

                // Remove highlight smoothly after 4.5 seconds
                setTimeout(function() {
                    row.classList.remove('highlight-student-row');
                }, 4500);

                return true;
            }

            return false;
        }

        // Try immediately
        if (attemptHighlight()) return;

        // If on students page and not found in current table page or filters are active:
        const searchInput = document.getElementById('searchInput');
        const studentsTableBody = document.getElementById('studentsTableBody');
        if (studentsTableBody && searchInput) {
            // Reset any conflicting filters on students page
            const gradeFilter = document.getElementById('gradeFilter');
            const sectionFilter = document.getElementById('sectionFilter');
            const statusFilter = document.getElementById('statusFilter');
            const telegramFilter = document.getElementById('telegramFilter');
            const registrationFilter = document.getElementById('registrationFilter');

            if (gradeFilter) gradeFilter.value = '';
            if (sectionFilter) sectionFilter.value = '';
            if (statusFilter) statusFilter.value = '';
            if (telegramFilter) telegramFilter.value = '';
            if (registrationFilter) registrationFilter.value = '';

            searchInput.value = student.student_id;

            if (typeof window.loadStudents === 'function') {
                window.loadStudents(1);
            }
        }

        // If on attendance page and search is filtering, clear search
        const studentSearchInput = document.getElementById('studentSearchInput');
        if (studentSearchInput && studentSearchInput.value) {
            studentSearchInput.value = '';
            if (typeof window.filterAttendanceTable === 'function') {
                window.filterAttendanceTable('');
            }
        }

        // Poll a few times after page load triggers to apply highlight
        let attempts = 0;
        const pollInterval = setInterval(function() {
            attempts++;
            if (attemptHighlight() || attempts > 20) {
                clearInterval(pollInterval);
            }
        }, 200);
    }

    /**
     * Main input handler for global search
     */
    function handleSearchInput(e) {
        const query = (e.target.value || '').trim();
        const dropdown = document.getElementById('globalSearchDropdown');
        if (!dropdown) return;

        clearTimeout(searchDebounceTimer);

        if (!query) {
            dropdown.style.display = 'none';
            currentResults = [];
            activeResultIndex = -1;
            return;
        }

        // Show loading if cache not ready
        if (!studentsCache && isFetching) {
            dropdown.innerHTML = `
                <div class="global-search-loading">
                    <div class="spinner-border spinner-border-sm" role="status"></div>
                    <span>Searching students...</span>
                </div>
            `;
            dropdown.style.display = 'block';
        }

        searchDebounceTimer = setTimeout(function() {
            fetchStudents().then(function(students) {
                if (!students || !Array.isArray(students)) {
                    dropdown.innerHTML = `
                        <div class="global-search-empty">
                            <div class="empty-title">Unable to search students</div>
                            <div class="empty-desc">Please try again later.</div>
                        </div>
                    `;
                    dropdown.style.display = 'block';
                    return;
                }

                // Filter and rank matching students
                const matched = [];
                for (let i = 0; i < students.length; i++) {
                    if (matchStudent(students[i], query)) {
                        matched.push(students[i]);
                    }
                }

                // Sort by search score DESC
                matched.sort(function(a, b) {
                    return (b._searchScore || 0) - (a._searchScore || 0);
                });

                // Limit visible results to 7
                const finalResults = matched.slice(0, 7);
                renderResults(finalResults, query);
            });
        }, 120);
    }

    /**
     * Keydown handler for keyboard accessibility (Arrows, Enter, Escape)
     */
    function handleSearchKeyDown(e) {
        const dropdown = document.getElementById('globalSearchDropdown');
        if (!dropdown || dropdown.style.display === 'none') {
            if (e.key === 'ArrowDown' && e.target.value.trim()) {
                handleSearchInput(e);
            }
            return;
        }

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (currentResults.length === 0) return;
            activeResultIndex = (activeResultIndex + 1) % currentResults.length;
            updateActiveResult();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (currentResults.length === 0) return;
            activeResultIndex = (activeResultIndex - 1 + currentResults.length) % currentResults.length;
            updateActiveResult();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (currentResults.length > 0) {
                const targetIdx = activeResultIndex >= 0 ? activeResultIndex : 0;
                selectStudent(currentResults[targetIdx]);
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            dropdown.style.display = 'none';
            activeResultIndex = -1;
        }
    }

    /**
     * Initializes global search event bindings (idempotent)
     */
    function initGlobalSearch() {
        const searchInput = document.getElementById('globalSearch');
        if (!searchInput) return;

        // Ensure dropdown container exists
        let dropdown = document.getElementById('globalSearchDropdown');
        if (!dropdown) {
            const wrap = searchInput.closest('.search-wrap') || searchInput.parentElement;
            if (wrap) {
                dropdown = document.createElement('div');
                dropdown.className = 'global-search-dropdown';
                dropdown.id = 'globalSearchDropdown';
                dropdown.style.display = 'none';
                wrap.appendChild(dropdown);
            }
        }

        // Clean previous listeners
        if (searchInput._globalSearchBound) {
            return;
        }
        searchInput._globalSearchBound = true;

        searchInput.setAttribute('autocomplete', 'off');
        searchInput.setAttribute('aria-autocomplete', 'list');
        searchInput.setAttribute('aria-expanded', 'false');

        // Bind input and keydown
        searchInput.addEventListener('input', handleSearchInput);
        searchInput.addEventListener('keydown', handleSearchKeyDown);

        // Reopen on focus if has value
        searchInput.addEventListener('focus', function() {
            if (this.value.trim() && currentResults.length > 0 && dropdown) {
                dropdown.style.display = 'block';
            } else if (this.value.trim()) {
                handleSearchInput({ target: this });
            }
        });

        // Pre-fetch student records in background after idle
        if (!studentsCache) {
            setTimeout(fetchStudents, 600);
        }
    }

    /**
     * Document click listener to close dropdown when clicking outside
     */
    document.addEventListener('click', function(e) {
        const searchWrap = e.target.closest('.search-wrap');
        const dropdown = document.getElementById('globalSearchDropdown');
        if (!searchWrap && dropdown) {
            dropdown.style.display = 'none';
            activeResultIndex = -1;
        }
    });

    /**
     * Global hook called by renderTable() to check for pending focus
     */
    window.checkAndFocusPendingStudent = function() {
        let student = window.pendingGlobalSearchStudent;
        if (!student) {
            try {
                const stored = sessionStorage.getItem('pendingGlobalSearchStudent');
                if (stored) student = JSON.parse(stored);
            } catch(e) {}
        }

        if (student) {
            locateAndHighlightStudent(student);
        }
    };

    // Public API
    window.GlobalSearch = {
        init: initGlobalSearch,
        selectStudent: selectStudent,
        locateStudent: locateAndHighlightStudent,
        refreshCache: function() { fetchStudents(true); }
    };

    window.initGlobalSearch = initGlobalSearch;
    window.handleGlobalSearch = function(event) {
        // Fallback for inline HTML attribute onkeyup="handleGlobalSearch(event)"
        if (event && event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === 'Escape') {
            handleSearchKeyDown(event);
        } else {
            handleSearchInput(event);
        }
    };

    // Initialize on DOM ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initGlobalSearch);
    } else {
        initGlobalSearch();
    }
})();
