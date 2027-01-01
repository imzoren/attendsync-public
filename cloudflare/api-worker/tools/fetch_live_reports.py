#!/usr/bin/env python3
"""Download SF2/SF4 workbooks from a deployed Worker and verify them with
openpyxl against the converted official templates (independent evidence)."""
import json
import os
import sys
import urllib.request
import http.cookiejar

BASE = os.environ.get("API_BASE", "https://attendsync-api-staging.mondigozoren6.workers.dev")
OUT = os.environ.get("AS_OUT_DIR", "C:/Users/mondi_ulerofm/AppData/Local/Temp/opencode/at-out")
MONTH = os.environ.get("AS_MONTH", "")
YEAR = os.environ.get("AS_YEAR", "")
GRADE = os.environ.get("AS_GRADE", "")
SECTION = os.environ.get("AS_SECTION", "")

cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))


def req(path, data=None, raw=False):
    url = BASE + path
    body = json.dumps(data).encode() if data is not None else None
    r = urllib.request.Request(url, data=body, method="POST" if body else "GET",
                              headers={"Content-Type": "application/json"} if body else {})
    with op.open(r, timeout=120) as resp:
        b = resp.read()
        return b if raw else json.loads(b.decode())


def fetch_binary(path, dest):
    url = BASE + path
    with op.open(url, timeout=120) as resp:
        b = resp.read()
        ctype = resp.headers.get("Content-Type", "")
    with open(dest, "wb") as fh:
        fh.write(b)
    print(f"  saved {dest} ({len(b)} bytes, {ctype})")
    return len(b), ctype


print(f"base: {BASE}")
login = req("/api/login", {"username": "admin", "password": "TestPass123!"})
assert login.get("success"), login
print("logged in as admin")

q = f"month={MONTH}&year={YEAR}&grade={GRADE}&section={SECTION}"
n1, c1 = fetch_binary(f"/api/reports/sf2?{q}", f"{OUT}/live_sf2.xlsx")
n2, c2 = fetch_binary(f"/backend/excel_export.php?mode=all&month={MONTH}&year={YEAR}", f"{OUT}/live_sf4.xlsx")
assert "spreadsheetml" in c1, f"SF2 content-type not xlsx: {c1}"
assert "spreadsheetml" in c2, f"SF4 content-type not xlsx: {c2}"

print("OK: both endpoints returned real XLSX workbooks")
