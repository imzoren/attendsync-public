// ============================================
// TELEGRAM SETTINGS & MANUAL MESSAGE MODAL MODULE
// ============================================

var modalStudents = [];
var modalFilteredStudents = [];
var modalSelectedStudent = null;
var modalSearchTimeout = null;
var modalIsSending = false;
var currentAttachment = null; // { file, type, url, name, size, mime }

// ============================================
// HELPER: Check if student has Telegram
// ============================================
function studentHasTelegram(student) {
    if (!student) return false;
    var status = (student.telegram_status || '').toLowerCase();
    if (status === 'linked') return true;
    if (student.telegram_chat_id && String(student.telegram_chat_id).trim() !== '' && String(student.telegram_chat_id) !== '0') return true;
    return false;
}

function getTelegramId(student) {
    if (!student) return null;
    if (student.telegram_chat_id && String(student.telegram_chat_id).trim() !== '' && String(student.telegram_chat_id) !== '0') return student.telegram_chat_id;
    if (student.telegram_id) return student.telegram_id;
    if (student.chat_id) return student.chat_id;
    if (student.telegram_token) return student.telegram_token;
    return null;
}

// ============================================
// Reset Messages UI
// ============================================
function resetMessagesUI() {
    console.log(' Resetting Messages UI...');
    
    var recipient = document.getElementById('modalRecipient');
    if (recipient) {
        recipient.innerHTML = '<span class="text-muted" style="font-size:0.85rem;">Select a student from the list</span>';
    }
    
    var sendBtn = document.getElementById('modalSendBtn');
    if (sendBtn) sendBtn.disabled = true;
    
    var messageContent = document.getElementById('modalMessageContent');
    if (messageContent) {
        messageContent.value = '';
        messageContent.style.height = 'auto';
    }
    
    var searchInput = document.getElementById('modalStudentSearch');
    if (searchInput) searchInput.value = '';
    var clearBtn = document.getElementById('searchClearBtn');
    if (clearBtn) clearBtn.style.display = 'none';
    
    var gradeFilter = document.getElementById('modalGradeFilter');
    if (gradeFilter) gradeFilter.value = '';
    
    var sectionFilter = document.getElementById('modalSectionFilter');
    if (sectionFilter) {
        sectionFilter.innerHTML = '<option value="">All Sections</option>';
    }
    
    // Reset student count to loading state
    var countEl = document.getElementById('modalStudentCount');
    if (countEl) {
        countEl.textContent = 'Loading...';
    }
    
    // Telegram-style: show empty state, hide chat
    modalSelectedStudent = null;
    stopPendingStudentPolling();
    if (typeof clearAttachment === 'function') clearAttachment();
    var empty = document.getElementById('chatEmptyState');
    var header = document.getElementById('chatHeader');
    var history = document.getElementById('chatHistory');
    var composer = document.getElementById('chatComposer');
    var workspace = document.getElementById('teacherMessagesWorkspace');
    var banner = document.getElementById('pendingLinkBanner');
    if (empty) empty.style.display = 'flex';
    if (header) header.style.display = 'none';
    if (history) history.style.display = 'none';
    if (composer) composer.style.display = 'none';
    if (banner) banner.style.display = 'none';
    if (workspace) workspace.classList.remove('mobile-chat-open');
    
    if (typeof setupMessagesWorkspaceEvents === 'function') {
        setupMessagesWorkspaceEvents();
    }
    
    updateModalCharCount();
    updateModalPreview();
}

function openManualMessageModal() {
    console.log(' Opening manual message modal...');
    
    modalSelectedStudent = null;
    modalStudents = [];
    modalFilteredStudents = [];
    
    var searchInput = document.getElementById('modalStudentSearch');
    var messageContent = document.getElementById('modalMessageContent');
    var recipient = document.getElementById('modalRecipient');
    var sendBtn = document.getElementById('modalSendBtn');
    var gradeFilter = document.getElementById('modalGradeFilter');
    var sectionFilter = document.getElementById('modalSectionFilter');
    
    if (searchInput) searchInput.value = '';
    if (messageContent) messageContent.value = '';
    if (recipient) {
        recipient.innerHTML = '<span class="text-muted" style="font-size:0.85rem;">Select a student from the list</span>';
    }
    if (sendBtn) sendBtn.disabled = true;
    if (gradeFilter) gradeFilter.value = '';
    if (sectionFilter) {
        sectionFilter.innerHTML = '<option value="">All Sections</option>';
    }
    
    // Reset student count
    var countEl = document.getElementById('modalStudentCount');
    if (countEl) {
        countEl.textContent = 'Loading...';
    }
    
    updateModalCharCount();
    updateModalPreview();
    
    var listContainer = document.getElementById('modalStudentList');
    if (listContainer) {
        listContainer.innerHTML = `
            <div class="loading-state">
                <div class="spinner-border spinner-border-sm text-primary" role="status">
                    <span class="visually-hidden">Loading...</span>
                </div>
                <div class="mt-1" style="font-size:0.8rem;">Loading students...</div>
            </div>
        `;
    }
    
    var modalElement = document.getElementById('manualMessageModal');
    if (modalElement) {
        modalElement.style.display = 'block';
        modalElement.classList.add('show');
        document.body.classList.add('modal-open');
        
        var backdrop = document.querySelector('.modal-backdrop');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.className = 'modal-backdrop fade show telegram-modal-backdrop';
            backdrop.id = 'manualMessageBackdrop';
            document.body.appendChild(backdrop);
        }
        
        console.log(' Modal shown');
    } else {
        console.error(' Modal element not found');
        showSettingsNotification('Modal not found. Please refresh the page.', 'error');
        return;
    }
    
    loadModalStudents();
    setupModalEvents();
}

function closeManualMessageModal() {
    console.log(' Closing manual message modal...');
    stopPendingStudentPolling();
    var modalElement = document.getElementById('manualMessageModal');
    if (modalElement) {
        modalElement.style.display = 'none';
        modalElement.classList.remove('show');
        document.body.classList.remove('modal-open');
        
        var backdrop = document.getElementById('manualMessageBackdrop');
        if (backdrop) backdrop.remove();
    }
}

function normalizeConversationItem(c) {
    var name = String(c.student_name || '').trim();
    var parts = name ? name.split(/\s+/).filter(Boolean) : [];
    var first = c.first_name || parts[0] || '';
    var last = c.last_name || (parts.length > 1 ? parts[parts.length - 1] : '') || '';
    var middle = c.middle_name != null ? c.middle_name : (parts.length > 2 ? parts.slice(1, -1).join(' ') : '');
    var dbId = c.student_id != null ? c.student_id : c.student_db_id;
    return {
        id: dbId,
        student_db_id: dbId,
        student_id: c.school_student_id || c.lrn || '',
        first_name: first, middle_name: middle, last_name: last,
        grade: c.grade, section: c.section,
        guardian_id: c.guardian_id,
        guardian_name: c.guardian_name || '',
        telegram_status: c.linked ? 'Linked' : (c.telegram_status || ''),
        guardian_linked: !!c.linked,
        telegram_chat_id: c.linked ? 'linked' : '',
        last_message_preview: c.last_message || '',
        last_message_at: c.last_message_at || '',
        unread_count: c.unread_count || 0,
        relationship: c.relationship || '',
        _conversation: true
    };
}

function mergeMessagingConversations() {
    try {
        if (typeof APP === 'undefined' || !APP.BACKEND) return;
        fetch(APP.BACKEND + 'messaging_api.php?action=conversations', { credentials: 'include' })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(res){
            var list = res && res.success && Array.isArray(res.data) ? res.data : (res && res.data && res.data.conversations) ? res.data.conversations : null;
            if (!list || !list.length || !Array.isArray(modalStudents)) return;
            var byStudent = {};
            list.forEach(function(c){ if (c && c.student_id != null) byStudent[String(c.student_id)] = c; });
            modalStudents.forEach(function(st){
                var c = byStudent[String(st.id)];
                if (c) {
                    st.guardian_id = st.guardian_id || c.guardian_id;
                    if (c.linked) { st.telegram_status = 'Linked'; st.guardian_linked = true; }
                    if (c.last_message) st.last_message_preview = c.last_message;
                    if (c.last_message_at) st.last_message_at = c.last_message_at;
                    if (c.unread_count != null) st.unread_count = c.unread_count;
                    if (c.guardian_name && !st.guardian_name) st.guardian_name = c.guardian_name;
                }
            });
            if (typeof renderModalStudentList === 'function' && Array.isArray(modalFilteredStudents)) {
                renderModalStudentList(modalFilteredStudents);
            }
        }).catch(function(){});
    } catch(e){}
}

function loadModalStudents() {
    console.log(' Loading student registry for Messages...');
    var _isMsgWorkspace = !!document.getElementById('teacherMessagesWorkspace') || !!document.getElementById('messagesApp') || !!document.getElementById('chatHistory') || !!document.getElementById('modalStudentList');
    if (_isMsgWorkspace && typeof APP !== 'undefined' && APP.BACKEND) {
        // Load ALL authorized students (registry) so All/Linked/Pending/No Link views work.
        // conversations API is merged in for authoritative linked guardian/thread metadata.
        var pStudents = fetch(APP.BACKEND + 'student_api.php?action=list&limit=1000&offset=0', { credentials: 'include' })
            .then(function(r){ return r.ok ? r.json() : null; }).catch(function(){ return null; });
        var pConvos = fetch(APP.BACKEND + 'messaging_api.php?action=conversations', { credentials: 'include' })
            .then(function(r){ return r.ok ? r.json() : null; }).catch(function(){ return null; });
        Promise.all([pStudents, pConvos]).then(function(results){
            var sres = results[0], cres = results[1];
            var students = (sres && sres.success && sres.data && Array.isArray(sres.data.students)) ? sres.data.students
                : (sres && sres.success && Array.isArray(sres.data)) ? sres.data : null;
            if (!students) { loadModalStudentsLegacy(); return; }
            var convos = (cres && cres.success && Array.isArray(cres.data)) ? cres.data : [];
            var convoByStudent = {};
            convos.forEach(function(c){
                var k = String(c.student_id != null ? c.student_id : c.student_db_id || '');
                if (k) convoByStudent[k] = c;
            });
            modalStudents = students.map(function(s){
                var k = String(s.id || '');
                var c = convoByStudent[k];
                if (c) {
                    var n = (typeof normalizeConversationItem === 'function') ? normalizeConversationItem(c) : {};
                    // Keep authoritative linked thread IDs/names; preserve student registry fields.
                    s = Object.assign({}, s, n, {
                        id: s.id, // DB id authoritative
                        student_db_id: s.id,
                        student_id: s.student_id || n.student_id || c.school_student_id || '',
                        guardian_id: n.guardian_id || c.guardian_id || s.guardian_id || 0,
                        guardian_name: n.guardian_name || c.guardian_name || s.guardian_name || '',
                        guardian_linked: true,
                        telegram_status: 'Linked',
                        _conversation: true
                    });
                    s.last_message_preview = c.last_message || s.last_message_preview || '';
                    s.last_message_at = c.last_message_at || s.last_message_at || '';
                    s.unread_count = c.unread_count || 0;
                } else {
                    s = Object.assign({}, s, { id: s.id, student_db_id: s.id, guardian_linked: !!s.guardian_linked });
                }
                return s;
            });
            modalStudents.sort(function(a,b){ var ga=parseInt(a.grade)||0, gb=parseInt(b.grade)||0; if(ga!==gb) return ga-gb; var sa=String(a.section||'').localeCompare(String(b.section||'')); if(sa) return sa; return String(a.last_name||'').localeCompare(String(b.last_name||'')); });
            if (typeof populateSectionFilter === 'function') populateSectionFilter(modalStudents);
            if (typeof setupMessagesWorkspaceEvents === 'function') setTimeout(function(){ setupMessagesWorkspaceEvents(); }, 0);
            else if (typeof setupMessageFilters === 'function') setTimeout(function(){ setupMessageFilters(); }, 0);
            modalFilteredStudents = modalStudents.slice();
            renderModalStudentList(modalFilteredStudents);
            updateModalStudentCount(modalFilteredStudents.length, modalStudents.length);
            var label = document.getElementById('studentCountLabel'); if (label) label.textContent = modalStudents.length + ' student' + (modalStudents.length===1?'':'s');
            return;
        }).catch(function(){ loadModalStudentsLegacy(); });
        return;
    }
    loadModalStudentsLegacy();
}

function loadModalStudentsLegacy() {
    console.log(' Loading students for modal...');
    
    // Reset count to loading state
    var countEl = document.getElementById('modalStudentCount');
    if (countEl) {
        countEl.textContent = 'Loading...';
    }
    
    fetch(APP.BACKEND + 'student_api.php?action=list&limit=1000&offset=0', {
        credentials: 'include'
    })
    .then(function(response) {
        if (!response.ok) {
            throw new Error('HTTP error: ' + response.status);
        }
        // The shared hosting layer can answer with its HTML browser-verification
        // page instead of the API response. Parsing that as JSON is what produced
        // "Unexpected token '<'"; it is detected here and retried once, then
        // reported as what it actually is.
        var contentType = response.headers.get('content-type') || '';
        if (contentType.indexOf('json') === -1) {
            return fetch(APP.BACKEND + 'student_api.php?action=list&limit=1000&offset=0&_retry=1', {
                credentials: 'include'
            }).then(function(retryResponse) {
                if (!retryResponse.ok) {
                    throw new Error('HTTP error: ' + retryResponse.status);
                }
                return retryResponse.json();
            });
        }
        return response.json();
    })
    .then(function(data) {
        var list = (data && data.success && data.data && Array.isArray(data.data.students)) ? data.data.students : (data && data.success && Array.isArray(data.data)) ? data.data : null;
        if (list) {
            modalStudents = list;
            modalStudents.sort(function(a, b) {
                var gradeA = parseInt(a.grade) || 0;
                var gradeB = parseInt(b.grade) || 0;
                if (gradeA !== gradeB) return gradeA - gradeB;
                
                var sectionA = a.section || '';
                var sectionB = b.section || '';
                if (sectionA !== sectionB) return sectionA.localeCompare(sectionB);
                
                var lastNameA = a.last_name || '';
                var lastNameB = b.last_name || '';
                if (lastNameA !== lastNameB) return lastNameA.localeCompare(lastNameB);
                
                var firstNameA = a.first_name || '';
                var firstNameB = b.first_name || '';
                return firstNameA.localeCompare(firstNameB);
            });
            
            populateSectionFilter(modalStudents);
            // Also populate new message filters & setup workspace handlers
            if (typeof setupMessagesWorkspaceEvents === 'function') {
                setTimeout(function(){ setupMessagesWorkspaceEvents(); }, 0);
            } else if (typeof setupMessageFilters === 'function') {
                setTimeout(function(){ setupMessageFilters(); }, 0);
            }
            
            modalFilteredStudents = modalStudents.slice();
            renderModalStudentList(modalFilteredStudents);
            
            //  Update count after rendering
            updateModalStudentCount(modalFilteredStudents.length, modalStudents.length);
            
            //  Also update the label
            var label = document.getElementById('studentCountLabel');
            if (label) {
                label.textContent = modalStudents.length + ' students';
            }
            
            console.log(' Loaded ' + modalStudents.length + ' students');
        } else {
            console.error(' Failed to load students:', data.message);
            renderModalStudentList([]);
            updateModalStudentCount(0, 0);
            showSettingsNotification('Failed to load students: ' + (data.message || 'Unknown error'), 'error');
        }
    })
    .catch(function(error) {
        console.error(' Error loading students:', error);
        renderModalStudentList([]);
        updateModalStudentCount(0, 0);
        var isParseError = /Unexpected token|JSON|unreadable/i.test(error.message || '');
        if (isParseError) {
            showSettingsNotification('The server returned a web page instead of data. Reload the page to pass the hosting security check, then try again.', 'error');
        } else {
            showSettingsNotification('Error loading students: ' + error.message, 'error');
        }
    });
}

// ============================================
// SILENT REFRESH & REALTIME POLLING FOR LINKING
// ============================================
var pendingStudentPollTimer = null;

function refreshStudentsSilently() {
    if (typeof APP === 'undefined' || !APP.BACKEND) return;
    
    fetch(APP.BACKEND + 'student_api.php?action=list', {
        credentials: 'include'
    })
    .then(function(response) {
        if (!response.ok) return null;
        return response.json();
    })
    .then(function(data) {
        if (data && data.success && data.data) {
            modalStudents = data.data;
            modalStudents.sort(function(a, b) {
                var gradeA = parseInt(a.grade) || 0;
                var gradeB = parseInt(b.grade) || 0;
                if (gradeA !== gradeB) return gradeA - gradeB;
                
                var sectionA = a.section || '';
                var sectionB = b.section || '';
                if (sectionA !== sectionB) return sectionA.localeCompare(sectionB);
                
                var lastNameA = a.last_name || '';
                var lastNameB = b.last_name || '';
                if (lastNameA !== lastNameB) return lastNameA.localeCompare(lastNameB);
                
                var firstNameA = a.first_name || '';
                var firstNameB = b.first_name || '';
                return firstNameA.localeCompare(firstNameB);
            });
            
            filterStudents();
            
            // Re-sync modalSelectedStudent if selected
            if (modalSelectedStudent) {
                var updated = modalStudents.find(function(s) { return s.id === modalSelectedStudent.id; });
                if (updated) {
                    var wasLinked = studentHasTelegram(modalSelectedStudent);
                    var isNowLinked = studentHasTelegram(updated);
                    modalSelectedStudent = Object.assign({}, modalSelectedStudent, updated);
                    updateChatHeader(modalSelectedStudent);
                    updatePendingLinkBanner(modalSelectedStudent);
                    updateModalSendButton();
                    
                    if (!wasLinked && isNowLinked) {
                        console.log(' Student ' + updated.id + ' is now linked!');
                        stopPendingStudentPolling();
                        if (typeof loadChatHistoryForStudent === 'function') {
                            loadChatHistoryForStudent(modalSelectedStudent);
                        }
                    }
                }
            }
        }
    })
    .catch(function(err) {
        console.warn('Silent refresh error:', err);
    });
}

function startPendingStudentPolling(student) {
    stopPendingStudentPolling();
    if (!student || studentHasTelegram(student)) return;
    
    var studentId = student.id;
    pendingStudentPollTimer = setInterval(function() {
        if (!modalSelectedStudent || modalSelectedStudent.id !== studentId || studentHasTelegram(modalSelectedStudent)) {
            stopPendingStudentPolling();
            return;
        }
        
        if (typeof APP === 'undefined' || !APP.BACKEND) return;
        
        fetch(APP.BACKEND + 'student_api.php?action=get&id=' + encodeURIComponent(studentId), {
            credentials: 'include'
        })
        .then(function(res) { return res.json(); })
        .then(function(res) {
            if (res && res.success && res.data) {
                var updated = res.data;
                if (studentHasTelegram(updated)) {
                    console.log(' Polling: Student ' + studentId + ' link detected!');
                    var idx = modalStudents.findIndex(function(s) { return s.id === studentId; });
                    if (idx !== -1) {
                        modalStudents[idx] = Object.assign({}, modalStudents[idx], updated);
                    }
                    modalSelectedStudent = Object.assign({}, modalSelectedStudent, updated);
                    filterStudents();
                    updateChatHeader(modalSelectedStudent);
                    updatePendingLinkBanner(modalSelectedStudent);
                    updateModalSendButton();
                    stopPendingStudentPolling();
                    if (typeof loadChatHistoryForStudent === 'function') {
                        loadChatHistoryForStudent(modalSelectedStudent);
                    }
                }
            }
        })
        .catch(function(err) {
            console.warn('Pending poll check failed:', err);
        });
    }, 30000);
}

function stopPendingStudentPolling() {
    if (pendingStudentPollTimer) {
        clearInterval(pendingStudentPollTimer);
        pendingStudentPollTimer = null;
    }
}

// Window focus listener for instant sync
if (typeof window !== 'undefined' && !window._telegramFocusBound) {
    window.addEventListener('focus', function() {
        var isMessagesPage = document.getElementById('teacherMessagesWorkspace') !== null ||
                             document.getElementById('messagesWorkspace') !== null;
        var isModalOpen = document.getElementById('manualMessageModal') &&
                          document.getElementById('manualMessageModal').style.display !== 'none';
        if (isMessagesPage || isModalOpen) {
            refreshStudentsSilently();
        }
    });
    window._telegramFocusBound = true;
}

// ============================================
// SAFE: Populate Section Filter (only if element exists)
// ============================================
function populateSectionFilter(students) {
    var sectionFilter = document.getElementById('modalSectionFilter');
    if (!sectionFilter) {
        console.log(' Section filter not found, skipping populate');
        return;
    }
    
    var sections = {};
    students.forEach(function(student) {
        if (student.section) {
            sections[student.section] = true;
        }
    });
    
    var sortedSections = Object.keys(sections).sort();
    
    sectionFilter.innerHTML = '<option value="">All Sections</option>';
    sortedSections.forEach(function(section) {
        var option = document.createElement('option');
        option.value = section;
        option.textContent = 'Section ' + section;
        sectionFilter.appendChild(option);
    });
}

// ============================================
// MESSAGE FILTERS  Grade/Section/Guardian Status + Search
// ============================================
var messageFilters = { grade: '', section: '', guardianStatus: '' };
function setupMessageFilters() {
    var toggle = document.getElementById('filtersToggleBtn');
    var popover = document.getElementById('filtersPopover');
    var gradeSel = document.getElementById('filterGrade');
    var sectionSel = document.getElementById('filterSection');
    var chips = document.querySelectorAll('#filterGuardianStatus .filter-chip');
    var resetBtn = document.getElementById('filtersResetBtn');
    if (toggle && popover && !toggle._filterBound) {
        toggle.addEventListener('click', function(e){
            e.stopPropagation();
            popover.style.display = popover.style.display === 'none' || popover.style.display === '' ? 'flex' : 'none';
        });
        document.addEventListener('click', function(e){
            if (popover.style.display !== 'none' && !popover.contains(e.target) && !toggle.contains(e.target)) {
                popover.style.display = 'none';
            }
        });
        toggle._filterBound = true;
    }
    if (gradeSel && !gradeSel._filterBound) {
        gradeSel.addEventListener('change', function(){
            messageFilters.grade = this.value;
            // Populate sections for selected grade
            var sectionSel2 = document.getElementById('filterSection');
            if (sectionSel2) {
                var sections = {};
                modalStudents.forEach(function(s){
                    if (!messageFilters.grade || String(s.grade) === messageFilters.grade) {
                        if (s.section) sections[s.section] = true;
                    }
                });
                var sorted = Object.keys(sections).sort();
                sectionSel2.innerHTML = '<option value="">All Sections</option>';
                sorted.forEach(function(sec){
                    var opt = document.createElement('option');
                    opt.value = sec;
                    opt.textContent = sec;
                    sectionSel2.appendChild(opt);
                });
                // Keep section filter if still valid, else reset
                if (messageFilters.section && !sections[messageFilters.section]) {
                    messageFilters.section = '';
                    sectionSel2.value = '';
                }
            }
            filterStudents();
        });
        gradeSel._filterBound = true;
    }
    if (sectionSel && !sectionSel._filterBound) {
        sectionSel.addEventListener('change', function(){
            messageFilters.section = this.value;
            filterStudents();
        });
        sectionSel._filterBound = true;
    }
    chips.forEach(function(chip){
        if (chip._filterBound) return;
        chip.addEventListener('click', function(){
            chips.forEach(function(c){ c.classList.remove('active'); });
            this.classList.add('active');
            messageFilters.guardianStatus = this.getAttribute('data-status') || '';
            filterStudents();
        });
        chip._filterBound = true;
    });
    if (resetBtn && !resetBtn._filterBound) {
        resetBtn.addEventListener('click', function(){
            messageFilters.grade = '';
            messageFilters.section = '';
            messageFilters.guardianStatus = '';
            if (gradeSel) gradeSel.value = '';
            if (sectionSel) { sectionSel.innerHTML = '<option value="">All Sections</option>'; }
            chips.forEach(function(c){ c.classList.toggle('active', c.getAttribute('data-status') === ''); });
            // Keep search as is per spec (prefer not to erase)
            filterStudents();
            // Populate sections for All Grades
            if (sectionSel) {
                var sections2 = {};
                modalStudents.forEach(function(s){ if (s.section) sections2[s.section] = true; });
                var sorted2 = Object.keys(sections2).sort();
                sorted2.forEach(function(sec){
                    var opt = document.createElement('option');
                    opt.value = sec;
                    opt.textContent = sec;
                    sectionSel.appendChild(opt);
                });
            }
        });
        resetBtn._filterBound = true;
    }
    // Populate sections initially
    if (sectionSel && modalStudents.length) {
        var allSections = {};
        modalStudents.forEach(function(s){ if (s.section) allSections[s.section] = true; });
        var sortedAll = Object.keys(allSections).sort();
        sectionSel.innerHTML = '<option value="">All Sections</option>';
        sortedAll.forEach(function(sec){
            var opt = document.createElement('option');
            opt.value = sec;
            opt.textContent = sec;
            sectionSel.appendChild(opt);
        });
    }
}
// ============================================
// SAFE: Filter Students (handles missing filter elements)
// ============================================
function filterStudents() {
    var searchInput = document.getElementById('modalStudentSearch');
    var gradeFilter = document.getElementById('modalGradeFilter');
    var sectionFilter = document.getElementById('modalSectionFilter');
    // New filter elements
    var newGradeFilter = document.getElementById('filterGrade');
    var newSectionFilter = document.getElementById('filterSection');
    
    var searchQuery = searchInput ? searchInput.value.trim().toLowerCase() : '';
    var gradeValue = gradeFilter ? gradeFilter.value : '';
    var sectionValue = sectionFilter ? sectionFilter.value : '';
    // Override with new filters if present
    if (newGradeFilter && newGradeFilter.value !== undefined) gradeValue = newGradeFilter.value;
    else if (messageFilters.grade) gradeValue = messageFilters.grade;
    if (newSectionFilter && newSectionFilter.value !== undefined) sectionValue = newSectionFilter.value;
    else if (messageFilters.section) sectionValue = messageFilters.section;
    var guardianStatus = messageFilters.guardianStatus || '';
    
    modalFilteredStudents = modalStudents.filter(function(student) {
        if (gradeValue && String(student.grade) !== gradeValue) {
            return false;
        }
        
        if (sectionValue && student.section !== sectionValue) {
            return false;
        }
        if (guardianStatus) {
            var effectiveStatus = studentLinkFilterStatus(student);
            if (effectiveStatus !== guardianStatus) return false;
        }
        
        if (searchQuery) {
            var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name).toLowerCase();
            var lrn = (student.student_id || '').toLowerCase();
            if (fullName.indexOf(searchQuery) === -1 && lrn.indexOf(searchQuery) === -1) {
                return false;
            }
        }
        
        return true;
    });
    
    if (modalSelectedStudent) {
        var stillSelected = modalFilteredStudents.some(function(s) {
            return s.id === modalSelectedStudent.id;
        });
        if (!stillSelected) {
            modalSelectedStudent = null;
            var recipient = document.getElementById('modalRecipient');
            if (recipient) {
                recipient.innerHTML = '<span class="text-muted" style="font-size:0.85rem;">Select a student from the list</span>';
            }
            updateModalSendButton();
            updateModalPreview();
        }
    }
    
    renderModalStudentList(modalFilteredStudents);
    updateModalStudentCount(modalFilteredStudents.length, modalStudents.length);
}

// ============================================
// Render Modal Student List
// ============================================
function renderModalStudentList(students) {
    var container = document.getElementById('modalStudentList');
    if (!container) return;

    if (!students || students.length === 0) {
        container.innerHTML = `
            <div class="conversations-empty">
                <i class="bi bi-inbox"></i>
                <span>No students found</span>
                <small>Try adjusting your filters or search</small>
            </div>
        `;
        return;
    }

    var html = '';
    students.forEach(function(student) {
        var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name);
        var isSelected = modalSelectedStudent && modalSelectedStudent.id === student.id;
        
        var isLinked = studentHasTelegram(student);
        var statusLabel, statusClass, statusIcon;
        
        if (isLinked) {
            statusLabel = 'Linked';
            statusClass = 'has-telegram';
            statusIcon = 'bi-check-circle-fill';
        } else {
            statusLabel = 'Pending Link';
            statusClass = 'pending';
            statusIcon = 'bi-clock';
        }

        var photoHTML = '';
        var initials = getModalInitials(student.first_name, student.last_name);
        
        if (student.photo && student.photo !== '' && student.photo !== null) {
            var photoPath = (typeof APP !== 'undefined' && APP.photoUrl)
                ? APP.photoUrl(student.photo)
                : '';
            photoHTML = `<img src="${telegramEscapeHtml(photoPath)}" alt="${telegramEscapeHtml(fullName)}" class="student-avatar-sm" style="width:42px;height:42px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid #e2e8f0;" onerror="this.outerHTML='<div class=&quot;avatar-sm&quot; style=&quot;width:42px;height:42px;border-radius:50%;background:linear-gradient(135deg,#7A0F14 0%,#9a1a20 100%);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:0.82rem;flex-shrink:0;border:1px solid #e2e8f0;&quot;>${telegramEscapeHtml(initials)}</div>'">`;
        } else {
            photoHTML = `<div class="avatar-sm" style="width:42px;height:42px;border-radius:50%;background:linear-gradient(135deg,#7A0F14 0%,#9a1a20 100%);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:0.82rem;flex-shrink:0;border:1px solid #e2e8f0;">${telegramEscapeHtml(initials)}</div>`;
        }

        // Build preview: Grade  Section, then guardian info or pending status
        var gradeSection = 'Grade ' + (student.grade || '') + '  Section ' + (student.section || '');
        var guardianInfo = '';
        if (student.guardian_name) {
            guardianInfo = student.guardian_name;
        } else if (student.guardian_full_name) {
            guardianInfo = student.guardian_full_name;
        }
        var preview;
        if (isLinked && guardianInfo) {
            preview = guardianInfo;
        } else if (isLinked) {
            preview = 'Tap to start conversation';
        } else {
            preview = 'Pending Link  guardian not yet connected';
        }
        var time = student.last_message_time || '';
        // Format time if exists
        if (time) {
            try {
                var d = new Date(time);
                time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            } catch(e) {}
        }

        html += `
            <div class="student-item ${isSelected ? 'selected' : ''}" onclick="selectModalStudent(${student.id})">
                ${photoHTML}
                <div class="info">
                    <div class="name">${telegramEscapeHtml(fullName)}</div>
                    <div class="details">${telegramEscapeHtml(gradeSection)}</div>
                    <div class="details" style="color:${isLinked ? '#065f46' : '#92400e'}; font-size:0.68rem;">${telegramEscapeHtml(preview)}</div>
                </div>
                <div class="conversation-meta">
                    <span class="conversation-time">${time}</span>
                    <span class="status-badge ${statusClass}"><i class="bi ${statusIcon}"></i> ${statusLabel}</span>
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}

function selectModalStudent(studentId) {
    var sid = studentId;
    var student = modalFilteredStudents.find(function(s) { return s.id === sid || String(s.id) === String(sid); });
    if (!student && modalStudents) student = modalStudents.find(function(s) { return s.id === sid || String(s.id) === String(sid); });
    if (!student) {
        try { console.error('selectModalStudent: not found', studentId); } catch(e){}
        return;
    }
    // Ensure IDs are present for messaging
    if (student.id != null && !student.student_db_id) student.student_db_id = student.id;

    modalSelectedStudent = student;
    if (typeof clearAttachment === 'function') clearAttachment();
    
    renderModalStudentList(modalFilteredStudents);
    updateModalRecipient(student);
    updateModalSendButton();
    updateModalPreview();
    // Telegram-style: update chat header, history, and mobile state
    updateChatHeader(student);
    loadChatHistoryForStudent(student);
    showChatPanel();
    // Show/hide pending link banner
    updatePendingLinkBanner(student);

    // Dynamic polling for pending link state
    if (!studentHasTelegram(student)) {
        startPendingStudentPolling(student);
    } else {
        stopPendingStudentPolling();
    }
}

// --- Telegram-style helpers ---
function updatePendingLinkBanner(student) {
    var banner = document.getElementById('pendingLinkBanner');
    if (!banner) return;
    
    var isLinked = student && studentHasTelegram(student);
    if (!student || isLinked) {
        banner.style.display = 'none';
    } else {
        banner.style.display = 'flex';
    }
}

function updateChatHeader(student) {
    var header = document.getElementById('chatHeader');
    var avatar = document.getElementById('chatHeaderAvatar');
    var nameEl = document.getElementById('chatHeaderName');
    var subEl = document.getElementById('chatHeaderSub');
    var statusEl = document.getElementById('chatHeaderStatus');
    if (!header || !student) return;
    header.style.display = 'flex';
    var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name);
    if (nameEl) nameEl.textContent = fullName;
    if (subEl) subEl.textContent = 'Grade ' + (student.grade || '') + '  Section ' + (student.section || '');
    if (avatar) {
        var initials = getModalInitials(student.first_name, student.last_name);
        if (student.photo) {
            var photoPath = (typeof APP !== 'undefined' && APP.photoUrl)
                ? APP.photoUrl(student.photo)
                : '';
            avatar.innerHTML = '<img src="' + telegramEscapeHtml(photoPath) + '" alt="' + telegramEscapeHtml(fullName) + '" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" onerror="this.outerHTML=\'' + telegramEscapeHtml(initials) + '\'">';
            // Ensure avatar is circular and has border
            avatar.style.background = 'transparent';
            avatar.style.border = '1px solid #e2e8f0';
        } else {
            avatar.textContent = initials;
            avatar.innerHTML = initials;
            avatar.style.background = 'linear-gradient(135deg,#7A0F14 0%,#9a1a20 100%)';
            avatar.style.color = '#ffffff';
            avatar.style.border = 'none';
        }
        avatar.style.width = '40px';
        avatar.style.height = '40px';
        avatar.style.borderRadius = '50%';
        avatar.style.display = 'flex';
        avatar.style.alignItems = 'center';
        avatar.style.justifyContent = 'center';
        avatar.style.fontWeight = '700';
        avatar.style.fontSize = '0.85rem';
        avatar.style.overflow = 'hidden';
        avatar.style.flexShrink = '0';
    }
    if (statusEl) {
        var isLinked = student && studentHasTelegram(student);
        if (isLinked) {
            statusEl.innerHTML = '<i class="bi bi-check2 me-1"></i>Linked';
            statusEl.style.display = 'inline-flex';
            statusEl.style.background = 'rgba(16,185,129,0.1)';
            statusEl.style.color = '#065f46';
            statusEl.style.borderColor = 'rgba(16,185,129,0.25)';
            statusEl.style.borderWidth = '1px';
            statusEl.style.borderStyle = 'solid';
        } else {
            statusEl.innerHTML = '<i class="bi bi-clock me-1"></i>Pending Link';
            statusEl.style.display = 'inline-flex';
            statusEl.style.background = '#fffbeb';
            statusEl.style.color = '#92400e';
            statusEl.style.borderColor = '#fde68a';
            statusEl.style.borderWidth = '1px';
            statusEl.style.borderStyle = 'solid';
        }
    }
}
function showChatPanel() {
    var empty = document.getElementById('chatEmptyState');
    var header = document.getElementById('chatHeader');
    var history = document.getElementById('chatHistory');
    var composer = document.getElementById('chatComposer');
    var workspace = document.getElementById('teacherMessagesWorkspace');
    if (empty) empty.style.display = 'none';
    if (header) header.style.display = 'flex';
    if (history) history.style.display = 'block';
    if (composer) composer.style.display = 'flex';
    if (workspace) workspace.classList.add('mobile-chat-open');
    // Focus composer on desktop
    var input = document.getElementById('modalMessageContent');
    if (input && window.innerWidth > 768) setTimeout(function(){ input.focus(); }, 80);
}
function showConversationsList() {
    var empty = document.getElementById('chatEmptyState');
    var header = document.getElementById('chatHeader');
    var history = document.getElementById('chatHistory');
    var composer = document.getElementById('chatComposer');
    var workspace = document.getElementById('teacherMessagesWorkspace');
    // If no student selected, show empty state
    if (!modalSelectedStudent) {
        if (empty) empty.style.display = 'flex';
        if (header) header.style.display = 'none';
        if (history) history.style.display = 'none';
        if (composer) composer.style.display = 'none';
    } else {
        // Keep chat visible but on mobile show list
        if (workspace) workspace.classList.remove('mobile-chat-open');
    }
    if (workspace) workspace.classList.remove('mobile-chat-open');
    if (!modalSelectedStudent) {
        if (empty) empty.style.display = 'flex';
    }
}
function resolveMessageIds(student) {
    student = student || {};
    var guardianId = 0;
    var g = (student.guardian_id != null ? student.guardian_id : student.guardianId);
    if (g != null && /^\d+$/.test(String(g)) && Number(g) > 0) guardianId = Number(g);
    var studentDbId = 0;
    if (student.student_db_id != null && /^\d+$/.test(String(student.student_db_id)) && Number(student.student_db_id) > 0) studentDbId = Number(student.student_db_id);
    else if (student.id != null && /^\d+$/.test(String(student.id)) && Number(student.id) > 0) studentDbId = Number(student.id);
    if (!studentDbId && student.student_id != null && /^\d+$/.test(String(student.student_id)) && !student._conversation) studentDbId = Number(student.student_id);
    return { guardianId: guardianId, studentDbId: studentDbId };
}

var _historyLoadSeq = 0;
function loadChatHistoryForStudent(student) {
    var inner = document.getElementById('chatHistoryInner');
    var history = document.getElementById('chatHistory');
    if (!inner) return;
    var selected = student || modalSelectedStudent || {};
    var ids = resolveMessageIds(selected);
    var seq = ++_historyLoadSeq;
    inner.innerHTML = '<div class="conversations-loading"><div class="spinner-border spinner-border-sm text-primary"></div><span>Loading messages...</span></div>';
    if (history) history.scrollTop = 0;
    if (!ids.guardianId && !ids.studentDbId) {
        inner.innerHTML = '<div class="chat-empty-state" style="padding:2rem 1rem;min-height:140px;"><div class="empty-icon" style="width:48px;height:48px;font-size:1.3rem;"><i class="bi bi-link-45deg"></i></div><p style="margin:0;font-size:0.85rem;color:#64748b;">Conversation not ready yet. Refresh and select the student again.</p></div>';
        return;
    }
    if (typeof APP === 'undefined' || !APP.BACKEND) {
        inner.innerHTML = '<div class="text-center text-muted py-4" style="font-size:0.85rem;">Unable to load history.</div>';
        return;
    }
    var qp = [];
    if (ids.guardianId) qp.push('guardian_id=' + encodeURIComponent(ids.guardianId));
    if (ids.studentDbId) { qp.push('student_id=' + encodeURIComponent(ids.studentDbId)); qp.push('student_db_id=' + encodeURIComponent(ids.studentDbId)); }
    qp.push('_=' + Date.now());
    var url = APP.BACKEND + 'messaging_api.php?action=history&' + qp.join('&');
    fetch(url, { credentials: 'include' })
        .then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }).catch(function(){ return { status: r.status, data: null }; }); })
        .then(function(res){
            if (seq !== _historyLoadSeq) return;
            if (!modalSelectedStudent) return;
            if (!res || res.status >= 400 || !res.data || res.data.success === false) {
                var msg = (res && res.data && (res.data.error || res.data.message)) ? (res.data.error || res.data.message) : 'Messages could not be loaded for this conversation.';
                inner.innerHTML = '<div class="chat-empty-state" style="padding:2rem 1rem;min-height:140px;"><div class="empty-icon" style="width:48px;height:48px;font-size:1.3rem;"><i class="bi bi-exclamation-triangle"></i></div><p style="margin:0;font-size:0.85rem;color:#64748b;">' + telegramEscapeHtml(msg) + '</p><button type="button" class="btn btn-sm btn-outline-secondary mt-2" onclick="loadChatHistoryForStudent(modalSelectedStudent)">Retry</button></div>';
                return;
            }
            var result = res.data;
            var payload = result && result.data;
            var msgs = Array.isArray(payload) ? payload : (payload && (payload.history || payload.messages || payload.data)) || [];
            if (!Array.isArray(msgs) && result && Array.isArray(result.history)) msgs = result.history;
            if (!Array.isArray(msgs)) msgs = [];
            renderChatHistory(msgs);
            // Mark-read is an explicit POST (GET thread is read-only, Phase 5).
            fetch(APP.BACKEND + 'messaging_api.php?action=mark_read&' + qp.join('&'), { method: 'POST', credentials: 'include' }).catch(function(){});
        })
        .catch(function(){
            if (seq !== _historyLoadSeq) return;
            inner.innerHTML = '<div class="chat-empty-state" style="padding:2rem 1rem;min-height:140px;"><div class="empty-icon" style="width:48px;height:48px;font-size:1.3rem;"><i class="bi bi-wifi-off"></i></div><p style="margin:0;font-size:0.85rem;color:#64748b;">Network error loading messages.</p><button type="button" class="btn btn-sm btn-outline-secondary mt-2" onclick="loadChatHistoryForStudent(modalSelectedStudent)">Retry</button></div>';
        });
}


function renderChatHistory(messages) {
    var inner = document.getElementById('chatHistoryInner');
    if (!inner) return;
    var today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    var html = '<div class="chat-date-separator"><span>Today  ' + today + '</span></div>';
    messages.slice().reverse().forEach(function(m){
        var isTeacher = (m.direction !== 'in' && m.sender_role !== 'Guardian' && m.sender_type !== 'guardian');
        var unsent = !!(m.unsent_at || m.unsent);
        var text = unsent ? 'You unsent a message.' : (m.processed_message || m.original_message || m.message || '');
        if (!unsent) text = text.replace(/^.*?\n\n/, '');
        var time = '';
        try {
            var d = new Date(m.created_at);
            time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
        } catch(e){ time = m.created_at || ''; }
        var statusIcon = unsent ? '' : (m.status === 'sent' ? '<i class="bi bi-check2-all"></i>' : '<i class="bi bi-check"></i>');
        var mediaHtml = '';
        var type = m.message_type || m.type || 'text';
        var url = unsent ? '' : (m.attachment_url || m.attachmentUrl || '');
        var mime = m.mime_type || m.mimeType || '';
        if (url) {
            var absUrl = url;
            if (!absUrl.startsWith('http') && !absUrl.startsWith('/')) {
                var base = (typeof APP !== 'undefined' && APP.BASE_PATH) ? APP.BASE_PATH : '';
                absUrl = base + url.replace(/^\.\//,'').replace(/^\.\.\//,'');
            }
            // Normalize double AttendSync
            absUrl = absUrl.replace(/\/AttendSync\/\.\.\//, '/');
            if (type === 'image' || mime.indexOf('image') === 0) {
                mediaHtml = '<div class="chat-media"><img src="' + absUrl + '" alt="Image" loading="lazy" onclick="window.open(\'' + absUrl + '\',\'_blank\')"></div>';
            } else if (type === 'video' || mime.indexOf('video') === 0) {
                mediaHtml = '<div class="chat-media"><video src="' + absUrl + '" controls preload="metadata" style="max-width:260px;"></video></div>';
            } else if (url) {
                mediaHtml = '<div class="chat-media" style="padding:8px;"><a href="' + absUrl + '" target="_blank" style="color:inherit; text-decoration:underline;"><i class="bi bi-file-earmark"></i> ' + telegramEscapeHtml(m.attachment_name || 'Attachment') + '</a></div>';
            }
        }
        var textHtml = text ? '<div>' + telegramEscapeHtml(text) + '</div>' : '';
        if (unsent) { mediaHtml = ''; textHtml = '<div class="unsent-notice" style="font-style:italic;opacity:.8;"><i class="bi bi-slash-circle"></i> You unsent a message.</div>'; }
        // Three-dot action menu on eligible Admin-sent messages (not yet unsent, not inbound guardian)
        var canUnsend = isTeacher && !unsent && (m.sender_role === 'Administrator') && (m.direction !== 'in') && m.id != null;
        var msgId = m.id;
        var convId = (m.guardian_id != null ? m.guardian_id : '');
        var menuHtml = canUnsend ?
            '<div class="msg-actions" style="position:absolute;top:2px;' + (isTeacher ? 'left:-26px;' : 'right:-26px;') + '">' +
              '<button type="button" class="msg-menu-btn" aria-label="Message actions" title="Message actions" ' +
                'onclick="window.showUnsendConfirm(' + msgId + ',\'' + telegramEscapeHtml(String(convId)) + '\')" ' +
                'style="border:none;background:transparent;cursor:pointer;font-size:14px;line-height:1;opacity:.55;">' +
                '<i class="bi bi-three-dots"></i></button>' +
            '</div>' : '';
        html += '<div class="chat-bubble ' + (isTeacher ? 'teacher' : 'student') + (unsent ? ' unsent' : '') + '" style="position:relative;">' +
                    menuHtml + mediaHtml + textHtml +
                    '<div class="chat-bubble-time">' + telegramEscapeHtml(time) + ' ' + statusIcon + '</div>' +
                '</div>';
    });
    inner.innerHTML = html;
    var history = document.getElementById('chatHistory');
    if (history) history.scrollTop = history.scrollHeight;
}
function appendTeacherBubble(message, attachment) {
    var inner = document.getElementById('chatHistoryInner');
    var history = document.getElementById('chatHistory');
    if (!inner || !history) return;
    if (inner.textContent.indexOf('No messages yet') !== -1) inner.innerHTML = '<div class="chat-date-separator"><span>Today</span></div>';
    var now = new Date();
            var time = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    var div = document.createElement('div');
    div.className = 'chat-bubble teacher';
    var mediaHtml = '';
    if (attachment && attachment.url) {
        var absUrl = attachment.url;
        if (!absUrl.startsWith('http') && !absUrl.startsWith('/')) {
            var base = (typeof APP !== 'undefined' && APP.BASE_PATH) ? APP.BASE_PATH : '';
            absUrl = base + attachment.url.replace(/^\.\//,'').replace(/^\.\//,'');
        }
        if (attachment.type === 'image') {
            mediaHtml = '<div class="chat-media"><img src="' + absUrl + '" alt="Image" style="max-width:260px; border-radius:10px;" loading="lazy"></div>';
        } else if (attachment.type === 'video') {
            mediaHtml = '<div class="chat-media"><video src="' + absUrl + '" controls style="max-width:260px; border-radius:10px;"></video></div>';
        }
    } else if (currentAttachment && currentAttachment.url) {
        // Fallback to currentAttachment if not passed (should not happen after clear)
    }
    var textHtml = message ? '<div>' + telegramEscapeHtml(message) + '</div>' : '';
    div.innerHTML = mediaHtml + textHtml + '<div class="chat-bubble-time">' + telegramEscapeHtml(time) + ' <i class="bi bi-check"></i></div>';
    inner.appendChild(div);
    history.scrollTop = history.scrollHeight;
}
function telegramEscapeHtml(s){
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ============================================
// UPDATE: Student Count with proper formatting
// ============================================
function updateModalStudentCount(filteredCount, totalCount) {
    var el = document.getElementById('modalStudentCount');
    if (!el) return;
    
    if (filteredCount === 0 && totalCount === 0) {
        el.textContent = '0 students';
        return;
    }
    
    if (filteredCount === totalCount) {
        el.textContent = totalCount + ' student' + (totalCount !== 1 ? 's' : '');
    } else {
        el.textContent = 'Showing ' + filteredCount + ' of ' + totalCount + ' student' + (totalCount !== 1 ? 's' : '');
    }
    
    // Also update the header label if it exists
    var label = document.getElementById('studentCountLabel');
    if (label) {
        label.textContent = totalCount + ' student' + (totalCount !== 1 ? 's' : '');
    }
}

function updateModalRecipient(student) {
    var container = document.getElementById('modalRecipient');
    if (!container) return;
    
    var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name);
    var isLinked = studentHasTelegram(student);
    
    var statusLabel = isLinked ? ' Linked' : 'Pending Link';
    var statusColor = isLinked ? 'success' : 'warning';
    var statusIcon = isLinked ? 'bi-check-circle-fill' : 'bi-clock';
    
    container.innerHTML = `
        <div class="d-flex align-items-center gap-2">
            <span style="font-weight:600; font-size:0.85rem;">${telegramEscapeHtml(fullName)}</span>
            <span class="badge bg-${statusColor} bg-opacity-10 text-${statusColor}" style="font-size:0.65rem;">
                <i class="bi ${statusIcon}"></i> ${statusLabel}
            </span>
            <span class="text-muted" style="font-size:0.7rem;">${telegramEscapeHtml(student.student_id || 'No LRN')}  Gr.${telegramEscapeHtml(student.grade || 'N/A')} - ${telegramEscapeHtml(student.section || 'N/A')}</span>
        </div>
    `;
}

function updateModalSendButton() {
    var sendBtn = document.getElementById('modalSendBtn');
    if (!sendBtn) return;
    
    if (!modalSelectedStudent) {
        sendBtn.disabled = true;
        sendBtn.title = 'Select a student first';
        sendBtn.classList.remove('pending-disabled');
        return;
    }
    
    var messageContent = document.getElementById('modalMessageContent');
    var hasTelegram = studentHasTelegram(modalSelectedStudent);
    var message = messageContent ? messageContent.value.trim() : '';
    var hasAttachment = !!currentAttachment;
    var hasContent = !!message || hasAttachment;
    
    if (!hasTelegram) {
        sendBtn.disabled = true;
        sendBtn.title = 'Guardian account is not linked yet. Messages and attachments cannot be sent until the guardian completes account linking.';
        sendBtn.classList.add('pending-disabled');
        return;
    }
    sendBtn.classList.remove('pending-disabled');
    sendBtn.disabled = !hasContent;
    if (!hasContent) sendBtn.title = 'Type a message or add an attachment';
    else sendBtn.title = 'Send message to this student';
}

function updateModalCharCount() {
    var content = document.getElementById('modalMessageContent');
    var countEl = document.getElementById('modalCharCount');
    if (!content || !countEl) return;
    
    var length = content.value.length;
    var max = 4096;
    countEl.textContent = length + ' / ' + max;
    
    countEl.style.color = length > max * 0.8 ? '#f59e0b' : length >= max ? '#ef4444' : '#94a3b8';
    
    updateModalSendButton();
    updateModalPreview();
}

function updateModalPreview() {
    var previewEl = document.getElementById('modalPreview');
    if (!previewEl) return;
    
    var messageContent = document.getElementById('modalMessageContent');
    var message = messageContent ? messageContent.value.trim() : '';
    var student = modalSelectedStudent;
    
    if (!student || !message) {
        previewEl.innerHTML = `
            <div class="text-muted text-center" style="font-size:0.8rem;">
                <i class="bi bi-chat-square-text me-1"></i>
                ${!student ? 'Select a student' : 'Type a message to preview'}
            </div>
        `;
        return;
    }
    
    var schoolNameInput = document.getElementById('asSchoolName');
    var schoolName = (schoolNameInput && schoolNameInput.value) ? schoolNameInput.value : (window.getSchoolName ? window.getSchoolName() : 'School Name');
    var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name);
    var now = new Date();
    var timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    var dateStr = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    
    var previewHtml = `
        <div class="preview-header"> ${telegramEscapeHtml(schoolName)}</div>
        <div class="preview-divider"></div>
        <div class="preview-message">
            <b>${telegramEscapeHtml(fullName)}</b><br>
            ${telegramEscapeHtml(message)}
        </div>
        <div class="preview-divider"></div>
        <div class="preview-footer">
            ${timeStr}  ${dateStr}
        </div>
    `;
    
    previewEl.innerHTML = previewHtml;
}

function setupModalEvents() {
    var searchInput = document.getElementById('modalStudentSearch');
    var gradeFilter = document.getElementById('modalGradeFilter');
    var sectionFilter = document.getElementById('modalSectionFilter');
    var sendBtn = document.getElementById('modalSendBtn');
    var clearBtn = document.getElementById('modalClearBtn');
    var messageContent = document.getElementById('modalMessageContent');
    var closeBtn = document.getElementById('modalCloseBtn');
    var closeFooterBtn = document.getElementById('modalCloseFooterBtn');
    var searchClearBtn = document.getElementById('searchClearBtn');
    var backBtn = document.getElementById('chatBackBtn');
    
    if (searchInput) {
        searchInput.addEventListener('input', function() {
            var hasValue = this.value.trim().length > 0;
            if (searchClearBtn) searchClearBtn.style.display = hasValue ? 'flex' : 'none';
            clearTimeout(modalSearchTimeout);
            modalSearchTimeout = setTimeout(function() {
                filterStudents();
            }, 300);
        });
    }
    if (searchClearBtn) {
        searchClearBtn.addEventListener('click', function(){
            if (searchInput) {
                searchInput.value = '';
                searchInput.focus();
                this.style.display = 'none';
                filterStudents();
            }
        });
    }
    if (backBtn) {
        backBtn.addEventListener('click', function(){
            var workspace = document.getElementById('teacherMessagesWorkspace');
            if (workspace) workspace.classList.remove('mobile-chat-open');
            // On mobile, back shows list; keep empty state if no selection
            if (!modalSelectedStudent) {
                var empty = document.getElementById('chatEmptyState');
                var header = document.getElementById('chatHeader');
                var history = document.getElementById('chatHistory');
                var composer = document.getElementById('chatComposer');
                if (empty) empty.style.display = 'flex';
                if (header) header.style.display = 'none';
                if (history) history.style.display = 'none';
                if (composer) composer.style.display = 'none';
            }
        });
    }
    
    if (gradeFilter) {
        gradeFilter.addEventListener('change', function() {
            var selectedGrade = this.value;
            var sectionFilter = document.getElementById('modalSectionFilter');
            if (!sectionFilter) return;
            
            var sections = {};
            modalStudents.forEach(function(student) {
                if (!selectedGrade || String(student.grade) === selectedGrade) {
                    if (student.section) {
                        sections[student.section] = true;
                    }
                }
            });
            
            var sortedSections = Object.keys(sections).sort();
            sectionFilter.innerHTML = '<option value="">All Sections</option>';
            sortedSections.forEach(function(section) {
                var option = document.createElement('option');
                option.value = section;
                option.textContent = 'Section ' + section;
                sectionFilter.appendChild(option);
            });
            
            filterStudents();
        });
    }
    
    if (sectionFilter) {
        sectionFilter.addEventListener('change', function() {
            filterStudents();
        });
    }
    
    if (sendBtn) {
        sendBtn.addEventListener('click', sendModalMessage);
    }
    
    if (clearBtn) {
        clearBtn.addEventListener('click', function() {
            var msgContent = document.getElementById('modalMessageContent');
            if (msgContent) msgContent.value = '';
            updateModalCharCount();
            updateModalPreview();
        });
    }
    
    if (messageContent) {
        messageContent.addEventListener('input', function() {
            // Auto-resize
            this.style.height = 'auto';
            this.style.height = Math.min(this.scrollHeight, 96) + 'px';
            updateModalCharCount();
            updateModalPreview();
        });
        messageContent.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!sendBtn.disabled) sendModalMessage();
            } else if (e.ctrlKey && e.key === 'Enter') {
                e.preventDefault();
                sendModalMessage();
            }
        });
    }
    
    if (closeBtn) {
        closeBtn.addEventListener('click', function(e) {
            e.preventDefault();
            closeManualMessageModal();
        });
    }
    
    if (closeFooterBtn) {
        closeFooterBtn.addEventListener('click', function(e) {
            e.preventDefault();
            closeManualMessageModal();
        });
    }
    
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
            var modalElement = document.getElementById('manualMessageModal');
            if (modalElement && modalElement.style.display === 'block') {
                closeManualMessageModal();
            }
        }
    });
    
    document.addEventListener('click', function(e) {
        var modalElement = document.getElementById('manualMessageModal');
        if (modalElement && modalElement.style.display === 'block') {
            if (e.target === modalElement) {
                closeManualMessageModal();
            }
        }
    });
    // Attachment handlers for Telegram-style composer
    setupAttachmentHandlers();
    setupMessageFilters();
}

function searchModalStudents(query) {
    filterStudents();
}

async function sendModalMessage() {
    if (modalIsSending) return;
    if (!modalSelectedStudent) {
        showSettingsNotification('Please select a student first.', 'warning');
        return;
    }

    var messageContent = document.getElementById('modalMessageContent');
    var message = messageContent ? messageContent.value.trim() : '';
    var hasAttachment = !!currentAttachment;
    
    if (!message && !hasAttachment) {
        showSettingsNotification('Please type a message or add an attachment.', 'warning');
        if (messageContent) messageContent.focus();
        return;
    }

    var student = modalSelectedStudent;
    if (!studentHasTelegram(student)) {
        showSettingsNotification('Guardian link required before sending messages.', 'warning');
        return;
    }

    var fullName = generateModalFullName(student.first_name, student.middle_name, student.last_name);
    // For Teacher Messages workspace, skip confirm dialog to keep chat flow natural; keep confirm for modal context
    var isTeacherWorkspace = !!document.getElementById('teacherMessagesWorkspace');
    if (!isTeacherWorkspace) {
        var confirmed = false;
        if (window.ModalUI) {
            confirmed = await window.ModalUI.confirm({
                title: 'Send Message',
                message: 'Send this message to ' + fullName + '?',
                details: [
                    { label: 'Recipient', value: fullName },
                    { label: 'Message', value: message || '(attachment only)' }
                ],
                confirmLabel: 'Send',
                confirmIcon: 'bi-send',
                cancelLabel: 'Cancel',
                backdropDismiss: false
            });
        } else {
            confirmed = window.confirm('Send this message to ' + fullName + '?\n\n"' + message + '"');
        }
        if (!confirmed) return;
    }

    modalIsSending = true;
    var sendBtn = document.getElementById('modalSendBtn');
    var originalBtnHTML = sendBtn ? sendBtn.innerHTML : '';
    if (sendBtn) {
        sendBtn.disabled = true;
        // Preserve icon-only for new composer, text for modal
        if (sendBtn.classList.contains('composer-send-btn')) {
            sendBtn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:14px;height:14px;"></span>';
        } else {
            sendBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Sending...';
        }
    }

    var hasAttachmentToSend = !!currentAttachment;
    var attachmentForBubble = currentAttachment ? Object.assign({}, currentAttachment) : null;
    var fetchOptions = {
        method: 'POST',
        credentials: 'include'
    };
    var _ids = resolveMessageIds(student);
    var _guardianId = _ids.guardianId || 0;
    var _studentDbId = _ids.studentDbId || 0;
    if (!_studentDbId && !_guardianId) {
        modalIsSending = false;
        if (sendBtn) { sendBtn.disabled = false; sendBtn.innerHTML = originalBtnHTML || '<i class="bi bi-send-fill"></i>'; if (typeof updateModalSendButton==='function') updateModalSendButton(); }
        showSettingsNotification('Conversation ID missing. Refresh the list and select the student again.', 'warning');
        return;
    }
    if (hasAttachmentToSend) {
        var formData = new FormData();
        if (_studentDbId) { formData.append('student_id', _studentDbId); formData.append('student_db_id', _studentDbId); }
        if (_guardianId) formData.append('guardian_id', _guardianId);
        formData.append('message', message);
        // Append file with field name 'attachment' as expected by backend
        formData.append('attachment', currentAttachment.file, currentAttachment.name);
        fetchOptions.body = formData;
        // Let browser set Content-Type with boundary
    } else {
        var data = { message: message };
            if (_studentDbId) { data.student_id = _studentDbId; data.student_db_id = _studentDbId; }
            if (_guardianId) data.guardian_id = _guardianId;
        fetchOptions.headers = { 'Content-Type': 'application/json' };
        fetchOptions.body = JSON.stringify(data);
    }

    fetch(APP.BACKEND + 'messaging_api.php?action=send', fetchOptions)
    .then(function(response) {
        return response.json();
    })
    .then(function(result) {
        modalIsSending = false;
        if (sendBtn) {
            sendBtn.disabled = false;
            if (sendBtn.classList.contains('composer-send-btn')) {
                sendBtn.innerHTML = '<i class="bi bi-send-fill"></i>';
            } else {
                sendBtn.innerHTML = '<i class="bi bi-send me-1"></i> Send Telegram';
            }
            updateModalSendButton();
        }

        if (result.success) {
            var successMsg = 'Message sent successfully.';
            if (hasAttachmentToSend && message) successMsg = 'Message with attachment sent.';
            else if (hasAttachmentToSend) successMsg = (attachmentForBubble.type === 'image' ? 'Image' : 'Video') + ' sent successfully.';
            showSettingsNotification(successMsg, 'success');
            if (messageContent) {
                messageContent.value = '';
                messageContent.style.height = 'auto';
            }
            if (hasAttachmentToSend) {
                clearAttachment();
            }
            updateModalCharCount();
            updateModalPreview();
            // Telegram-style: append bubble and keep chat open
            if (isTeacherWorkspace) {
                // Prefer server-returned attachment info if available, otherwise use local
                var serverData = result.data || {};
                var bubbleAttachment = null;
                if (hasAttachmentToSend) {
                    bubbleAttachment = {
                        type: attachmentForBubble.type,
                        url: serverData.attachment_url || attachmentForBubble.url || '',
                        name: attachmentForBubble.name
                    };
                    // If server returned url is relative, make it absolute for preview
                    if (bubbleAttachment.url && !bubbleAttachment.url.startsWith('http') && !bubbleAttachment.url.startsWith('/')) {
                        var base = (typeof APP !== 'undefined' && APP.BASE_PATH) ? APP.BASE_PATH : '';
                        bubbleAttachment.url = base + bubbleAttachment.url;
                    }
                }
                appendTeacherBubble(message, bubbleAttachment);
                if (messageContent) {
                    window.setTimeout(function() {
                        messageContent.focus({ preventScroll: true });
                    }, 0);
                }
            } else {
                setTimeout(function() {
                    closeManualMessageModal();
                }, 1500);
            }
        } else {
            showSettingsNotification(result.message || 'Failed to send message.', 'error');
            // Keep attachment for retry
        }
    })
    .catch(function(error) {
        console.error(' Error sending message:', error);
        modalIsSending = false;
        sendBtn.disabled = false;
        sendBtn.innerHTML = '<i class="bi bi-send me-1"></i> Send Telegram';
        showSettingsNotification(' Error: ' + error.message, 'error');
    });
}

function getModalInitials(firstName, lastName) {
    var initials = '';
    if (firstName) initials += firstName.charAt(0);
    if (lastName) initials += lastName.charAt(0);
    return initials.toUpperCase() || 'U';
}

function generateModalFullName(firstName, middleName, lastName) {
    if (typeof window.getFullName === 'function') {
        return window.getFullName({ first_name: firstName, middle_name: middleName, last_name: lastName });
    }
    var name = firstName || '';
    if (middleName) name += ' ' + middleName;
    if (lastName) name += ' ' + lastName;
    return name.trim() || 'Unknown';
}
function formatFileSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
function clearAttachment() {
    currentAttachment = null;
    var preview = document.getElementById('attachmentPreview');
    var imgPrev = document.getElementById('attachmentImagePreview');
    var vidPrev = document.getElementById('attachmentVideoPreview');
    var fileIcon = document.getElementById('attachmentFileIcon');
    var nameEl = document.getElementById('attachmentName');
    var sizeEl = document.getElementById('attachmentSize');
    var imgInput = document.getElementById('attachmentImageInput');
    var vidInput = document.getElementById('attachmentVideoInput');
    if (preview) preview.style.display = 'none';
    if (imgPrev) { imgPrev.style.display = 'none'; imgPrev.src = ''; }
    if (vidPrev) { vidPrev.style.display = 'none'; vidPrev.src = ''; if (vidPrev.src) URL.revokeObjectURL(vidPrev.src); }
    if (fileIcon) fileIcon.style.display = 'none';
    if (nameEl) nameEl.textContent = '';
    if (sizeEl) sizeEl.textContent = '';
    if (imgInput) imgInput.value = '';
    if (vidInput) vidInput.value = '';
    updateModalSendButton();
}
function handleAttachmentFile(file, type) {
    if (!file) return;
    var allowedImages = ['image/jpeg','image/jpg','image/png','image/webp','image/gif'];
    var allowedVideos = ['video/mp4','video/webm','video/quicktime'];
    var ext = file.name.split('.').pop().toLowerCase();
    var allowedExtImages = ['jpg','jpeg','png','webp','gif'];
    var allowedExtVideos = ['mp4','webm','mov'];
    var isImage = allowedImages.indexOf(file.type) !== -1 || allowedExtImages.indexOf(ext) !== -1;
    var isVideo = allowedVideos.indexOf(file.type) !== -1 || allowedExtVideos.indexOf(ext) !== -1;
    if (type === 'image' && !isImage) {
        showSettingsNotification('Unsupported image type. Use JPG, PNG, WEBP, or GIF.', 'error');
        return;
    }
    if (type === 'video' && !isVideo) {
        showSettingsNotification('Unsupported video type. Use MP4, WEBM, or MOV.', 'error');
        return;
    }
    var maxImage = 5 * 1024 * 1024;
    var maxVideo = 20 * 1024 * 1024;
    var max = isImage ? maxImage : maxVideo;
    if (file.size > max) {
        showSettingsNotification('File is too large. Max ' + (isImage ? '5MB' : '20MB') + '.', 'error');
        return;
    }
    // Block executables
    var blocked = ['php','exe','js','html','htm','sh','bat','cmd','ps1'];
    if (blocked.indexOf(ext) !== -1) {
        showSettingsNotification('Unsupported file type.', 'error');
        return;
    }
    currentAttachment = {
        file: file,
        type: isImage ? 'image' : 'video',
        name: file.name,
        size: file.size,
        mime: file.type
    };
    var preview = document.getElementById('attachmentPreview');
    var imgPrev = document.getElementById('attachmentImagePreview');
    var vidPrev = document.getElementById('attachmentVideoPreview');
    var nameEl = document.getElementById('attachmentName');
    var sizeEl = document.getElementById('attachmentSize');
    if (preview) preview.style.display = 'flex';
    if (nameEl) nameEl.textContent = file.name;
    if (sizeEl) sizeEl.textContent = formatFileSize(file.size);
    if (isImage) {
        if (imgPrev) {
            imgPrev.style.display = 'block';
            imgPrev.src = URL.createObjectURL(file);
        }
        if (vidPrev) vidPrev.style.display = 'none';
    } else {
        if (vidPrev) {
            vidPrev.style.display = 'block';
            vidPrev.src = URL.createObjectURL(file);
        }
        if (imgPrev) imgPrev.style.display = 'none';
    }
    // Hide menu
    var menu = document.getElementById('attachmentMenu');
    if (menu) menu.style.display = 'none';
    updateModalSendButton();
}
function setupAttachmentHandlers() {
    var attachBtn = document.getElementById('composerAttachBtn');
    var menu = document.getElementById('attachmentMenu');
    var imgInput = document.getElementById('attachmentImageInput');
    var vidInput = document.getElementById('attachmentVideoInput');
    var removeBtn = document.getElementById('removeAttachmentBtn');
    if (attachBtn && menu) {
        // Avoid double binding
        if (!attachBtn._attachmentBound) {
            attachBtn.addEventListener('click', function(e){
                e.stopPropagation();
                menu.style.display = menu.style.display === 'none' || menu.style.display === '' ? 'flex' : 'none';
            });
            attachBtn._attachmentBound = true;
        }
    }
    // Menu options
    var imgOpt = document.querySelector('.attachment-option[data-type="image"]');
    var vidOpt = document.querySelector('.attachment-option[data-type="video"]');
    if (imgOpt && !imgOpt._bound) {
        imgOpt.addEventListener('click', function(e){
            e.stopPropagation();
            if (imgInput) imgInput.click();
            if (menu) menu.style.display = 'none';
        });
        imgOpt._bound = true;
    }
    if (vidOpt && !vidOpt._bound) {
        vidOpt.addEventListener('click', function(e){
            e.stopPropagation();
            if (vidInput) vidInput.click();
            if (menu) menu.style.display = 'none';
        });
        vidOpt._bound = true;
    }
    if (imgInput && !imgInput._bound) {
        imgInput.addEventListener('change', function(){
            if (this.files && this.files[0]) {
                handleAttachmentFile(this.files[0], 'image');
                this.value = '';
            }
        });
        imgInput._bound = true;
    }
    if (vidInput && !vidInput._bound) {
        vidInput.addEventListener('change', function(){
            if (this.files && this.files[0]) {
                handleAttachmentFile(this.files[0], 'video');
                this.value = '';
            }
        });
        vidInput._bound = true;
    }
    if (removeBtn && !removeBtn._bound) {
        removeBtn.addEventListener('click', function(e){ 
            e.stopPropagation();
            clearAttachment(); 
        });
        removeBtn._bound = true;
    }
    // Close menu when clicking outside
    if (!document._attachmentDocBound) {
        document.addEventListener('click', function(e){
            var m = document.getElementById('attachmentMenu');
            var b = document.getElementById('composerAttachBtn');
            if (!m || !b) return;
            if (m.style.display !== 'none' && !m.contains(e.target) && !b.contains(e.target)) {
                m.style.display = 'none';
            }
        });
        document._attachmentDocBound = true;
    }
}

// ============================================
// SETUP MESSAGES WORKSPACE EVENTS
// ============================================
function setupMessagesWorkspaceEvents() {
    setupAttachmentHandlers();
    setupMessageFilters();
    
    // Wire up composer Enter key & auto-resize
    var messageContent = document.getElementById('modalMessageContent');
    var sendBtn = document.getElementById('modalSendBtn');
    if (messageContent && !messageContent._workspaceEventsBound) {
        messageContent.addEventListener('input', function() {
            this.style.height = 'auto';
            this.style.height = Math.min(this.scrollHeight, 120) + 'px';
            updateModalCharCount();
            updateModalPreview();
            updateModalSendButton();
        });
        messageContent.addEventListener('focus', function() {
            var history = document.getElementById('chatHistory');
            if (!history) return;
            window.setTimeout(function() {
                history.scrollTop = history.scrollHeight;
            }, 120);
            window.setTimeout(function() {
                history.scrollTop = history.scrollHeight;
            }, 300);
        });
        messageContent.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (sendBtn && !sendBtn.disabled) {
                    sendModalMessage();
                } else if (modalSelectedStudent && !studentHasTelegram(modalSelectedStudent)) {
                    showSettingsNotification('Guardian account is not linked yet. Messages and attachments cannot be sent until the guardian completes account linking.', 'warning');
                }
            } else if (e.ctrlKey && e.key === 'Enter') {
                e.preventDefault();
                if (sendBtn && !sendBtn.disabled) {
                    sendModalMessage();
                } else if (modalSelectedStudent && !studentHasTelegram(modalSelectedStudent)) {
                    showSettingsNotification('Guardian account is not linked yet. Messages and attachments cannot be sent until the guardian completes account linking.', 'warning');
                }
            }
        });
        messageContent._workspaceEventsBound = true;
    }
    
    // Wire up search clear button
    var searchInput = document.getElementById('modalStudentSearch');
    var searchClearBtn = document.getElementById('searchClearBtn');
    if (searchInput && !searchInput._workspaceSearchBound) {
        searchInput.addEventListener('input', function() {
            var hasValue = this.value.trim().length > 0;
            if (searchClearBtn) searchClearBtn.style.display = hasValue ? 'flex' : 'none';
            clearTimeout(modalSearchTimeout);
            modalSearchTimeout = setTimeout(function() {
                filterStudents();
            }, 300);
        });
        searchInput._workspaceSearchBound = true;
    }
    if (searchClearBtn && !searchClearBtn._workspaceClearBound) {
        searchClearBtn.addEventListener('click', function() {
            if (searchInput) {
                searchInput.value = '';
                searchInput.focus();
                this.style.display = 'none';
                filterStudents();
            }
        });
        searchClearBtn._workspaceClearBound = true;
    }
    
    // Mobile back button
    var backBtn = document.getElementById('chatBackBtn');
    if (backBtn && !backBtn._workspaceBackBound) {
        backBtn.addEventListener('click', function() {
            var workspace = document.getElementById('teacherMessagesWorkspace');
            if (workspace) workspace.classList.remove('mobile-chat-open');
            if (!modalSelectedStudent) {
                var empty = document.getElementById('chatEmptyState');
                var header = document.getElementById('chatHeader');
                var history = document.getElementById('chatHistory');
                var composer = document.getElementById('chatComposer');
                var banner = document.getElementById('pendingLinkBanner');
                if (empty) empty.style.display = 'flex';
                if (header) header.style.display = 'none';
                if (history) history.style.display = 'none';
                if (composer) composer.style.display = 'none';
                if (banner) banner.style.display = 'none';
            }
        });
        backBtn._workspaceBackBound = true;
    }
    
    // Refresh button
    var refreshBtn = document.getElementById('refreshStudentsBtn');
    if (refreshBtn && !refreshBtn._workspaceRefreshBound) {
        refreshBtn.addEventListener('click', function() {
            loadModalStudents();
        });
        refreshBtn._workspaceRefreshBound = true;
    }
}

// ============================================
// EXPOSE GLOBALLY
// ============================================
window.openManualMessageModal = openManualMessageModal;
window.closeManualMessageModal = closeManualMessageModal;
window.loadModalStudents = loadModalStudents;
window.populateSectionFilter = populateSectionFilter;
window.renderModalStudentList = renderModalStudentList;
window.selectModalStudent = selectModalStudent;
window.filterStudents = filterStudents;
window.updateModalStudentCount = updateModalStudentCount;
window.updateModalRecipient = updateModalRecipient;
window.updateModalSendButton = updateModalSendButton;
window.updateModalCharCount = updateModalCharCount;
window.updateModalPreview = updateModalPreview;
window.setupModalEvents = setupModalEvents;
window.searchModalStudents = searchModalStudents;
window.sendModalMessage = sendModalMessage;
window.getModalInitials = getModalInitials;
window.generateModalFullName = generateModalFullName;
window.studentHasTelegram = studentHasTelegram;
window.getTelegramId = getTelegramId;
window.resetMessagesUI = resetMessagesUI;
window.setupAttachmentHandlers = setupAttachmentHandlers;
window.setupMessagesWorkspaceEvents = setupMessagesWorkspaceEvents;
window.updatePendingLinkBanner = updatePendingLinkBanner;
window.refreshStudentsSilently = refreshStudentsSilently;

// ---- Admin Unsend for Everyone (Messenger-style) ----
window.showUnsendConfirm = function(messageId, conversationId) {
    var convId = String(conversationId || '');
    if (window.ModalUI) window.ModalUI.close('unsendConfirmModal');

    window.ModalUI.open({
        id: 'unsendConfirmModal',
        type: 'danger',
        title: 'Unsend for everyone?',
        status: 'Affects both participants',
        message: 'Unsend this message for everyone in this conversation?',
        note: 'The message will be replaced with "You unsent a message." for both participants. This cannot recall a message already delivered to Telegram.',
        backdropDismiss: false,
        actions: [
            { label: 'Cancel', variant: 'secondary', value: false },
            {
                label: 'Unsend for Everyone',
                variant: 'danger',
                icon: 'bi-slash-circle',
                autofocus: true,
                busyLabel: 'Unsending…',
                onClick: function () { return window.unsendMessage(messageId, convId); }
            }
        ]
    });
};

window.unsendMessage = function(messageId, conversationId) {
    var body = { message_id: Number(messageId) };
    if (conversationId !== '' && conversationId != null) body.conversation_id = conversationId;

    return fetch(APP.BACKEND + 'messaging_api.php?action=unsend', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    }).then(function(r){ return r.json().then(function(d){ return { status: r.status, data: d }; }); })
      .then(function(res){
        if (res && res.data && res.data.success) {
            if (typeof window.showToast === 'function') window.showToast('Message unsent.', 'success');
            if (window.ModalUI) {
                window.ModalUI.success({
                    id: 'unsendResultModal',
                    title: 'Message Unsent',
                    status: 'Removed for both participants',
                    message: 'The message now shows "You unsent a message." for both participants.',
                    note: 'A message already delivered to Telegram may still be visible there.',
                    actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }]
                });
            }
            // update conversation immediately + preserve state across refresh
            if (typeof loadChatHistoryForStudent === 'function' && typeof modalSelectedStudent !== 'undefined') loadChatHistoryForStudent(modalSelectedStudent);
            return true;
        }

        var detail = (res && res.data && res.data.message) || 'Unsend failed.';
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'unsendResultModal',
                title: 'Unsend Failed',
                status: 'Message not removed',
                message: detail,
                note: 'The message is still visible in the conversation. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        } else if (typeof window.showToast === 'function') {
            window.showToast(detail, 'error');
        }
        return true;
      }).catch(function(e){
        if (window.ModalUI) {
            window.ModalUI.error({
                id: 'unsendResultModal',
                title: 'Unsend Failed',
                status: 'Message not removed',
                message: (e && e.message) ? e.message : 'Unsend failed.',
                note: 'The message is still visible in the conversation. Check your connection and try again.',
                actions: [{ label: 'Close', variant: 'primary', value: false, autofocus: true }]
            });
        } else if (typeof window.showToast === 'function') {
            window.showToast('Unsend failed.', 'error');
        }
        return true;
      });
};

console.log(' telegram.js loaded (msgfix 20261107, cache-bust safe IDs)');