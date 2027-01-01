/**
 * Optional, purely cosmetic deterrents against casual source inspection.
 *
 * This is NOT a security control. Anyone can disable JavaScript, use the
 * browser menu, or read network traffic. Real protection is server-side
 * (authentication, authorization, and never serving source or secrets).
 *
 * Disabled by default. Enable per browser with ?deter=1 (persisted in
 * localStorage) and disable with ?deter=0. Only developer-tools shortcuts and
 * the context menu are affected; printing, saving, copying, zooming,
 * keyboard navigation and assistive technology are deliberately untouched.
 */
(function () {
    'use strict';
    var KEY = 'attendsync:source-deterrents';
    var enabled = false;
    try {
        var q = new URLSearchParams(window.location.search).get('deter');
        if (q === '1') localStorage.setItem(KEY, '1');
        else if (q === '0') localStorage.removeItem(KEY);
        enabled = localStorage.getItem(KEY) === '1';
    } catch (e) {
        enabled = false;
    }
    if (!enabled) return;

    document.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
    document.addEventListener('keydown', function (e) {
        var k = String(e.key || '').toLowerCase();
        var blocked = k === 'f12'
            || (e.ctrlKey && e.shiftKey && (k === 'i' || k === 'j' || k === 'c'))
            || (e.ctrlKey && k === 'u');
        if (blocked) { e.preventDefault(); e.stopPropagation(); }
    }, true);
})();
