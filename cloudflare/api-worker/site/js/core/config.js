const path = window.location.pathname;

window.APP = window.APP || {};

// Dynamically determine the base path from the current URL
let pathDir = window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/')) + '/';
window.APP.BASE_PATH = pathDir;

window.APP.BACKEND = window.APP.BASE_PATH + "backend/";

/**
 * Build an authenticated URL for a student photo.
 *
 * Student photos used to be linked as static <img src="uploads/students/...">
 * URLs, which made them world-readable (filenames are predictable:
 * <student_id>.<ext>). They are now served only to logged-in sessions through
 * backend/serve_photo.php, which also enforces teacher class scope, and
 * uploads/students/.htaccess blocks direct access.
 *
 * Accepts the stored DB value in any of the shapes used across the codebase:
 *   "uploads/students/X.jpg" | "./uploads/students/X.jpg" | "../uploads/..."
 *   | "X.jpg" | "" | null
 * Returns '' when there is no photo, so callers can keep their existing
 * "if (photo)" guards.
 */
window.APP.photoUrl = function (photo) {
  if (!photo) return '';
  var raw = String(photo).trim();
  // Strip any leading ../ or ./ segments the way the existing call sites did.
  raw = raw.replace(/^(\.\.\/)+/, '').replace(/^\.\//, '');
  if (!raw) return '';
  // Already an absolute URL or a data URI - leave untouched.
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  if (raw.indexOf('uploads/students/') === -1) {
    raw = 'uploads/students/' + raw.replace(/^.*\//, '');
  }
  return window.APP.BACKEND + 'serve_photo.php?p=' + encodeURIComponent(raw);
};

// Application version  used for cache verification
// Update this when making changes to bust stale browser caches
window.APP.VERSION = '20261105f';

/**
 * Calendar year for a given school-year + month pair.
 *
 * The app historically used the SY start year for every month, which is only
 * correct for July-December. For January-June of "SY 2026-2027" the calendar
 * year is 2027, so a February matrix would otherwise query 2026-02.
 *
 *   APP.syCalendarYear('2026-2027', 10) => 2026   (first semester)
 *   APP.syCalendarYear('2026-2027',  2) => 2027   (second semester)
 */
window.APP.syCalendarYear = function (schoolYear, month) {
  var start = parseInt(String(schoolYear || '').split('-')[0], 10);
  var m = parseInt(month, 10);
  if (!start) start = new Date().getFullYear();
  if (!(m >= 1 && m <= 12)) return start;
  return m >= 7 ? start : start + 1;
};

// Log backend target for debugging device-specific issues
console.log('[AttendSync] APP.BACKEND:', window.APP.BACKEND, '| VERSION:', window.APP.VERSION);
