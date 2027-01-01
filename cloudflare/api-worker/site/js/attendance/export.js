// ============================================
// ATTENDANCE EXPORT & PRINT MODULE
// ============================================

// ============================================
// EXPORT FUNCTIONS
// ============================================

function exportExcel() {
    if (typeof showNotification === 'function') {
        showNotification('Excel export is being generated...', 'info');
    }
    
    const table = document.getElementById('attendanceMatrix');
    if (!table || table.style.display === 'none') {
        if (typeof showNotification === 'function') {
            showNotification('No data to export.', 'warning');
        }
        return;
    }
    
    let csv = [];
    const rows = table.querySelectorAll('tr');
    
    rows.forEach(row => {
        const rowData = [];
        const cells = row.querySelectorAll('th, td');
        cells.forEach(cell => {
            let text = cell.textContent.trim().replace(/\s+/g, ' ');
            if (cell.querySelector('.day-abbr')) {
                const dayAbbr = cell.querySelector('.day-abbr');
                text = text.replace(dayAbbr.textContent, '').trim();
            }
            rowData.push(text);
        });
        csv.push(rowData.join(','));
    });
    
    const csvContent = csv.join('\n');
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    
    const displayGrade = document.getElementById('displayGrade')?.textContent.replace(/\s/g, '_') || 'Grade';
    const displaySection = document.getElementById('displaySection')?.textContent.replace(/\s/g, '_') || 'Section';
    const displayMonth = document.getElementById('displayMonth')?.textContent.replace(/\s/g, '_') || 'Month';
    link.setAttribute('download', `Attendance_${displayGrade}_${displaySection}_${displayMonth}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    if (typeof showNotification === 'function') {
        showNotification('Excel export completed!', 'success');
    }
}

// ============================================
// SF2 OFFICIAL EXCEL EXPORT
// ============================================

/**
 * Export SF2 Excel using official DepEd template
 * This uses the backend sf2_excel_export.php which loads the official template
 */
function exportSF2Excel() {
    console.log('Exporting SF2 to Excel...');
    
    const hiddenGrade = document.getElementById('hiddenGrade');
    const hiddenSection = document.getElementById('hiddenSection');
    const gradeFilter = document.getElementById('gradeFilter');
    const sectionFilter = document.getElementById('sectionFilter');
    const schoolYearFilter = document.getElementById('schoolYearFilter');
    const monthFilter = document.getElementById('monthFilter');
    
    let grade = hiddenGrade ? hiddenGrade.value : (gradeFilter ? gradeFilter.value : '');
    let section = hiddenSection ? hiddenSection.value : (sectionFilter ? sectionFilter.value : '');
    let schoolYear = schoolYearFilter ? schoolYearFilter.value.trim() : '2026-2027';
    let month = monthFilter ? parseInt(monthFilter.value) : new Date().getMonth() + 1;
    
    const isTeacherFunc = typeof isTeacher === 'function' ? isTeacher : (window.isTeacher || (() => false));
    if ((!grade || !section) && isTeacherFunc()) {
        const userData = sessionStorage.getItem('currentUser');
        if (userData) {
            try {
                const user = JSON.parse(userData);
                grade = user.grade || grade;
                section = user.section || section;
            } catch (e) {}
        }
    }
    
    if (!grade || !section) {
        if (typeof showNotification === 'function') {
            showNotification('Please select a grade and section first.', 'warning');
        }
        return;
    }
    
    if (typeof showNotification === 'function') {
        showNotification('Generating official SF2 Excel file...', 'info');
    }
    
    // Disable export button to prevent duplicate clicks
    const excelBtn = document.getElementById('excelBtn');
    if (excelBtn) {
        excelBtn.disabled = true;
        excelBtn.dataset._originalHtml = excelBtn.innerHTML;
        excelBtn.innerHTML = '<i class="bi bi-hourglass-split"></i> <span class="d-none d-md-inline">Exporting...</span>';
    }
    
    const year = APP.syCalendarYear(schoolYear, month);
    const params = new URLSearchParams({
        grade: grade,
        section: section,
        month: month,
        year: year,
        school_year: schoolYear
    });
    
    const url = APP.BACKEND + 'sf2_excel_export.php?' + params.toString();
    console.log('SF2 Export URL:', url);

    fetch(url, { credentials: 'include' })
        .then(function(response) {
            // FIRST: Check for HTTP errors
            if (!response.ok) {
                // Try to read error body as JSON first, then fall back to text
                return response.text().then(function(text) {
                    var msg = 'Export failed (HTTP ' + response.status + ')';
                    try {
                        var j = JSON.parse(text);
                        if (j && j.message) msg = j.message;
                    } catch(e) {
                        // Not JSON  show generic message with status code
                    }
                    throw new Error(msg);
                });
            }
            
            // SECOND: Verify we got a spreadsheet, not a JSON error masquerading as 200
            var ct = (response.headers.get('Content-Type') || '').toLowerCase();
            if (ct.indexOf('json') !== -1) {
                return response.json().then(function(j) {
                    throw new Error((j && j.message) || 'Export failed');
                });
            }
            
            // THIRD: Extract filename from Content-Disposition header
            var disp = response.headers.get('Content-Disposition') || '';
            var sanitize = function(s) { return String(s||'').trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_') || 'All-Sections'; };
            var dateStr = new Date().toISOString().slice(0,10);
            var filename = 'SF2_Grade' + sanitize(grade) + '_' + sanitize(section) + '_' + dateStr + '.xlsx';
            var m = disp.match(/filename="?([^";]+)"?/);
            if (m && m[1]) filename = m[1];
            
            return response.blob().then(function(blob) {
                return {blob: blob, filename: filename, contentType: ct};
            });
        })
        .then(function(result) {
            var blob = result.blob;
            var filename = result.filename;
            
            // Guard against JSON/HTML error pages disguised as file downloads
            if (blob.size < 100) {
                return blob.text().then(function(t) {
                    var trimmed = t.trim();
                    if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '<') {
                        var errMsg = 'Server returned an error instead of the file.';
                        try { var j = JSON.parse(trimmed); if (j.message) errMsg = j.message; } catch(e) {}
                        throw new Error(errMsg);
                    }
                    throw new Error('Generated file is empty');
                });
            }
            
            // Guard against JSON blob masquerading as XLSX (e.g., application/json Content-Type)
            if (result.contentType && result.contentType.indexOf('json') !== -1) {
                return blob.text().then(function(t) {
                    try { var j = JSON.parse(t); throw new Error(j.message || 'Export failed'); } catch(e) { throw e; }
                });
            }
            
            var blobUrl = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function() { URL.revokeObjectURL(blobUrl); }, 2000);
            
            if (typeof showNotification === 'function') {
                showNotification('SF2 Excel downloaded: ' + filename, 'success');
            }
            console.log('SF2 download triggered:', filename, 'size', blob.size);
        })
        .catch(function(err) {
            console.error('SF2 export error:', err);
            if (typeof showNotification === 'function') {
                showNotification('Export failed: ' + (err.message || err), 'danger');
            }
        })
        .finally(function() {
            // Re-enable export button
            if (excelBtn) {
                excelBtn.disabled = false;
                if (excelBtn.dataset._originalHtml) {
                    excelBtn.innerHTML = excelBtn.dataset._originalHtml;
                    delete excelBtn.dataset._originalHtml;
                }
            }
        });
}

/**
 * Show export options modal - allows user to choose between Official SF2 and CSV
 */
function showExportOptions() {
    // Check if there's data to export
    const table = document.getElementById('attendanceMatrix');
    if (!table || table.style.display === 'none') {
        if (typeof showNotification === 'function') {
            showNotification('No data to export. Please load a class first.', 'warning');
        }
        return;
    }
    
    // Create overlay
    const overlay = document.createElement('div');
    overlay.id = 'exportOverlay';
    overlay.classList.add('export-overlay');
    
    // Create modal
    const modal = document.createElement('div');
    modal.id = 'exportOptionsModal';
    modal.classList.add('export-options-modal');
    
    modal.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px; margin-bottom:16px;">
            <div style="width:44px; height:44px; background:#e8f5e9; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:1.4rem; color:#217346;">
                <i class="bi bi-file-earmark-excel"></i>
            </div>
            <div>
                <h4 style="margin:0; font-size:1.1rem; color:#1e293b;">Export Options</h4>
                <p style="margin:2px 0 0 0; font-size:0.8rem; color:#94a3b8;">Choose your export format</p>
            </div>
            <button onclick="closeExportOptions()" style="margin-left:auto; background:none; border:none; font-size:1.5rem; color:#94a3b8; cursor:pointer; padding:0 4px;">&times;</button>
        </div>
        
        <div style="display:flex; flex-direction:column; gap:10px;">
            <button onclick="exportSF2Excel(); closeExportOptions();" 
                    style="padding:14px 20px; background:#217346; color:white; border:none; border-radius:8px; font-weight:600; cursor:pointer; display:flex; align-items:center; gap:12px; transition:all 0.2s; font-size:0.95rem; text-align:left;"
                    onmouseover="this.style.background='#1a6b3a'" 
                    onmouseout="this.style.background='#217346'">
                <i class="bi bi-file-earmark-excel" style="font-size:1.3rem;"></i>
                <div>
                    <div style="font-weight:700;">Official SF2 Excel</div>
                    <div style="font-size:0.7rem; font-weight:400; opacity:0.8;">DepEd official template with all formatting</div>
                </div>
                <i class="bi bi-chevron-right" style="margin-left:auto;"></i>
            </button>
            
            <button onclick="exportExcel(); closeExportOptions();" 
                    style="padding:14px 20px; background:#e8ecf1; color:#1e293b; border:none; border-radius:8px; font-weight:600; cursor:pointer; display:flex; align-items:center; gap:12px; transition:all 0.2s; font-size:0.95rem; text-align:left;"
                    onmouseover="this.style.background='#d5d9e0'" 
                    onmouseout="this.style.background='#e8ecf1'">
                <i class="bi bi-file-earmark-spreadsheet" style="font-size:1.3rem; color:#475569;"></i>
                <div>
                    <div style="font-weight:700;">CSV Export</div>
                    <div style="font-size:0.7rem; font-weight:400; color:#64748b;">Quick spreadsheet view</div>
                </div>
                <i class="bi bi-chevron-right" style="margin-left:auto; color:#94a3b8;"></i>
            </button>
        </div>
        
        <div style="margin-top:14px; padding-top:12px; border-top:1px solid #e8ecf1; display:flex; justify-content:space-between; align-items:center;">
            <span style="font-size:0.7rem; color:#94a3b8;">
                <i class="bi bi-info-circle"></i>
                SF2 uses official DepEd template
            </span>
            <button onclick="closeExportOptions()" 
                    style="padding:6px 16px; background:transparent; border:1px solid #e8ecf1; border-radius:6px; color:#94a3b8; cursor:pointer; font-size:0.8rem;">
                Cancel
            </button>
        </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    // Close on overlay click
    overlay.addEventListener('click', function(e) {
        if (e.target === overlay) {
            closeExportOptions();
        }
    });
    
    // Close on Escape key
    document.addEventListener('keydown', handleExportEscape);
}

function handleExportEscape(e) {
    if (e.key === 'Escape') {
        closeExportOptions();
        document.removeEventListener('keydown', handleExportEscape);
    }
}

function closeExportOptions() {
    const overlay = document.getElementById('exportOverlay');
    const modal = document.getElementById('exportOptionsModal');
    if (overlay) overlay.remove();
    if (modal) modal.remove();
    document.removeEventListener('keydown', handleExportEscape);
}

function upgradeExcelButtonToOptions() {
    // SF2 direct-download: modal flow disabled per requirement.
    // Delegates to direct binding so existing callers remain compatible.
    bindSF2DirectExport();
}

function bindSF2DirectExport() {
    const excelBtn = document.getElementById('excelBtn');
    if (excelBtn) {
        // Direct assignment avoids double-fire when attendance.js also binds
        excelBtn.onclick = function(e) {
            e.preventDefault();
            exportSF2Excel();
        };
        // Also remove any lingering addEventListener modal handlers by cloning once if needed
        // but keep it simple: ensure no modal listener remains
        console.log(' SF2 Export button bound to direct download (no modal)');
    }
}

// ============================================
// EXPORT SF4 TO EXCEL - FIXED: Uses ONLY Month + School Year (All Classes)
// ============================================

function exportSF4Excel() {
    console.log(' Exporting SF4 to Excel (All Classes)...');
    
    const sf4Vals = (typeof getSF4FilterValues === 'function') ? getSF4FilterValues() : {};
    const schoolYear = sf4Vals.schoolYear || document.getElementById('sf4SchoolYearFilter')?.value || '2026-2027';
    const month = sf4Vals.month || parseInt(document.getElementById('sf4MonthFilter')?.value) || new Date().getMonth() + 1;
    const year = sf4Vals.year || APP.syCalendarYear(schoolYear, month);

    // SF4 is consolidated: only month + school_year are required; grade/section are NOT used.
    const exportUrl = APP.BACKEND + `excel_export.php?mode=all&month=${month}&year=${year}&school_year=${encodeURIComponent(schoolYear)}`;
    
    console.log(' SF4 Export URL (consolidated):', exportUrl);
    
    if (typeof showNotification === 'function') {
        showNotification('Generating SF4 Excel (All Classes) for ' + schoolYear + ' - ' + month + '...', 'info');
    }
    
    // Use hidden link download to avoid popup blocker
    const a = document.createElement('a');
    a.href = exportUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // Fallback window.open for browsers that block link click
    const exportWindow = window.open(exportUrl, '_blank');
    if (!exportWindow) {
        // Link click already attempted; no further action
        console.warn('Popup blocked, but link click should have triggered download');
    } else {
        setTimeout(() => { try { exportWindow.close(); } catch(e){} }, 5000);
    }
    
    setTimeout(() => {
        if (typeof showNotification === 'function') {
            showNotification(' SF4 Excel export started for ' + schoolYear + ' month ' + month + '!', 'success');
        }
    }, 1000);
}

// ============================================
// PRINT SF4 - SUPPORTS ALL CLASSES MODE
// ============================================

function doPrintSF4() {
    var container = document.getElementById('sf4ContentArea');
    if (!container) return;
    // Wait 2 rAFs to ensure browser has laid out the rendered DOM
    requestAnimationFrame(function() {
        requestAnimationFrame(function() {
            console.log(' SF4 print DOM ready, calling window.print()');
            window.print();
        });
    });
}

function waitForSF4Rendered(maxMs) {
    maxMs = maxMs || 15000;
    return new Promise(function(resolve) {
        var start = Date.now();
        (function check() {
            var container = document.getElementById('sf4ContentArea');
            var spinner = container ? container.querySelector('.spinner-border') : null;
            var hasContent = container && container.querySelector('.sf4-official-table');
            if (hasContent && !spinner) {
                resolve(true);
                return;
            }
            if (Date.now() - start > maxMs) {
                resolve(false);
                return;
            }
            setTimeout(check, 200);
        })();
    });
}

function printSF4() {
    console.log(' Printing SF4...');
    
    if (typeof showNotification === 'function') {
        showNotification('Preparing SF4 for print...', 'info');
    }
    
    // Single path: load all SF4 data, wait for render, then print
    var loadPromise;
    if (typeof loadSF4Data === 'function') {
        loadPromise = loadSF4Data();
    } else {
        loadPromise = Promise.resolve();
    }
    
    loadPromise
        .then(function() {
            return waitForSF4Rendered(15000);
        })
        .then(function(rendered) {
            if (!rendered) {
                if (typeof showNotification === 'function') {
                    showNotification('SF4 render timed out. Printing what is available.', 'warning');
                }
            }
            // Hide loading spinner, ensure only the report is visible
            var spinner = document.getElementById('sf4LoadingSpinner');
            if (spinner) spinner.style.display = 'none';
            doPrintSF4();
        })
        .catch(function(err) {
            console.error('SF4 print error:', err);
            if (typeof showNotification === 'function') {
                showNotification('Error preparing SF4 for print.', 'error');
            }
        });
}

function generateSnapshotAndPrint(schoolYear, month, grade, section) {
    var data = {
        school_year: schoolYear,
        month: month,
        grade: grade,
        section: section
    };
    
    fetch(APP.BACKEND + 'sf4_snapshot_api.php?action=generate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    })
    .then(function(response) { return response.json(); })
    .then(function(result) {
        if (result.success) {
            console.log(' Snapshot generated, auto-finalizing...');
            return finalizeSnapshotAndPrint(schoolYear, month, grade, section);
        } else {
            if (typeof showNotification === 'function') {
                showNotification(' Could not generate snapshot. Printing live data.', 'warning');
            }
            return (typeof loadSF4Data === 'function' ? loadSF4Data() : Promise.resolve())
                .then(function() { return waitForSF4Rendered(15000); })
                .then(function() { doPrintSF4(); });
        }
    })
    .catch(function(error) {
        console.error('Error generating snapshot:', error);
        if (typeof showNotification === 'function') {
            showNotification(' Error generating snapshot. Printing live data.', 'warning');
        }
        return (typeof loadSF4Data === 'function' ? loadSF4Data() : Promise.resolve())
            .then(function() { return waitForSF4Rendered(15000); })
            .then(function() { doPrintSF4(); });
    });
}

function finalizeSnapshotAndPrint(schoolYear, month, grade, section) {
    var data = {
        school_year: schoolYear,
        month: month,
        grade: grade,
        section: section
    };
    
    fetch(APP.BACKEND + 'sf4_snapshot_api.php?action=finalize', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    })
    .then(function(response) { return response.json(); })
    .then(function(result) {
        if (result.success) {
            console.log(' Snapshot finalized!');
            if (typeof showNotification === 'function') {
                showNotification(' Snapshot ready, printing...', 'success');
            }
            return (typeof loadSF4Data === 'function' ? loadSF4Data() : Promise.resolve())
                .then(function() { return waitForSF4Rendered(15000); })
                .then(function() { doPrintSF4(); });
        } else {
            if (typeof showNotification === 'function') {
                showNotification(' Could not finalize snapshot. Printing live data.', 'warning');
            }
            return (typeof loadSF4Data === 'function' ? loadSF4Data() : Promise.resolve())
                .then(function() { return waitForSF4Rendered(15000); })
                .then(function() { doPrintSF4(); });
        }
    })
    .catch(function(error) {
        console.error('Error finalizing snapshot:', error);
        if (typeof showNotification === 'function') {
            showNotification(' Error finalizing. Printing live data.', 'warning');
        }
        return (typeof loadSF4Data === 'function' ? loadSF4Data() : Promise.resolve())
            .then(function() { return waitForSF4Rendered(15000); })
            .then(function() { doPrintSF4(); });
    });
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.exportExcel = exportExcel;
window.exportSF2Excel = exportSF2Excel;
window.showExportOptions = showExportOptions;
window.handleExportEscape = handleExportEscape;
window.closeExportOptions = closeExportOptions;
window.upgradeExcelButtonToOptions = upgradeExcelButtonToOptions;

// Auto-bind SF2 Export button to direct download (no modal) on page load / SPA navigation
(function autoBindSF2Direct(){
    function tryBind(){
        if (typeof bindSF2DirectExport==='function') bindSF2DirectExport();
        else if (typeof upgradeExcelButtonToOptions==='function') upgradeExcelButtonToOptions();
    }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', tryBind);
    else tryBind();
    setTimeout(tryBind, 800);
    setTimeout(tryBind, 2000);
})();
window.exportSF4Excel = exportSF4Excel;
window.printSF4 = printSF4;
window.generateSnapshotAndPrint = generateSnapshotAndPrint;
window.finalizeSnapshotAndPrint = finalizeSnapshotAndPrint;

window._exportSF4Excel = exportSF4Excel;