# Legacy `backend/*.php` compatibility matrix

The shipped AttendSync frontend (`index.html`, `login.html`, `pages/*.html`,
`js/**`) calls the PHP backend as `APP.BACKEND + '<file>.php?action=...'`.
Rather than rewrite ~1.5 MB of frontend JavaScript, the Worker keeps that
frontend working *unchanged* through `cloudflare/api-worker/src/legacy.js`,
which dispatches the legacy `(file, action)` surface onto the Cloudflare-native
handlers in `src/handlers/*`.

* **CSRF**: every `POST/PUT/PATCH/DELETE` requires the `X-CSRF-Token` header
  (same header the frontend already sends via `js/core/utils.js`), compared
  against the session's per-session token. Missing/!= -> `403`.
* **Auth**: every endpoint except `login.php` and the Telegram webhook requires
  a valid signed session cookie; otherwise `401`.
* **No faking**: anything not implemented returns HTTP `501` with
  `{success:false, code:"NOT_IMPLEMENTED"}`, never `{success:true}`.

## Coverage

**All 84 distinct `(file, action)` pairs that the shipped frontend actually
calls are handled.** Verified mechanically: the pair list is extracted from
`js/**`, `pages/*.html`, `index.html` (comment lines stripped), and each action
is matched against the adapter's dispatch table. `tests/legacy.coverage.mjs`
probes every pair against the deployed Worker and reports
`FRONTEND GAPS (501 on BOTH GET and POST): 0`.

| Legacy file | Actions handled | Backed by |
|---|---|---|
| `login.php` | (POST) | `src/auth.js` `handleLogin` -- flattened `data.<user>` + `data.csrf_token` |
| `logout.php` | -- | `handleLogout` |
| `csrf_token.php` | -- | session token, top-level `csrf_token` |
| `students.php` | (default list), `get_count`, `print` | direct D1 query with PHP envelope (`data`, `pagination`, `filters`, `debug`) |
| `student_stats.php` | -- | direct aggregate query |
| `student_api.php` | `list`, `get`, `update`, `delete` | `handlers/academic.js` |
| `school_config_public.php` | -- | public settings (grade/section lists, no auth) |
| `user_api.php` | (default list), `list`, `get`, `create`, `update`, `delete`, `get_teachers`, `update_profile`, `reset_password`, `import`, `download_template`, `check_assignment` | `handlers/academic.js` (create/update reject `Administrator`) |
| `export_students.php` | -- | CSV port (student list export) |
| `register_student.php` | (POST create), `get_sections`, `peek_student_id` | Administrator -> `studentCreate`; Teacher -> `approvalCreate` (same split as PHP) |
| `attendance_api.php` | (default = QR scan), `get_grades`, `get_sections`, `get_matrix`, `get_range`, `get_excuse_details`, `get_excuse_proof`, `get_sf4_data`, `mark_day_absent`, `update_teacher_attendance`, `resend_telegram` | `handlers/attendance.js`, `handlers/integrations.js`; `get_sf4_data` is a bespoke canonical port |
| `attendance_log.php` | (default), `log`, `stats` | `attendanceLog` + canonical `mergeDailyStatus` per-student merge, QR-only aggregation |
| `attendance_stats.php` | (default), `get_stats`, `get_report`, `get_chart_data` | `handlers/attendance.js` |
| `notifications_api.php` | `get_count`, `get_notifications`, `mark_read`, `mark_all_read` | `handlers/workflow.js` |
| `risk_api.php` | `get_risk_summary`, `get_risk_analytics`, `get_students_risk`, `get_student_risk`, `get_risk_alerts`, `get_interventions`, `get_risk_config`, `save_risk_config`, `recalculate_all_risk`, `acknowledge_alert`, `resolve_alert`, `update_intervention` | `handlers/workflow.js` |
| `approval_api.php` | `get_stats`, `get_requests`, `get_request`, `create_request`, `approve`, `reject` | `handlers/workflow.js` |
| `settings_api.php` | `get`, `save`, `get_group`, `preview_clear_student_data`, `clear_student_data`, `backup` | `settingsGet`/`settingsSave`; maintenance actions ported directly (backup = STORE-ZIP of per-table JSON) |
| `sf4_config_api.php` | (default) | `handlers/reports.js` |
| `sf4_snapshot_api.php` | `generate`, `finalize`, `history` | `handlers/reports.js` (finalize replaces the superseded `final` row) |
| `import_students.php` | (POST import), `preview`, `get_pending_errors`, `get_pending_error`, `clear_pending_errors`, `mark_imported` | `handlers/reports.js` |
| `recent_imports.php` | (default), `clear` | `handlers/reports.js` |
| `messaging_api.php` | `send`, `history` | `handlers/integrations.js` (fails loud when Telegram is unconfigured) |
| `serve_photo.php` | -- | `studentPhotoGet`, accepts `?p=uploads/students/<name>` |
| `serve_qr.php` | -- | renders **SVG** (Workers has no PNG encoder); student + guardian deep links |
| `excel_export.php`, `sf2_excel_export.php` | -- | `handlers/reports.js` SF2 (xlsx/csv) |
| `telegram_webhook.php`, `telegram_bridge.php` | -- | `handlers/integrations.js` (secret-gated) |

## Deliberate behaviour differences

| Legacy | Cloudflare | Why |
|---|---|---|
| `serve_qr.php` streams **PNG** | streams **SVG** | no PNG encoder on Workers; `<img>` renders both |
| `settings_api.php?action=backup` builds a `mysqldump` `.zip` | builds a **JSON-per-table** `.zip` (`data.json` + `README.txt`) | no `mysqldump`/`ZipArchive` on Workers; `zipCreate` is STORE-only |
| `attendance_log.php?action=stats` `absent` from MySQL day loop | same canonical per-day loop against D1 | identical semantics, 31-day guard |
| `sf4_snapshot_api.php` finalize **archives** the previous `final` | **deletes** the superseded `final` | D1 `UNIQUE(school_year,month,grade,section,status)` allows only one row per status |
| QR scan response | the legacy adapter passes the canonical PHP scan envelope through **verbatim** (HTTP 200 with `success:false` refusal envelopes preserved) | the handler in `src/handlers/attendance.js` returns the PHP-shaped envelope; the adapter does not reshape it |
| Absent-marking `scanner_source` | `system` (legacy wrote `auto_check`) | canonical value used by the QR filter (`scanner_source <> 'system'`) |
| Notification ledger `notification_type` | `absent` (legacy wrote `absent_notification`) | canonical value used by the cron's idempotency check (`notification_type = 'absent'`) |
| Auto-marked absences use `updated_by` | `NULL` (never the sentinel `0`) | the half-day filter checks `updated_by IS NULL` |

## Not exposed (by design)

`settings_api.php?action=get_group` is now implemented and frontend-reachable.
`address_api.php` is served at `/api/address/*` (PSGC reference data), not via
the legacy adapter. `attendance_logic.php` is a PHP include file, never a
callable endpoint. Unknown `(file, action)` pairs return the explicit
`501 NOT_IMPLEMENTED` envelope. `user_api.php` `download_template`/`import`
return `400` outside a multipart upload and are not gaps.
