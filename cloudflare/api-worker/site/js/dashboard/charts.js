// ============================================
// DASHBOARD CHARTS MODULE - REAL ATTENDANCE DATA
// ============================================

// ============================================
// PIE CHART
// ============================================

function updatePieChart(present, late, absent, halfDay) {
    const circumference = 2 * Math.PI * 40; // r=40
    
    const total = present + late + absent + (halfDay || 0);
    const safeTotal = total > 0 ? total : 1;
    
    const presentPct = (present / safeTotal) * 100;
    const latePct = (late / safeTotal) * 100;
    const absentPct = (absent / safeTotal) * 100;
    const halfDayPct = ((halfDay || 0) / safeTotal) * 100;
    
    const presentDash = (presentPct / 100) * circumference;
    const lateDash = (latePct / 100) * circumference;
    const absentDash = (absentPct / 100) * circumference;
    const halfDayDash = (halfDayPct / 100) * circumference;
    
    const presentCircle = document.getElementById('piePresent');
    if (presentCircle) {
        presentCircle.setAttribute('stroke-dasharray', presentDash + ' ' + (circumference - presentDash));
        presentCircle.setAttribute('stroke-dashoffset', '0');
    }
    
    const lateCircle = document.getElementById('pieLate');
    if (lateCircle) {
        lateCircle.setAttribute('stroke-dasharray', lateDash + ' ' + (circumference - lateDash));
        lateCircle.setAttribute('stroke-dashoffset', '-' + presentDash);
    }
    
    const absentCircle = document.getElementById('pieAbsent');
    if (absentCircle) {
        absentCircle.setAttribute('stroke-dasharray', absentDash + ' ' + (circumference - absentDash));
        absentCircle.setAttribute('stroke-dashoffset', '-' + (presentDash + lateDash));
    }
    
    // Half-Day segment
    const halfDayCircle = document.getElementById('pieHalfDay');
    if (halfDayCircle) {
        halfDayCircle.setAttribute('stroke-dasharray', halfDayDash + ' ' + (circumference - halfDayDash));
        halfDayCircle.setAttribute('stroke-dashoffset', '-' + (presentDash + lateDash + absentDash));
    }
    
    const pl = document.getElementById('piePresentLabel');
    const ll = document.getElementById('pieLateLabel');
    const al = document.getElementById('pieAbsentLabel');
    const hl = document.getElementById('pieHalfDayLabel');
    const presentItem = pl ? pl.closest('.pie-legend-item') : null;
    const lateItem = ll ? ll.closest('.pie-legend-item') : null;
    const absentItem = al ? al.closest('.pie-legend-item') : null;
    const halfDayItem = hl ? hl.closest('.pie-legend-item') : null;
    
    if (pl) pl.textContent = Math.round(presentPct) + '%';
    if (ll) ll.textContent = Math.round(latePct) + '%';
    if (al) al.textContent = Math.round(absentPct) + '%';
    if (hl) hl.textContent = Math.round(halfDayPct) + '%';
    if (presentItem) presentItem.setAttribute('data-value', String(present));
    if (lateItem) lateItem.setAttribute('data-value', String(late));
    if (absentItem) absentItem.setAttribute('data-value', String(absent));
    if (halfDayItem) halfDayItem.setAttribute('data-value', String(halfDay || 0));

    // Center Total Label Handling
    const centerNumber = document.getElementById('pieCenterNumber');
    if (centerNumber) {
        centerNumber.textContent = total;
        // If true zero state, ensure text remains readable
        if (total === 0) {
            centerNumber.textContent = '0';
        }
    }
}

// ============================================
// FETCH REAL ATTENDANCE DATA FOR CHARTS
// ============================================

// All chart date windows are expressed in the SCHOOL's local timezone
// (Asia/Manila). Using Date#toISOString() would yield the UTC date and, for
// Manila users before 08:00, shift the whole window back a day (so the "today"
// bar would actually be yesterday). These helpers keep the dashboard aligned
// with the server's manilaToday() used by the KPI cards.
function manilaYMD(date) {
    try {
        // en-CA formats as YYYY-MM-DD
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(date || new Date());
    } catch (e) {
        const d = date || new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
}
function shiftYMD(ymd, days) {
    const p = ymd.split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
    return d.toISOString().split('T')[0];
}

function fetchChartAttendanceData(period) {
    const todayYMD = manilaYMD(new Date());

    // Determine date range based on period
    let dateParam = '';

    switch(period) {
        case 'daily':
            dateParam = '&date=' + todayYMD;
            break;
        case 'weekly': {
            const weekStart = shiftYMD(todayYMD, -6);
            dateParam = '&start_date=' + weekStart + '&end_date=' + todayYMD;
            break;
        }
        case 'monthly':
        default: {
            const parts = todayYMD.split('-').map(Number);
            const monthStart = parts[0] + '-' + String(parts[1]).padStart(2, '0') + '-01';
            const lastDay = new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate();
            const monthEnd = parts[0] + '-' + String(parts[1]).padStart(2, '0') + '-' + String(lastDay).padStart(2, '0');
            dateParam = '&start_date=' + monthStart + '&end_date=' + monthEnd;
            break;
        }
    }
    
    const user = getCurrentUser();
    let url = APP.BACKEND + 'attendance_stats.php?action=get_chart_data' + dateParam;
    
    if (user && user.role === 'Teacher' && user.grade && user.section) {
        url += '&grade=' + encodeURIComponent(user.grade) + '&section=' + encodeURIComponent(user.section);
    }
    
    return fetch(url, { credentials: 'include' })
        .then(response => {
            if (!response.ok) throw new Error('HTTP error: ' + response.status);
            return response.json();
        })
        .then(data => {
            if (data.success) {
                return data.data;
            }
            return null;
        })
        .catch(error => {
            console.error('Error fetching chart data:', error);
            return null;
        });
}

// ============================================
// WEEKLY / MONTHLY CHART - STACKED STATUS BARS
// ============================================

let attendanceTrendRequestId = 0;

const CHART_STATUS_COLORS = {
    present: '#10b981',
    late: 'var(--school-gold)',
    half_day: '#7c3aed',
    absent: '#ef4444'
};

function updateWeeklyChart(stats, period) {
    console.log(' updateWeeklyChart called with period:', period);
    
    const requestId = ++attendanceTrendRequestId;
    
    const loadingEl = document.getElementById('weeklyChartLoading');
    const emptyEl = document.getElementById('weeklyChartEmpty');
    const containerEl = document.getElementById('weeklyChartContainer');
    const barsContainer = document.getElementById('weeklyBars');
    const labelsContainer = document.getElementById('chartLabels');
    
    if (loadingEl) loadingEl.style.setProperty('display', 'flex', 'important');
    if (emptyEl) emptyEl.style.setProperty('display', 'none', 'important');
    if (containerEl) containerEl.style.setProperty('display', 'none', 'important');
    
    if (!barsContainer) {
        console.warn(' weeklyBars container not found');
        return;
    }
    
    if (!period) {
        period = 'weekly';
        console.log(' Period defaulted to: weekly');
    }
    
    barsContainer.innerHTML = '';
    
    // Get real data
    fetchChartAttendanceData(period).then(realData => {
        // Prevent stale requests from updating the active chart
        if (requestId !== attendanceTrendRequestId) {
            console.log(' Discarding stale chart request:', requestId);
            return;
        }
        
        let displayData = [];
        let displayLabels = [];
        let displayTooltips = [];
        
        if (realData && realData.daily_attendance && realData.daily_attendance.length > 0) {
            // Use real data from API
            const dailyData = realData.daily_attendance || [];
            
            // Process based on period
            if (period === 'monthly') {
                const weekdayData = processMonthlyData(dailyData);
                displayData = weekdayData.values;
                displayLabels = weekdayData.labels;
                displayTooltips = weekdayData.tooltips || [];
            } else {
                const weeklyData = processWeeklyData(dailyData);
                displayData = weeklyData.values;
                displayLabels = weeklyData.labels;
                displayTooltips = weeklyData.tooltips || [];
            }
        } else {
            // No data
            if (loadingEl) loadingEl.style.setProperty('display', 'none', 'important');
            if (emptyEl) emptyEl.style.setProperty('display', 'flex', 'important');
            if (containerEl) containerEl.style.setProperty('display', 'none', 'important');
            return;
        }
        
        if (displayData.length === 0) {
            if (loadingEl) loadingEl.style.setProperty('display', 'none', 'important');
            if (emptyEl) emptyEl.style.setProperty('display', 'flex', 'important');
            if (containerEl) containerEl.style.setProperty('display', 'none', 'important');
            return;
        }
        
        console.log(' Displaying', displayData.length, 'stacked bars');
        
        // Find max total for scaling
        const maxTotal = Math.max(...displayData.map(d => d.total), 1);
        
        // Create stacked bars
        displayData.forEach((dayData, index) => {
            const bar = document.createElement('div');
            bar.className = 'stacked-bar';
            bar.style.animationDelay = (index * 0.08) + 's';
            
            const { present, late, half_day, absent, total } = dayData;
            const heightPercent = total === 0 ? 2 : Math.max(8, (total / maxTotal) * 90);
            
            bar.style.height = heightPercent + '%';
            
            // Build stacked segments container (bottom to top: absent, half_day, late, present)
            const segmentsWrap = document.createElement('div');
            segmentsWrap.className = 'stacked-segments';
            
            const segments = [
                { key: 'absent', count: absent, color: CHART_STATUS_COLORS.absent },
                { key: 'half_day', count: half_day, color: CHART_STATUS_COLORS.half_day },
                { key: 'late', count: late, color: CHART_STATUS_COLORS.late },
                { key: 'present', count: present, color: CHART_STATUS_COLORS.present },
            ];
            
            segments.forEach(seg => {
                if (seg.count > 0 && total > 0) {
                    const segEl = document.createElement('div');
                    segEl.className = 'stacked-segment';
                    segEl.style.height = ((seg.count / total) * 100) + '%';
                    segEl.style.backgroundColor = seg.color;
                    segEl.title = seg.key.replace('_', ' ') + ': ' + seg.count;
                    segmentsWrap.appendChild(segEl);
                }
            });
            
            // If no records at all, show a faint baseline
            if (total === 0) {
                bar.classList.add('bar-zero');
            }
            
            bar.appendChild(segmentsWrap);
            
            // Value label above bar
            const valueLabel = document.createElement('div');
            valueLabel.className = 'bar-value-label';
            valueLabel.textContent = total;
            bar.appendChild(valueLabel);
            
            // Tooltip with full breakdown
            const tooltipParts = [];
            if (present > 0) tooltipParts.push('Present: ' + present);
            if (late > 0) tooltipParts.push('Late: ' + late);
            if (half_day > 0) tooltipParts.push('Half-Day: ' + half_day);
            if (absent > 0) tooltipParts.push('Absent: ' + absent);
            bar.title = tooltipParts.length > 0
                ? displayTooltips[index] + '\n' + tooltipParts.join(' | ')
                : displayTooltips[index] || displayLabels[index];
            
            barsContainer.appendChild(bar);
        });
        
        // Update labels
        if (labelsContainer) {
            let labelsHTML = '';
            displayLabels.forEach(label => {
                labelsHTML += '<span>' + label + '</span>';
            });
            labelsContainer.innerHTML = labelsHTML;
        }
        
        if (loadingEl) loadingEl.style.setProperty('display', 'none', 'important');
        if (emptyEl) emptyEl.style.setProperty('display', 'none', 'important');
        if (containerEl) containerEl.style.setProperty('display', 'flex', 'important');
        
    }).catch(error => {
        console.error('Error updating chart:', error);
        if (loadingEl) loadingEl.style.setProperty('display', 'none', 'important');
        if (emptyEl) {
            emptyEl.style.setProperty('display', 'flex', 'important');
            emptyEl.innerHTML = '<i class="bi bi-exclamation-triangle text-muted mb-2" style="font-size: 1.5rem; opacity: 0.5;"></i><span class="text-muted" style="font-size: 0.85rem;">Failed to load attendance data</span>';
        }
        if (containerEl) containerEl.style.setProperty('display', 'none', 'important');
    });
}

// ============================================
// PROCESS DAILY DATA FOR WEEKLY VIEW
// ============================================

function processWeeklyData(dailyData) {
    if (!dailyData || dailyData.length === 0) {
        return { values: [], labels: [], tooltips: [] };
    }
    
    const values = [];
    const labels = [];
    const tooltips = [];
    
    dailyData.forEach(d => {
        const date = new Date(d.date + 'T00:00:00');
        values.push({
            present: d.present || 0,
            late: d.late || 0,
            half_day: d.half_day || 0,
            absent: d.absent || 0,
            total: d.total_records || 0,
        });
        labels.push(date.toLocaleDateString('en-US', { weekday: 'short' }));
        tooltips.push(date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    });
    
    return { values, labels, tooltips };
}

// ============================================
// PROCESS DAILY DATA FOR MONTHLY VIEW
// ============================================

function processMonthlyData(dailyData) {
    if (!dailyData || dailyData.length === 0) {
        return { values: [], labels: [], tooltips: [] };
    }
    
    const values = [];
    const labels = [];
    const tooltips = [];
    
    dailyData.forEach(d => {
        const date = new Date(d.date + 'T00:00:00');
        values.push({
            present: d.present || 0,
            late: d.late || 0,
            half_day: d.half_day || 0,
            absent: d.absent || 0,
            total: d.total_records || 0,
        });
        const dateString = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        labels.push(dateString);
        tooltips.push(dateString);
    });
    
    return { values, labels, tooltips };
}

// ============================================
// GET CURRENT USER HELPER  canonical impl in js/core/data.js
// ============================================

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.updatePieChart = updatePieChart;
window.updateWeeklyChart = updateWeeklyChart;
window.fetchChartAttendanceData = fetchChartAttendanceData;
window.manilaYMD = manilaYMD;
window.shiftYMD = shiftYMD;
window.processWeeklyData = processWeeklyData;
window.processMonthlyData = processMonthlyData;

console.log(' Dashboard charts module loaded - Real attendance data!');
