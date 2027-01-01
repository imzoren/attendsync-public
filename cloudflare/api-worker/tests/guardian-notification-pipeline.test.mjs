/**
 * Guardian notification pipeline regressions (Telegram linking + delivery).
 *
 * Covers the production defects fixed in this change set:
 *  - /start linking must ENABLE the guardian's student_guardians links
 *    (imports create them disabled and no other UI re-enables them);
 *  - an already-linked guardian must not be re-stamped but must still repair
 *    the preference, including the legacy lowercase 'linked' status;
 *  - recipient resolution fans out to every linked guardian, flags opt-outs,
 *    works for siblings sharing one guardian, and keeps the legacy fallback;
 *  - the guardian-facing Absence and manual-correction messages render fully
 *    (no unresolved placeholders) with the previous/new status;
 *  - manual transitions key the ledger per event, so a later legitimate
 *    re-transition is a new event while an exact retry is not;
 *  - Telegram transport failures resolve (never throw) so an attendance write
 *    can never be lost to a notification error.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkGuardian } from '../src/handlers/integrations.js';
import {
  resolveAbsentRecipients, renderNotificationMessage, manualTransitionLedgerType, telegramApi, hasUsableRecipient,
  notifyManualAttendanceChange,
} from '../src/notify.js';
import { validateTemplate } from '../src/templates.js';
import { TEMPLATE_CATALOG } from '../src/templates.js';

/** Minimal D1 mock that records every statement (SQL + binds). */
function mockDb(handlers) {
  const log = [];
  return {
    log,
    prepare(sql) {
      return {
        _sql: sql,
        _binds: [],
        bind(...binds) { this._binds = binds; return this; },
        async first() {
          log.push({ op: 'first', sql, binds: this._binds });
          for (const h of handlers) if (h.match.test(sql)) return typeof h.first === 'function' ? h.first(this._binds, sql) : (h.first ?? null);
          return null;
        },
        async all() {
          log.push({ op: 'all', sql, binds: this._binds });
          for (const h of handlers) if (h.match.test(sql)) {
            const r = typeof h.all === 'function' ? h.all(this._binds, sql) : (h.all ?? []);
            return { results: Array.isArray(r) ? r : (r?.results || []) };
          }
          return { results: [] };
        },
        async run() {
          log.push({ op: 'run', sql, binds: this._binds });
          for (const h of handlers) if (h.match.test(sql)) return typeof h.run === 'function' ? h.run(this._binds, sql) : (h.run ?? { success: true, meta: { changes: 1 } });
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
  };
}

const STUDENT = {
  id: 5, student_id: 'STU-2026-000005', first_name: 'Juan', middle_name: 'C',
  last_name: 'Cruz', grade: '7', section: 'A',
};

// ---------------------------------------------------------------- linking
test('guardian /start enables notifications on every student link', async () => {
  const db = mockDb([
    { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 10, full_name: 'G', telegram_status: 'Pending', telegram_chat_id: null }) },
    { match: /FROM guardians WHERE telegram_chat_id/i, first: () => null },
  ]);
  const r = await linkGuardian({ DB: db }, 'tok', '555');
  assert.equal(r.linked, true);
  const enable = db.log.find((x) => x.op === 'run' && /UPDATE student_guardians/i.test(x.sql));
  assert.ok(enable, 'student_guardians notification preference must be updated on link');
  assert.ok(/notifications_enabled = 1/i.test(enable.sql));
  assert.deepEqual(enable.binds, [10]);
});

test('already-linked guardian is not re-stamped but still repairs notifications (legacy lowercase status)', async () => {
  const db = mockDb([
    { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 11, full_name: 'G', telegram_status: 'linked', telegram_chat_id: '777' }) },
  ]);
  const r = await linkGuardian({ DB: db }, 'tok', '777');
  assert.equal(r.linked, true);
  assert.equal(r.already, true);
  assert.ok(db.log.some((x) => x.op === 'run' && /UPDATE student_guardians/i.test(x.sql)),
    're-scan must repair the notification preference');
  assert.ok(!db.log.some((x) => x.op === 'run' && /UPDATE guardians SET/i.test(x.sql)),
    'linked_at / chat id must not be refreshed for an idempotent re-link');
});

test('guardian link is rejected when the chat belongs to a linked guardian', async () => {
  let guardianUpdated = false;
  const db = mockDb([
    { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 10, full_name: 'G', telegram_status: 'Pending', telegram_chat_id: null }) },
    { match: /FROM guardians WHERE telegram_chat_id/i, first: () => ({ id: 11, full_name: 'Other' }) },
    { match: /FROM student_guardians/i, first: () => ({ c: 1 }) },
    { match: /UPDATE guardians SET/i, run: () => { guardianUpdated = true; return { success: true, meta: { changes: 1 } }; } },
  ]);
  const r = await linkGuardian({ DB: db }, 'tok', '555');
  assert.equal(r.linked, false);
  assert.equal(r.reason, 'chat_in_use');
  assert.equal(guardianUpdated, false);
});

// -------------------------------------------------------------- recipients
test('recipient resolution returns every linked guardian and flags opt-outs', async () => {
  const db = mockDb([{
    match: /FROM student_guardians sg/i,
    all: () => [
      { guardian_id: 1, is_primary: 1, notifications_enabled: 1, relationship: 'Mother', full_name: 'Mom', phone_number: null, telegram_chat_id: '111' },
      { guardian_id: 2, is_primary: 0, notifications_enabled: 0, relationship: 'Father', full_name: 'Dad', phone_number: '09171234567', telegram_chat_id: '222' },
    ],
  }]);
  const rec = await resolveAbsentRecipients({ DB: db }, { id: 5 });
  assert.equal(rec.length, 2);
  assert.deepEqual(rec.map((r) => r.guardian_id), [1, 2]);
  assert.equal(rec[0].opted_out, false);
  assert.equal(rec[0].chat_id, '111');
  assert.equal(rec[1].opted_out, true);
});

test('siblings sharing one guardian resolve the same chat id per student', async () => {
  const rows = [{ guardian_id: 9, is_primary: 1, notifications_enabled: 1, relationship: 'Mother', full_name: 'Mom', phone_number: null, telegram_chat_id: '909' }];
  const db = mockDb([{ match: /FROM student_guardians sg/i, all: () => rows }]);
  const a = await resolveAbsentRecipients({ DB: db }, { id: 5 });
  const b = await resolveAbsentRecipients({ DB: db }, { id: 6 });
  assert.equal(a[0].chat_id, '909');
  assert.equal(b[0].chat_id, '909');
});

test('legacy student chat id is used only when no usable guardian channel exists', async () => {
  const db = mockDb([{ match: /FROM student_guardians sg/i, all: () => [] }]);
  const rec = await resolveAbsentRecipients({ DB: db }, { id: 5, legacy_telegram_chat_id: '999' });
  assert.equal(rec.length, 1);
  assert.equal(rec[0].kind, 'student_legacy');
  assert.equal(rec[0].chat_id, '999');
});

test('usable-recipient policy: chat id, enabled link, and configured SMS only', () => {
  assert.equal(hasUsableRecipient([]), false);
  assert.equal(hasUsableRecipient([{ chat_id: '111', opted_out: false }]), true);
  assert.equal(hasUsableRecipient([{ chat_id: '111', opted_out: true }]), false, 'guardian opt-out wins');
  assert.equal(hasUsableRecipient([{ chat_id: null, phone: '09171234567' }], false), false, 'phone without SMS provider is not usable');
  assert.equal(hasUsableRecipient([{ chat_id: null, phone: '09171234567' }], true), true);
  assert.equal(hasUsableRecipient([{ chat_id: null, phone: null }], true), false);
});

// ------------------------------------------------------------------ content
test('formal English absence and manual-correction messages render fully and safely', () => {
  const cfg = { school_name: 'Test NHS' };
  const absent = renderNotificationMessage(cfg, STUDENT, 'absent', '--:--', null, 'morning', '2026-12-18');
  assert.match(absent.html, /ABSENT/);
  assert.match(absent.html, /Good day, Parent or Guardian/);
  assert.match(absent.html, /Juan C Cruz/);
  assert.match(absent.html, /AttendSync · Test NHS/);
  assert.ok(!/\{[A-Za-z_][A-Za-z0-9_]*\}/.test(absent.html), `unresolved placeholder: ${absent.html}`);
  assert.equal(validateTemplate(absent.html), null);

  const manual = renderNotificationMessage(cfg, STUDENT, 'manual_attendance_change', '08:15:00', 'Absent -> Present', 'morning', '2026-12-18', {
    previous_status: 'Absent', new_status: 'Present', event_id: 'abc12345',
  });
  assert.match(manual.html, /Attendance Record Updated/);
  assert.match(manual.html, /Previous status: Absent/);
  assert.match(manual.html, /New status: Present/);
  assert.match(manual.html, /08:15 AM/);
  assert.ok(!/\{[A-Za-z_][A-Za-z0-9_]*\}/.test(manual.html), `unresolved placeholder: ${manual.html}`);
  assert.equal(validateTemplate(manual.html), null);
});

test('HTML in student data is escaped before the Telegram HTML send', () => {
  const out = renderNotificationMessage({}, { ...STUDENT, first_name: '<b>Juan</b>' }, 'absent', '--:--', null, 'morning', '2026-12-18');
  assert.ok(!out.html.includes('<b>Juan</b>'));
  assert.ok(out.html.includes('&lt;b&gt;Juan&lt;/b&gt;'));
});

test('every catalogued template renders with sample data and is Telegram-deliverable', () => {
  const extra = {
    guardian_name: 'Maria Cruz', students: 'Juan Cruz, Jose Cruz',
    reason: 'Medical appointment',
    timeout_start: '11:00 AM', timeout_warning: '11:45 AM', timeout_end: '12:30 PM',
    risk_level: 'MODERATE', trigger_type: 'consecutive_absences',
    attendance_rate: '72', consecutive_absences: '3', total_absences: '5',
    consecutive_lates: '4', threshold: '80', lookback_days: '30',
    previous_status: 'Absent', new_status: 'Present', event_id: 'abc12345',
  };
  for (const t of TEMPLATE_CATALOG) {
    const out = renderNotificationMessage(
      { school_name: 'Test NHS' }, STUDENT, t.type, '08:15:00', 'Medical appointment', 'morning', '2026-12-18', extra);
    assert.ok(!/\{[A-Za-z_][A-Za-z0-9_]*\}/.test(out.html), `${t.type} has an unresolved placeholder: ${out.html.slice(0, 200)}`);
    assert.equal(validateTemplate(out.html), null, `${t.type} would be rejected by Telegram`);
  }
});

// -------------------------------------------------------------- ledger keys
test('manual transition ledger keys are event-unique and deterministic', () => {
  const a = manualTransitionLedgerType('morning', 'Absent', 'Present', 'abcd1234');
  const b = manualTransitionLedgerType('morning', 'Absent', 'Present', 'abcd1234');
  const c = manualTransitionLedgerType('morning', 'Absent', 'Present', 'ffff9999');
  assert.deepEqual(a, b);
  assert.notEqual(a.ledgerType, c.ledgerType, 'a later legitimate re-transition is a new event');
  assert.match(a.ledgerType, /^manual:morning:Absent->Present:abcd1234$/);
  const created = manualTransitionLedgerType('afternoon', null, 'Late', '!@#');
  assert.match(created.ledgerType, /^manual:afternoon:No Record->Late:evt/);
});

test('no-recipient manual change records its skip under the event-unique ledger key', async () => {
  const writes = [];
  const db = {
    prepare(sql) {
      return {
        _sql: sql, _binds: [],
        bind(...b) { this._binds = b; return this; },
        async all() { return { results: [] }; }, // settings + zero guardian links
        async first() { return null; },           // no existing ledger row
        async run() { writes.push({ sql, binds: this._binds }); return { meta: { changes: 1 } }; },
      };
    },
  };
  const student = { id: 1, first_name: 'Juan', last_name: 'Cruz', student_id: 'STU-1', grade: '7', section: 'A' };
  const out = await notifyManualAttendanceChange({ DB: db }, 10, student, '2026-12-18', 'morning', '08:00:00', {
    previousStatus: 'Absent', newStatus: 'Present', eventId: 'abcd1234', actorId: 7,
  });
  assert.equal(out, 'skipped');
  const ins = writes.find((w) => /INSERT INTO attendance_notification_logs/i.test(w.sql));
  assert.ok(ins, 'the skip must still be auditable');
  assert.equal(String(ins.binds[4]), 'manual:morning:Absent->Present:abcd1234',
    'ledger key must stay event-unique, not collapse to the detail type');
});

test('opted-out guardian skip detail keeps the disabled_by_guardian reason', async () => {
  const db = mockDb([{
    match: /FROM student_guardians sg/i,
    all: () => [{
      guardian_id: 2, is_primary: 1, notifications_enabled: 0, relationship: 'Father',
      full_name: 'Dad', phone_number: null, telegram_chat_id: '222',
    }],
  }]);
  const student = { id: 1, first_name: 'Juan', last_name: 'Cruz', student_id: 'STU-1', grade: '7', section: 'A' };
  const out = await notifyManualAttendanceChange({ DB: db }, 10, student, '2026-12-18', 'morning', '08:00:00', {
    previousStatus: 'Present', newStatus: 'Absent', eventId: 'abcd1234', actorId: 7,
  });
  assert.equal(out, 'skipped');
  const ins = db.log.find((x) => x.op === 'run' && /INSERT INTO attendance_notification_logs/i.test(x.sql));
  assert.ok(ins, 'skip must be recorded');
  const detail = JSON.parse(ins.binds[5]);
  assert.equal(detail.results[0].channels.skipped.status, 'disabled_by_guardian');
});

// ------------------------------------------------------- batched manual dispatch
/** Stateful-enough D1 mock for batch claim -> recipients -> send -> converge. */
function mockBatchDb() {
  const rows = new Map(); // notification_type -> { id, status, resend_count }
  const inserted = [];
  let nextId = 1;
  return {
    inserted, rows,
    prepare(sql) {
      return {
        _sql: sql, _binds: [],
        bind(...b) { this._binds = b; return this; },
        async all() { return { results: [] }; }, // settingsMap
        async first() { return null; },
        async run() { return { meta: { changes: 0 } }; },
      };
    },
    async all() { return { results: [] }; }, // settingsMap sees no settings
    async batch(stmts) {
      const out = [];
      for (const s of stmts) {
        const sql = s._sql;
        if (/INSERT INTO attendance_notification_logs/i.test(sql)) {
          const type = s._binds[4];
          if (rows.has(type)) out.push({ meta: { changes: 0 }, results: [] });
          else {
            const id = nextId++;
            rows.set(type, { id, status: 'sending', resend_count: 0 });
            inserted.push({ type, binds: s._binds });
            out.push({ meta: { changes: 1 }, results: [{ id }] });
          }
        } else if (/SELECT id, status, resend_count, error_message, sent_at FROM attendance_notification_logs WHERE student_id/i.test(sql)) {
          const r = rows.get(s._binds[1]);
          out.push({ results: r ? [{ id: r.id, status: r.status, resend_count: r.resend_count, error_message: null, sent_at: null }] : [] });
        } else if (/FROM student_guardians sg/i.test(sql)) {
          out.push({ results: [{
            student_id: 1, guardian_id: 7, is_primary: 1, notifications_enabled: 1, relationship: 'Mother',
            full_name: 'Mom', phone_number: null, telegram_chat_id: '111',
          }] });
        } else if (/UPDATE attendance_notification_logs SET/i.test(sql)) {
          const [status, , resend, id] = s._binds;
          for (const r of rows.values()) if (r.id === id) { r.status = status; r.resend_count = resend; }
          out.push({ meta: { changes: 1 } });
        } else {
          out.push({ meta: { changes: 0 }, results: [] });
        }
      }
      return out;
    },
  };
}

test('batched manual transitions claim once per event and never re-send a sent event', async () => {
  const { batchNotifyManualTransitions } = await import('../src/notify.js');
  const db = mockBatchDb();
  const env = { DB: db, TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_API_BASE: 'https://tg.test' };
  const original = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends++; return { json: async () => ({ ok: true, result: { message_id: sends } }) }; };
  try {
    const student = { id: 1, first_name: 'Juan', last_name: 'Cruz', student_id: 'STU-1', grade: '7', section: 'A' };
    const items = [
      { attendanceId: 10, student, session: 'morning', time: '08:00:00', previousStatus: 'Present', newStatus: 'Absent', eventId: 'aaaa1111' },
      { attendanceId: 11, student, session: 'afternoon', time: '08:00:00', previousStatus: 'Absent', newStatus: 'Present', eventId: 'bbbb2222' },
    ];
    const out1 = await batchNotifyManualTransitions(env, items, { date: '2026-12-18' });
    assert.deepEqual(out1, ['sent', 'sent']);
    assert.equal(sends, 2);
    assert.equal(db.inserted.length, 2);
    assert.notEqual(db.inserted[0].type, db.inserted[1].type, 'each transition owns a ledger key');

    // Exact replay of both events: rows are already 'sent' -> no second send.
    const out2 = await batchNotifyManualTransitions(env, items, { date: '2026-12-18' });
    assert.deepEqual(out2, ['skipped', 'skipped']);
    assert.equal(sends, 2);

    // A later legitimate re-transition carries a new event id -> notifies again.
    const out3 = await batchNotifyManualTransitions(env, [{ ...items[0], eventId: 'cccc3333' }], { date: '2026-12-18' });
    assert.deepEqual(out3, ['sent']);
    assert.equal(sends, 3);
  } finally { globalThis.fetch = original; }
});

// -------------------------------------------------------------- webhook replay
test('Telegram webhook replay is deduplicated by update_id and only links once', async () => {
  const { telegramWebhook } = await import('../src/handlers/integrations.js');
  const store = new Map();
  const kv = {
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
  };
  const db = mockDb([
    { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 10, full_name: 'G', telegram_status: 'Pending', telegram_chat_id: null }) },
    { match: /FROM guardians WHERE telegram_chat_id/i, first: () => null },
    { match: /FROM settings/i, all: () => [] },
    { match: /FROM students s\s+JOIN student_guardians/i, all: () => [] },
  ]);
  const original = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends++; return { json: async () => ({ ok: true, result: { message_id: sends } }) }; };
  const token = 'a'.repeat(22);
  const update = { update_id: 4242, message: { chat: { id: 555, type: 'private', first_name: 'G' }, text: `/start ${token}` } };
  const request = () => ({
    headers: new Headers({ 'X-Telegram-Bot-Api-Secret-Token': 'sec' }),
    json: async () => update,
  });
  try {
    const env = { DB: db, APP_KV: kv, TELEGRAM_WEBHOOK_SECRET: 'sec', TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_API_BASE: 'https://tg.test' };
    const first = await (await telegramWebhook(env, {}, { request: request() })).json();
    const second = await (await telegramWebhook(env, {}, { request: request() })).json();
    assert.equal(first.success, true);
    assert.equal(first.data.linked, true);
    assert.equal(second.data.duplicate, true);
    assert.equal(sends, 1, 'the replayed update must not send a second confirmation');
  } finally { globalThis.fetch = original; }
});

// ---------------------------------------------------------------- transport
test('telegramApi posts to bot<token>/<method>', async () => {
  const original = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url) => { seen = String(url); return { json: async () => ({ ok: true, result: { message_id: 7 } }) }; };
  try {
    const r = await telegramApi({ TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_API_BASE: 'https://tg.test' }, 'sendMessage', {});
    assert.equal(r.ok, true);
    assert.equal(seen, 'https://tg.test/bot123:abc/sendMessage');
  } finally { globalThis.fetch = original; }
});

test('telegramApi resolves (never throws) when the transport aborts', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { const e = new Error('The operation was aborted'); e.name = 'AbortError'; throw e; };
  try {
    const r = await telegramApi({ TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_API_BASE: 'https://tg.test' }, 'sendMessage', {});
    assert.equal(r.ok, false);
    assert.match(String(r.error), /abort/i);
  } finally { globalThis.fetch = original; }
});
