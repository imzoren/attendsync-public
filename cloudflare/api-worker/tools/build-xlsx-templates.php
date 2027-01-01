<?php
/**
 * AttendSync — build-time XLSX template embedder.
 *
 * Converts the OFFICIAL DepEd templates shipped with the repo:
 *
 *   backend/excel/templates/sf2_template.xls   (SF2, BIFF8/legacy .xls)
 *   backend/excel/templates/sf4_template.xls   (SF4, BIFF8/legacy .xls)
 *
 * into .xlsx (the only format the dependency-free Worker engine can read) and
 * emits them as base64 inside a Worker module so the runtime generator uses the
 * REAL template as the basis of every export instead of imitating its layout.
 *
 * Run:
 *   php cloudflare/api-worker/tools/build-xlsx-templates.php
 *
 * The generated file (src/xlsx-templates.js) is committed, so `wrangler deploy`
 * never needs PHP. Re-run this only when the official templates change.
 */
require_once __DIR__ . '/../../../vendor/autoload.php';

use PhpOffice\PhpSpreadsheet\IOFactory;

$root = realpath(__DIR__ . '/../../..');
$templates = [
    'SF2' => $root . '/backend/excel/templates/sf2_template.xls',
    'SF4' => $root . '/backend/excel/templates/sf4_template.xls',
];
$outFile = __DIR__ . '/../src/xlsx-templates.js';

$lines = [];
$lines[] = '// AUTO-GENERATED FILE — do not edit by hand.';
$lines[] = '// Source: backend/excel/templates/{sf2,sf4}_template.xls (official DepEd forms).';
$lines[] = '// Regenerate: php cloudflare/api-worker/tools/build-xlsx-templates.php';
$lines[] = '//';
$lines[] = '// The official .xls workbooks are converted to .xlsx at build time (they are';
$lines[] = '// OLE2/BIFF8, which the dependency-free Worker XLSX engine cannot read) and';
$lines[] = '// embedded here so the live SF2/SF4 exports are generated FROM the real';
$lines[] = '// template (layout, merges, styles, print setup, official labels) rather than';
$lines[] = '// from a hand-drawn imitation.';
$lines[] = '';

$meta = [];
foreach ($templates as $key => $src) {
    if (!file_exists($src)) {
        fwrite(STDERR, "Template not found: $src\n");
        exit(1);
    }
    $reader = IOFactory::createReaderForFile($src);
    $reader->setReadDataOnly(false);
    $ss = $reader->load($src);
    $writer = IOFactory::createWriter($ss, 'Xlsx');
    $writer->setPreCalculateFormulas(false);
    $tmp = tempnam(sys_get_temp_dir(), 'as_tpl_') . '.xlsx';
    $writer->save($tmp);
    $bytes = file_get_contents($tmp);
    @unlink($tmp);

    $b64 = base64_encode($bytes);
    $meta[$key] = ['bytes' => strlen($bytes), 'b64' => strlen($b64), 'sheet' => $ss->getSheetNames()[0]];

    $lines[] = "/** {$key} template ({$meta[$key]['sheet']}) — {$meta[$key]['bytes']} bytes xlsx, base64-encoded. */";
    $lines[] = "export const {$key}_TEMPLATE_B64 =";
    foreach (str_split($b64, 120) as $chunk) {
        $lines[] = "  '" . $chunk . "' +";
    }
    $lines[count($lines) - 1] = rtrim($lines[count($lines) - 1], ' +') . ';';
    $lines[] = '';
}

file_put_contents($outFile, implode("\n", $lines) . "\n");
printf("wrote %s\n", $outFile);
printf("  SF2: %d bytes -> %d b64 (sheet '%s')\n", $meta['SF2']['bytes'], $meta['SF2']['b64'], $meta['SF2']['sheet']);
printf("  SF4: %d bytes -> %d b64 (sheet '%s')\n", $meta['SF4']['bytes'], $meta['SF4']['b64'], $meta['SF4']['sheet']);

// ---------------------------------------------------------------------------
// SF2 triangle overlay assets (backend/excel/assets/tri_{upper,lower}.png).
//
// The official SF2 renders Late/Excused as an UPPER-half grey triangle and
// Half-Day as a LOWER-half grey triangle. The legacy PHP generator draws these
// as embedded PNGs anchored to the day cell; the Worker needs the same bytes.
// ---------------------------------------------------------------------------
$triOut = __DIR__ . '/../src/triangle-assets.js';
$tri = [];
foreach (['upper' => 'tri_upper.png', 'lower' => 'tri_lower.png'] as $key => $file) {
    $path = $root . '/backend/excel/assets/' . $file;
    if (!file_exists($path)) {
        fwrite(STDERR, "Triangle asset not found: $path\n");
        exit(1);
    }
    $tri[$key] = base64_encode(file_get_contents($path));
}
$triLines = [];
$triLines[] = '// AUTO-GENERATED FILE — do not edit by hand.';
$triLines[] = '// Source: backend/excel/assets/tri_{upper,lower}.png (official SF2 half-shading triangles).';
$triLines[] = '// Regenerate: php cloudflare/api-worker/tools/build-xlsx-templates.php';
$triLines[] = '//';
$triLines[] = '// The PNGs are 120x100 8A8A8A with an alpha channel: "upper" is the';
$triLines[] = '// top-left triangle (Late/Excused), "lower" is the bottom-right';
$triLines[] = '// triangle (Half-Day). Anchored with a twoCellAnchor so the shaded';
$triLines[] = '// half of the merged day cell matches the official form exactly.';
$triLines[] = '';
foreach (['upper' => 'TRI_UPPER_B64', 'lower' => 'TRI_LOWER_B64'] as $key => $const) {
    $triLines[] = "export const {$const} =";
    foreach (str_split($tri[$key], 120) as $chunk) {
        $triLines[] = "  '" . $chunk . "' +";
    }
    $triLines[count($triLines) - 1] = rtrim($triLines[count($triLines) - 1], ' +') . ';';
    $triLines[] = '';
}
file_put_contents($triOut, implode("\n", $triLines) . "\n");
printf("wrote %s (upper %d B, lower %d B)\n", $triOut, strlen($tri['upper']), strlen($tri['lower']));
