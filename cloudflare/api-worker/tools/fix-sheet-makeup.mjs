import fs from 'fs';
const p = 'Z:/laragon/www/AttendSync/cloudflare/api-worker/site/js/attendance/sheet.js';
let s = fs.readFileSync(p, 'utf8');
function repAll(oldStr, newStr, label) {
  if (!s.includes(oldStr)) throw new Error('MISS ' + label + ': ' + oldStr.slice(0, 60));
  s = s.split(oldStr).join(newStr);
  console.log('ok', label);
}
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
  try { repAll(old, neu, label); } catch(e) { console.log(e.message); }
}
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
fs.writeFileSync(p, s);
console.log('done');
