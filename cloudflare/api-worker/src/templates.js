/**
 * Telegram message templates.
 *
 * Ported verbatim (emoji included) from
 * backend/telegram_api.php::getMessageTemplate() and ::replacePlaceholders().
 *
 * Resolution order, matching PHP exactly:
 *   1. settings table key  telegram_<type>_message
 *   2. the fallback below
 *   3. if the result is empty, a generic one-line fallback
 */
export const DEFAULT_SCHOOL_NAME = 'Agusan del Sur National Science High School';

export const TEMPLATES = {
  // ------------------------------------------------------------------ linking
  link: '✅ Guardian Link Confirmed\n\nGood day, {GuardianName}.\n\nYour Telegram account is now connected to AttendSync for {Students} at {School}.\n\nLinked on {Date} at {Time}.\n\nYou will now receive attendance updates from the school in this chat, including Time In, Time Out, Late Arrival, Absence, Half-Day, and Time-Out reminders for {Students}.\n\nIf you did not request this link, please contact the school immediately.\n\n— AttendSync · {School}',

  // ------------------------------------------------- attendance (scan-based)
  time_in: '✅ Attendance Recorded: Present\n\nGood day, Parent or Guardian.\n\nThis is to confirm that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, was recorded PRESENT for the {Session} session at {School} on {Date}.\n\nTime In: {Time}\n\nNo action is required if this record is correct. If it does not match your understanding, please contact the school so the record can be reviewed.\n\n— AttendSync · {School}',

  late: '⚠️ Attendance Recorded: Late\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, was recorded LATE for the {Session} session at {School} on {Date}.\n\nTime In: {Time}\n\nPunctuality helps your child take full part in the school day. We appreciate your support in reinforcing on-time arrival. If you believe this record is incorrect, please contact the school.\n\n— AttendSync · {School}',

  time_out: '✅ Time Out Recorded\n\nGood day, Parent or Guardian.\n\nThis is to confirm that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, recorded a Time Out for the {Session} session at {School} on {Date}.\n\nTime Out: {Time}\n\nIf this record does not match your understanding, please contact the school.\n\n— AttendSync · {School}',

  // ------------------------------------------------------------- absences
  absent: '📚 Absence Notice\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, was recorded as ABSENT at {School} on {Date}. No valid attendance scan was recorded for the {Session} session within the configured Time-In period.\n\nIf your child was present but unable to scan, please contact the school as soon as possible so the record can be corrected.\n\n— AttendSync · {School}',

  excused: '📝 Excused Absence Recorded\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, was recorded as EXCUSED for the {Session} session at {School} on {Date}.\n\nReason: {Reason}\n\nIf you have questions about this excused absence, please contact the school.\n\n— AttendSync · {School}',

  half_day: '🌓 Half-Day Attendance Notice\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, attended only one of the two sessions at {School} on {Date}.\n\nAttendance Status: Half-Day\nTime In: {Time}\n\nHalf-Day is not a full absence. If you believe this record is incorrect, please contact the school as soon as possible. Regular attendance in both sessions supports your child’s learning.\n\n— AttendSync · {School}',

  // ------------------------------------------------------------ time-outs
  time_out_warning: '⏰ Time Out Reminder\n\nGood day, Parent or Guardian.\n\nOur records show that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has a recorded Time In for the {Session} session at {School} on {Date}, but has not yet recorded a Time Out.\n\nTime In: {Time}\nTime Out window: opens {TimeOutStart}, reminder {TimeOutWarning}, closes {TimeOutEnd}\n\nPlease remind your child to scan their Time Out before leaving the campus. If no Time Out is recorded by the close of the window, a final Missing Time Out notice will follow.\n\n— AttendSync · {School}',

  missing_time_out: '⏰ Final Notice: Missing Time Out\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, recorded a Time In for the {Session} session at {School} on {Date}, but no Time Out scan has been recorded, and the configured Time Out window has now closed.\n\nTime In: {Time}\nTime Out window closed: {TimeOutEnd}\n\nThis notice does not mean your child is absent. It means only that the Time Out scan is missing for this session. Please contact your child to confirm their whereabouts, or contact the school if you need assistance. If your child has already left the campus, please disregard this notice once the Time Out has been verified with the school.\n\n— AttendSync · {School}',

  // ---------------------------------------------------------- manual edits
  manual_attendance_change: '✏️ Attendance Record Updated\n\nGood day, Parent or Guardian.\n\nThis is to inform you that the school updated the attendance record of {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, at {School} on {Date}.\n\nSession: {Session}\nPrevious status: {PreviousStatus}\nNew status: {NewStatus}\nRecorded at: {Time}\n\nAttendance records may be corrected by the school when necessary. If this change does not match your understanding, please contact the school so the record can be verified.\n\n— AttendSync · {School}',

  // ---------------------------------------------------------- risk notices
  risk_moderate_consecutive_absence: '⚠️ Attendance Risk Notice: Moderate\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has reached {ConsecutiveAbsences} consecutive absences at {School}.\n\nCurrent risk level: {RiskLevel}\nAttendance rate: {AttendanceRate}%\nConfigured threshold: {Threshold}\n\nPlease coordinate with the school if you need support or if this record requires correction.\n\n— AttendSync · {School}',

  risk_moderate_total_absence: '⚠️ Attendance Risk Notice: Moderate\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has accumulated {TotalAbsences} absences at {School}.\n\nCurrent risk level: {RiskLevel}\nAttendance rate: {AttendanceRate}%\nConfigured threshold: {Threshold}\n\nPlease coordinate with the school if you need support or if this record requires correction.\n\n— AttendSync · {School}',

  risk_moderate_consecutive_late: '⚠️ Attendance Risk Notice: Moderate\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has recorded {ConsecutiveLates} consecutive late arrivals at {School}.\n\nCurrent risk level: {RiskLevel}\nAttendance rate: {AttendanceRate}%\nConfigured threshold: {Threshold}\n\nPlease help your child arrive on time on the next school days.\n\n— AttendSync · {School}',

  risk_high_consecutive_absence: '🚨 Attendance Risk Notice: High\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has recorded {ConsecutiveAbsences} consecutive absences at {School}, which places the student at a HIGH risk level.\n\nCurrent risk level: {RiskLevel}\nAttendance rate: {AttendanceRate}%\nConfigured threshold: {Threshold}\n\nImmediate attention is needed. Please coordinate with the class adviser as soon as possible.\n\n— AttendSync · {School}',

  risk_low_attendance: '⚠️ Attendance Risk Notice: Low Attendance Rate\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has an attendance rate of {AttendanceRate}% at {School}, which is below the configured threshold of {Threshold}%.\n\nCurrent risk level: {RiskLevel}\n\nWe encourage regular and on-time attendance. If you need support, please contact the school.\n\n— AttendSync · {School}',

  risk_intervention_required: '🤝 Attendance Intervention Required\n\nGood day, Parent or Guardian.\n\nThis is to inform you that {Name} (LRN {LRN}), Grade {Grade} – Section {Section}, has been flagged for an attendance intervention at {School} based on the current risk level.\n\nRisk level: {RiskLevel}\nTrigger: {TriggerType}\nConsecutive absences: {ConsecutiveAbsences}\nAttendance rate: {AttendanceRate}%\n\nPlease coordinate with the school as soon as possible so we can support your child.\n\n— AttendSync · {School}',
};

/**
 * PHP str_replace() over the fixed placeholder set. Unknown placeholders are
 * left untouched, exactly like PHP.
 */
export function replacePlaceholders(message, data) {
  const map = {
    '{Name}': data.name ?? '', '{GuardianName}': data.guardian_name ?? '',
    '{Students}': data.students ?? '', '{LRN}': data.lrn ?? '', '{Grade}': data.grade ?? '',
    '{Section}': data.section ?? '', '{Time}': data.time ?? '', '{Date}': data.date ?? '',
    '{School}': data.school ?? '', '{Reason}': data.reason ?? '', '{Session}': data.session ?? '',
    '{TimeOutStart}': data.timeout_start ?? '', '{TimeOutWarning}': data.timeout_warning ?? '', '{TimeOutEnd}': data.timeout_end ?? '',
    '{RiskLevel}': data.risk_level ?? '', '{TriggerType}': data.trigger_type ?? '',
    '{AttendanceRate}': data.attendance_rate ?? '', '{ConsecutiveAbsences}': data.consecutive_absences ?? '',
    '{TotalAbsences}': data.total_absences ?? '', '{ConsecutiveLates}': data.consecutive_lates ?? '',
    '{Threshold}': data.threshold ?? '', '{LookbackDays}': data.lookback_days ?? '',
    '{PreviousStatus}': data.previous_status ?? '', '{NewStatus}': data.new_status ?? '',
    '{EventId}': data.event_id ?? '',
  };
  return String(message).replace(/\{[A-Za-z_]+[A-Za-z0-9_]*\}/g, (m) => (m in map ? map[m] : m));
}

/**
 * Every placeholder replacePlaceholders() understands. Used by the admin UI
 * (helper text + preview) and by settings validation. Purely additive — the
 * names above are never renamed or removed.
 */
export const SUPPORTED_PLACEHOLDERS = Object.freeze([
  '{Name}', '{GuardianName}', '{Students}', '{LRN}', '{Grade}', '{Section}', '{Time}',
  '{Date}', '{School}', '{Reason}', '{Session}',
  '{TimeOutStart}', '{TimeOutWarning}', '{TimeOutEnd}',
  '{RiskLevel}', '{TriggerType}', '{AttendanceRate}', '{ConsecutiveAbsences}',
  '{TotalAbsences}', '{ConsecutiveLates}', '{Threshold}', '{LookbackDays}',
  '{PreviousStatus}', '{NewStatus}', '{EventId}',
]);

/** Telegram rejects messages longer than 4096 characters. */
export const TEMPLATE_MAX_LENGTH = 4096;

const COMMON_STUDENT = ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Time}', '{Date}', '{School}', '{Session}'];
const TIMEOUT_FIELDS = ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Time}', '{Date}', '{School}', '{Session}', '{TimeOutStart}', '{TimeOutWarning}', '{TimeOutEnd}'];

/**
 * Editable template catalogue exposed to admins: current value (settings) wins,
 * `default` is the built-in fallback used by reset + preview.
 * The final Missing-Time-Out notice lives under `missing_time_out`
 * (settings key telegram_missing_time_out_message). There is deliberately
 * no second "time_out_alert" template — the two-stage system uses
 * Time Out Reminder (reminder) and Final Missing-Time-Out (final notice).
 */
export const TEMPLATE_CATALOG = Object.freeze([
  { type: 'link', key: 'telegram_link_message', label: 'Guardian Linking Confirmation',
    audience: 'Guardian (sent when /start succeeds)', placeholders: ['{GuardianName}', '{Students}', '{School}', '{Date}', '{Time}'] },
  { type: 'time_in', key: 'telegram_time_in_message', label: 'Time In Message',
    audience: 'Guardian (on Time In scan)', placeholders: COMMON_STUDENT },
  { type: 'late', key: 'telegram_late_message', label: 'Late Arrival Message',
    audience: 'Guardian (on late Time In)', placeholders: COMMON_STUDENT },
  { type: 'time_out', key: 'telegram_time_out_message', label: 'Time Out Message',
    audience: 'Guardian (on Time Out scan)', placeholders: COMMON_STUDENT },
  { type: 'absent', key: 'telegram_absent_message', label: 'Absence Notice Message',
    audience: 'Guardian (finalized absence)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Date}', '{School}', '{Session}'] },
  { type: 'excused', key: 'telegram_excused_message', label: 'Excused Absence Message',
    audience: 'Guardian (excused absence)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Date}', '{School}', '{Reason}', '{Session}'] },
  { type: 'time_out_warning', key: 'telegram_time_out_warning_message', label: 'Time Out Reminder Message',
    audience: 'Guardian (automatic reminder at the configured Time-Out Warning)', placeholders: TIMEOUT_FIELDS },
  { type: 'half_day', key: 'telegram_half_day_message', label: 'Half-Day Message',
    audience: 'Guardian (one session attended)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Time}', '{Date}', '{School}', '{Session}'] },
  { type: 'missing_time_out', key: 'telegram_missing_time_out_message', label: 'Final Missing-Time-Out Message',
    audience: 'Guardian (final notice when the Time-Out window closes with no scan)', placeholders: TIMEOUT_FIELDS },
  { type: 'manual_attendance_change', key: 'telegram_manual_attendance_change_message', label: 'Attendance Correction Message',
    audience: 'Guardian (when a teacher or Administrator changes an attendance record)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{Date}', '{School}', '{Session}', '{Time}', '{PreviousStatus}', '{NewStatus}', '{EventId}'] },
  { type: 'risk_moderate_consecutive_absence', key: 'telegram_risk_moderate_consecutive_absence_message', label: 'Moderate Risk: Consecutive Absences',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{AttendanceRate}', '{ConsecutiveAbsences}', '{Threshold}'] },
  { type: 'risk_moderate_total_absence', key: 'telegram_risk_moderate_total_absence_message', label: 'Moderate Risk: Total Absences',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{AttendanceRate}', '{TotalAbsences}', '{Threshold}'] },
  { type: 'risk_moderate_consecutive_late', key: 'telegram_risk_moderate_consecutive_late_message', label: 'Moderate Risk: Consecutive Late Arrivals',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{AttendanceRate}', '{ConsecutiveLates}', '{Threshold}'] },
  { type: 'risk_high_consecutive_absence', key: 'telegram_risk_high_consecutive_absence_message', label: 'High Risk: Consecutive Absences',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{AttendanceRate}', '{ConsecutiveAbsences}', '{Threshold}'] },
  { type: 'risk_low_attendance', key: 'telegram_risk_low_attendance_message', label: 'Low Attendance Rate',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{AttendanceRate}', '{Threshold}'] },
  { type: 'risk_intervention_required', key: 'telegram_risk_intervention_required_message', label: 'Intervention Required',
    audience: 'Guardian (risk threshold alert)', placeholders: ['{Name}', '{LRN}', '{Grade}', '{Section}', '{School}', '{RiskLevel}', '{TriggerType}', '{ConsecutiveAbsences}', '{AttendanceRate}'] },
]);

export const TEMPLATE_KEYS = Object.freeze(new Set(TEMPLATE_CATALOG.map((t) => t.key)));

/** Matches every admin-editable message setting, including the risk ones. */
export const TELEGRAM_TEMPLATE_SETTING = /^telegram_[a-z0-9_]+_message$/;

/** Telegram HTML subset. Anything else in a template would make send fail with 400. */
const SAFE_HTML = /<\/?(?:b|i|u|s|code|pre|blockquote|tg-spoiler|em|strong|a)>|<a\s+href="[^"]*">|<tg-emoji[^>]*>/gi;

/**
 * Validate an admin-supplied template BEFORE it is stored, so a bad value can
 * never reach a guardian and fail in production.
 * Returns null when valid, or a human-readable reason to reject the save.
 */
export function validateTemplate(text) {
  const value = String(text ?? '');
  if (value.length > TEMPLATE_MAX_LENGTH) {
    return `Message is ${value.length} characters; the maximum is ${TEMPLATE_MAX_LENGTH}.`;
  }
  const known = new Set(SUPPORTED_PLACEHOLDERS);
  const unknown = [];
  for (const m of value.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    const token = `{${m[1]}}`;
    if (!known.has(token) && !unknown.includes(token)) unknown.push(token);
  }
  if (unknown.length) {
    return `Unknown placeholder${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}. Supported: ${SUPPORTED_PLACEHOLDERS.join(', ')}.`;
  }
  const stripped = value.replace(SAFE_HTML, '');
  if (stripped.includes('<') || stripped.includes('>')) {
    return 'Message contains "<" or ">" outside the supported Telegram formatting tags (<b>, <i>, <u>, <s>, <code>, <pre>, <blockquote>, <a href="...">, <tg-spoiler>). Remove it — Telegram would reject the message.';
  }
  return null;
}

/** True when a setting key holds an editable Telegram message template. */
export function isTemplateSetting(key) {
  return TELEGRAM_TEMPLATE_SETTING.test(String(key || ''));
}

/** Escape user/DB data before interpolating it into an HTML-parse-mode message. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
