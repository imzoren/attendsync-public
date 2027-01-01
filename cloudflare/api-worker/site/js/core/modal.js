/**
 * ============================================================
 * ATTENDSYNC — SHARED MODAL / ALERT COMPONENT (ModalUI)
 * ============================================================
 * A single, dependency-free design-system implementation for every
 * application dialog: success, error, warning, pending, info and
 * confirmations.
 *
 * - No Bootstrap dependency (works even if the CDN bundle is missing).
 * - Accessible: role=dialog, aria-modal, labelled/described, focus trap,
 *   focus restore, Escape handling.
 * - Destructive confirmations ignore backdrop clicks by default.
 * - One dialog is visible at a time (a second open temporarily hides the
 *   previous layer and restores it when closed) so dialogs never pile up.
 * - Buttons are double-click guarded and support async handlers.
 * - Respects prefers-reduced-motion via CSS.
 *
 * Usage:
 *   ModalUI.success({ title: 'Saved', message: 'All good.' });
 *   ModalUI.error({ title: 'Failed', message: reason });
 *   ModalUI.pending({ title: 'Submitted', message: 'Awaiting approval.' });
 *   const ok = await ModalUI.confirm({
 *       title: 'Delete student?',
 *       message: 'This cannot be undone.',
 *       confirmLabel: 'Delete',
 *       danger: true
 *   });
 *   if (ok) { ... }
 *
 * `ModalUI.open` returns a Promise that resolves with the value of the
 * action that closed the dialog (or false when dismissed).
 */
(function () {
    'use strict';

    if (window.ModalUI) return;

    var ICONS = {
        success: 'bi-check-lg',
        error: 'bi-x-lg',
        warning: 'bi-exclamation-triangle-fill',
        info: 'bi-info-circle-fill',
        pending: 'bi-clock-history',
        danger: 'bi-exclamation-octagon-fill'
    };

    var EYEBROWS = {
        success: 'Success',
        error: 'Failed',
        warning: 'Attention',
        info: 'Information',
        pending: 'Pending',
        danger: 'Confirm'
    };

    var DEFAULT_TITLES = {
        success: 'Operation Completed',
        error: 'Operation Failed',
        warning: 'Please Review',
        info: 'Information',
        pending: 'Pending',
        danger: 'Please Confirm'
    };

    var layers = [];
    var seq = 0;

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function el(tag, className, html) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (html != null) node.innerHTML = html;
        return node;
    }

    function bodyEl() {
        return document.body || document.documentElement;
    }

    function topLayer() {
        return layers.length ? layers[layers.length - 1] : null;
    }

    function lockScroll() {
        bodyEl().classList.add('as-modal-open');
    }

    function unlockScroll() {
        if (!layers.length) bodyEl().classList.remove('as-modal-open');
    }

    function makeDetails(details) {
        if (!details) return null;
        var rows = [];
        if (Array.isArray(details)) {
            rows = details.filter(Boolean);
        } else if (typeof details === 'object') {
            Object.keys(details).forEach(function (key) {
                rows.push({ label: key, value: details[key] });
            });
        }
        if (!rows.length) return null;

        var wrap = el('div', 'as-modal__details');
        rows.forEach(function (row) {
            var line = el('div', 'as-modal__row');
            var label = el('span', 'as-modal__label');
            label.textContent = row.label == null ? '' : String(row.label);
            var value = el('span', 'as-modal__value' + (row.tone ? ' is-' + row.tone : ''));
            if (row.html) {
                value.innerHTML = String(row.value == null ? '' : row.value);
            } else if (row.code) {
                var code = document.createElement('code');
                code.textContent = String(row.value == null ? '—' : row.value);
                value.appendChild(code);
            } else {
                value.textContent = row.value == null || row.value === '' ? '—' : String(row.value);
            }
            line.appendChild(label);
            line.appendChild(value);
            wrap.appendChild(line);
        });
        return wrap;
    }

    function makeContent(content) {
        if (!content) return null;
        var wrap = el('div', 'as-modal__content');
        if (typeof content === 'string') {
            wrap.innerHTML = content;
        } else if (content instanceof Node) {
            wrap.appendChild(content);
        } else if (Array.isArray(content)) {
            content.forEach(function (item) {
                if (item instanceof Node) wrap.appendChild(item);
                else if (typeof item === 'string') wrap.insertAdjacentHTML('beforeend', item);
            });
        }
        return wrap.childNodes.length ? wrap : null;
    }

    function normalizeActions(opts, type) {
        if (Array.isArray(opts.actions) && opts.actions.length) return opts.actions;

        if (opts.dismissible === false) return [];

        if (type === 'danger' || opts.danger) {
            return [
                { label: opts.cancelLabel || 'Cancel', variant: 'secondary', value: false },
                {
                    label: opts.confirmLabel || 'Confirm',
                    variant: 'danger',
                    value: true,
                    autofocus: true
                }
            ];
        }

        return [{
            label: opts.closeLabel || (type === 'success' ? 'Done' : 'Close'),
            variant: 'primary',
            value: true,
            autofocus: true
        }];
    }

    function open(options) {
        var opts = options || {};
        var type = String(opts.type || 'info').toLowerCase();
        if (!ICONS[type]) type = 'info';

        var id = opts.id || ('as-modal-' + (++seq));
        if (opts.id) {
            var duplicate = document.getElementById(opts.id);
            if (duplicate && duplicate.__asModalClose) {
                duplicate.__asModalClose(false, true);
            }
        }

        var title = opts.title || DEFAULT_TITLES[type];
        var message = opts.message || '';
        var subtitle = opts.subtitle || '';
        var details = makeDetails(opts.details);
        var content = makeContent(opts.content);
        var actions = normalizeActions(opts, type);

        var layer = el('div', 'as-modal-layer');
        layer.id = id;
        layer.setAttribute('data-as-modal', '1');

        var backdrop = el('div', 'as-modal-layer__backdrop');
        var modal = el('div', 'as-modal' + (opts.size ? ' as-modal--' + opts.size : ''));
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('data-type', type);
        modal.setAttribute('tabindex', '-1');

        var titleId = id + '-title';
        var bodyId = id + '-body';
        modal.setAttribute('aria-labelledby', titleId);
        modal.setAttribute('aria-describedby', bodyId);

        var header = el('div', 'as-modal__header');
        var icon = el('div', 'as-modal__icon', '<i class="bi ' + (opts.icon || ICONS[type]) + '" aria-hidden="true"></i>');

        var heading = el('div', 'as-modal__heading');
        var eyebrow = el('div', 'as-modal__eyebrow');
        eyebrow.innerHTML = '<i class="bi ' + (opts.statusIcon || 'bi-circle-fill') + '" aria-hidden="true"></i><span>' +
            esc(opts.status || EYEBROWS[type]) + '</span>';
        var titleEl = el('h2', 'as-modal__title');
        titleEl.id = titleId;
        titleEl.textContent = title;
        heading.appendChild(eyebrow);
        heading.appendChild(titleEl);

        if (subtitle) {
            var subEl = el('p', 'as-modal__subtitle');
            subEl.textContent = subtitle;
            heading.appendChild(subEl);
        }

        header.appendChild(icon);
        header.appendChild(heading);

        var closeBtn = null;
        if (opts.dismissible !== false) {
            closeBtn = el('button', 'as-modal__close', '<i class="bi bi-x-lg" aria-hidden="true"></i>');
            closeBtn.type = 'button';
            closeBtn.setAttribute('aria-label', 'Close dialog');
            header.appendChild(closeBtn);
        }

        var body = el('div', 'as-modal__body');
        body.id = bodyId;

        if (message) {
            var msg = el('p', 'as-modal__message');
            if (opts.messageHtml) msg.innerHTML = message;
            else msg.textContent = message;
            body.appendChild(msg);
        }
        if (details) body.appendChild(details);
        if (content) body.appendChild(content);
        if (opts.note) {
            var note = el('p', 'as-modal__note');
            note.textContent = opts.note;
            body.appendChild(note);
        }

        var footer = el('div', 'as-modal__footer' + (opts.footerSplit ? ' as-modal__footer--split' : ''));
        var buttons = [];

        actions.forEach(function (action, index) {
            var variant = action.variant || (index === actions.length - 1 ? 'primary' : 'secondary');
            var btn = el('button', 'as-btn as-btn--' + variant);
            btn.type = 'button';
            if (action.id) btn.id = action.id;
            if (action.autofocus) btn.setAttribute('data-autofocus', '1');
            btn.innerHTML = (action.icon ? '<i class="bi ' + esc(action.icon) + '" aria-hidden="true"></i>' : '') +
                '<span>' + esc(action.label || 'OK') + '</span>';
            btn.__asAction = action;
            buttons.push(btn);
            footer.appendChild(btn);
        });

        modal.appendChild(header);
        modal.appendChild(body);
        modal.appendChild(footer);
        layer.appendChild(backdrop);
        layer.appendChild(modal);

        var entry = {
            id: id,
            layer: layer,
            modal: modal,
            opts: opts,
            type: type,
            resolve: null,
            closed: false,
            previouslyFocused: document.activeElement,
            previousHidden: null
        };

        var promise = new Promise(function (resolve) {
            entry.resolve = resolve;
        });

        function close(value, silent) {
            if (entry.closed) return;
            entry.closed = true;

            document.removeEventListener('keydown', onKeydown, true);

            var idx = layers.indexOf(entry);
            if (idx !== -1) layers.splice(idx, 1);

            layer.classList.remove('is-open');
            var removeNow = function () {
                if (layer.parentNode) layer.parentNode.removeChild(layer);
            };
            var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            if (silent || reduced) removeNow();
            else setTimeout(removeNow, 180);

            // Restore the previous layer (if any).
            var prev = topLayer();
            if (prev) {
                prev.layer.style.display = '';
                prev.layer.removeAttribute('aria-hidden');
                var prevModal = prev.layer.querySelector('.as-modal');
                if (prevModal) {
                    prevModal.focus({ preventScroll: true });
                    document.addEventListener('keydown', prev.__onKeydown, true);
                }
            }

            unlockScroll();

            if (entry.previouslyFocused && typeof entry.previouslyFocused.focus === 'function') {
                try {
                    entry.previouslyFocused.focus({ preventScroll: true });
                } catch (e) { /* ignore */ }
            }

            if (typeof opts.onClose === 'function') {
                try { opts.onClose(value); } catch (e) { console.error('ModalUI onClose failed:', e); }
            }

            entry.resolve(value);
        }

        layer.__asModalClose = close;

        function onKeydown(event) {
            var top = topLayer();
            if (!top || top !== entry) return;

            if (event.key === 'Escape' && opts.escClose !== false) {
                event.preventDefault();
                event.stopPropagation();
                close(false);
                return;
            }

            if (event.key === 'Tab') {
                var focusables = modal.querySelectorAll(
                    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
                );
                if (!focusables.length) {
                    event.preventDefault();
                    modal.focus();
                    return;
                }
                var first = focusables[0];
                var last = focusables[focusables.length - 1];
                if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        }

        entry.__onKeydown = onKeydown;

        function activateButton(btn) {
            var action = btn.__asAction || {};
            if (btn.__asBusy) return;
            btn.__asBusy = true;

            var finish = function (keepOpen) {
                btn.__asBusy = false;
                btn.disabled = false;
                if (btn.__asOriginalHtml != null) btn.innerHTML = btn.__asOriginalHtml;
                if (!keepOpen) return;
            };

            var result;
            try {
                if (typeof action.onClick === 'function') {
                    result = action.onClick({
                        close: close,
                        modal: modal,
                        layer: layer,
                        setBusy: function (label) {
                            btn.__asOriginalHtml = btn.innerHTML;
                            btn.disabled = true;
                            btn.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span>' +
                                esc(label || 'Working…') + '</span>';
                        }
                    });
                }
            } catch (error) {
                finish(true);
                console.error('ModalUI action failed:', error);
                return;
            }

            if (result && typeof result.then === 'function') {
                btn.disabled = true;
                var original = btn.innerHTML;
                btn.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span>' +
                    esc(action.busyLabel || 'Working…') + '</span>';
                result.then(function (value) {
                    if (value === false) {
                        btn.disabled = false;
                        btn.innerHTML = original;
                        btn.__asBusy = false;
                        return;
                    }
                    close(value === undefined ? (action.value !== undefined ? action.value : true) : value);
                }).catch(function (error) {
                    btn.disabled = false;
                    btn.innerHTML = original;
                    btn.__asBusy = false;
                    console.error('ModalUI async action failed:', error);
                });
                return;
            }

            if (result === false) {
                finish(true);
                return;
            }

            close(result === undefined ? (action.value !== undefined ? action.value : true) : result);
        }

        buttons.forEach(function (btn) {
            btn.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                activateButton(btn);
            });
        });

        if (closeBtn) {
            closeBtn.addEventListener('click', function (event) {
                event.preventDefault();
                close(false);
            });
        }

        var backdropDismiss = opts.backdropDismiss;
        if (backdropDismiss === undefined) backdropDismiss = type !== 'danger' && !opts.danger;
        if (backdropDismiss) {
            backdrop.addEventListener('click', function () { close(false); });
        }

        // Temporarily hide the previous layer so dialogs never visually stack.
        var prev = topLayer();
        if (prev) {
            prev.layer.style.display = 'none';
            prev.layer.setAttribute('aria-hidden', 'true');
            document.removeEventListener('keydown', prev.__onKeydown, true);
        }

        bodyEl().appendChild(layer);
        layers.push(entry);
        lockScroll();

        document.addEventListener('keydown', onKeydown, true);

        // Animate open on the next frame.
        window.requestAnimationFrame(function () {
            layer.classList.add('is-open');
            var autofocus = modal.querySelector('[data-autofocus]');
            if (autofocus && typeof autofocus.focus === 'function') {
                autofocus.focus({ preventScroll: true });
            } else if (closeBtn) {
                closeBtn.focus({ preventScroll: true });
            } else {
                modal.focus({ preventScroll: true });
            }
        });

        return promise;
    }

    function closeAll() {
        layers.slice().reverse().forEach(function (entry) {
            if (entry.layer && entry.layer.__asModalClose) entry.layer.__asModalClose(false, true);
        });
    }

    function closeById(id) {
        for (var i = layers.length - 1; i >= 0; i--) {
            if (layers[i].id === id) {
                layers[i].layer.__asModalClose(false);
                return true;
            }
        }
        return false;
    }

    function isOpen() {
        return layers.length > 0;
    }

    function confirmDialog(options) {
        var opts = options || {};
        var danger = opts.danger === true || opts.type === 'danger';
        var type = danger ? 'danger' : (opts.type || 'info');
        return open(Object.assign({}, opts, {
            type: type,
            danger: danger,
            backdropDismiss: false,
            escClose: opts.escClose !== false,
            status: opts.status || (danger ? 'Confirm destructive action' : 'Please confirm'),
            title: opts.title || (danger ? 'Confirm this action?' : 'Please confirm'),
            confirmLabel: opts.confirmLabel || 'Confirm',
            cancelLabel: opts.cancelLabel || 'Cancel',
            actions: [
                { label: opts.cancelLabel || 'Cancel', variant: 'secondary', value: false },
                {
                    label: opts.confirmLabel || 'Confirm',
                    variant: danger ? 'danger' : 'primary',
                    value: true,
                    autofocus: true,
                    icon: opts.confirmIcon || (danger ? 'bi-exclamation-triangle' : 'bi-check2')
                }
            ]
        }));
    }

    function typed(type) {
        return function (options) {
            return open(Object.assign({}, options || {}, { type: type }));
        };
    }

    window.ModalUI = {
        open: open,
        close: closeById,
        closeAll: closeAll,
        isOpen: isOpen,
        confirm: confirmDialog,
        success: typed('success'),
        error: typed('error'),
        warning: typed('warning'),
        pending: typed('pending'),
        info: typed('info'),
        escape: esc
    };

    // Convenience aliases (no collisions with legacy page globals).
    window.uiSuccess = window.ModalUI.success;
    window.uiError = window.ModalUI.error;
    window.uiWarning = window.ModalUI.warning;
    window.uiPending = window.ModalUI.pending;
    window.uiInfo = window.ModalUI.info;
    window.uiConfirm = window.ModalUI.confirm;
})();
