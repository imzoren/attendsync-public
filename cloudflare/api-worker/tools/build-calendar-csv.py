#!/usr/bin/env python3
"""
Build an importable school_calendar CSV from an OFFICIAL, school-provided spec.

NOTHING in this script invents dates. The operator must supply the exact
term boundaries and holidays from the official DepEd/division memo
(DO 009, s. 2026 + the school's DepEd memorandum with the SY 2026-2027
specific schedule). The script only *expands* those authorized inputs into
a complete day-by-day CSV required by the import endpoint.

Usage:
    python tools/build-calendar-csv.py spec.json out.csv

spec.json:
{
  "sy_open":       "2026-06-08",   // official first class day
  "sy_close":      "2027-04-08",  // official last class day
  "holidays":      ["2026-06-12", "2026-08-21"],   // dates with day_type from the memo
  "holiday_types": { "2026-06-12": "no_classes" },  // optional; default 'holiday'
  "notes":         "DO 009 s.2026 + <division memo no., dated>"
}

The school then imports out.csv via:
  Settings → School Calendar Verification → Import calendar
or the API. Verification is a separate explicit step by the school.
"""
import csv
import datetime as dt
import json
import sys

def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(1)
    spec = json.load(open(sys.argv[1], encoding='utf-8'))
    sy_open = dt.date.fromisoformat(spec['sy_open'])
    sy_close = dt.date.fromisoformat(spec['sy_close'])
    if sy_open >= sy_close:
        raise SystemExit('sy_open must be before sy_close')
    holiday_set = set(spec.get('holidays', []))
    holiday_types = spec.get('holiday_types', {})
    notes = spec.get('notes', '')

    rows = []
    d = sy_open
    while d <= sy_close:
        iso = d.isoformat()
        if iso in holiday_set:
            rows.append((iso, holiday_types.get(iso, 'holiday'), notes or 'Official non-class day'))
        elif d.weekday() >= 5:
            rows.append((iso, 'weekend', 'Saturday/Sunday'))
        else:
            rows.append((iso, 'school_day', notes or 'Official class day'))
        d += dt.timedelta(days=1)

    with open(sys.argv[2], 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['date', 'day_type', 'notes'])
        for r in rows:
            w.writerow(r)
    n_school = sum(1 for r in rows if r[1] == 'school_day')
    print(f'wrote {len(rows)} rows ({n_school} school_day) to {sys.argv[2]}')
    print('NOTE: this file is an expansion of the OFFICIAL spec you supplied;')
    print('      the school must still review it, then press Mark Calendar Verified.')

if __name__ == '__main__':
    main()
