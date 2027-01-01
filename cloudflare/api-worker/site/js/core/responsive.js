/* ============================================
   AttendSync  Responsive UI Layer (UI ONLY)
   Drawer overlay + navigation helpers.
   No business logic, auth, attendance, or scanner code.
   ============================================ */
(function () {
    'use strict';

    var DRAWER_QUERY = window.matchMedia('(max-width: 1199.98px)');
    var overlay = null;

    function getSidebar() {
        return document.getElementById('sidebar');
    }

    function ensureOverlay() {
        if (overlay && document.body.contains(overlay)) return overlay;
        overlay = document.createElement('div');
        overlay.className = 'nav-drawer-overlay';
        overlay.setAttribute('aria-hidden', 'true');
        overlay.addEventListener('click', function () {
            closeDrawer();
        });
        document.body.appendChild(overlay);
        return overlay;
    }

    function isDrawerMode() {
        return DRAWER_QUERY.matches;
    }

    function openDrawer() {
        var sb = getSidebar();
        if (!sb) return;
        sb.classList.add('open');
        sb.classList.remove('collapsed');
        ensureOverlay().classList.add('active');
        document.body.classList.add('nav-drawer-open');
    }

    function closeDrawer() {
        var sb = getSidebar();
        if (sb) sb.classList.remove('open');
        if (overlay) overlay.classList.remove('active');
        document.body.classList.remove('nav-drawer-open');
    }

    function toggleDrawer() {
        var sb = getSidebar();
        if (!sb) return;
        if (sb.classList.contains('open')) {
            closeDrawer();
        } else {
            openDrawer();
        }
    }

    // Override auth.js toggleSidebar  inline onclick="toggleSidebar()" resolves via window.
    window.toggleSidebar = function () {
        if (isDrawerMode()) {
            toggleDrawer();
            return;
        }
        var sb = getSidebar();
        if (sb) sb.classList.toggle('open');
    };

    window.ResponsiveNav = {
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        isDrawerMode: isDrawerMode
    };

    // Close drawer when a sidebar nav link is activated (page change).
    document.addEventListener('click', function (e) {
        var navLink = e.target && e.target.closest ? e.target.closest('#sidebar .nav-link') : null;
        if (navLink && isDrawerMode()) {
            closeDrawer();
        }
    });

    // Escape closes the drawer.
    document.addEventListener('keydown', function (e) {
        if ((e.key === 'Escape' || e.key === 'Esc') && document.body.classList.contains('nav-drawer-open')) {
            closeDrawer();
        }
    });

    // Leaving drawer breakpoint: reset state.
    function onBreakpointChange() {
        if (!isDrawerMode()) {
            closeDrawer();
        }
    }
    if (typeof DRAWER_QUERY.addEventListener === 'function') {
        DRAWER_QUERY.addEventListener('change', onBreakpointChange);
    } else if (typeof DRAWER_QUERY.addListener === 'function') {
        DRAWER_QUERY.addListener(onBreakpointChange);
    }

    window.addEventListener('resize', function () {
        if (!isDrawerMode() && document.body.classList.contains('nav-drawer-open')) {
            closeDrawer();
        }
    });

    var viewport = window.visualViewport;
    var focusFrame = 0;
    var lastKeyboardOpen = false;

    function syncVisualViewport() {
        if (!viewport) return;

        var viewportTop = viewport.offsetTop || 0;
        var viewportHeight = viewport.height;
        var keyboardInset = Math.max(0, window.innerHeight - viewportTop - viewportHeight);
        var keyboardOpen = keyboardInset >= 120;
        var root = document.documentElement;

        root.style.setProperty('--app-visual-viewport-top', viewportTop + 'px');
        root.style.setProperty('--app-visual-height', viewportHeight + 'px');
        root.style.setProperty('--app-keyboard-inset', keyboardInset + 'px');
        document.body.classList.toggle('viewport-keyboard', keyboardOpen);

        if (keyboardOpen && (!lastKeyboardOpen || isFormControl(document.activeElement))) {
            focusVisibleElement(document.activeElement, 0);
        }
        lastKeyboardOpen = keyboardOpen;
    }

    function isFormControl(element) {
        return !!(element && element.matches && element.matches('input:not([type="hidden"]):not([type="file"]), textarea, select'));
    }

    function focusVisibleElement(element, delay) {
        if (!isFormControl(element)) return;

        window.setTimeout(function () {
            if (!document.activeElement || !document.contains(document.activeElement)) return;
            document.activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }, delay);
    }

    if (viewport) {
        viewport.addEventListener('resize', syncVisualViewport);
        viewport.addEventListener('scroll', syncVisualViewport);
        syncVisualViewport();
    } else {
        function syncLayoutViewport() {
            var root = document.documentElement;
            root.style.setProperty('--app-visual-viewport-top', '0px');
            root.style.setProperty('--app-visual-height', window.innerHeight + 'px');
            root.style.setProperty('--app-keyboard-inset', '0px');
        }
        window.addEventListener('resize', syncLayoutViewport);
        syncLayoutViewport();
    }

    document.addEventListener('focusin', function (e) {
        if (!isFormControl(e.target)) return;
        cancelAnimationFrame(focusFrame);
        focusFrame = requestAnimationFrame(function () {
            focusVisibleElement(e.target, 80);
            focusVisibleElement(e.target, 240);
        });
    });
})();
