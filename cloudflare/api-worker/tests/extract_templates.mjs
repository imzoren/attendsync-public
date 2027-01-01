/**
 * Extract the exact UTF-8 fallback Telegram templates from
 * backend/telegram_api.php::getMessageTemplate() so the Worker can reproduce
 * them byte-for-byte (emoji included). Prints JSON.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PHP = process.env.PHP_FILE || join(process.cwd(), '..', '..', 'backend', 'telegram_api.php');
const txt = readFileSync(PHP, 'utf8');

// Grab the $fallbacks = [ ... ]; block.
const start = txt.indexOf('$fallbacks = [');
const end = txt.indexOf('];', start);
const block = txt.slice(start, end);

const TYPES = ['absent', 'half_day', 'time_out_warning', 'time_out_alert', 'missing_time_out', 'time_in', 'late', 'time_out', 'excused'];
const out = {};
for (const t of TYPES) {
  const re = new RegExp(`'${t}'\\s*=>\\s*"((?:[^"\\\\]|\\\\.)*)"`, 's');
  const m = re.exec(block);
  if (!m) { out[t] = null; continue; }
  // Unescape the PHP double-quoted string.
  let s = m[1];
  s = s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  out[t] = s;
}
console.log(JSON.stringify(out, null, 2));
