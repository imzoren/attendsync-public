#!/usr/bin/env python3
"""Remove leftover integration-test users (t_*/w_* prefixes) from a deployed
Worker so the class-assignment test is not blocked by stale staging state."""
import json
import os
import re
import urllib.request
import http.cookiejar

BASE = os.environ.get("API_BASE", "https://attendsync-api-staging.mondigozoren6.workers.dev")
cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))


def req(method, path, data=None, token=None):
    body = json.dumps(data).encode() if data is not None else None
    hdrs = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"}
    if body:
        hdrs["Content-Type"] = "application/json"
    if token:
        hdrs["X-CSRF-Token"] = token
    r = urllib.request.Request(BASE + path, data=body, method=method, headers=hdrs)
    try:
        with op.open(r, timeout=60) as resp:
            raw = resp.read().decode()
            return resp.status, (json.loads(raw) if raw.strip().startswith(("{", "[")) else raw)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        return e.code, (json.loads(raw) if raw.strip().startswith(("{", "[")) else raw[:400])


print(BASE)
st, lg = req("POST", "/api/login", {"username": "admin", "password": "TestPass123!"})
print("login", st, lg if not isinstance(lg, dict) else lg.get("success"))
if not (isinstance(lg, dict) and lg.get("success")):
    raise SystemExit("login failed: %r" % (lg,))

st, users = req("GET", "/api/users")
rows = users.get("data", users) if isinstance(users, dict) else users
if isinstance(rows, dict):
    rows = rows.get("users", [])
TOKEN = lg["data"]["csrf_token"] if isinstance(lg, dict) and isinstance(lg.get("data"), dict) else None
stale = [u for u in rows if re.match(r"^[tw]_\d+$", str(u.get("username", "")))]
print("stale test users:", [(u["id"], u["username"], u.get("grade"), u.get("section")) for u in stale])
for u in stale:
    print("delete", u["id"], u["username"], req("DELETE", f"/api/users/{u['id']}", token=TOKEN)[0])
