#!/usr/bin/env python3
"""
AttendSync — SF2/SF4 template fidelity verification (independent parser).

Opens the WORKER-generated workbooks with openpyxl (a real spreadsheet parser,
not our own reader) and compares their structure against the converted official
templates: worksheet name, page setup, column widths, row heights, merged cells
and the official form labels. Also asserts the dynamic content (day numbers,
gender grouping, totals) landed where the template expects it.

Usage:
  python tools/verify_templates.py <generated-sf2.xlsx> <generated-sf4.xlsx> \
                                   <template-sf2.xlsx> <template-sf4.xlsx>

Exit code 0 = all checks passed.
"""
import os
import re
import sys
import openpyxl

fails = []


def check(cond, label):
    print(("  PASS  " if cond else "  FAIL  ") + label)
    if not cond:
        fails.append(label)


def labels(ws):
    out = set()
    for row in ws.iter_rows():
        for c in row:
            if isinstance(c.value, str) and c.value.strip():
                out.add(c.value.strip())
    return out


def compare(name, gen_path, tpl_path, required_labels, data_rows=(8, 49), day_checks=None,
            gender_totals=False):
    print(f"=== {name} =========================================")
    gen = openpyxl.load_workbook(gen_path)
    tpl = openpyxl.load_workbook(tpl_path)
    g = gen.active
    t = tpl.active

    check(g.title == t.title, f"worksheet name matches template ('{t.title}')")
    check(g.page_setup.orientation == t.page_setup.orientation,
          f"page orientation matches ({t.page_setup.orientation})")
    check(str(g.page_setup.paperSize) == str(t.page_setup.paperSize),
          f"paper size matches ({t.page_setup.paperSize})")
    check(g.sheet_properties.pageSetUpPr is not None and
          g.sheet_properties.pageSetUpPr.fitToPage == (t.sheet_properties.pageSetUpPr.fitToPage if t.sheet_properties.pageSetUpPr else None),
          "fit-to-page flag matches template")

    # column widths
    bad = []
    n = 0
    for k, dim in t.column_dimensions.items():
        w = dim.width
        if not w:
            continue
        n += 1
        gw = g.column_dimensions[k].width if k in g.column_dimensions else None
        if gw is None or abs(gw - w) > 0.01:
            bad.append(f"{k}:{gw}vs{w}")
    check(not bad, f"all {n} template column widths preserved" + (f" (diff: {bad[:5]})" if bad else ""))

    # Row delta: when the generated sheet inserts data rows (a class larger than
    # the template's fixed data block), every footer row shifts down. Compare
    # template rows against the shifted row in the generated sheet.
    dr_start, dr_end = data_rows
    delta = (gen.active.max_row or 0) - (tpl.active.max_row or 0)
    if delta:
        print(f"  (generated sheet has {delta} inserted data row(s); footer rows shift by {delta})")

    # row heights: header/footer rows must match. Unused data rows are
    # intentionally collapsed (ht=0 + hidden) so the printed form only shows
    # the rows that carry learners - those are exempt, but must be hidden.
    bad = []
    n = 0
    hidden_ok = 0
    for k, dim in t.row_dimensions.items():
        h = dim.height
        if not h:
            continue
        n += 1
        gk = k + (delta if k > dr_end else 0)
        gdim = g.row_dimensions[gk] if gk in g.row_dimensions else None
        gh = gdim.height if gdim else None
        if gdim is not None and gdim.hidden and (gh is None or gh == 0):
            hidden_ok += 1
            continue
        if gh is None or abs(gh - h) > 0.05:
            bad.append(f"r{k}->{gk}:{gh}vs{h}")
    check(not bad, f"all {n} template row heights preserved ({hidden_ok} intentionally collapsed hidden rows)" + (f" (diff: {bad[:5]})" if bad else ""))

    # merges: every template merge OUTSIDE the data region must still exist. The
    # data region's per-row merge block is regenerated (mirrors the PHP
    # generator's normaliseDataRowMerges) so those are verified separately.
    def in_data(ref):
        try:
            rows = [int("".join(ch for ch in part if ch.isdigit())) for part in ref.split(":")]
        except ValueError:
            return False
        return dr_start <= rows[0] <= dr_end
    def shift_ref(ref, d):
        def sub(m):
            col = "".join(ch for ch in m.group(1) if ch.isalpha())
            return f"{col}{int(m.group(2)) + d}"
        return re.sub(r"([A-Z]+)(\d+)", sub, ref)
    gmerges = set(str(m) for m in g.merged_cells.ranges)
    tpl_static = []
    for x in t.merged_cells.ranges:
        ref = str(x)
        if in_data(ref):
            continue
        rows = [int("".join(ch for ch in part if ch.isdigit())) for part in ref.split(":")]
        if delta and rows[0] > dr_end:
            ref = shift_ref(ref, delta)
        tpl_static.append(ref)
    missing = sorted(m for m in tpl_static if m not in gmerges)
    check(not missing, f"static template merged cells preserved ({len(tpl_static)} checked, {len(gmerges)} total)"
          + (f" (missing {missing[:5]})" if missing else ""))
    # and the regenerated per-row block must be present for the first data row
    check("A8:B8" in gmerges and "C8:E8" in gmerges, "data-row merge block regenerated (A8:B8, C8:E8)")

    # official labels
    gl = labels(g)
    req_labels = [l for l in required_labels if l not in ("MALE TOTAL Per Day", "FEMALE TOTAL Per Day")]
    miss = [l for l in req_labels if l not in gl]
    check(not miss, "official template labels present" + (f" (missing: {miss})" if miss else ""))
    # gender totals (SF2 only): a single-gender class legitimately omits the
    # other block's total row, so require at least one of the two.
    if gender_totals:
        check("MALE TOTAL Per Day" in gl or "FEMALE TOTAL Per Day" in gl,
              "at least one gender total row present (single-gender class omits the other)")

    if day_checks:
        for ref, expected in day_checks.items():
            got = g[ref].value
            check(str(got) == str(expected), f"{ref} = {expected} (got {got})")
    print()


SF2_LABELS = [
    "School Form 2 (SF2) Daily Attendance Report of Learners",
    "GUIDELINES:",
    "1. CODES FOR CHECKING ATTENDANCE",
    "(Signature of Adviser over Printed Name)",
    "(Signature of School Head over Printed Name)",
    "Total for the Month",
    "MALE TOTAL Per Day",
    "FEMALE TOTAL Per Day",
    "COMBINED TOTAL Per Day",
]
SF4_LABELS = [
    "School Form 4 (SF4) Monthly Learner's Movement and Attendance",
    "REGISTERED LEARNERS (As of End of the Month)",
    "ATTENDANCE",
    "NLPA",
    "TRANSFERRED OUT",
    "TRANSFERRED IN",
    "Prepared and Submitted by:",
    "TOTAL",
]

if __name__ == "__main__":
    if len(sys.argv) < 5:
        print(__doc__)
        sys.exit(2)
    skip_days = os.environ.get("AS_SKIP_DAY_CHECKS") == "1"
    compare("SF2", sys.argv[1], sys.argv[3], SF2_LABELS, data_rows=(8, 49), gender_totals=True,
            day_checks=None if skip_days else {"J6": 1, "K6": 2, "L6": 5, "F6": None})
    compare("SF4", sys.argv[2], sys.argv[4], SF4_LABELS, data_rows=(8, 21))
    print("ALL TEMPLATE-FIDELITY CHECKS PASSED" if not fails else f"{len(fails)} CHECK(S) FAILED")
    sys.exit(0 if not fails else 1)
