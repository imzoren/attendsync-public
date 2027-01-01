// ============================================
// ATTENDANCE SEARCH & ACTION MENU MODULE
// ============================================

let searchTimeout = null;

function toggleSearchInput() {
    const searchGroup = document.getElementById('searchGroup');
    if (searchGroup) {
        const isVisible = searchGroup.style.display !== 'none';
        searchGroup.style.display = isVisible ? 'none' : 'flex';
        if (!isVisible) {
            const input = document.getElementById('studentSearchInput');
            if (input) setTimeout(() => input.focus(), 100);
        } else {
            clearSearch();
        }
    }
}

function filterAttendanceTable(query) {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        performSearch(query);
    }, 300);
}

function performSearch(query) {
    query = query.trim().toLowerCase();
    const rows = document.querySelectorAll('#matrixBody tr:not(.monthly-totals):not(.totals-row)');
    let visibleCount = 0;
    
    rows.forEach(row => {
        const name = row.dataset.studentName || '';
        const id = row.querySelector('.student-id')?.textContent || '';
        const matches = !query || 
                       name.toLowerCase().includes(query) || 
                       id.toLowerCase().includes(query);
        
        row.style.display = matches ? '' : 'none';
        if (matches) visibleCount++;
    });
    
    let counter = 1;
    rows.forEach(row => {
        if (row.style.display !== 'none') {
            const noCell = row.querySelector('.student-no');
            if (noCell) noCell.textContent = counter++;
        }
    });
    
    const noData = document.getElementById('noDataMessage');
    if (noData) {
        if (visibleCount === 0 && query) {
            noData.style.display = 'block';
            const p = noData.querySelector('p');
            if (p) p.textContent = 'No students match "' + query + '"';
        } else if (visibleCount === 0) {
        } else {
            noData.style.display = 'none';
        }
    }
}

function clearSearch() {
    const input = document.getElementById('studentSearchInput');
    if (input) {
        input.value = '';
        performSearch('');
    }
    const searchGroup = document.getElementById('searchGroup');
    if (searchGroup) {
        searchGroup.style.display = 'none';
    }
}

// ============================================
// ACTION DROPDOWN TOGGLE
// ============================================

function toggleStudentActions(studentId, event) {
    if (event) event.stopPropagation();
    
    document.querySelectorAll('.action-menu').forEach(menu => {
        if (menu.id !== 'actionMenu_' + studentId) {
            menu.style.display = 'none';
        }
    });
    
    const menu = document.getElementById('actionMenu_' + studentId);
    if (menu) {
        menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
    }
}

document.addEventListener('click', function(e) {
    if (!e.target.closest('.action-dropdown')) {
        document.querySelectorAll('.action-menu').forEach(menu => {
            menu.style.display = 'none';
        });
    }
});

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.toggleSearchInput = toggleSearchInput;
window.filterAttendanceTable = filterAttendanceTable;
window.performSearch = performSearch;
window.clearSearch = clearSearch;
window.toggleStudentActions = toggleStudentActions;

window._toggleSearchInput = toggleSearchInput;
window._filterAttendanceTable = filterAttendanceTable;
window._clearSearch = clearSearch;
window._toggleStudentActions = toggleStudentActions;
