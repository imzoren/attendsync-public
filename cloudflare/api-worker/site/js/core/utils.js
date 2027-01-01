// ============================================
// ATTENDSYNC SHARED UTILITY MODULE
// ============================================

/**
 * Generates a display name in "LastName, FirstName M. Suffix" format.
 */
function generateDisplayName(firstName, middleName, lastName, suffix) {
    let name = lastName || '';
    if (firstName) {
        name += ', ' + firstName;
    }
    if (middleName) {
        name += ' ' + middleName.charAt(0) + '.';
    }
    if (suffix) {
        name += ' ' + suffix;
    }
    return name || 'Unknown';
}

/**
 * Computes full name from a student object or arguments.
 */
function getFullName(student) {
    if (!student) return 'Unknown';
    if (typeof student === 'string') return student;
    const parts = [];
    if (student.first_name) parts.push(student.first_name);
    if (student.middle_name) parts.push(student.middle_name);
    if (student.last_name) parts.push(student.last_name);
    return parts.join(' ') || 'Unknown';
}

/**
 * Formats a date string into "MMM D, YYYY" format.
 */
function formatDate(dateStr) {
    if (!dateStr) return '--';
    try {
        const date = new Date(dateStr);
        if (isNaN(date.getTime())) return dateStr;
        return date.toLocaleDateString('en-US', { 
            month: 'short', 
            day: 'numeric', 
            year: 'numeric' 
        });
    } catch (e) {
        return dateStr || '--';
    }
}

/**
 * Centralized 12-hour time formatter for AttendSync.
 * Converts any time input to "h:mm AM/PM" format for user-facing display.
 *
 * Accepts:
 *   - "HH:MM:SS" or "HH:MM" 24-hour strings   "1:45 PM"
 *   - "h:mm AM/PM" strings (passthrough)        "1:45 PM"
 *   - Date objects                               "1:45 PM"
 *   - ISO datetime strings with time component   "1:45 PM"
 *   - "--:--" placeholder                        "--:--"
 *
 * Examples:
 *   formatTimeDisplay("13:45")       "1:45 PM"
 *   formatTimeDisplay("00:00")       "12:00 AM"
 *   formatTimeDisplay("12:00")       "12:00 PM"
 *   formatTimeDisplay("08:45")       "8:45 AM"
 *   formatTimeDisplay("18:00:30")    "6:00 PM"
 *   formatTimeDisplay("1:45 PM")     "1:45 PM"
 *   formatTimeDisplay("--:--")       "--:--"
 *   formatTimeDisplay(null)          "--:--"
 */
function formatTimeDisplay(timeStr) {
    if (!timeStr) return '--:--';
    if (timeStr === '--:--' || timeStr === '--') return '--:--';

    // Already in AM/PM format  passthrough
    if (typeof timeStr === 'string' && /^\d{1,2}:\d{2}\s?(AM|PM)$/i.test(timeStr)) {
        return timeStr;
    }

    // Date object
    if (timeStr instanceof Date && !isNaN(timeStr.getTime())) {
        var h = timeStr.getHours();
        var m = timeStr.getMinutes();
        var ap = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        return h + ':' + String(m).padStart(2, '0') + ' ' + ap;
    }

    // Try HH:MM:SS or HH:MM string (manual parse  fast, no timezone shift)
    if (typeof timeStr === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(timeStr)) {
        var parts = timeStr.split(':');
        var hours = parseInt(parts[0], 10);
        var minutes = parts[1];
        var ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12 || 12;
        return hours + ':' + minutes + ' ' + ampm;
    }

    // Try parsing as Date (ISO strings, etc.)
    try {
        var d = new Date(timeStr);
        if (!isNaN(d.getTime())) {
            var dh = d.getHours();
            var dm = d.getMinutes();
            var dap = dh >= 12 ? 'PM' : 'AM';
            dh = dh % 12 || 12;
            return dh + ':' + String(dm).padStart(2, '0') + ' ' + dap;
        }
    } catch (e) { /* fall through */ }

    // Fallback  return as-is
    return timeStr;
}

/**
 * Formats a time value for use in <input type="time"> elements.
 * Converts "h:mm AM/PM"  "HH:MM" (24-hour) for HTML time input.
 * Passes through "HH:MM" strings unchanged.
 */
function formatTimeForInput(timeStr) {
    if (!timeStr) return '';
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(timeStr)) return timeStr.substring(0, 5);
    try {
        var d = new Date('2000-01-01T' + timeStr);
        if (!isNaN(d.getTime())) {
            return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        }
    } catch (e) { /* fall through */ }
    return timeStr;
}

/**
 * Escapes special HTML characters to prevent XSS.
 */
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * Creates a debounced function that delays invocation.
 */
function debounce(func, wait = 300) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// Expose globally
window.generateDisplayName = generateDisplayName;
window.getFullName = getFullName;
window.formatDate = formatDate;
window.formatTimeDisplay = formatTimeDisplay;
window.formatTimeForInput = formatTimeForInput;
window.escapeHtml = escapeHtml;
window.debounce = debounce;

// ============================================
// CSRF TOKEN MANAGEMENT
// ============================================

/**
 * Get the CSRF token from sessionStorage.
 */
function getCsrfToken() {
    return sessionStorage.getItem('csrfToken') || '';
}

/**
 * Store the CSRF token in sessionStorage.
 * @param {string} token
 */
function setCsrfToken(token) {
    if (token) {
        sessionStorage.setItem('csrfToken', token);
    }
}

/**
 * Fetch interceptor: auto-attach X-CSRF-Token header to state-changing requests.
 * Only attaches if a CSRF token is available in sessionStorage.
 */
(function() {
    if (typeof window.fetch !== 'function') return;
    var originalFetch = window.fetch;

    function attachToken(options) {
        var method = (options.method || 'GET').toUpperCase();
        if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE' && method !== 'PATCH') {
            return false;
        }
        var token = getCsrfToken();
        if (token) {
            options.headers = options.headers || {};
            if (typeof options.headers.set === 'function') {
                options.headers.set('X-CSRF-Token', token);
            } else {
                // Plain object headers
                options.headers['X-CSRF-Token'] = token;
            }
        }
        return true;
    }

    // Resolve the backend base path for the token refresh call.
    function tokenUrl() {
        if (window.APP && window.APP.BACKEND) return window.APP.BACKEND + 'csrf_token.php';
        return 'backend/csrf_token.php';
    }

    window.fetch = function(url, options) {
        options = options || {};
        var isStateChanging = attachToken(options);

        var promise = originalFetch.call(this, url, options);

        // Self-heal a stale/missing token exactly once.
        //
        // The CSRF token lives in sessionStorage, but the login lives in an
        // httpOnly session cookie. Clearing site data (or opening the app in a
        // way that skips the login response that seeds the token) leaves the
        // user authenticated with no token, which would make every protected
        // endpoint answer 403 with no way forward. Re-fetch the token for the
        // live session and replay the request once.
        //
        // This does NOT weaken CSRF: the refresh is a same-origin GET, and the
        // original request is still rejected server-side before the retry.
        if (isStateChanging) {
            promise = promise.then(function(response) {
                if (response.status !== 403) return response;
                if (getCsrfToken()) return response; // token was present, so 403 is not a CSRF failure

                return originalFetch.call(window, tokenUrl(), { credentials: 'include' })
                    .then(function(res) { return res.json(); })
                    .then(function(data) {
                        if (!data || !data.csrf_token) return response;

                        var retry = {};
                        for (var k in options) {
                            if (Object.prototype.hasOwnProperty.call(options, k)) retry[k] = options[k];
                        }
                        // Headers may be a Headers instance, Headers object, or plain object.
                        if (retry.headers && typeof retry.headers.set === 'function') {
                            var h = new Headers(retry.headers);
                            h.set('X-CSRF-Token', data.csrf_token);
                            retry.headers = h;
                        } else if (retry.headers) {
                            var plain = {};
                            for (var hk in retry.headers) {
                                if (Object.prototype.hasOwnProperty.call(retry.headers, hk)) plain[hk] = retry.headers[hk];
                            }
                            plain['X-CSRF-Token'] = data.csrf_token;
                            retry.headers = plain;
                        } else {
                            retry.headers = { 'X-CSRF-Token': data.csrf_token };
                        }

                        setCsrfToken(data.csrf_token);
                        return originalFetch.call(window, url, retry);
                    })
                    .catch(function() { return response; });
            });
        }

        // Server is the authority: a 401 on any protected call means the
        // session is gone (logout, revocation, expiry). Stop showing the
        // authenticated UI instead of waiting for the next click to fail.
        promise = promise.then(function(response) {
            try {
                var u = String(url || '');
                // Never redirect on the login response itself or on the session
                // probe (both legitimately answer 401 while signed out).
                var isAuthProbe = /(^|\/)(login|session)(\.php)?([?#]|$|\/)/i.test(u);
                if (response.status === 401 && !isAuthProbe && window.attendsyncForceLogin) {
                    window.attendsyncForceLogin();
                }
            } catch (e) {}
            return response;
        });

        return promise;
    };
})();

window.getCsrfToken = getCsrfToken;
window.setCsrfToken = setCsrfToken;
