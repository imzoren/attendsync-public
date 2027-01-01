// ============================================
// ATTENDANCE FILTERS MODULE - FIXED
// Uses attendance_api.php for grades/sections (no status filter)
// ============================================

// ============================================
// SF4 DISPLAY MODE HANDLER
// ============================================

function initSF4DisplayMode() {
    const modeSelect = document.getElementById('sf4DisplayMode');
    if (!modeSelect) {
        console.warn(' sf4DisplayMode not found, will retry...');
        setTimeout(function() {
            const retrySelect = document.getElementById('sf4DisplayMode');
            if (retrySelect) {
                console.log(' sf4DisplayMode found on retry');
                attachSF4ModeListener(retrySelect);
            }
        }, 500);
        return;
    }
    
    console.log(' sf4DisplayMode found, attaching listener');
    attachSF4ModeListener(modeSelect);
}

function attachSF4ModeListener(modeSelect) {
    const newSelect = modeSelect.cloneNode(true);
    modeSelect.parentNode.replaceChild(newSelect, modeSelect);
    
    newSelect.addEventListener('change', function(e) {
        const mode = this.value;
        console.log(' SF4 Display Mode changed to:', mode);
        if (typeof AttendanceState !== 'undefined' && typeof AttendanceState.clearSF4Cache === 'function') {
            AttendanceState.clearSF4Cache();
        }
        const container = document.getElementById('sf4ContentArea');
        if (container) {
            container.innerHTML = `
                <div class="text-center py-5">
                    <div class="spinner-border text-primary" role="status">
                        <span class="visually-hidden">Loading...</span>
                    </div>
                    <p class="text-muted mt-2">Loading ${mode === 'all' ? 'All Classes' : 'Learner Status'} Report...</p>
                </div>
            `;
        }
        if (typeof loadSF4Data === 'function') {
            loadSF4Data();
        }
    });
    
    console.log(' SF4 Display Mode listener attached');
}

function handleSF4DisplayModeChange() {
    console.log(' SF4 display mode changed (legacy handler)');
    if (typeof AttendanceState !== 'undefined' && typeof AttendanceState.clearSF4Cache === 'function') {
        AttendanceState.clearSF4Cache();
    }
    if (typeof loadSF4Data === 'function') {
        loadSF4Data();
    }
}

// setupAttendanceEventListeners: canonical implementation lives in js/attendance/attendance.js (single owner).
// This dead duplicate previously shadowed nothing but risked divergent filter behaviour.

// ============================================
// DATA LOADING - GRADES (FIXED)
// Uses attendance_api.php (no status filter)
// ============================================

function loadGrades() {
    console.log(' Loading grades from attendance_api.php...');
    
    const gradeFilter = document.getElementById('gradeFilter');
    if (!gradeFilter) {
        console.error(' gradeFilter element not found!');
        return;
    }
    
    gradeFilter.innerHTML = '<option value="">Loading grades...</option>';
    
    //  FIX: Use attendance_api.php (now fixed to show all grades)
    fetch(APP.BACKEND + 'attendance_api.php?action=get_grades')
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            console.log(' Grades received:', data);
            
            if (data.success && data.data && data.data.length > 0) {
                // Extract grade numbers from the response
                const grades = data.data.map(item => {
                    // Handle both formats: {grade: 7} or just the number
                    return item.grade || item;
                });
                
                // Sort and remove duplicates
                const sortedGrades = [...new Set(grades)].sort((a, b) => a - b);
                
                gradeFilter.innerHTML = '<option value="">Select Grade</option>';
                sortedGrades.forEach(grade => {
                    const option = document.createElement('option');
                    option.value = grade;
                    option.textContent = 'Grade ' + grade;
                    gradeFilter.appendChild(option);
                });
                
                // Auto-select first grade
                const firstGrade = sortedGrades[0];
                if (firstGrade) {
                    gradeFilter.value = firstGrade;
                    console.log(' Auto-selected first grade:', firstGrade);
                    loadSections(firstGrade);
                } else {
                    gradeFilter.innerHTML = '<option value="">No grades found</option>';
                    if (typeof showNotification === 'function') {
                        showNotification('No grades found in the database.', 'info');
                    }
                    if (typeof showNoDataMessage === 'function') {
                        showNoDataMessage('No grades found. Please add students first.');
                    }
                }
            } else {
                gradeFilter.innerHTML = '<option value="">No grades found</option>';
                if (typeof showNotification === 'function') {
                    showNotification('No grades found in the database.', 'info');
                }
                if (typeof showNoDataMessage === 'function') {
                    showNoDataMessage('No grades found. Please add students first.');
                }
            }
        })
        .catch(error => {
            console.error(' Error loading grades:', error);
            gradeFilter.innerHTML = '<option value="">Error loading grades</option>';
            if (typeof showNotification === 'function') {
                showNotification('Error loading grades: ' + error.message, 'danger');
            }
        });
}

// ============================================
// LOAD SECTIONS (FIXED)
// Uses attendance_api.php (no status filter)
// ============================================

function loadSections(grade) {
    const sectionFilter = document.getElementById('sectionFilter');
    if (!sectionFilter) {
        console.error(' sectionFilter element not found!');
        return;
    }
    
    if (!grade) {
        grade = document.getElementById('gradeFilter')?.value;
    }
    
    if (!grade || grade === '' || grade === 'Select Grade' || grade === 'Loading grades...') {
        sectionFilter.innerHTML = '<option value="">Select grade first</option>';
        if (typeof showNoDataMessage === 'function') {
            showNoDataMessage('Please select a grade first.');
        }
        return;
    }
    
    console.log(' Loading sections for grade:', grade);
    sectionFilter.innerHTML = '<option value="">Loading sections...</option>';
    
    //  FIX: Use attendance_api.php (now fixed to show all sections)
    fetch(APP.BACKEND + `attendance_api.php?action=get_sections&grade=${grade}`)
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            console.log(' Sections received:', data);
            
            if (data.success && data.data && data.data.length > 0) {
                // Extract section names from the response
                const sections = data.data.map(item => {
                    return item.section || item;
                });
                
                // Sort sections naturally (numbers first, then letters)
                const sortedSections = sections.sort((a, b) => {
                    const aNum = parseInt(a);
                    const bNum = parseInt(b);
                    if (!isNaN(aNum) && !isNaN(bNum)) {
                        return aNum - bNum;
                    }
                    return a.localeCompare(b);
                });
                
                sectionFilter.innerHTML = '<option value="">Select Section</option>';
                sortedSections.forEach(section => {
                    const option = document.createElement('option');
                    option.value = section;
                    option.textContent = section;
                    sectionFilter.appendChild(option);
                });
                
                // Auto-select first section
                const firstSection = sortedSections[0];
                if (firstSection) {
                    sectionFilter.value = firstSection;
                    console.log(' Auto-selected section:', firstSection);
                    
                    const currentGrade = document.getElementById('gradeFilter')?.value;
                    console.log(' Current grade for refresh:', currentGrade);
                    
                    if (currentGrade && currentGrade !== '' && currentGrade !== 'Select Grade' && currentGrade !== 'Loading grades...') {
                        console.log(' Calling refreshAttendance() with grade:', currentGrade, 'section:', firstSection);
                        if (typeof refreshAttendance === 'function') {
                            refreshAttendance();
                        }
                    } else {
                        console.warn(' No valid grade selected, skipping refresh');
                        if (typeof showNoDataMessage === 'function') {
                            showNoDataMessage('Please select a grade first.');
                        }
                    }
                } else {
                    sectionFilter.innerHTML = '<option value="">No sections found</option>';
                    if (typeof showNoDataMessage === 'function') {
                        showNoDataMessage('No sections found for Grade ' + grade);
                    }
                }
            } else {
                sectionFilter.innerHTML = '<option value="">No sections found</option>';
                if (typeof showNoDataMessage === 'function') {
                    showNoDataMessage('No sections found for Grade ' + grade);
                }
            }
        })
        .catch(error => {
            console.error(' Error loading sections:', error);
            sectionFilter.innerHTML = '<option value="">Error loading sections</option>';
            if (typeof showNotification === 'function') {
                showNotification('Error loading sections: ' + error.message, 'danger');
            }
        });
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.loadGrades = loadGrades;
window.loadSections = loadSections;
window.setupAttendanceEventListeners = function () {
    // Delegation shim  canonical implementation lives in attendance.js
    // (which loads after this file, so we must resolve it late).
    if (typeof window.setupAttendanceEventListenersCanonical === 'function') {
        window.setupAttendanceEventListenersCanonical();
    }
};
window.initSF4DisplayMode = initSF4DisplayMode;
window.attachSF4ModeListener = attachSF4ModeListener;
window.handleSF4DisplayModeChange = handleSF4DisplayModeChange;