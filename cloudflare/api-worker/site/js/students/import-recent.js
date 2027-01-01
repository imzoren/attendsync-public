// ============================================
// RECENT IMPORTS - REAL DB-BACKED
// ============================================

function ensureRecentImportsHeader() {
    var header = document.querySelector('#recentImportsTableBody');
    if (!header) return;
    var card = header.closest('.card');
    if (!card) return;
    var titleEl = card.querySelector('h6');
    if (!titleEl) return;
    // Check if Clear button already exists
    if (document.getElementById('clearRecentImportsBtn')) return;
    // Create header wrapper if not exists
    var headerRow = titleEl.parentElement;
    if (!headerRow || headerRow.id === 'recentImportsHeaderRow') return;
    headerRow.id = 'recentImportsHeaderRow';
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    var btn = document.createElement('button');
    btn.id = 'clearRecentImportsBtn';
    btn.className = 'btn btn-sm btn-outline-secondary';
    btn.style.fontSize = '0.7rem';
    btn.style.padding = '2px 8px';
    btn.innerHTML = '<i class="bi bi-trash me-1"></i>Clear';
    btn.onclick = function() { clearRecentImports(); };
    headerRow.appendChild(btn);
}

function loadRecentImports() {
    console.log('Loading recent imports...');
    
    ensureRecentImportsHeader();
    
    const tbody = document.getElementById('recentImportsTableBody');
    if (!tbody) {
        console.warn('Recent imports table not found');
        return;
    }

    tbody.innerHTML = `
        <tr>
            <td colspan="3" class="text-center py-3 text-muted">
                <span class="spinner-border spinner-border-sm me-2" role="status"></span>
                Loading recent imports...
            </td>
        </tr>
    `;
    
    fetch(APP.BACKEND + 'recent_imports.php', { credentials: 'same-origin' })
        .then(function(response) {
            return response.json();
        })
        .then(function(data) {
            if (data.success && data.data && data.data.length > 0) {
                var html = '';
                data.data.forEach(function(item) {
                    var status = item.status || 'Completed';
                    var statusColor = 'success';
                    var statusIcon = 'file-earmark-excel text-success';
                    if (status === 'Completed with Warnings') { statusColor = 'warning'; statusIcon = 'file-earmark-excel text-warning'; }
                    else if (status === 'Failed') { statusColor = 'danger'; statusIcon = 'file-earmark-excel text-danger'; }
                    else if (status === 'Processing') { statusColor = 'info'; statusIcon = 'file-earmark-excel text-info'; }
                    
                    var details = item.imported + ' students';
                    if (item.photos_matched > 0 || item.photo_errors > 0) {
                        details += '  ' + item.photos_matched + ' photos matched';
                        if (item.photos_missing > 0) details += '  ' + item.photos_missing + ' missing';
                        if (item.photo_errors > 0) details += '  ' + item.photo_errors + ' photo errors';
                    } else if (item.photos_missing > 0) {
                        details += '  ' + item.photos_missing + ' photos missing';
                    }
                    
                    var userInfo = (item.user_name || 'Unknown') + '  ' + (item.time_ago || '');
                    
                    html += `
                        <tr>
                            <td class="ps-0" style="width: 30px;"><i class="bi ${statusIcon}"></i></td>
                            <td class="ps-0 small" style="line-height: 1.3;">
                                <span class="fw-semibold" style="font-size:0.8rem; word-break:break-all;">${item.filename}</span>
                                <br>
                                <small class="text-muted" style="font-size:0.7rem;">
                                    <i class="bi bi-person me-1"></i>${userInfo}
                                </small>
                                <br>
                                <small class="text-muted" style="font-size:0.7rem;">
                                    ${details}
                                </small>
                            </td>
                            <td class="text-end ps-0" style="vertical-align: middle;">
                                <span class="badge bg-${statusColor} bg-opacity-10 text-${statusColor}" style="font-size:0.6rem;">
                                    ${status}
                                </span>
                            </td>
                        </tr>
                    `;
                });
                tbody.innerHTML = html;
                console.log('Loaded ' + data.data.length + ' recent imports');
                // Show Clear button if has data
                var btn = document.getElementById('clearRecentImportsBtn');
                if (btn) btn.style.display = 'inline-block';
            } else {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="3" class="text-center py-4 text-muted">
                            <i class="bi bi-inbox display-6 d-block mb-2" style="font-size:2rem;"></i>
                            <span style="font-size:0.85rem;">No recent imports.</span>
                        </td>
                    </tr>
                `;
                var btn2 = document.getElementById('clearRecentImportsBtn');
                if (btn2) btn2.style.display = 'none';
            }
        })
        .catch(function(error) {
            console.error('Error loading recent imports:', error);
            tbody.innerHTML = `
                <tr>
                    <td colspan="3" class="text-center py-3 text-danger">
                        <i class="bi bi-exclamation-triangle me-1"></i>
                        Failed to load recent imports
                    </td>
                </tr>
            `;
        });
}

function clearRecentImports() {
    // Show confirmation modal
    var existing = document.getElementById('clearRecentImportsModal');
    if (existing) existing.remove();
    var modalHTML = `
        <div class="modal fade" id="clearRecentImportsModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content" style="border-radius: 16px; overflow: hidden; border: none; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
                    <div class="modal-header border-0" style="background: linear-gradient(135deg, #dc3545 0%, #e74c3c 100%); padding: 16px 24px;">
                        <h5 class="modal-title text-white fw-bold" style="font-size:1rem;"><i class="bi bi-trash me-2"></i>Clear Recent Imports?</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body py-3" style="background: #f8f9fa;">
                        <p class="small mb-2">This will remove import history records from the Recent Imports list.</p>
                        <div class="alert alert-info mb-0" style="border-radius:8px; font-size:0.8rem; border-left:4px solid #0dcaf0;">
                            <strong>This does NOT delete:</strong>
                            <ul class="mb-0 mt-1" style="font-size:0.75rem;">
                                <li>students</li>
                                <li>guardians</li>
                                <li>student photos</li>
                                <li>QR codes</li>
                                <li>attendance records</li>
                                <li>actual imported data</li>
                            </ul>
                            <span class="d-block mt-1">It <strong>ONLY</strong> clears the import-history records.</span>
                        </div>
                    </div>
                    <div class="modal-footer border-0 justify-content-center gap-2" style="background: #f8f9fa; padding: 12px 20px;">
                        <button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Cancel</button>
                        <button type="button" class="btn btn-danger btn-sm" onclick="window.confirmClearRecentImports()"><i class="bi bi-trash me-1"></i>Clear History</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    var modal = new bootstrap.Modal(document.getElementById('clearRecentImportsModal'));
    modal.show();
}

function confirmClearRecentImports() {
    var modalEl = document.getElementById('clearRecentImportsModal');
    var modal = modalEl ? bootstrap.Modal.getInstance(modalEl) : null;
    if (modal) modal.hide();
    
    fetch(APP.BACKEND + 'recent_imports.php?action=clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin'
    })
    .then(function(r){ return r.json(); })
    .then(function(data){
        if (data.success) {
            showNotification('Recent imports cleared', 'success');
            loadRecentImports();
        } else {
            showNotification(data.message || 'Failed to clear', 'danger');
        }
    })
    .catch(function(e){
        console.error('Clear failed', e);
        showNotification('Failed to clear recent imports', 'danger');
    });
}

// ============================================
// LIVE RECENT IMPORTS (Auto-refresh)
// ============================================



function startLiveRecentImports() {
    console.log(' Starting live recent imports...');
    
    loadRecentImports();
    
    if (recentImportsInterval) {
        clearInterval(recentImportsInterval);
    }
    
    recentImportsInterval = setInterval(function() {
        var tbody = document.getElementById('recentImportsTableBody');
        if (tbody && document.hidden !== true) {
            console.log(' Live refresh: Checking for new imports...');
            loadRecentImports();
        }
    }, 10000);
}

function stopLiveRecentImports() {
    if (recentImportsInterval) {
        clearInterval(recentImportsInterval);
        recentImportsInterval = null;
        console.log(' Live recent imports stopped');
    }
}

// ============================================
// PHOTO FOLDER COUNT DISPLAY
// ============================================

(function() {
    var photoInput = document.getElementById('photo_folder');
    var photoCountDisplay = document.getElementById('photoCountDisplay');

    if (photoInput && photoCountDisplay) {
        photoInput.addEventListener('change', function() {
            var count = this.files.length;
            if (count > 0) {
                var validExtensions = ['jpg', 'jpeg', 'png', 'webp'];
                var validCount = 0;
                for (var i = 0; i < this.files.length; i++) {
                    var ext = this.files[i].name.split('.').pop().toLowerCase();
                    if (validExtensions.indexOf(ext) !== -1) validCount++;
                }
                if (validCount === 0) {
                    photoCountDisplay.innerHTML = '<i class="bi bi-exclamation-triangle text-warning"></i> No supported photos found';
                    photoCountDisplay.style.color = '#f59e0b';
                } else {
                    photoCountDisplay.innerHTML = '<i class="bi bi-check-circle-fill text-success"></i> ' + validCount + ' valid photo' + (validCount > 1 ? 's' : '') + ' found';
                    photoCountDisplay.style.color = '#28a745';
                }
            } else {
                photoCountDisplay.textContent = '';
            }
        });
    }
})();

// ============================================
// PAGE VISIBILITY - Resume Live Updates
// ============================================

document.addEventListener('visibilitychange', function() {
    if (!document.hidden) {
        if (typeof loadRecentImports === 'function') {
            console.log(' Page visible, refreshing recent imports...');
            loadRecentImports();
        }
        var container = document.getElementById('pendingErrorsContainer');
        if (container && container.style.display !== 'none') {
            loadAllPendingErrors();
        }
    }
});

window.addEventListener('focus', function() {
    if (typeof loadRecentImports === 'function') {
        console.log(' Window focused, refreshing recent imports...');
        loadRecentImports();
    }
    var container = document.getElementById('pendingErrorsContainer');
    if (container && container.style.display !== 'none') {
        loadAllPendingErrors();
    }
});

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

AttendSync.Students.import.recent.loadRecentImports = loadRecentImports;
AttendSync.Students.import.recent.startLiveRecentImports = startLiveRecentImports;
AttendSync.Students.import.recent.stopLiveRecentImports = stopLiveRecentImports;
AttendSync.Students.import.recent.clearRecentImports = clearRecentImports;
AttendSync.Students.import.recent.confirmClearRecentImports = confirmClearRecentImports;

window.loadRecentImports = loadRecentImports;
window.startLiveRecentImports = startLiveRecentImports;
window.stopLiveRecentImports = stopLiveRecentImports;
window.clearRecentImports = clearRecentImports;
window.confirmClearRecentImports = confirmClearRecentImports;
