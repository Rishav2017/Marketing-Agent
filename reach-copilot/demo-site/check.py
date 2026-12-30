"""Uses the demo as a visitor would and fails if anything is broken: check.py https://address

It changes the shared demo a little: it drafts replies and approves one.
"""

import json
import sys
import time
import urllib.error
import urllib.request
from http.cookiejar import CookieJar

BASE = sys.argv[1].rstrip("/")
cookies = CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookies))
bad = []


def ask(method, path, body=None, expect=(200, 201, 202, 204)):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Origin": BASE, "Content-Type": "application/json"}
    request = urllib.request.Request(BASE + path, data, headers, method=method)
    started = time.monotonic()
    try:
        with opener.open(request, timeout=60) as response:
            status, text = response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        status, text = error.code, error.read().decode()
    ok, seconds = status in expect, time.monotonic() - started
    print(f"{'ok ' if ok else 'BAD'} {status} {seconds:5.2f}s {method} {path[-90:]}")
    if not ok:
        bad.append(f"{method} {path}: {status} {text[:300]}")
    try:
        return json.loads(text)
    except ValueError:
        return text


def finished(run):
    """The job behind a button, which the demo runs at once."""
    now = ask("GET", f"{ORG}/job-runs/{run['id']}")
    if now["status"] != "succeeded":
        bad.append(f"{now['kind']}: {now['status']} {now['error']}")
    return now


page = ask("GET", "/")
if "Open the demo" not in str(page):
    print("   (the button appears once the page's script has run)")
ask("POST", "/api/v1/demo")
me = ask("GET", "/api/v1/auth/me")
organization = me["organizations"][0]["id"]
ORG = f"/api/v1/organizations/{organization}"
for name in ("", "/opportunities", "/ranking", "/fresh", "/replies", "/knowledge", "/policies",
             "/published", "/analytics", "/visibility", "/team", "/integrations", "/settings",
             "/notifications"):  # fmt: skip
    ask("GET", f"/organizations/{organization}{name}")
for name in ("/overview", "/replies", "/knowledge/sources", "/policies", "/published-replies",
             "/analytics", "/analytics/over-time", "/visibility/engines", "/visibility/questions",
             "/notifications", "/usage", "/agents", "/members", "/discovery",
             "/results"):  # fmt: skip
    ask("GET", ORG + name)
replies = ask("GET", f"{ORG}/threads?limit=50")
threads = replies.get("items") or replies.get("threads") or []
drafted = 0
for thread in threads:
    reply = f"{ORG}/threads/{thread['id']}/reply"
    view = ask("GET", reply)
    if any(item["stops_writing"] for item in view["missing"]) or drafted == 2:
        continue
    run = ask("POST", f"{reply}/prepare", expect=(200, 202, 409))
    if "id" in run:
        finished(run)
        drafted += 1
        view = ask("GET", reply)
        print("   drafts:", len(view["drafts"]))
if drafted == 0:
    bad.append("No thread was ready for a draft. Reset the demo and check again.")
for path, body in (
    ("/api/v1/auth/sign-up", {"email": "a@example.com", "password": "x" * 12}),
    (f"{ORG}/deletion", {"name": "x"}),
    (f"{ORG}/leave", {}),
    (f"{ORG}/knowledge/sources/files", {}),
    (f"{ORG}/research-tools", {}),
    (f"{ORG}/research-tools/sign-in", {}),
    (f"{ORG}/search-queries", {}),
    (f"{ORG}/search-queries/generate", {}),
):
    ask("POST", path, body, expect=(403,))
ask("GET", ORG)
ask("GET", f"{ORG}/research-tools")
ask("PATCH", ORG, {"name": "Renamed"}, expect=(403,))
# The pages send an address with a slash on to the one without.
ask("PATCH", f"{ORG}/", {"name": "Renamed"}, expect=(308, 403))
ask("DELETE", f"{ORG}/members/{organization}", expect=(403,))
print("\n".join(["PROBLEMS:", *bad]) if bad else f"All fine. Drafted {drafted}.")
sys.exit(bool(bad))
