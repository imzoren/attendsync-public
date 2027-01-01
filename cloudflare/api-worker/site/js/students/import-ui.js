// ============================================
// IMPORT FILE PREVIEW FUNCTIONS
// ============================================

function updateFilePreview() {
    var fileInput = document.getElementById('import_file');
    if (!fileInput) return;
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;

    // Reject unsupported / empty files gracefully without processing.
    if (!isSupportedImportFile(file)) {
        rejectImportFile(file, 'Unsupported file type. Supported: .xlsx, .xls, .csv');
        if (fileInput) fileInput.value = '';
        return;
    }
    if (typeof file.size === 'number' && file.size === 0) {
        rejectImportFile(file, 'The selected file is empty (0 bytes).');
        if (fileInput) fileInput.value = '';
        return;
    }

    var nameEl = document.getElementById('fileNameDisplay');
    var sizeEl = document.getElementById('fileSizeDisplay');
    var cardEl = document.getElementById('filePreviewContainer');
    var statusEl = document.getElementById('fileStatusDisplay');

    if (nameEl) {
        nameEl.textContent = file.name;
        nameEl.setAttribute('title', file.name);
        nameEl.setAttribute('aria-label', file.name);
    }
    if (sizeEl) {
        sizeEl.textContent = formatFileSize(file.size);
    }
    if (cardEl) {
        cardEl.style.display = 'block';
        cardEl.classList.add('as-file-card');
    }
    if (statusEl) {
        statusEl.className = 'as-file-card__status badge bg-success bg-opacity-10 text-success';
        statusEl.innerHTML = '<i class="bi bi-check-circle-fill me-1" aria-hidden="true"></i> Ready to import';
    }
}

function formatFileSize(bytes) {
    var size = Number(bytes);
    if (!isFinite(size) || size < 0) return '';
    if (size < 1024) return size + ' B';
    var kb = size / 1024;
    if (kb < 1024) return (kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)) + ' KB';
    var mb = kb / 1024;
    if (mb < 1024) return (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) + ' MB';
    return (mb / 1024).toFixed(1) + ' GB';
}

function clearFilePreview() {
    var fileInput = document.getElementById('import_file');
    if (fileInput) fileInput.value = '';
    // Clear any dropped-file fallback and reset drag visuals.
    if (typeof window !== 'undefined') window.__droppedImportFile = null;
    var zone = document.getElementById('importDropZone');
    if (zone) { zone.classList.remove('drop-active'); zone.__dragDepth = 0; zone.style.borderColor = ''; zone.style.background = ''; }
    var nameEl = document.getElementById('fileNameDisplay');
    if (nameEl) {
        nameEl.textContent = '';
        nameEl.removeAttribute('title');
        nameEl.removeAttribute('aria-label');
    }
    var sizeEl = document.getElementById('fileSizeDisplay');
    if (sizeEl) sizeEl.textContent = '';
    var cardEl = document.getElementById('filePreviewContainer');
    if (cardEl) cardEl.style.display = 'none';
}

// Photo ZIP (stabilization 2026-12-15): appends #photo_zip (if selected) to
// an import FormData as 'photo_zip'. Oversized archives are rejected here
// with a visible warning and NOT appended (server enforces the same caps).
function appendPhotoZipToForm(formData) {
    var zipInput = document.getElementById('photo_zip');
    if (!zipInput || !zipInput.files || zipInput.files.length === 0) return true;
    var zf = zipInput.files[0];
    if (zf.size > 10 * 1024 * 1024) {
        if (typeof showNotification === 'function') {
            showNotification('Photo ZIP exceeds the 10 MB limit. Split the archive and import again.', 'danger');
        }
        return false;
    }
    formData.append('photo_zip', zf);
    return true;
}

function updatePhotoPreview() {
    var photoInput = document.getElementById('photo_folder');
    var files = photoInput.files;
    var count = files.length;
    var zipInput = document.getElementById('photo_zip');
    var zipDisplay = document.getElementById('photoZipDisplay');
    if (zipDisplay && zipInput && zipInput.files && zipInput.files.length > 0) {
        zipDisplay.textContent = '📷 ZIP selected: ' + zipInput.files[0].name + ' (' + Math.round(zipInput.files[0].size / 1024) + ' KB)';
    }
    
    var photoPreviewContainer = document.getElementById('photoPreviewContainer');
    var photoCountLabel = document.getElementById('photoCountLabel');
    var photoStatusDisplay = document.getElementById('photoStatusDisplay');
    var photoCountDisplay = document.getElementById('photoCountDisplay');
    
    if (count > 0) {
        var validExtensions = ['jpg', 'jpeg', 'png', 'webp'];
        var validCount = 0;
        var fileNames = [];
        
        for (var i = 0; i < files.length; i++) {
            var ext = files[i].name.split('.').pop().toLowerCase();
            if (validExtensions.indexOf(ext) !== -1) {
                validCount++;
                fileNames.push(files[i].name);
            }
        }
        
        // Handle case: no supported photos found
        if (validCount === 0) {
            if (photoCountLabel) {
                photoCountLabel.textContent = 'No supported photos found';
            }
            var fileListElZero = document.getElementById('photoFileList');
            if (fileListElZero) {
                fileListElZero.style.display = 'none';
                fileListElZero.innerHTML = '';
            }
            if (photoPreviewContainer) photoPreviewContainer.style.display = 'block';
            if (photoStatusDisplay) {
                photoStatusDisplay.className = 'badge bg-warning bg-opacity-10 text-warning';
                photoStatusDisplay.innerHTML = '<i class="bi bi-exclamation-triangle me-1"></i> No valid photos';
            }
            if (photoCountDisplay) {
                photoCountDisplay.innerHTML = '<i class="bi bi-exclamation-triangle text-warning"></i> No supported student photos were found in the selected folder. Supported formats: JPG, JPEG, PNG, WEBP.';
                photoCountDisplay.style.color = '#f59e0b';
            }
            console.warn(' No supported photos found out of', count, 'files');
        } else {
            if (photoCountLabel) {
                photoCountLabel.textContent = validCount + ' valid photo' + (validCount > 1 ? 's' : '') + ' selected';
            }
            
            var fileListContainer = document.getElementById('photoFileList');
            if (!fileListContainer) {
                var container = document.createElement('div');
                container.id = 'photoFileList';
                container.className = 'mt-1';
                container.style.cssText = 'font-size: 0.7rem; color: #6c757d; max-height: 60px; overflow-y: auto;';
                
                var previewContainer = document.getElementById('photoPreviewContainer');
                if (previewContainer) {
                    var infoDiv = previewContainer.querySelector('.d-flex.align-items-start');
                    if (infoDiv) {
                        infoDiv.parentNode.insertBefore(container, infoDiv.nextSibling);
                    }
                }
            }
            
            var fileListEl = document.getElementById('photoFileList');
            if (fileListEl) {
                var maxDisplay = 5;
                var displayNames = fileNames.slice(0, maxDisplay);
                var moreCount = fileNames.length - maxDisplay;
                var fileNameDisplay = displayNames.join(', ');
                if (moreCount > 0) {
                    fileNameDisplay += ' and ' + moreCount + ' more';
                }
                fileListEl.innerHTML = '<div class="text-muted small"> ' + escapeHtml(fileNameDisplay) + '</div>';
                fileListEl.style.display = 'block';
            }
            
            if (photoPreviewContainer) photoPreviewContainer.style.display = 'block';
            if (photoStatusDisplay) {
                photoStatusDisplay.className = 'badge bg-success bg-opacity-10 text-success';
                photoStatusDisplay.innerHTML = '<i class="bi bi-check-circle-fill me-1"></i> ' + validCount + ' photos ready';
            }
            
            if (photoCountDisplay) {
                photoCountDisplay.innerHTML = '<i class="bi bi-check-circle-fill text-success"></i> ' + validCount + ' valid photo' + (validCount > 1 ? 's' : '') + ' found';
                photoCountDisplay.style.color = '#28a745';
            }
            
            console.log(' Photos selected:', validCount, 'valid out of', count);
        }
        
    } else {
        if (photoPreviewContainer) photoPreviewContainer.style.display = 'none';
        if (photoCountDisplay) photoCountDisplay.textContent = '';
        
        var fileListEl = document.getElementById('photoFileList');
        if (fileListEl) fileListEl.style.display = 'none';
    }
}

function clearPhotoPreview() {
    var photoInput = document.getElementById('photo_folder');
    photoInput.value = '';
    var zipInput = document.getElementById('photo_zip');
    if (zipInput) zipInput.value = '';
    var zipDisplay = document.getElementById('photoZipDisplay');
    if (zipDisplay) zipDisplay.textContent = '';
    document.getElementById('photoPreviewContainer').style.display = 'none';
    var photoCountDisplay = document.getElementById('photoCountDisplay');
    if (photoCountDisplay) photoCountDisplay.textContent = '';
    
    var fileListEl = document.getElementById('photoFileList');
    if (fileListEl) {
        fileListEl.style.display = 'none';
        fileListEl.innerHTML = '';
    }
}

// ============================================
// DRAG-AND-DROP IMPORT (xlsx / xls / csv)
// ============================================

var SUPPORTED_IMPORT_EXTS = ['xlsx', 'xls', 'csv'];

function importFileExt(file) {
    var name = (file && file.name) ? String(file.name) : '';
    var idx = name.lastIndexOf('.');
    return idx === -1 ? '' : name.slice(idx + 1).toLowerCase();
}

function isSupportedImportFile(file) {
    if (!file || !file.name) return false;
    return SUPPORTED_IMPORT_EXTS.indexOf(importFileExt(file)) !== -1;
}

function notifyImport(msg, type) {
    try { if (typeof showNotification === 'function') { showNotification(msg, type || 'warning'); return; } } catch (e) {}
    try { console.warn('[Import]', msg); } catch (e) {}
}

function rejectImportFile(file, reason) {
    notifyImport(reason || ('Unsupported file type: ' + (file && file.name ? file.name : '') + '. Supported: .xlsx, .xls, .csv'), 'danger');
    var statusEl = document.getElementById('fileStatusDisplay');
    var cardEl = document.getElementById('filePreviewContainer');
    if (statusEl && cardEl) {
        cardEl.style.display = 'block';
        var nameEl = document.getElementById('fileNameDisplay');
        if (nameEl && file && file.name) { nameEl.textContent = file.name; nameEl.setAttribute('title', file.name); }
        statusEl.className = 'as-file-card__status badge bg-danger bg-opacity-10 text-danger';
        statusEl.innerHTML = '<i class="bi bi-x-circle me-1" aria-hidden="true"></i> ' + escapeHtmlForImport(reason || 'Unsupported file');
    }
}

function escapeHtmlForImport(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Place a dropped File into #import_file so the existing preview/import reads it,
// then refresh the preview. Never triggers an automatic import.
function setImportFile(file) {
    var input = document.getElementById('import_file');
    var placed = false;
    if (input) {
        try {
            var dt = new DataTransfer();
            dt.items.add(file);
            input.files = dt.files;
            placed = input.files && input.files.length > 0;
        } catch (e) { placed = false; }
    }
    // Fallback for environments where FileList cannot be set directly.
    if (typeof window !== 'undefined') window.__droppedImportFile = placed ? null : file;
    updateFilePreview();
}

function processDroppedImportFile(file) {
    if (!file) { notifyImport('No file was dropped.', 'warning'); return; }
    if (!isSupportedImportFile(file)) {
        rejectImportFile(file, 'Unsupported file type: ' + file.name + '. Supported: .xlsx, .xls, .csv');
        return;
    }
    if (typeof file.size === 'number' && file.size === 0) {
        rejectImportFile(file, 'The dropped file is empty (0 bytes): ' + file.name);
        return;
    }
    setImportFile(file);
}

// Idempotent: safe to call on every SPA render; never attaches duplicate listeners.
function initImportDropZone() {
    var zone = document.getElementById('importDropZone');
    if (!zone) return;
    if (zone.__importDropBound) return;
    zone.__importDropBound = true;
    zone.__dragDepth = 0;

    // Keep the base background so we can restore it after drag visuals.
    try { zone.dataset.baseBg = zone.dataset.baseBg || getComputedStyle(zone).backgroundColor || '#f8f9fa'; } catch (e) {}

    function highlight(on) {
        zone.classList.toggle('drop-active', !!on);
        zone.style.borderColor = on ? '#0d6efd' : '';
        zone.style.background = on ? '#e7f0ff' : '';
    }

    zone.addEventListener('dragenter', function (e) {
        e.preventDefault(); e.stopPropagation();
        zone.__dragDepth = (zone.__dragDepth || 0) + 1;
        highlight(true);
    });
    zone.addEventListener('dragover', function (e) {
        e.preventDefault(); e.stopPropagation();
        if (e.dataTransfer) { try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {} }
        highlight(true);
    });
    zone.addEventListener('dragleave', function (e) {
        e.preventDefault(); e.stopPropagation();
        zone.__dragDepth = Math.max(0, (zone.__dragDepth || 1) - 1);
        if (zone.__dragDepth === 0) highlight(false);
    });
    zone.addEventListener('drop', function (e) {
        e.preventDefault(); e.stopPropagation();
        zone.__dragDepth = 0; highlight(false);
        var dt = e.dataTransfer;
        var files = dt && dt.files;
        if (!files || files.length === 0) { notifyImport('No file was dropped.', 'warning'); return; }
        // Process exactly one workbook; never auto-import.
        processDroppedImportFile(files[0]);
    });

    // Prevent the browser from navigating to / opening a dropped file anywhere.
    if (!(typeof window !== 'undefined' && window.__importGlobalDragBound)) {
        if (typeof window !== 'undefined') window.__importGlobalDragBound = true;
        document.addEventListener('dragover', function (e) { e.preventDefault(); }, false);
        document.addEventListener('drop', function (e) {
            // Let native file-input drops work; block page navigation everywhere else.
            if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'file') return;
            e.preventDefault();
        }, false);
    }
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

window.initImportDropZone = initImportDropZone;
window.processDroppedImportFile = processDroppedImportFile;
window.isSupportedImportFile = isSupportedImportFile;

if (typeof AttendSync !== 'undefined' && AttendSync.Students && AttendSync.Students.import && AttendSync.Students.import.ui) {
    AttendSync.Students.import.ui.initImportDropZone = initImportDropZone;
}

// ============================================
// EXPOSE FUNCTIONS GLOBALLY
// ============================================

AttendSync.Students.import.ui.updateFilePreview = updateFilePreview;
AttendSync.Students.import.ui.clearFilePreview = clearFilePreview;
AttendSync.Students.import.ui.updatePhotoPreview = updatePhotoPreview;
AttendSync.Students.import.ui.clearPhotoPreview = clearPhotoPreview;

window.updateFilePreview = updateFilePreview;
window.clearFilePreview = clearFilePreview;
window.updatePhotoPreview = updatePhotoPreview;
window.clearPhotoPreview = clearPhotoPreview;
