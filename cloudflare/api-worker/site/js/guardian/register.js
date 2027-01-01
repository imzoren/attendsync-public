/**
 * Public guardian registration page.
 *
 * The URL carries a single-use, expiring, revocable token:
 *   /guardian-register.html?t=<opaque token>
 * No student or guardian PII is embedded in the URL. The page only exchanges
 * the token for the student's display name and posts the registration form.
 */
(function () {
  'use strict';

  var token = '';
  try {
    token = new URLSearchParams(window.location.search).get('t') || '';
  } catch (e) {
    token = '';
  }
  token = token.trim();

  var API = '/api/guardian-registration/' + encodeURIComponent(token);

  function $(id) { return document.getElementById(id); }
  function show(id) { var el = $(id); if (el) el.classList.remove('hidden'); }
  function hide(id) { var el = $(id); if (el) el.classList.add('hidden'); }
  function setText(id, text) { var el = $(id); if (el) el.textContent = text == null ? '' : String(text); }

  function showError(message) {
    hide('loading');
    hide('formState');
    hide('successState');
    setText('errorMessage', message || 'Ask the school office for a new Guardian QR code.');
    show('errorState');
  }

  function schoolName() {
    fetch('/api/school-config', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (body) {
        var name = body && body.data && (body.data.school_name || body.data.schoolName);
        if (name) {
          setText('schoolName', name);
          setText('footerSchool', name);
          document.title = 'Guardian Registration  ' + name;
        }
      })
      .catch(function () { /* branding only */ });
  }

  function formatError(status, body) {
    if (body && body.message) return body.message;
    if (status === 410) return 'This registration link has expired or was already used. Ask the school office for a new QR code.';
    if (status === 404) return 'This registration link is not valid. Ask the school office for a new QR code.';
    return 'Something went wrong. Please try again or contact the school office.';
  }

  function load() {
    if (!token) {
      showError('No registration token was provided. Scan the Guardian QR printed on the student card.');
      return;
    }
    schoolName();
    fetch(API, { credentials: 'omit', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.text().then(function (text) {
          var body = null;
          try { body = JSON.parse(text); } catch (e) { /* handled below */ }
          return { status: r.status, body: body };
        });
      })
      .then(function (res) {
        if (res.status !== 200 || !res.body || !res.body.success) {
          showError(formatError(res.status, res.body));
          return;
        }
        var d = res.body.data || {};
        setText('studentName', d.student_name || d.student_id || 'Student');
        var meta = [];
        if (d.student_id) meta.push(d.student_id);
        if (d.grade) meta.push('Grade ' + d.grade + (d.section ? ' - ' + d.section : ''));
        setText('studentMeta', meta.join('  '));
        // Prefill from enrollment (guardian should not re-enter known information).
        var gn = $('fullName'), gp = $('phone'), gr = $('relationship');
        var hasName = !!String(d.guardian_name || '').trim();
        var hasPhone = !!String(d.guardian_phone || '').trim();
        var prefilled = !!d.guardian_prefilled || (hasName && hasPhone);
        if (gn && hasName) { gn.value = d.guardian_name; gn.readOnly = true; }
        if (gp && hasPhone) { gp.value = d.guardian_phone; gp.readOnly = true; }
        if (gr && d.guardian_relationship) gr.value = d.guardian_relationship;
        var notice = $('prefillNotice');
        if (notice) {
          if (prefilled) { notice.textContent = 'Guardian details were provided by the school. Please confirm and open Telegram to link notifications.'; notice.classList.remove('hidden'); }
          else { notice.textContent = 'Guardian details are missing in the school record. Please contact the school office to complete them before linking.'; notice.classList.remove('hidden'); }
        }
        hide('loading');
        show('formState');
        var submit = $('submitBtn');
        if (submit && !hasName && !hasPhone) {
          // Allow submission only if school truly has no info? safer to block and ask school office.
          // Backend will also enforce; keep UX explicit.
        }
        var input = (gn && !gn.readOnly) ? gn : (gp && !gp.readOnly ? gp : submit);
        if (input && input.focus) input.focus();
      })
      .catch(function () {
        showError('Could not reach the school system. Check your connection and try again.');
      });
  }

  function submit(ev) {
    ev.preventDefault();
    var fullName = ($('fullName') && $('fullName').value || '').trim();
    var phone = ($('phone') && $('phone').value || '').trim();
    var relationship = ($('relationship') && $('relationship').value) || 'Guardian';
    var errEl = $('formError');

    function fail(message) {
      if (errEl) {
        errEl.textContent = message;
        errEl.classList.remove('hidden');
      }
    }

    // Enrollment-prefilled fields are authoritative; backend enforces completeness.
    if (!fullName) return fail('Guardian name is missing. Please contact the school office.');
    if (!phone) return fail('Guardian mobile number is missing. Please contact the school office.');
    if (!/^(?:\+?63|0)?9\d{9}$/.test(phone.replace(/[\s\-()]/g, ''))) {
      return fail('Enter a valid mobile number, e.g. 09171234567.');
    }
    if (errEl) errEl.classList.add('hidden');

    var btn = $('submitBtn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Registering...'; }

    fetch(API, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ full_name: fullName, phone_number: phone, relationship: relationship })
    })
      .then(function (r) {
        return r.text().then(function (text) {
          var body = null;
          try { body = JSON.parse(text); } catch (e) { /* handled below */ }
          return { status: r.status, body: body };
        });
      })
      .then(function (res) {
        if (res.status !== 200 || !res.body || !res.body.success) {
          if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-check2-circle me-1"></i>Register guardian'; }
          fail(formatError(res.status, res.body));
          return;
        }
        var d = res.body.data || {};
        hide('formState');
        setText('successMessage',
          (d.guardian_name || fullName) + ' is now registered as the guardian of ' +
          (d.student_name || d.student_id || 'this student') + '.');
        var tg = $('telegramLink');
        var copyBtn = $('telegramCopyBtn');
        if (tg && d.telegram_link) {
          tg.href = d.telegram_link;
          tg.classList.remove('hidden');
          if (copyBtn) {
            copyBtn.classList.remove('hidden');
            copyBtn.onclick = function () {
              var txt = d.telegram_link;
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(function () { copyBtn.innerHTML = '<i class="bi bi-check2 me-1"></i>Link copied'; }, function () { prompt('Copy this Telegram link:', txt); });
              } else { prompt('Copy this Telegram link:', txt); }
            };
          }
          setText('telegramHint', 'Tap “Open Telegram & press Start”. If Telegram is installed it will open the correct AttendSync bot; if not, Telegram will offer its official web/app install options. Keep this link private.');
        } else {
          setText('telegramHint', 'Ask the school office to help connect Telegram notifications (bot configuration unavailable).');
        }
        show('successState');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      })
      .catch(function () {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-check2-circle me-1"></i>Register guardian'; }
        fail('Could not reach the school system. Check your connection and try again.');
      });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = $('registrationForm');
    if (form) form.addEventListener('submit', submit);
    load();
  });
})();
