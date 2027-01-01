/**
 * AttendSync Loading System
 * Agusan del Sur National Science High School
 * 
 * Provides a unified, school-branded loading experience.
 * 
 * API:
 *   Loading.show(status)        Show global page loader
 *   Loading.hide()              Hide global page loader
 *   Loading.isVisible()         Check if global loader is visible
 *   Loading.setStatus(text)     Update loading status text
 *   Loading.tableSkeleton(cols, rows)  Generate table skeleton HTML
 *   Loading.showTable(container, cols, rows)  Show skeleton in a container
 *   Loading.hideTable(container)  Restore table content
 *   Loading.buttonStart(btn, text)  Put button into loading state
 *   Loading.buttonEnd(btn, text)    Restore button from loading state
 *   Loading.inline(text)        Generate inline loader HTML
 *   Loading.emptyState(icon, title, desc)  Generate empty state HTML
 *   Loading.errorState(icon, title, desc, retryLabel, retryFn)  Generate error state HTML
 */
(function() {
    'use strict';

    /* ============================================
       CREST ASSET PATH
       ============================================ */
    var CREST_PATH = 'assets/school-logo.png';
    var _loaderEl = null;
    var _isVisible = false;
    var _statusTimeout = null;

    /* ============================================
       BUILD GLOBAL PAGE LOADER DOM
       ============================================ */
    function ensureLoader() {
        if (_loaderEl && _loaderEl.parentNode) return _loaderEl;

        var el = document.createElement('div');
        el.className = 'school-crest-loader';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('aria-label', 'Loading page');
        el.innerHTML =
            '<div class="school-crest-loader__composition">' +
                '<div class="school-crest-loader__ring-wrap">' +
                    '<div class="school-crest-loader__glow"></div>' +
                    '<div class="school-crest-loader__ring-spin">' +
                        '<div class="school-crest-loader__ring"></div>' +
                    '</div>' +
                    '<img class="school-crest-loader__crest" src="' + CREST_PATH + '" alt="School Crest" draggable="false">' +
                '</div>' +
                '<div class="school-crest-loader__title">AttendSync</div>' +
                '<div class="school-crest-loader__status" id="loadingStatus">Loading, please wait...</div>' +
            '</div>';

        document.body.appendChild(el);
        _loaderEl = el;
        return el;
    }

    /* ============================================
       GLOBAL PAGE LOADER
       ============================================ */
    function showLoader(status) {
        var el = ensureLoader();
        if (status) {
            var statusEl = el.querySelector('#loadingStatus') || el.querySelector('.school-crest-loader__status');
            if (statusEl) statusEl.textContent = status;
        }
        el.classList.add('active');
        _isVisible = true;
    }

    function hideLoader() {
        if (_loaderEl) {
            _loaderEl.classList.remove('active');
        }
        _isVisible = false;
    }

    function isVisible() {
        return _isVisible;
    }

    function setStatus(text) {
        if (!_loaderEl) return;
        var statusEl = _loaderEl.querySelector('#loadingStatus') || _loaderEl.querySelector('.school-crest-loader__status');
        if (statusEl) statusEl.textContent = text || 'Loading, please wait...';
    }

    /* ============================================
       TABLE SKELETON
       ============================================ */
    function tableSkeleton(cols, rows) {
        cols = cols || 5;
        rows = rows || 6;

        var headerCells = '';
        for (var c = 0; c < cols; c++) {
            headerCells += '<div class="table-skeleton__header-cell"></div>';
        }

        var bodyRows = '';
        for (var r = 0; r < rows; r++) {
            var cells = '';
            for (var c2 = 0; c2 < cols; c2++) {
                cells += '<div class="table-skeleton__cell"></div>';
            }
            bodyRows += '<div class="table-skeleton__row">' + cells + '</div>';
        }

        return '<div class="table-skeleton" aria-busy="true" aria-label="Loading table data...">' +
            '<span class="sr-only">Loading table data...</span>' +
            '<div class="table-skeleton__header">' + headerCells + '</div>' +
            '<div class="table-skeleton__body">' + bodyRows + '</div>' +
        '</div>';
    }

    function showTable(container, cols, rows) {
        if (!container) return;
        container._savedContent = container.innerHTML;
        container.innerHTML = tableSkeleton(cols, rows);
        container.setAttribute('aria-busy', 'true');
    }

    function hideTable(container) {
        if (!container) return;
        if (container._savedContent !== undefined) {
            container.innerHTML = container._savedContent;
            delete container._savedContent;
        }
        container.removeAttribute('aria-busy');
    }

    /* ============================================
       STAT CARD SKELETON
       ============================================ */
    function statCardSkeleton() {
        return '<div class="stat-card-skeleton">' +
            '<div class="stat-card-skeleton__icon"></div>' +
            '<div class="stat-card-skeleton__lines">' +
                '<div class="stat-card-skeleton__number"></div>' +
                '<div class="stat-card-skeleton__label"></div>' +
            '</div>' +
        '</div>';
    }

    function showStatCards(container, count) {
        if (!container) return;
        container._savedContent = container.innerHTML;
        var html = '';
        count = count || 4;
        for (var i = 0; i < count; i++) {
            html += statCardSkeleton();
        }
        container.innerHTML = html;
    }

    /* ============================================
       BUTTON LOADING
       ============================================ */
    function buttonStart(btn, loadingText) {
        if (!btn || btn._loadingState) return;
        btn._loadingState = {
            html: btn.innerHTML,
            disabled: btn.disabled,
            width: btn.style.width
        };
        btn.disabled = true;
        btn.classList.add('btn-loading');
        btn.setAttribute('aria-busy', 'true');

        // Preserve button width to prevent layout shift
        if (!btn.style.width) {
            btn.style.width = btn.offsetWidth + 'px';
        }

        // Replace content with spinner
        var text = loadingText || '';
        btn.innerHTML =
            '<span class="spinner-border spinner-border-sm" role="status"><span class="visually-hidden">Loading...</span></span>' +
            (text ? '<span class="btn-loading-text">' + text + '</span>' : '');
    }

    function buttonEnd(btn, restoreText) {
        if (!btn || !btn._loadingState) return;
        var state = btn._loadingState;
        btn.innerHTML = restoreText || state.html;
        btn.disabled = state.disabled;
        btn.classList.remove('btn-loading');
        btn.removeAttribute('aria-busy');
        btn.style.width = state.width || '';
        delete btn._loadingState;
    }

    /* ============================================
       INLINE LOADER
       ============================================ */
    function inlineLoader(text) {
        return '<div class="inline-loader" role="status" aria-live="polite">' +
            '<div class="spinner-border spinner-border-sm" role="status">' +
                '<span class="visually-hidden">Loading...</span>' +
            '</div>' +
            '<span>' + (text || 'Loading...') + '</span>' +
        '</div>';
    }

    /* ============================================
       EMPTY STATE
       ============================================ */
    function emptyState(icon, title, desc) {
        return '<div class="loading-empty-state">' +
            '<div class="loading-empty-state__icon"><i class="bi bi-' + (icon || 'inbox') + '"></i></div>' +
            '<div class="loading-empty-state__title">' + (title || 'No records found') + '</div>' +
            (desc ? '<div class="loading-empty-state__desc">' + desc + '</div>' : '') +
        '</div>';
    }

    /* ============================================
       ERROR STATE
       ============================================ */
    function errorState(icon, title, desc, retryLabel, retryFnName) {
        var retryBtn = '';
        if (retryLabel && retryFnName) {
            retryBtn = '<button class="btn btn-sm btn-outline-primary loading-error-state__retry" onclick="' + retryFnName + '()">' +
                '<i class="bi bi-arrow-clockwise me-1"></i>' + retryLabel +
            '</button>';
        }

        return '<div class="loading-error-state">' +
            '<div class="loading-error-state__icon"><i class="bi bi-' + (icon || 'exclamation-triangle') + '"></i></div>' +
            '<div class="loading-error-state__title">' + (title || 'Unable to load data') + '</div>' +
            (desc ? '<div class="loading-error-state__desc">' + desc + '</div>' : '') +
            retryBtn +
        '</div>';
    }

    /* ============================================
       QR SCANNER HELPERS
       ============================================ */
    function createScanLine() {
        var el = document.createElement('div');
        el.className = 'scanner-scan-line';
        return el;
    }

    function showProcessingOverlay(container, text, subtext) {
        if (!container) return null;
        var overlay = container.querySelector('.scanner-processing-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.className = 'scanner-processing-overlay';
            overlay.innerHTML =
                '<div class="spinner-border" role="status"><span class="visually-hidden">Processing...</span></div>' +
                '<div class="scanner-processing-overlay__text">' + (text || 'Processing...') + '</div>' +
                (subtext ? '<div class="scanner-processing-overlay__sub">' + subtext + '</div>' : '');
            container.appendChild(overlay);
        } else {
            var textEl = overlay.querySelector('.scanner-processing-overlay__text');
            if (textEl) textEl.textContent = text || 'Processing...';
            var subEl = overlay.querySelector('.scanner-processing-overlay__sub');
            if (subEl && subtext) subEl.textContent = subtext;
        }
        overlay.classList.add('active');
        return overlay;
    }

    function hideProcessingOverlay(container) {
        if (!container) return;
        var overlay = container.querySelector('.scanner-processing-overlay');
        if (overlay) overlay.classList.remove('active');
    }

    /* ============================================
       EXPOSE GLOBALLY
       ============================================ */
    window.Loading = {
        show: showLoader,
        hide: hideLoader,
        isVisible: isVisible,
        setStatus: setStatus,
        tableSkeleton: tableSkeleton,
        showTable: showTable,
        hideTable: hideTable,
        statCardSkeleton: statCardSkeleton,
        showStatCards: showStatCards,
        buttonStart: buttonStart,
        buttonEnd: buttonEnd,
        inline: inlineLoader,
        emptyState: emptyState,
        errorState: errorState,
        createScanLine: createScanLine,
        showProcessing: showProcessingOverlay,
        hideProcessing: hideProcessingOverlay,
        CREST_PATH: CREST_PATH
    };

    console.log(' Loading system initialized');
})();
