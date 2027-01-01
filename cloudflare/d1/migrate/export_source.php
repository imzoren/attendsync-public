<?php
/**
 * ============================================================================
 * AttendSync — production MariaDB export (read-only, operator-run)
 * ============================================================================
 * PURPOSE
 *   Produce a portable JSON bundle of AttendSync data that the Cloudflare
 *   migration tool (cloudflare/d1/migrate/build_d1_sql.mjs) converts into a
 *   D1 import script. This script NEVER writes to the source database.
 *
 * USAGE (on the machine/account that can reach the production MariaDB)
 * ---------------------------------------------------------------------------
 *   php export_source.php --out=attendsync_export.json
 *   php export_source.php --host=localhost --user=USER --pass=PASS \
 *        --db=DBNAME --out=attendsync_export.json --gzip
 *
 *   --config=/path/to/config/secure.php   read credentials from the app config
 *                                         (default: ../../config/secure.php)
 *
 * SAFETY
 *   * Read-only: only SELECT statements are issued.
 *   * Never prints row data or credentials. Progress goes to STDERR; the
 *     bundle is written only to --out.
 *   * Contains personal data: keep the bundle private, transfer over TLS/SSH,
 *     and delete it after a verified import. Do NOT commit it to git.
 *
 * If you cannot run PHP on the source host, export each table via phpMyAdmin
 * (Export → JSON or CSV) — see EXPORT_INSTRUCTIONS.md.
 * ============================================================================
 */

if (PHP_SAPI !== 'cli') { fwrite(STDERR, "CLI only\n"); exit(2); }

$opts = [];
foreach (array_slice($argv, 1) as $a) {
    if (preg_match('/^--([a-z_]+)(?:=(.*))?$/i', $a, $m)) { $opts[strtolower($m[1])] = $m[2] ?? true; }
}

function cfg_from_file(string $path): array {
    if (!is_file($path)) return [];
    /** @noinspection PhpIncludeInspection */
    $c = require $path;
    return is_array($c) ? $c : [];
}

$cfgPath = $opts['config'] ?? __DIR__ . '/../../config/secure.php';
$cfg = cfg_from_file($cfgPath);

$host = $opts['host'] ?? ($cfg['db_host'] ?? 'localhost');
$user = $opts['user'] ?? ($cfg['db_user'] ?? '');
$pass = $opts['pass'] ?? ($cfg['db_pass'] ?? '');
$db   = $opts['db']   ?? ($cfg['db_name'] ?? '');
$out  = $opts['out']  ?? 'attendsync_export.json';
$gzip = !empty($opts['gzip']);

if ($db === '' || $user === '') {
    fwrite(STDERR, "Missing database credentials. Provide --host/--user/--pass/--db or --config.\n");
    exit(1);
}

// Tables in FK-safe order (parents first) — matches cloudflare/d1/schema.sql.
$TABLES = [
    'users', 'guardians', 'students', 'student_guardians', 'attendance',
    'attendance_notification_logs', 'scan_audit', 'school_calendar', 'settings',
    'approval_requests', 'request_logs', 'notifications', 'import_history',
    'import_errors', 'learner_status', 'message_log', 'risk_alerts',
    'risk_interventions', 'student_risk_cache', 'sf4_snapshots',
    'webrtc_participants', 'webrtc_sessions', 'webrtc_signals',
    // Optional: may not exist in older MariaDB snapshots; export if present.
    'files', 'guardian_registration_tokens',
];

try {
    $pdo = new PDO("mysql:host={$host};dbname={$db};charset=utf8mb4", $user, $pass, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
} catch (Throwable $e) {
    fwrite(STDERR, "Connection failed: " . $e->getMessage() . "\n");
    exit(1);
}

// Report the server time zone so the converter can normalise correctly.
$tz = $pdo->query("SELECT @@session.time_zone AS tz")->fetch();
$tzOffset = $pdo->query("SELECT TIMEDIFF(NOW(), UTC_TIMESTAMP()) AS off")->fetch();

$bundle = [
    'meta' => [
        'generated_at_utc' => gmdate('c'),
        'source_engine'    => $pdo->getAttribute(PDO::ATTR_SERVER_VERSION),
        'source_time_zone' => $tz['tz'] ?? 'SYSTEM',
        'source_utc_offset'=> $tzOffset['off'] ?? null,
        'tables'           => [],
    ],
    'data' => [],
];

$totalRows = 0;
foreach ($TABLES as $t) {
    try {
        $exists = $pdo->query("SHOW TABLES LIKE " . $pdo->quote($t))->fetch();
        if (!$exists) { fwrite(STDERR, "skip (absent): {$t}\n"); continue; }
        $stmt = $pdo->query("SELECT * FROM `{$t}`");
        $rows = $stmt->fetchAll();
        $bundle['data'][$t] = $rows;
        $bundle['meta']['tables'][$t] = ['rows' => count($rows)];
        $totalRows += count($rows);
        fwrite(STDERR, sprintf("exported %-32s %6d rows\n", $t, count($rows)));
    } catch (Throwable $e) {
        fwrite(STDERR, "ERROR exporting {$t}: " . $e->getMessage() . "\n");
        exit(1);
    }
}

$json = json_encode($bundle, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
if ($json === false) { fwrite(STDERR, "JSON encode failed\n"); exit(1); }

if ($gzip) {
    if (!str_ends_with($out, '.gz')) $out .= '.gz';
    $payload = gzencode($json, 6);
    $ok = file_put_contents($out, $payload);
} else {
    $payload = $json;
    $ok = file_put_contents($out, $payload);
}
if ($ok === false) { fwrite(STDERR, "Could not write {$out}\n"); exit(1); }

$sha256 = hash_file('sha256', $out);
$bytes = filesize($out);
$manifest = [
    'generated_at_utc' => $bundle['meta']['generated_at_utc'],
    'source_engine' => $bundle['meta']['source_engine'],
    'source_time_zone' => $bundle['meta']['source_time_zone'],
    'source_utc_offset' => $bundle['meta']['source_utc_offset'],
    'source_db' => $db,
    'source_host' => $host,
    'output_file' => basename($out),
    'output_bytes' => $bytes,
    'output_sha256' => $sha256,
    'total_rows' => $totalRows,
    'table_count' => count($bundle['data']),
    'tables' => $bundle['meta']['tables'],
];
$manifestPath = preg_replace('/(\.json(\.gz)?)$/', '.manifest.json', $out);
if ($manifestPath === $out) $manifestPath = $out . '.manifest.json';
file_put_contents($manifestPath, json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));

fwrite(STDERR, sprintf("WROTE %s (%d bytes, sha256=%s, %d rows across %d tables)\n",
    $out, $bytes, $sha256, $totalRows, count($bundle['data'])));
fwrite(STDERR, "MANIFEST {$manifestPath}\n");
fwrite(STDERR, "This file contains personal data. Store it privately and delete it after import.\n");
