/**
 * AttendSync - Main Application Orchestrator
 */

let currentUser = null;
let currentUserRole = '';

// Resolve initial route from URL hash (#/page). Falls back to dashboard/login.
function getInitialRoute() {
    const hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
    if (!hash) return null;
    return hash.split('?')[0];
}

/**
 * The session cookie is HttpOnly and survives browser restarts, new tabs and
 * cleared storage — but sessionStorage does not. A user with a perfectly
 * valid 8-hour cookie would be bounced to the login screen ("intermittent
 * login failure") simply because storage was empty.
 *
 * If storage is missing but a cookie exists, rehydrate once from the server
 * before deciding anything. Fail closed: any error falls back to login.
 */
let _rehydratePromise = null;
// Logout/pageshow must be able to discard a cached rehydration result: keeping
// a resolved "user" here after logout would let a restored page think it is
// still authenticated.
window.attendsyncResetSessionCache = function () { _rehydratePromise = null; };

function rehydrateSession(force) {
    if (force) _rehydratePromise = null;
    if (_rehydratePromise) return _rehydratePromise;
    _rehydratePromise = (async function() {
        try {
            const res = await fetch('/api/session', { credentials: 'include', cache: 'no-store' });
            if (!res.ok) return null;
            const d = await res.json();
            if (d && d.success && d.data && d.data.user) {
                const u = d.data.user;
                sessionStorage.setItem('currentUser', JSON.stringify(u));
                sessionStorage.setItem('session_active', 'true');
                if (d.data.csrf_token) sessionStorage.setItem('csrfToken', d.data.csrf_token);
                return u;
            }
            return null;
        } catch (e) {
            return null;
        }
    })();
    return _rehydratePromise;
}

function bootAuthenticated(userData) {
    let user = null;
    try { user = JSON.parse(userData); } catch (e) { user = null; }
    if (!user) { if (typeof loadPage === 'function') loadPage('login'); return; }

    if (user.role === 'Guard') {
        console.log(' Guard detected, redirecting to guard dashboard...');
        window.location.href = 'pages/guard-dashboard.html';
        return;
    }

    currentUser = user;
    currentUserRole = currentUser.role || 'Teacher';

    let route = getInitialRoute();
    if (!route || typeof PAGE_REGISTRY === 'undefined' || !PAGE_REGISTRY[route]) {
        route = 'dashboard';
    }
    if (typeof loadPage === 'function') loadPage(route);
}

document.addEventListener('DOMContentLoaded', function() {
    const userData = sessionStorage.getItem('currentUser');
    if (userData) { bootAuthenticated(userData); return; }
    // Storage empty: the cookie may still be valid — rehydrate before login.
    rehydrateSession().then((u) => {
        if (u) bootAuthenticated(JSON.stringify(u));
        else if (typeof loadPage === 'function') loadPage('login');
    });
});

// Back/forward + manual hash edits drive the SPA (refresh keeps current page)
window.addEventListener('hashchange', function() {
    const route = getInitialRoute();
    if (!route) return;
    if (window.currentRoute === route) return;
    if (typeof PAGE_REGISTRY !== 'undefined' && !PAGE_REGISTRY[route]) return;

    const stored = sessionStorage.getItem('currentUser');
    if (stored) { bootAuthenticated(stored); return; }
    // No storage but a cookie may still be valid — try once before bouncing.
    rehydrateSession().then((u) => {
        if (u) bootAuthenticated(JSON.stringify(u));
        else if (route !== 'login' && typeof loadPage === 'function') loadPage('login');
    });
});

// ============================================
// AUTH LIFECYCLE GUARD (logout, BFCache, multi-tab)
// ============================================
// A signed cookie is only one layer. After logout the server revokes the
// session and clears the cookie, but Chrome may restore the previous SPA from
// the back/forward cache WITHOUT running DOMContentLoaded again - the old
// dashboard DOM would stay visible and interactive. Every restore therefore
// revalidates against the server before the page may be used again.
const AUTH_LOGOUT_KEY = 'attendsync:auth:logout';

function wipeAuthenticatedState() {
    try { sessionStorage.clear(); } catch (e) {}
    currentUser = null;
    currentUserRole = '';
    try { if (typeof stopNotificationsPolling === 'function') stopNotificationsPolling(); } catch (e) {}
    try { if (typeof stopPresenceHeartbeat === 'function') stopPresenceHeartbeat(); } catch (e) {}
    try { if (window.attendsyncResetSessionCache) window.attendsyncResetSessionCache(); } catch (e) {}
}

function forceLogin() {
    wipeAuthenticatedState();
    // Blank the document first: a BFCache snapshot must never be seen with
    // dashboard content, even for the fraction of a second before navigation.
    try { document.body.innerHTML = ''; } catch (e) {}
    try { document.documentElement.style.visibility = ''; } catch (e) {}
    // replace(): the protected entry must not remain the forward target.
    window.location.replace('/login.html');
}

async function revalidateAuthOnRestore() {
    try { document.documentElement.style.visibility = 'hidden'; } catch (e) {}
    let stored = null;
    try { stored = JSON.parse(sessionStorage.getItem('currentUser') || 'null'); } catch (e) { stored = null; }
    try {
        const res = await fetch('/api/session', { credentials: 'include', cache: 'no-store' });
        if (!res.ok) { forceLogin(); return; }
        const d = await res.json();
        if (!(d && d.success && d.data && d.data.user)) { forceLogin(); return; }
        const user = d.data.user;
        // The cached DOM belongs to `stored`. If the server now answers as a
        // DIFFERENT user (logout followed by another login in this browser),
        // restoring in place would show one user's data to another: fail closed.
        if (stored && (String(stored.id) !== String(user.id) || String(stored.role || '') !== String(user.role || ''))) {
            forceLogin(); return;
        }
        sessionStorage.setItem('currentUser', JSON.stringify(user));
        sessionStorage.setItem('session_active', 'true');
        if (d.data.csrf_token) sessionStorage.setItem('csrfToken', d.data.csrf_token);
        try { document.documentElement.style.visibility = ''; } catch (e) {}
    } catch (e) {
        // Cannot prove the session is alive: fail closed.
        forceLogin();
    }
}

window.attendsyncForceLogin = forceLogin;

window.addEventListener('pageshow', function (event) {
    // event.persisted === true means BFCache restore: no fresh DOMContentLoaded.
    if (!event.persisted) return;
    if (!sessionStorage.getItem('currentUser')) { forceLogin(); return; }
    revalidateAuthOnRestore();
});

// Another tab logged out: this tab's cookie is already gone/revoked, so its
// still-rendered dashboard must stop being usable.
window.addEventListener('storage', function (event) {
    if (event.key !== AUTH_LOGOUT_KEY) return;
    if (!sessionStorage.getItem('currentUser')) { forceLogin(); return; }
    revalidateAuthOnRestore();
});

console.log(' Main application orchestrator loaded!');

// Hide browser print header/footer (date/title) by clearing title during print
(function() {
    var originalTitle = document.title;
    window.addEventListener('beforeprint', function() {
        originalTitle = document.title;
        document.title = '';
    });
    window.addEventListener('afterprint', function() {
        document.title = originalTitle;
    });
    // Also handle Chrome's print via matchMedia
    if (window.matchMedia) {
        var mediaQuery = window.matchMedia('print');
        mediaQuery.addEventListener('change', function(mql) {
            if (mql.matches) {
                originalTitle = document.title;
                document.title = '';
            } else {
                document.title = originalTitle;
            }
        });
    }
})();
