const fs = require('fs');
const p = 'Z:/laragon/www/AttendSync/cloudflare/api-worker/site/js/attendance/sheet.js';
let s = fs.readFileSync(p, 'utf8');
function repAll(oldStr, newStr, label) {
  if (!s.includes(oldStr)) throw new Error('MISS ' + label + ': ' + oldStr.slice(0, 60));
  s = s.split(oldStr).join(newStr);
  console.log('ok', label);
}
// female/other/combined/monthly total cells need makeup class - normalize the repeated pattern
// The pattern appears with different totals var names; easier to do targeted replaces.
const blocks = [
  ['femaleDailyTotals', "const totals = femaleDailyTotals[day.day] || { present: 0, absent: 0 };"],
  ['otherDailyTotals', "const totals = otherDailyTotals[day.day] || { present: 0, absent: 0 };"],
  ['dailyTotals_combined', "const totals = dailyTotals[day.day] || { present: 0, absent: 0 };"],
];
for (const [label, totalsLine] of blocks) {
  const old = `        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';

        if (isHoliday) {
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}"><span class="total-holiday">H</span></td>\`;
        } else if (isWeekend) {
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}"><span class="total-weekend"></span></td>\`;
        } else {
            ${totalsLine}
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}">
                <span class="total-present" style="font-weight:700; color:#10b981;">\${totals.present || 0}</span>
            </td>\`;
        }`;
  const neu = `        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';

        if (isHoliday) {
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}\${makeupClass}"><span class="total-holiday">H</span></td>\`;
        } else if (isWeekend) {
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}\${makeupClass}"><span class="total-weekend"></span></td>\`;
        } else {
            ${totalsLine}
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}\${makeupClass}">
                <span class="total-present" style="font-weight:700; color:#10b981;">\${totals.present || 0}</span>
            </td>\`;
        }`;
  // combined has different color after my earlier fix attempt? check
  if (label === 'dailyTotals_combined') {
    // try with #1a1a2e too
  }
  try { repAll(old, neu, label); } catch(e) { console.log(e.message); }
}
// monthly totals row
repAll(`        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}"></td>\`;`,
`        const isWeekend = day.isWeekend;
        const isHoliday = day.isHoliday;
        const dayClass = isWeekend ? ' weekend' : '';
        const holidayClass = isHoliday ? ' holiday' : '';
        const makeupClass = day.isMakeup ? ' makeup' : '';
        tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}\${makeupClass}"></td>\`;`, 'monthly');
// combined color variant if present
try {
  repAll(`        } else {
            const totals = dailyTotals[day.day] || { present: 0, absent: 0 };
            tbodyHtml += \`<td class="col-date\${dayClass}\${holidayClass}\${makeupClass}">
                <span class="total-present" style="font-weight:700; color:#1a1a2e;">\${totals.present || 0}</span>
            </td>\`;
        }`, null, 'noop');
} catch(e){}
fs.writeFileSync(p, s);
console.log('done');
