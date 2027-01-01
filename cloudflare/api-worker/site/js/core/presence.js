// ============================================
// USER PRESENCE HEARTBEAT (authenticated)
// ============================================
(function () {
    var HEARTBEAT_MS = 30000; // every 30 seconds while authenticated
    var timer = null;

    function csrf() {
        return sessionStorage.getItem('csrfToken') || '';
    }

    function authenticated() {
        if (sessionStorage.getItem('session_active') === 'true') return true;
        if (sessionStorage.getItem('currentUser')) return true;
        return false;
    }

    function sendHeartbeat() {
        if (!authenticated()) return;
        try {
            fetch('/api/presence/heartbeat', {
                method: 'POST',
                credentials: 'include',
                headers: { 'X-CSRF-Token': csrf(), 'Content-Type': 'application/json' },
                body: '{}'
            }).catch(function () { /* network disconnect => heartbeat expires naturally */ });
        } catch (e) { /* best-effort */ }
    }

    function start() {
        if (timer) return;
        sendHeartbeat();
        timer = setInterval(sendHeartbeat, HEARTBEAT_MS);
    }

    function stop() {
        if (timer) { clearInterval(timer); timer = null; }
    }

    window.startPresenceHeartbeat = start;
    window.stopPresenceHeartbeat = stop;

    document.addEventListener('DOMContentLoaded', start);
})();