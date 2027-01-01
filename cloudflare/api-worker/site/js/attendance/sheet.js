// ============================================
// ATTENDANCE SHEET (SF2) RENDERER MODULE
// ============================================

// ============================================
// TABLE LOADING OVERLAY
// ============================================

function showTableLoading(show) {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) {
        overlay.style.display = show ? 'flex' : 'none';
    }
}

// ============================================
// RENDER ATTENDANCE SHEET - OFFICIAL SF2 STRUCTURE
// ============================================

function renderAttendanceSheet(students, month, year, daysInMonth, schoolDays) {
    console.log(' Rendering SF2 Official Structure with', students.length, 'students');
    
    if (!students || students.length === 0) {
        showNoDataMessage('No students found.');
        return;
    }
    
    if (students.length > 0) {
        console.log(' First student data:', students[0]);
    }
    
    const grades = students.map(s => String(s.grade));
    const uniqueGrades = [...new Set(grades)];
    
    if (uniqueGrades.length > 1) {
        console.warn(' Multiple grades found in data:', uniqueGrades);
        if (typeof AttendanceState !== 'undefined' && AttendanceState.currentGrade) {
            const requestedGrade = String(AttendanceState.currentGrade);
            students = students.filter(s => String(s.grade) === requestedGrade);
            console.log(' Filtered to', students.length, 'students with grade', requestedGrade);
            if (students.length === 0) {
                showNoDataMessage('No students found for Grade ' + requestedGrade);
                return;
            }
        } else {
            console.warn(' No grade set in state, rendering all students');
        }
    }
    
    if (typeof AttendanceState !== 'undefined') {
        AttendanceState.setStudents(students);
        AttendanceState.setCurrentMonth(month);
        AttendanceState.setCurrentYear(year);
    }
    
    const thead = document.getElementById('matrixHead');
    const tbody = document.getElementById('matrixBody');
    const noData = document.getElementById('noDataMessage');
    const matrix = document.getElementById('attendanceMatrix');
    
    if (!thead || !tbody) {
        console.error('Matrix elements not found!');
        return;
    }
    
    if (noData) noData.style.display = 'none';
    if (matrix) matrix.style.display = 'table';
    
    // ============================================
    // SMART CALENDAR GENERATION  SCHOOL-CALENDAR DRIVEN
    // Columns are ONLY the applicable school days supplied by the backend
    // (attendance_api.php get_matrix -> school_days), which derives them from
    // school_calendar + weekends via attendance_logic.php. Weekends/holidays
    // never become columns unless explicitly configured as class days.
    // ============================================
    
    const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; // Date.getDay() indexing
    const DAY_ABBR = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    const isTeacherView = typeof isTeacher === 'function' ? isTeacher() : false;
    
    const totalDays = daysInMonth || new Date(year, month - 1, 0).getDate();
    
    const calendarData = [];
    let schoolDayCount = 0;
    
    if (Array.isArray(schoolDays) && schoolDays.length > 0) {
        schoolDays.forEach(sd => {
            // weekday: 1=Mon..7=Sun (backend ISO)  JS getDay index
            const jsDow = sd.weekday % 7;
            const isMakeup = !!(sd.is_makeup || sd.day_type === 'makeup_class' || sd.weekday > 5);
            calendarData.push({
                day: sd.day,
                dayOfWeek: jsDow,
                dayName: isMakeup ? (DAY_NAMES[jsDow] + '*') : DAY_NAMES[jsDow],
                dayAbbr: DAY_ABBR[jsDow],
                isWeekend: false, // exceptional makeup days render as school days
                isHoliday: false,
                isSchoolDay: true,
                isMakeup: isMakeup,
                dayType: sd.day_type || (isMakeup ? 'makeup_class' : 'school_day'),
                dateObj: new Date(year, month - 1, sd.day),
                isoDate: sd.date
            });
            schoolDayCount++;
        });
    } else {
        // Fallback (should not normally happen): weekdays only.
        console.warn(' school_days missing from response  falling back to Mon-Fri');
        for (let d = 1; d <= totalDays; d++) {
            const dow = new Date(year, month - 1, d).getDay();
            if (dow === 0 || dow === 6) continue;
            calendarData.push({
                day: d, dayOfWeek: dow, dayName: DAY_NAMES[dow], dayAbbr: DAY_ABBR[dow],
                isWeekend: false, isHoliday: false, isSchoolDay: true,
                dateObj: new Date(year, month - 1, d)
            });
            schoolDayCount++;
        }
    }
    
    console.log(' School-day columns rendered:', schoolDayCount);
    
    // ============================================
    // BUILD HEADER - WEEK GROUPS + DATES (2-level date header)
    // Preserves Mon-Fri filtering and explicit makeup-class behavior.
    // Week groups are computed dynamically from displayed calendar dates.
    // ============================================
    const pad2 = n => String(n).padStart(2, '0');
    const escAttr = (v) => String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

    // Group displayed date columns by calendar week (Monday-start). Contiguous in display order.
    const weekGroups = [];
    let currentWeekKey = null;
    calendarData.forEach((day, idx) => {
        const iso = day.isoDate || `${year}-${pad2(month)}-${pad2(day.day)}`;
        // Compute Monday (start) of this date's calendar week for grouping.
        // Use UTC parsing to avoid local timezone shifts.
        const dt = new Date(iso + 'T00:00:00Z');
        const dow = dt.getUTCDay(); // 0=Sun..6=Sat
        const diffToMon = (dow + 6) % 7; // Mon->0 ... Sun->6
        const mon = new Date(dt);
        mon.setUTCDate(dt.getUTCDate() - diffToMon);
        const weekKey = mon.toISOString().slice(0, 10);
        day.isoDate = iso;
        if (weekKey !== currentWeekKey) {
            weekGroups.push({ weekKey, indices: [idx], weekIndex: weekGroups.length });
            currentWeekKey = weekKey;
        } else {
            weekGroups[weekGroups.length - 1].indices.push(idx);
        }
    });
    weekGroups.forEach((g, i) => {
        g.indices.forEach((ci) => { calendarData[ci].weekIndex = i; calendarData[ci].weekNum = i + 1; });
        g.isLast = i === weekGroups.length - 1;
    });
    // Subtle pastel palette (Week 1-5), cycles if ever >5
    const weekPalette = [
        { bg: '#eaf4ff', head: '#d7ebff', border: '#c3ddf7', text: '#1e3a5f' }, // 1 light blue
        { bg: '#edf8f0', head: '#dcf0e2', border: '#c5e4cf', text: '#14532d' }, // 2 light green
        { bg: '#fff8e6', head: '#ffefc7', border: '#f3dea0', text: '#78350f' }, // 3 light amber
        { bg: '#f5f0ff', head: '#e9ddff', border: '#d8c8f5', text: '#4c1d95' }, // 4 light lavender
        { bg: '#fff1f3', head: '#ffe0e6', border: '#f5c8d2', text: '#881337' }, // 5 light rose
    ];
    const weekColor = (i) => weekPalette[i % weekPalette.length];
    const weekColClass = (day, idx) => {
        const wi = (day.weekIndex != null ? day.weekIndex : 0);
        const inLastOfGroup = weekGroups[wi] && weekGroups[wi].indices[weekGroups[wi].indices.length - 1] === idx && !weekGroups[wi].isLast;
        return ` week-col week-${wi + 1}${inLastOfGroup ? ' week-sep-right' : ''}`;
    };
    const weekColStyle = (day) => {
        const wi = (day.weekIndex != null ? day.weekIndex : 0);
        const c = weekColor(wi);
        return ` style="--week-bg:${c.bg};--week-border:${c.border};"`;
    };

    let headerHtml = '<thead>';
    // Row 1 (top): weekly grouping above date columns
    headerHtml += '<tr class="header-week">';
    headerHtml += '<th class="col-no" rowspan="3">No.</th>';
    headerHtml += '<th class="col-name" rowspan="3">NAME<br><span style="font-weight:400; font-size:0.5rem;">(Last Name, First Name, Middle Name)</span></th>';
    headerHtml += '<th class="col-id" rowspan="3">ID</th>';
    weekGroups.forEach((g) => {
        const c = weekColor(g.weekIndex);
        const sep = g.isLast ? '' : ' week-sep-right';
        headerHtml += `<th scope="colgroup" class="week-group-header week-${g.weekIndex + 1}${sep}" colspan="${g.indices.length}" style="--week-bg:${c.head};--week-border:${c.border};--week-text:${c.text};background:${c.head};color:${c.text};border-right-color:${c.border};">WEEK ${g.weekIndex + 1}</th>`;
    });
    headerHtml += '<th class="col-total-header" colspan="2" rowspan="2" style="font-size:0.65rem;">Total</th>';
    headerHtml += '<th class="col-remarks-header" rowspan="3" style="font-size:0.6rem;">Remarks</th>';
    if (isTeacherView) {
        headerHtml += '<th class="col-actions-header" rowspan="3" style="font-size:0.6rem;">Actions</th>';
    }
    headerHtml += '</tr>';

    // Row 2: individual date + weekday headers
    headerHtml += '<tr class="header-main">';
    calendarData.forEach((day, idx) => {
        const isoDate = day.isoDate || `${year}-${pad2(month)}-${pad2(day.day)}`;
        const clickable = isTeacherView ? ' date-header-clickable' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        const makeupTitle = day.isMakeup ? ` (Approved makeup class${day.dayType ? ': ' + day.dayType : ''})` : '';
        const wi = (day.weekIndex != null ? day.weekIndex : 0);
        const c = weekColor(wi);
        const inLastOfGroup = weekGroups[wi] && weekGroups[wi].indices[weekGroups[wi].indices.length - 1] === idx && !weekGroups[wi].isLast;
        const weekCls = ` week-col week-${wi + 1}${inLastOfGroup ? ' week-sep-right' : ''}`;
        headerHtml += `<th scope="col" class="col-date-header${clickable}${makeupClass}${weekCls}" data-attendance-date="${isoDate}"
            data-day="${day.day}" data-weekday="${day.dayOfWeek}" data-week="${wi + 1}" data-day-type="${escAttr(day.dayType || 'school_day')}" style="--week-bg:${c.bg};--week-border:${c.border};"${isTeacherView ? ` title="${escAttr('Open attendance actions for ' + day.dayName + ' ' + day.day + makeupTitle)}"` : (makeupTitle ? ` title="${escAttr(day.dayName + ' ' + day.day + makeupTitle)}"` : '')}>
            <span class="date-number">${day.day}</span>
            <span class="date-weekday">${day.dayName}</span>
        </th>`;
    });
    // Total header covered by rowspan=2 from row 1; Remarks/Actions covered by rowspan=3
    headerHtml += '</tr>';

    // Row 3: Sub-header (A/P totals)
    headerHtml += '<tr class="header-sub">';
    calendarData.forEach((day, idx) => {
        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const wi = (day.weekIndex != null ? day.weekIndex : 0);
        const c = weekColor(wi);
        const inLastOfGroup = weekGroups[wi] && weekGroups[wi].indices[weekGroups[wi].indices.length - 1] === idx && !weekGroups[wi].isLast;
        let dayClass = 'col-date-sub week-col week-' + (wi + 1);
        if (inLastOfGroup) dayClass += ' week-sep-right';
        if (isWeekend) dayClass += ' weekend';
        if (isHoliday) dayClass += ' holiday';
        if (day.isMakeup) dayClass += ' makeup';
        headerHtml += `<th class="${dayClass}" style="--week-bg:${c.bg};--week-border:${c.border};"></th>`;
    });
    headerHtml += '<th class="col-total-sub" style="font-size:0.5rem;">A</th>';
    headerHtml += '<th class="col-total-sub" style="font-size:0.5rem;">P</th>';
    headerHtml += '</tr>';
    headerHtml += '</thead>';
    
    thead.innerHTML = headerHtml;
    
    // DAILY HEADER ACTIONS: bind click handlers to fresh header elements.
    // The DOM is rebuilt on every render, so binding here (not globally)
    // guarantees exactly one listener per header and no accumulation.
    if (isTeacherView && typeof openDailyActionsModal === 'function') {
        thead.querySelectorAll('.date-header-clickable').forEach(th => {
            th.addEventListener('click', function () {
                openDailyActionsModal(this.dataset.attendanceDate);
            });
        });
    }
    
    // ============================================
    // BUILD BODY - OFFICIAL SF2 STRUCTURE
    // ============================================
    
    let tbodyHtml = '<tbody>';
    
    // Canonical SF2 roster order (deterministic): Male, Female, others; within each group
    // preserve backend order (handlers/attendance.js + handlers/reports.js buildSf2). Do NOT
    // re-sort by display name — that diverges from SF2. Backend uses stable tiebreakers
    // (name + student_id + id). Filter preserves order.
    const isG = (s, g) => s.gender && String(s.gender).toLowerCase() === g;
    const maleStudents = students.filter(s => isG(s, 'male'));
    const femaleStudents = students.filter(s => isG(s, 'female'));
    // Never silently drop a student: anything not Male/Female renders in its own block.
    const otherStudents = students.filter(s => !s.gender || (!isG(s, 'male') && !isG(s, 'female')));
    
    console.log(' Male students:', maleStudents.length);
    console.log(' Female students:', femaleStudents.length);
    console.log(' Other/undisclosed students:', otherStudents.length);
    
    let studentNo = 1;
    let dailyTotals = {};
    let maleDailyTotals = {};
    let femaleDailyTotals = {};
    let otherDailyTotals = {};
    let totalP = 0, totalA = 0;
    let maleTotalP = 0, maleTotalA = 0;
    let femaleTotalP = 0, femaleTotalA = 0;
    let otherTotalP = 0, otherTotalA = 0;
    
    // Initialize daily totals
    calendarData.forEach(day => {
        if (day.isSchoolDay) {
            dailyTotals[day.day] = { present: 0, absent: 0 };
            maleDailyTotals[day.day] = { present: 0, absent: 0 };
            femaleDailyTotals[day.day] = { present: 0, absent: 0 };
            otherDailyTotals[day.day] = { present: 0, absent: 0 };
        } else {
            dailyTotals[day.day] = { present: 0, absent: 0, isWeekend: true };
            maleDailyTotals[day.day] = { present: 0, absent: 0, isWeekend: true };
            femaleDailyTotals[day.day] = { present: 0, absent: 0, isWeekend: true };
            otherDailyTotals[day.day] = { present: 0, absent: 0, isWeekend: true };
        }
    });
    
    // Function to render student rows
    function renderStudentRows(studentList, gender) {
        let rows = '';
        let genderP = 0;
        let genderA = 0;
        
        if (studentList.length === 0) return { rows: '', genderTotalP: 0, genderTotalA: 0 };
        
        studentList.forEach(student => {
            let p = 0, a = 0;
            
            const attendanceMap = {};
            if (student.attendance) {
                student.attendance.forEach(record => {
                    attendanceMap[record.date] = record;
                });
            }
            
            //  UPDATED: Use formatStudentName for display
            const displayName = formatStudentName(student);
            // Escape before inserting into HTML attributes/elements: names may
            // legitimately contain quotes or ampersands (e.g. imported data),
            // and raw injection would break the row markup / data-* attributes.
            const safeName = (typeof escapeHtml === 'function') ? escapeHtml(displayName) : displayName;
            const nameClass = isTeacherView ? 'col-name student-name clickable' : 'col-name student-name';
            const clickAttr = isTeacherView ? `data-student-id="${student.id}" data-student-name="${safeName}"` : '';
            
            let rowHtml = `<tr data-student-id="${student.id}" data-student-code="${escapeHtml(student.student_id || '')}" data-student-name="${safeName}" data-gender="${gender}">
                <td class="col-no student-no">${studentNo}</td>
                <td class="${nameClass}" ${clickAttr}>${safeName}</td>
                <td class="col-id student-id">${escapeHtml(student.student_id || 'N/A')}</td>`;
            
            calendarData.forEach((day, idx) => {
                const dateStr = day.isoDate || `${year}-${String(month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
                const record = attendanceMap[dateStr];
                
                let symbol = '\u2014';  // No Record: em dash
                let cls = 'status-norecord';
                const isWeekend = day.isWeekend;
                const isHoliday = day.isHoliday;
                
                if (isHoliday) {
                    symbol = 'H';
                    cls = 'status-holiday';
                } else if (isWeekend) {
                    symbol = '\u2013';  // Weekend: en dash
                    cls = 'status-weekend';
                } else if (record) {
                    if (record.status === 'Present') {
                        symbol = '\u2713';  // Present: check mark
                        cls = 'status-present';
                        p++;
                        dailyTotals[day.day].present++;
                        if (gender === 'Male') maleDailyTotals[day.day].present++;
                        else if (gender === 'Female') femaleDailyTotals[day.day].present++;
                        else otherDailyTotals[day.day].present++;
                    } else if (record.status === 'Late') {
                        symbol = 'L';
                        cls = 'status-late';
                        p++;
                        dailyTotals[day.day].present++;
                        if (gender === 'Male') maleDailyTotals[day.day].present++;
                        else if (gender === 'Female') femaleDailyTotals[day.day].present++;
                        else otherDailyTotals[day.day].present++;
                    } else if (record.status === 'Half-Day') {
                        symbol = '\u00BD';  // Half-Day: 1/2
                        cls = 'status-halfday';
                        // Often counted as present in DepEd, check logic - we'll count as present here to match Late behavior
                        p++;
                        dailyTotals[day.day].present++;
                        if (gender === 'Male') maleDailyTotals[day.day].present++;
                        else if (gender === 'Female') femaleDailyTotals[day.day].present++;
                        else otherDailyTotals[day.day].present++;
                    } else if (record.status === 'Missing Time Out') {
                        symbol = '!?';
                        cls = 'status-missing';
                        // Assuming Missing Time Out still counts as present for the day
                        p++;
                        dailyTotals[day.day].present++;
                        if (gender === 'Male') maleDailyTotals[day.day].present++;
                        else if (gender === 'Female') femaleDailyTotals[day.day].present++;
                        else otherDailyTotals[day.day].present++;
                    } else if (record.status === 'Absent') {
                        symbol = '\u00D7';  // Absent: multiplication sign
                        cls = 'status-absent';
                        a++;
                        dailyTotals[day.day].absent++;
                        if (gender === 'Male') maleDailyTotals[day.day].absent++;
                        else if (gender === 'Female') femaleDailyTotals[day.day].absent++;
                        else otherDailyTotals[day.day].absent++;
                    } else if (record.status === 'Excused') {
                        symbol = 'E';
                        cls = 'status-excused';
                    }
                }
                
                const dayClass = isWeekend ? ' weekend' : '';
                const holidayClass = isHoliday ? ' holiday' : '';
                const makeupCellClass = day.isMakeup ? ' makeup' : '';
                const wCls = weekColClass(day, idx);
                const wStyle = weekColStyle(day);
                rowHtml += `<td class="col-date ${cls}${dayClass}${holidayClass}${makeupCellClass}${wCls}${isTeacherView ? ' cell-editable' : ''}"${wStyle} data-date="${dateStr}" data-student-id="${student.id}" data-week="${(day.weekIndex!=null?day.weekIndex:0)+1}"${day.isMakeup ? ' data-day-type="makeup_class"' : ''}>${symbol}</td>`;
            });
            
            totalP += p;
            totalA += a;
            genderP += p;
            genderA += a;
            
            if (gender === 'Male') {
                maleTotalP += p;
                maleTotalA += a;
            } else if (gender === 'Female') {
                femaleTotalP += p;
                femaleTotalA += a;
            } else {
                otherTotalP += p;
                otherTotalA += a;
            }
            
            let actionsHtml = '';
            if (isTeacherView) {
                actionsHtml = `
                    <td class="col-actions">
                        <div class="action-dropdown">
                            <button class="action-btn" onclick="toggleStudentActions(${student.id}, event)" title="Student Actions">
                                <i class="bi bi-three-dots-vertical"></i>
                            </button>
                            <div class="action-menu" id="actionMenu_${student.id}" style="display:none;">
                                <a href="#" onclick="editStudentFromAttendance(${student.id}); return false;">
                                    <i class="bi bi-pencil"></i> Edit Student
                                </a>
                                <a href="#" onclick="dropStudentFromAttendance(${student.id}); return false;">
                                    <i class="bi bi-box-arrow-right"></i> Drop Student
                                </a>
                            </div>
                        </div>
                    </td>
                `;
            }
            
            // OFFICIAL ORDER: Absent | Present
            rowHtml += `<td class="col-total total-a">${a}</td>
                        <td class="col-total total-p">${p}</td>
                        <td class="col-remarks remarks-cell"></td>
                        ${actionsHtml}</tr>`;
            
            rows += rowHtml;
            studentNo++;
        });
        
        return { rows, genderTotalP: genderP, genderTotalA: genderA };
    }
    
    // ============================================
    // RENDER MALE STUDENTS
    // ============================================
    
    if (maleStudents.length > 0) {
        const result = renderStudentRows(maleStudents, 'Male');
        tbodyHtml += result.rows;
        maleTotalP = result.genderTotalP;
        maleTotalA = result.genderTotalA;
    }
    
    // MALE TOTAL Per Day
    tbodyHtml += `<tr class="gender-totals-row male-totals">
        <td class="col-no"><strong>${maleStudents.length}</strong></td>
        <td class="col-name" style="text-align:right; font-weight:700; font-size:0.75rem; color:#1e40af;">
            <span style="background:#dbeafe; padding:2px 10px; border-radius:4px;">MALE TOTAL Per Day</span>
        </td>
        <td class="col-id"></td>`;
    
    calendarData.forEach((day, idx) => {
        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        const wCls = weekColClass(day, idx);
        const wStyle = weekColStyle(day);
        if (isHoliday) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-holiday">H</span></td>`;
        } else if (isWeekend) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-weekend"></span></td>`;
        } else {
            const totals = maleDailyTotals[day.day] || { present: 0, absent: 0 };
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}>
                <span class="total-present" style="font-weight:700; color:#10b981;">${totals.present || 0}</span>
            </td>`;
        }
    });
    
    // OFFICIAL ORDER: Absent | Present
    tbodyHtml += `<td class="col-total total-a">${maleTotalA}</td>
                  <td class="col-total total-p">${maleTotalP}</td>
                  <td class="col-remarks"></td>
                  ${isTeacherView ? '<td class="col-actions"></td>' : ''}</tr>`;
    
    // ============================================
    // RENDER FEMALE STUDENTS
    // ============================================
    
    if (femaleStudents.length > 0) {
        const result = renderStudentRows(femaleStudents, 'Female');
        tbodyHtml += result.rows;
        femaleTotalP = result.genderTotalP;
        femaleTotalA = result.genderTotalA;
    }
    
    // FEMALE TOTAL Per Day
    tbodyHtml += `<tr class="gender-totals-row female-totals">
        <td class="col-no"><strong>${femaleStudents.length}</strong></td>
        <td class="col-name" style="text-align:right; font-weight:700; font-size:0.75rem; color:#9d174d;">
            <span style="background:#fce7f3; padding:2px 10px; border-radius:4px;">FEMALE TOTAL Per Day</span>
        </td>
        <td class="col-id"></td>`;
    
    calendarData.forEach((day, idx) => {
        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        const wCls = weekColClass(day, idx);
        const wStyle = weekColStyle(day);
        if (isHoliday) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-holiday">H</span></td>`;
        } else if (isWeekend) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-weekend"></span></td>`;
        } else {
            const totals = femaleDailyTotals[day.day] || { present: 0, absent: 0 };
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}>
                <span class="total-present" style="font-weight:700; color:#10b981;">${totals.present || 0}</span>
            </td>`;
        }
    });
    
    // OFFICIAL ORDER: Absent | Present
    tbodyHtml += `<td class="col-total total-a">${femaleTotalA}</td>
                  <td class="col-total total-p">${femaleTotalP}</td>
                  <td class="col-remarks"></td>
                  ${isTeacherView ? '<td class="col-actions"></td>' : ''}</tr>`;
    
    // ============================================
    // RENDER OTHER/UNDISCLOSED GENDER STUDENTS
    // (rendered only when such students exist, so nobody disappears)
    // ============================================
    
    if (otherStudents.length > 0) {
        const result = renderStudentRows(otherStudents, 'Other');
        tbodyHtml += result.rows;
        
        // OTHERS TOTAL Per Day (only shown when such students exist, so the
        // official Male/Female layout is unchanged for everyone else)
        tbodyHtml += `<tr class="gender-totals-row other-totals">
            <td class="col-no"><strong>${otherStudents.length}</strong></td>
            <td class="col-name" style="text-align:right; font-weight:700; font-size:0.75rem; color:#334155;">
                <span style="background:#e2e8f0; padding:2px 10px; border-radius:4px;">OTHERS TOTAL Per Day</span>
            </td>
            <td class="col-id"></td>`;
        
        calendarData.forEach((day, idx) => {
            const isWeekend = day.isWeekend;
            const isHoliday = day.isHoliday;
            const dayClass = isWeekend ? ' weekend' : '';
            const holidayClass = isHoliday ? ' holiday' : '';
            const makeupClass = day.isMakeup ? ' makeup' : '';
            const wCls = weekColClass(day, idx);
            const wStyle = weekColStyle(day);
            if (isHoliday) {
                tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-holiday">H</span></td>`;
            } else if (isWeekend) {
                tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-weekend"></span></td>`;
            } else {
                const totals = otherDailyTotals[day.day] || { present: 0, absent: 0 };
                tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}>
                    <span class="total-present" style="font-weight:700; color:#10b981;">${totals.present || 0}</span>
                </td>`;
            }
        });
        
        // OFFICIAL ORDER: Absent | Present
        tbodyHtml += `<td class="col-total total-a">${otherTotalA}</td>
                      <td class="col-total total-p">${otherTotalP}</td>
                      <td class="col-remarks"></td>
                      ${isTeacherView ? '<td class="col-actions"></td>' : ''}</tr>`;
    }
    
    // ============================================
    // COMBINED TOTAL Per Day - BLACK FORMAT
    // ============================================
    
    const combinedP = maleTotalP + femaleTotalP + otherTotalP;
    const combinedA = maleTotalA + femaleTotalA + otherTotalA;
    const totalStudentsCount = maleStudents.length + femaleStudents.length + otherStudents.length;

    tbodyHtml += `<tr class="gender-totals-row combined-totals">
        <td class="col-no"><strong>${totalStudentsCount}</strong></td>
        <td class="col-name" style="text-align:right; font-weight:700; font-size:0.8rem; color:#1a1a2e;">
            <span style="background:transparent; padding:2px 10px; border-radius:4px; border:1px solid #1a1a2e; font-weight:700; color:#1a1a2e;">COMBINED TOTAL Per Day</span>
        </td>
        <td class="col-id"></td>`;

    calendarData.forEach((day, idx) => {
        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        const wCls = weekColClass(day, idx);
        const wStyle = weekColStyle(day);
        if (isHoliday) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-holiday">H</span></td>`;
        } else if (isWeekend) {
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}><span class="total-weekend"></span></td>`;
        } else {
            const totals = dailyTotals[day.day] || { present: 0, absent: 0 };
            tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}>
                <span class="total-present" style="font-weight:700; color:#1a1a2e;">${totals.present || 0}</span>
            </td>`;
        }
    });

    tbodyHtml += `<td class="col-total total-a" style="font-weight:700; font-size:0.85rem; color:#1a1a2e;">${combinedA}</td>
                  <td class="col-total total-p" style="font-weight:700; font-size:0.85rem; color:#1a1a2e;">${combinedP}</td>
                  <td class="col-remarks"></td>
                  ${isTeacherView ? '<td class="col-actions"></td>' : ''}</tr>`;
    
    // ============================================
    // MONTHLY TOTALS ROW - OFFICIAL ORDER
    // ============================================
    
    tbodyHtml += `<tr class="monthly-totals">
        <td class="col-no"></td>
        <td class="col-name" style="text-align:right; font-weight:700; font-size:0.75rem;">Total for the Month</td>
        <td class="col-id"></td>`;
    
    calendarData.forEach((day, idx) => {
        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        const wCls = weekColClass(day, idx);
        const wStyle = weekColStyle(day);
        tbodyHtml += `<td class="col-date${dayClass}${holidayClass}${makeupClass}${wCls}"${wStyle}></td>`;
    });
    
    // OFFICIAL ORDER: Absent | Present
    tbodyHtml += `<td class="col-total total-a" style="font-weight:700; font-size:0.8rem; color:#ef4444;">${totalA}</td>
                  <td class="col-total total-p" style="font-weight:700; font-size:0.8rem; color:#10b981;">${totalP}</td>
                  <td class="col-remarks"></td>
                  ${isTeacherView ? '<td class="col-actions"></td>' : ''}</tr>`;
    
    tbodyHtml += '</tbody>';
    
    tbody.innerHTML = tbodyHtml;
    
    // ============================================
    // LEGEND UPDATE
    // ============================================
    
    updateSF2Legend();
    
    // ============================================
    // ATTACH EVENTS
    // ============================================
    
    if (isTeacherView) {
        console.log(' Teacher mode - attaching edit events');
        if (typeof attachTeacherAttendanceEvents === 'function') attachTeacherAttendanceEvents();
        if (typeof attachQuickAttendanceEvents === 'function') attachQuickAttendanceEvents();
        if (typeof removeAdminReadOnlyIndicator === 'function') removeAdminReadOnlyIndicator();
    } else {
        console.log(' Admin mode - read-only attendance');
        if (typeof addAdminReadOnlyIndicator === 'function') addAdminReadOnlyIndicator();
    }
    
    console.log(' SF2 Official Structure rendered successfully');
    console.log('    Male students:', maleStudents.length);
    console.log('    Female students:', femaleStudents.length);
    console.log('    Total students:', students.length);
    console.log('    School days:', schoolDayCount);
    
    // Signal that a complete render has finished (used by printSF2 to detect stale data)
    if (typeof incrementSF2RenderGeneration === 'function') incrementSF2RenderGeneration();
    
    // Populate print-only SF2 header/footer after table render
    if (typeof populateSF2PrintElements === 'function') populateSF2PrintElements();
    if (typeof populateSF2PrintFooter === 'function') populateSF2PrintFooter();

    // Check if there is a pending student focus from global search
    if (typeof window.checkAndFocusPendingStudent === 'function') {
        window.checkAndFocusPendingStudent();
    }
}

// ============================================
// UPDATE SF2 LEGEND - IMPROVED
// ============================================

function updateSF2Legend() {
    const legend = document.getElementById('attendanceLegend');
    if (!legend) {
        const legendContainer = document.querySelector('.legend-official');
        if (legendContainer) {
            legendContainer.id = 'attendanceLegend';
        }
    }
    
    const legendContainer = document.querySelector('.legend-official');
    if (!legendContainer) return;
    
    legendContainer.innerHTML = '';
    
    // CANONICAL STATUS VOCABULARY  matches attendance_logic.php, Reports,
    // Dashboard and the SF2 Excel export exactly. One vocabulary everywhere.
    const legendItems = [
        { symbol: '\u2713', label: 'Present',          color: '#10b981' },
        { symbol: 'L', label: 'Late',             color: '#f59e0b' },
        { symbol: '\u00BD', label: 'Half-Day',         color: '#8b1a1a' },
        { symbol: '\u00D7', label: 'Absent',           color: '#ef4444' },
        { symbol: 'E',  label: 'Excused',          color: '#8b5cf6' },
        { symbol: '\u2014', label: 'No Record',        color: '#94a3b8' }
    ];
    
    legendItems.forEach(item => {
        const span = document.createElement('span');
        span.className = 'legend-item';
        span.innerHTML = `
            <span class="legend-symbol" style="color:${item.color};">${item.symbol}</span>
            <span style="font-size:0.7rem; color:#475569;">${item.label}</span>
        `;
        legendContainer.appendChild(span);
    });
    
    // NOTE: Missing Time Out is intentionally NOT a legend item  it is
    // remark-level information in the canonical model (Present/Late status is
    // preserved with a warning remark), not a displayed SF2 status.
    
    if (typeof isTeacher === 'function' && isTeacher()) {
        const hint = document.createElement('span');
        hint.className = 'legend-item';
        hint.classList.add('sf2-legend-hint');
        hint.innerHTML = `
            <i class="bi bi-hand-index-thumb me-1"></i>
            Click any date cell to update
        `;
        legendContainer.appendChild(hint);
    }
}

function showNoDataMessage(message) {
    const noData = document.getElementById('noDataMessage');
    const matrix = document.getElementById('attendanceMatrix');
    const thead = document.getElementById('matrixHead');
    const tbody = document.getElementById('matrixBody');
    
    if (thead) thead.innerHTML = '';
    if (tbody) tbody.innerHTML = '';
    if (matrix) matrix.style.display = 'none';
    if (noData) {
        noData.style.display = 'block';
        const p = noData.querySelector('p');
        if (p) p.textContent = message || 'No students found.';
    }
}

// ============================================
// SF2 SCHOOL CONFIG CACHE
// Shares the same source as SF4 (sf4_config_api.php)
// ============================================

var _sf2SchoolConfigCache = null;
var _sf2SchoolConfigPromise = null;

function fetchSF2SchoolConfig() {
    if (_sf2SchoolConfigCache) return Promise.resolve(_sf2SchoolConfigCache);
    if (_sf2SchoolConfigPromise) return _sf2SchoolConfigPromise;
    
    _sf2SchoolConfigPromise = fetch(APP.BACKEND + 'sf4_config_api.php', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(json) {
            if (json.success && json.data) {
                _sf2SchoolConfigCache = json.data;
                return json.data;
            }
            return null;
        })
        .catch(function(err) {
            console.warn('SF2: Failed to fetch school config:', err);
            return null;
        });
    
    return _sf2SchoolConfigPromise;
}

// ============================================
// POPULATE SF2 PRINT ELEMENTS
// Fills print-only header with current state data
// ============================================

function populateSF2PrintElements() {
    if (typeof AttendanceState === 'undefined') return;
    
    var grade = AttendanceState.currentGrade || '';
    var section = AttendanceState.currentSection || '';
    var month = AttendanceState.currentMonth || 0;
    var year = AttendanceState.currentYear || 0;
    
    var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var monthName = month > 0 && month <= 12 ? monthNames[month - 1] : '';
    
    var schoolYear = document.getElementById('schoolYearFilter')?.value || '';
    var displayYear = schoolYear.split('-')[0] || String(year);
    
    // Header elements
    var hGrade = document.getElementById('sf2PrintGrade');
    var hSection = document.getElementById('sf2PrintSection');
    var hSY = document.getElementById('sf2PrintSY');
    var hMonth = document.getElementById('sf2PrintMonth');
    var hMonthYear = document.getElementById('sf2PrintMonthYear');
    var hDays = document.getElementById('sf2PrintDays');
    var hSchoolID = document.getElementById('sf2PrintSchoolID');
    var hSchoolName = document.getElementById('sf2PrintSchoolName');
    
    if (hGrade) hGrade.textContent = grade || '';
    if (hSection) hSection.textContent = section || '';
    if (hSY) hSY.textContent = schoolYear || '';
    if (hMonth) hMonth.textContent = monthName || '';
    if (hMonthYear) hMonthYear.textContent = monthName + ' ' + displayYear;
    if (hDays) {
        var schoolDaysCount = document.querySelectorAll('.attendance-official thead th.col-date-header').length;
        hDays.textContent = schoolDaysCount || '';
    }
    
    // Fetch school config for dynamic school ID, name, principal
    fetchSF2SchoolConfig().then(function(cfg) {
        if (!cfg) return;
        if (hSchoolID) hSchoolID.textContent = cfg.school_id || '';
        if (hSchoolName) hSchoolName.textContent = cfg.school_name || '';
    });
}

function populateSF2PrintFooter() {
    // Adviser from DOM
    var adviserEl = document.getElementById('sf2PrintAdviserName');
    var adviser = '';
    if (typeof AttendanceState !== 'undefined') {
        var adviserDom = document.getElementById('sf2Adviser');
        if (adviserDom) adviser = adviserDom.textContent || '';
    }
    if (adviserEl) adviserEl.textContent = adviser || 'Not assigned';
    
    // Principal from same source as SF4
    var principalEl = document.getElementById('sf2PrintPrincipalName');
    fetchSF2SchoolConfig().then(function(cfg) {
        if (!cfg) return;
        var principalName = cfg.principal || 'Not Assigned Yet';
        if (principalEl) principalEl.textContent = principalName;
    });
}

// ============================================
// EXPOSE GLOBALLY
// ============================================

window.showTableLoading = showTableLoading;
window.renderAttendanceSheet = renderAttendanceSheet;
window.updateSF2Legend = updateSF2Legend;
window.showNoDataMessage = showNoDataMessage;
window.populateSF2PrintElements = populateSF2PrintElements;
window.populateSF2PrintFooter = populateSF2PrintFooter;