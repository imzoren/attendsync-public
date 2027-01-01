// ============================================
// ATTENDSYNC STUDENT FILTERS MODULE
// ============================================

var allGrades = [];
var allSections = [];
var gradeSectionMap = {};

// ============================================
// LOAD FILTERS DATA
// ============================================

function loadFiltersData() {
    console.log('[FILTERS] Loading filter data...');
    
    fetch(APP.BACKEND + 'students.php?limit=1000')
        .then(response => {
            console.log('[FILTERS] Students response status:', response.status);
            return response.json();
        })
        .then(data => {
            console.log('[FILTERS] Students data for filters:', data);
            
            if (data.success && data.data && data.data.length > 0) {
                const gradeMap = {};
                const sectionsSet = new Set();
                const gradesSet = new Set();
                
                data.data.forEach(student => {
                    const grade = student.grade;
                    const section = student.section;
                    
                    if (grade && grade !== '') {
                        const gradeStr = String(grade);
                        gradesSet.add(gradeStr);
                        if (!gradeMap[gradeStr]) {
                            gradeMap[gradeStr] = new Set();
                        }
                        if (section && section !== '') {
                            gradeMap[gradeStr].add(section);
                            sectionsSet.add(section);
                        }
                    }
                });
                
                allGrades = Array.from(gradesSet).sort((a, b) => Number(a) - Number(b));
                allSections = Array.from(sectionsSet).sort();
                
                gradeSectionMap = {};
                Object.keys(gradeMap).forEach(grade => {
                    gradeSectionMap[grade] = Array.from(gradeMap[grade]).sort();
                });
                
                console.log('[FILTERS] Grades loaded:', allGrades);
                console.log('[FILTERS] Sections loaded:', allSections);
                console.log('[FILTERS] Grade-Section Map:', gradeSectionMap);
                
                populateGradeFilter();
                
                const gradeFilter = document.getElementById('gradeFilter');
                const selectedGrade = gradeFilter ? gradeFilter.value : '';
                populateStudentSectionFilter(selectedGrade);
                populateBulkSectionSelect(selectedGrade);
                
                populateStatusFilter();
                
            } else {
                console.warn('[FILTERS] No data found, using fallback');
                useFallbackData();
            }
        })
        .catch(error => {
            console.error('[FILTERS] Error loading filter data:', error);
            useFallbackData();
        });
}

// ============================================
// FALLBACK DATA
// ============================================

function useFallbackData() {
    console.log('[FILTERS] Using fallback filter data');
    allGrades = ['7', '8', '9', '10', '11', '12'];
    allSections = ['A', 'B', 'C', 'D'];
    gradeSectionMap = {
        '7': ['A', 'B'],
        '8': ['A', 'B'],
        '9': ['A', 'B'],
        '10': ['A', 'B'],
        '11': ['A', 'B'],
        '12': ['A', 'B']
    };
    populateGradeFilter();
    const gradeFilter = document.getElementById('gradeFilter');
    const selectedGrade = gradeFilter ? gradeFilter.value : '';
    populateStudentSectionFilter(selectedGrade);
    populateBulkSectionSelect(selectedGrade);
    populateStatusFilter();
}

// ============================================
// POPULATE GRADE FILTER
// ============================================

function populateGradeFilter() {
    console.log('[FILTERS] populateGradeFilter called');
    const gradeFilter = document.getElementById('gradeFilter');
    if (!gradeFilter) {
        console.warn('[FILTERS] gradeFilter element not found');
        return;
    }
    
    const currentValue = gradeFilter.value;
    
    gradeFilter.innerHTML = '<option value="">All Grades</option>';
    allGrades.forEach(grade => {
        const option = document.createElement('option');
        option.value = grade;
        option.textContent = `Grade ${grade}`;
        gradeFilter.appendChild(option);
    });
    
    if (currentValue && allGrades.includes(currentValue)) {
        gradeFilter.value = currentValue;
    }
    
    console.log('[FILTERS] Grade filter populated with', allGrades.length, 'grades');
}

// ============================================
// POPULATE STUDENT SECTION FILTER
// ============================================

function populateStudentSectionFilter(grade) {
    try {
        console.log('[FILTERS] >>> populateStudentSectionFilter STARTED with grade:', grade, 'type:', typeof grade);
        
        var sectionFilter = document.getElementById('sectionFilter');
        if (!sectionFilter) {
            console.error('[FILTERS] sectionFilter NOT FOUND');
            return;
        }
        
        console.log('[FILTERS] sectionFilter found, updating...');
        
        var sectionsToShow = [];
        var gradeKey = String(grade);
        
        if (grade && grade !== '' && gradeSectionMap[gradeKey]) {
            sectionsToShow = gradeSectionMap[gradeKey];
            console.log('[FILTERS] Sections for grade ' + grade + ':', sectionsToShow);
        } else {
            sectionsToShow = allSections;
            console.log('[FILTERS] All sections:', sectionsToShow);
        }
        
        sectionFilter.innerHTML = '';
        
        var allOption = document.createElement('option');
        allOption.value = '';
        allOption.textContent = 'All Sections';
        sectionFilter.appendChild(allOption);
        
        if (sectionsToShow && sectionsToShow.length > 0) {
            for (var i = 0; i < sectionsToShow.length; i++) {
                var section = sectionsToShow[i];
                if (section && typeof section === 'string' && section.trim() !== '') {
                    var option = document.createElement('option');
                    option.value = section;
                    option.textContent = section;
                    sectionFilter.appendChild(option);
                    console.log('[FILTERS] Added section:', section);
                }
            }
        }
        
        sectionFilter.value = '';
        console.log('[FILTERS] Section filter updated with ' + (sectionsToShow || []).length + ' sections');
        
    } catch (e) {
        console.error('[FILTERS] ERROR in populateStudentSectionFilter:', e.message);
        console.error('[FILTERS] Stack trace:', e.stack);
    }
}

// ============================================
// POPULATE BULK SECTION SELECT
// ============================================

function populateBulkSectionSelect(grade) {
    console.log('[FILTERS] populateBulkSectionSelect called with grade:', grade);
    
    var bulkSelect = document.getElementById('bulkSectionSelect');
    if (!bulkSelect) {
        console.warn('[FILTERS] bulkSectionSelect not found');
        return;
    }
    
    var sectionsToShow = [];
    var gradeKey = String(grade);
    
    if (grade && grade !== '' && gradeSectionMap[gradeKey]) {
        sectionsToShow = gradeSectionMap[gradeKey];
        console.log('[FILTERS] Bulk sections for grade ' + grade + ':', sectionsToShow);
    } else {
        sectionsToShow = allSections;
        console.log('[FILTERS] All bulk sections:', sectionsToShow);
    }
    
    bulkSelect.innerHTML = '';
    
    var allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = 'Select Section';
    bulkSelect.appendChild(allOption);
    
    if (sectionsToShow && sectionsToShow.length > 0) {
        for (var i = 0; i < sectionsToShow.length; i++) {
            var section = sectionsToShow[i];
            if (section && typeof section === 'string' && section.trim() !== '') {
                var option = document.createElement('option');
                option.value = section;
                option.textContent = section;
                bulkSelect.appendChild(option);
            }
        }
    }
    
    bulkSelect.value = '';
    console.log('[FILTERS] Bulk section select UPDATED');
}

// ============================================
// POPULATE STATUS FILTER
// ============================================

function populateStatusFilter() {
    console.log('[FILTERS] populateStatusFilter called');
    var statusFilter = document.getElementById('statusFilter');
    if (!statusFilter) {
        console.warn('[FILTERS] statusFilter element not found');
        return;
    }
    
    var currentValue = statusFilter.value;
    
    var options = [
        { value: '', label: 'Status: All' },
        { value: 'Active', label: 'Active' },
        { value: 'Inactive', label: 'Inactive' }
    ];
    
    statusFilter.innerHTML = '';
    options.forEach(function(opt) {
        var option = document.createElement('option');
        option.value = opt.value;
        option.textContent = opt.label;
        statusFilter.appendChild(option);
    });
    
    if (currentValue) {
        statusFilter.value = currentValue;
    }
    
    console.log('[FILTERS] Status filter populated');
}

// ============================================
// GET ALL FILTER VALUES
// ============================================

function getFilterValues() {
    return {
        search: document.getElementById('searchInput')?.value || '',
        grade: document.getElementById('gradeFilter')?.value || '',
        section: document.getElementById('sectionFilter')?.value || '',
        telegram: document.getElementById('telegramFilter')?.value || '',
        registration: document.getElementById('registrationFilter')?.value || '',
        status: document.getElementById('statusFilter')?.value || ''
    };
}

// ============================================
// BUILD FILTERED URL
// ============================================

function buildFilteredUrl(filters, page) {
    var params = [];
    
    if (filters.search) params.push('search=' + encodeURIComponent(filters.search));
    if (filters.grade) params.push('grade=' + encodeURIComponent(filters.grade));
    if (filters.section) params.push('section=' + encodeURIComponent(filters.section));
    if (filters.telegram) params.push('telegram=' + encodeURIComponent(filters.telegram));
    if (filters.registration) params.push('registration=' + encodeURIComponent(filters.registration));
    if (filters.status) params.push('status=' + encodeURIComponent(filters.status));
    
    params.push('page=' + (page || 1));
    params.push('limit=' + (window.AttendSync.Students.list.state.itemsPerPage || 10));
    
    return APP.BACKEND + 'students.php?' + params.join('&');
}

// ============================================
// APPLY FILTERS
// ============================================

function applyFilters() {
    var filters = getFilterValues();
    console.log('[FILTERS] Applying filters:', filters);
    if (typeof loadStudents === 'function') {
        loadStudents(1);
    } else {
        console.warn('[FILTERS] loadStudents not available');
    }
}

// ============================================
// INIT FILTERS
// ============================================

function initFilters() {
    console.log('[FILTERS] Initializing filters...');
    
    var filterIds = ['gradeFilter', 'sectionFilter', 'telegramFilter', 'registrationFilter', 'statusFilter'];
    
    filterIds.forEach(function(id) {
        var element = document.getElementById(id);
        if (element) {
            element.removeEventListener('change', element._filterListener);
            element._filterListener = function() {
                console.log('[FILTERS] Filter changed:', id, this.value);
                applyFilters();
            };
            element.addEventListener('change', element._filterListener);
        }
    });
    
    var searchInput = document.getElementById('searchInput');
    if (searchInput) {
        var searchTimeout;
        searchInput.removeEventListener('input', searchInput._searchListener);
        searchInput._searchListener = function() {
            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(function() {
                applyFilters();
            }, 300);
        };
        searchInput.addEventListener('input', searchInput._searchListener);
    }
    
    console.log('[FILTERS] Filters initialized');
}

// ============================================
// EXPOSE ALL FUNCTIONS GLOBALLY
// ============================================

console.log('[FILTERS] Exposing filters functions to namespace...');

AttendSync.Students.list.filters.allGrades = allGrades;
AttendSync.Students.list.filters.allSections = allSections;
AttendSync.Students.list.filters.gradeSectionMap = gradeSectionMap;
AttendSync.Students.list.filters.loadFiltersData = loadFiltersData;
AttendSync.Students.list.filters.populateGradeFilter = populateGradeFilter;
AttendSync.Students.list.filters.populateStudentSectionFilter = populateStudentSectionFilter;
AttendSync.Students.list.filters.populateBulkSectionSelect = populateBulkSectionSelect;
AttendSync.Students.list.filters.populateStatusFilter = populateStatusFilter;
AttendSync.Students.list.filters.useFallbackData = useFallbackData;
AttendSync.Students.list.filters.getFilterValues = getFilterValues;
AttendSync.Students.list.filters.buildFilteredUrl = buildFilteredUrl;
AttendSync.Students.list.filters.applyFilters = applyFilters;
AttendSync.Students.list.filters.initFilters = initFilters;

// Legacy global compatibility for inline HTML handlers and other modules
window.allGrades = allGrades;
window.allSections = allSections;
window.gradeSectionMap = gradeSectionMap;
window.loadFiltersData = loadFiltersData;
window.populateGradeFilter = populateGradeFilter;
window.populateStudentSectionFilter = populateStudentSectionFilter;
window.populateBulkSectionSelect = populateBulkSectionSelect;
window.populateStatusFilter = populateStatusFilter;
window.useFallbackData = useFallbackData;
window.getFilterValues = getFilterValues;
window.buildFilteredUrl = buildFilteredUrl;
window.applyFilters = applyFilters;
window.initFilters = initFilters;

console.log('[FILTERS] Filters functions exposed globally');
console.log('[FILTERS] window.populateStudentSectionFilter type:', typeof window.populateStudentSectionFilter);
console.log('[FILTERS] window.populateStudentSectionFilter is function?', typeof window.populateStudentSectionFilter === 'function');
