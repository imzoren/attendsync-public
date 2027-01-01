// ============================================
// USERS TEACHER ASSIGNMENT MODULE
// ============================================

function loadGradesForAssignment() {
    const gradeSelect = document.getElementById('userGrade');
    if (!gradeSelect) return;
    
    // Teacher registration must NOT depend on student records
    // Use static school grades 7-12
    const staticGrades = ['7','8','9','10','11','12'];
    gradeSelect.innerHTML = '<option value="">Select Grade</option>';
    staticGrades.forEach(grade => {
        const option = document.createElement('option');
        option.value = grade;
        option.textContent = 'Grade ' + grade;
        gradeSelect.appendChild(option);
    });
}

function loadSectionsForAssignment(grade) {
    const sectionInput = document.getElementById('userSection');
    const datalist = document.getElementById('sectionSuggestions');
    if (!sectionInput || !datalist) return;
    
    if (!grade || grade === '') {
        sectionInput.placeholder = 'Select grade first';
        sectionInput.value = '';
        datalist.innerHTML = '';
        return;
    }
    
    sectionInput.placeholder = 'Select or enter section';
    datalist.innerHTML = '';
    
    // Load suggestions from existing students if available (optional, not required for creation)
    fetch(APP.BACKEND + `attendance_api.php?action=get_sections&grade=${grade}`, { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (data.success && data.data && data.data.length > 0) {
                const sortedSections = data.data.sort((a, b) => {
                    const aNum = parseInt(a);
                    const bNum = parseInt(b);
                    if (!isNaN(aNum) && !isNaN(bNum)) {
                        return aNum - bNum;
                    }
                    return a.localeCompare(b);
                });
                sortedSections.forEach(section => {
                    const option = document.createElement('option');
                    option.value = section;
                    datalist.appendChild(option);
                });
            }
            // If no sections, keep datalist empty  input still allows free text (e.g., Academic, Bonifacio)
        })
        .catch(error => {
            console.error('Error loading sections:', error);
            // Keep input usable even if API fails
        });
}

function checkAssignment() {
    const role = document.getElementById('userRole');
    const grade = document.getElementById('userGrade');
    const section = document.getElementById('userSection');
    const warningEl = document.getElementById('assignmentWarning');
    const warningText = document.getElementById('assignmentWarningText');
    const saveBtn = document.getElementById('saveUserBtn');
    
    if (!role || !grade || !section || role.value !== 'Teacher') {
        if (warningEl) warningEl.style.display = 'none';
        if (saveBtn) saveBtn.disabled = false;
        return;
    }
    
    const gradeVal = grade.value;
    const sectionVal = section.value;
    
    if (!gradeVal || !sectionVal) {
        if (warningEl) warningEl.style.display = 'none';
        if (saveBtn) saveBtn.disabled = false;
        return;
    }
    
    fetch(APP.BACKEND + `user_api.php?action=check_assignment&grade=${encodeURIComponent(gradeVal)}&section=${encodeURIComponent(sectionVal)}`, { credentials: 'include' })
        .then(response => response.json())
        .then(data => {
            if (data.exists) {
                warningText.textContent = `This grade and section is already assigned to: ${data.teacher_name}`;
                warningEl.style.display = 'block';
                saveBtn.disabled = true;
            } else {
                warningEl.style.display = 'none';
                saveBtn.disabled = false;
            }
        })
        .catch(error => {
            console.error('Error checking assignment:', error);
            warningEl.style.display = 'none';
            saveBtn.disabled = false;
        });
}

// Expose globally
window.loadGradesForAssignment = loadGradesForAssignment;
window.loadSectionsForAssignment = loadSectionsForAssignment;
window.checkAssignment = checkAssignment;