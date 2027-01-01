// ============================================
// USERS BATCH IMPORT MODULE
// ============================================

function downloadTemplate() {
    window.open(APP.BACKEND + 'user_api.php?action=download_template', '_blank');
}

function showImportModal() {
    const modal = new bootstrap.Modal(document.getElementById('importModal'));
    modal.show();
    document.getElementById('importFile').value = '';
    document.getElementById('importStatus').innerHTML = '';
    document.getElementById('importPreview').innerHTML = '';
}

function handleUserImport() {
    const fileInput = document.getElementById('importFile');
    const file = fileInput.files[0];
    
    if (!file) {
        window.showNotification('Please select a file to import.', 'warning');
        return;
    }
    
    const validExtensions = ['.xlsx', '.xls', '.csv'];
    const fileExt = '.' + file.name.split('.').pop().toLowerCase();
    
    if (!validExtensions.includes(fileExt)) {
        window.showNotification('Please upload a valid file (.xlsx, .xls, or .csv)', 'warning');
        return;
    }
    
    const formData = new FormData();
    formData.append('import_file', file);
    
    const statusEl = document.getElementById('importStatus');
    const previewEl = document.getElementById('importPreview');
    statusEl.innerHTML = '<div class="spinner-border spinner-border-sm me-2"></div> Processing import...';
    previewEl.innerHTML = '';
    
    fetch(APP.BACKEND + 'user_api.php?action=import', {
        method: 'POST',
        body: formData,
        credentials: 'include'
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            statusEl.innerHTML = `
                <div class="alert alert-success">
                    <i class="bi bi-check-circle-fill me-2"></i>
                    ${data.message}
                </div>
            `;
            
            if (data.data && data.data.users && data.data.users.length > 0) {
                let previewHtml = `
                    <h6 class="mt-3">Imported Users</h6>
                    <div class="table-responsive">
                        <table class="table table-sm table-hover">
                            <thead>
                                <tr>
                                    <th>Username</th>
                                    <th>Name</th>
                                    <th>Role</th>
                                </tr>
                            </thead>
                            <tbody>
                `;
                data.data.users.forEach(user => {
                    previewHtml += `
                        <tr>
                            <td><code>${user.username}</code></td>
                            <td>${user.first_name} ${user.last_name}</td>
                            <td><span class="badge bg-secondary">${user.role}</span></td>
                        </tr>
                    `;
                });
                previewHtml += `
                            </tbody>
                        </table>
                    </div>
                `;
                previewEl.innerHTML = previewHtml;
            }
            
            loadUsers();
        } else {
            statusEl.innerHTML = `
                <div class="alert alert-danger">
                    <i class="bi bi-exclamation-triangle-fill me-2"></i>
                    ${data.message || 'Import failed'}
                </div>
            `;
            
            if (data.data && data.data.errors && data.data.errors.length > 0) {
                let errorHtml = `
                    <h6 class="mt-3 text-danger">Errors (${data.data.errors.length})</h6>
                    <div class="table-responsive user-import-error-table">
                        <table class="table table-sm table-danger">
                            <thead>
                                <tr>
                                    <th>Row</th>
                                    <th>Reason</th>
                                </tr>
                            </thead>
                            <tbody>
                `;
                data.data.errors.forEach(err => {
                    errorHtml += `
                        <tr>
                            <td>#${err.row}</td>
                            <td>${err.reason}</td>
                        </tr>
                    `;
                });
                errorHtml += `
                            </tbody>
                        </table>
                    </div>
                `;
                previewEl.innerHTML = errorHtml;
            }
        }
    })
    .catch(error => {
        console.error('Import error:', error);
        statusEl.innerHTML = `
            <div class="alert alert-danger">
                <i class="bi bi-exclamation-triangle-fill me-2"></i>
                Connection error. Please try again.
            </div>
        `;
    });
}

// Expose globally
window.downloadTemplate = downloadTemplate;
window.showImportModal = showImportModal;
window.handleUserImport = handleUserImport;