"""Sends phone notifications when the National Weather Service changes a winter alert.

Run by .github/workflows/alerts.yml. `check` uses only Python's standard library; `send` and
`test` need pywebpush.

  python3 alerts.py check   compare current alerts with the last run, write messages to send
  python3 alerts.py send    send those messages
  python3 alerts.py test    send a test message
"""
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

PLACE = "Solon"
POINT = "41.3898,-81.4412"
ZONE = ZoneInfo("America/New_York")
SITE = "https://muellera-lab.github.io/snowfall/"
SENDER = "https://muellera-lab.github.io"  # push services want a contact; it must have no path
FOLDER = "alerts-state"
STATE = os.path.join(FOLDER, "state.json")
MESSAGES = "alerts-messages.json"
# Same alerts as WINTER_ALERT in js/nws.js.
WINTER = re.compile(r"(Winter Storm|Winter Weather|Blizzard|Lake Effect Snow|Heavy Snow|Ice Storm)\b")
WORDS = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve".split())}
NUMBER = r"(?:\d+(?:\.\d+)?|" + "|".join(WORDS) + ")"


def amount(description):
    """The sentence giving the snowfall, and its amounts in inches, such as '3 to 6'."""
    text = " ".join((description or "").split())
    what = re.search(r"\* WHAT\.\.\.(.*?)(?= \* [A-Z]|$)", text)
    sentences = re.split(r"(?<=\.)\s+", what[1]) if what else []
    sentence = next((s for s in sentences if re.search("accumulation", s, re.I)), "")
    found = re.findall(rf"({NUMBER})(?:\s*(?:to|and|-)\s*({NUMBER}))?\s+inch", sentence, re.I)
    value = lambda n: f"{float(WORDS.get(n.lower(), n) if n.lower() in WORDS else n):g}"
    return sentence, " and ".join(" to ".join(value(n) for n in pair if n) for pair in found)


def read_alerts(features, now):
    """Current winter alerts by event, keyed by the NWS's own event number."""
    alerts = {}
    for p in sorted((f["properties"] for f in features), key=lambda p: datetime.fromisoformat(p["sent"])):
        if p["status"] != "Actual" or p["messageType"] == "Cancel" or not WINTER.match(p["event"]):
            continue
        ends = p.get("ends")
        if ends and datetime.fromisoformat(ends) <= now:
            continue
        vtec = [v.strip("/").split(".") for v in p.get("parameters", {}).get("VTEC", [])]
        code = next((v for v in vtec if len(v) == 7 and v[1] not in ("CAN", "EXP", "UPG")), None)
        if vtec and not code:
            continue
        # A start of all zeros means the event is under way; `onset` then just repeats the issue time.
        begun = bool(code and code[6].startswith("000000T0000Z"))
        sentence, inches = amount(p.get("description"))
        alerts[".".join(code[2:6]) if code else f"{p['event']}|{p.get('senderName')}"] = {
            "event": p["event"], "starts": None if begun else p.get("onset"), "ends": ends, "sentence": sentence, "inches": inches}
    return alerts


def clock(iso):
    t = datetime.fromisoformat(iso).astimezone(ZONE)
    return f"{t:%a} {t.hour % 12 or 12}{f':{t:%M}' if t.minute else ''} {'AM' if t.hour < 12 else 'PM'}"


def when(alert):
    start = f"from {clock(alert['starts'])} " if alert["starts"] else ""
    text = f"{start}until {clock(alert['ends'])}" if alert["ends"] else start.strip()
    return text[:1].upper() + text[1:]


def same_time(a, b):
    return (a is None) == (b is None) and (a is None or datetime.fromisoformat(a) == datetime.fromisoformat(b))


def compare(before, current, now):
    """Messages for what changed, and the alerts to remember for next time."""
    messages, remember = [], dict(current)
    say = lambda key, title, *lines: messages.append({"title": f"{title} for {PLACE}", "body": " ".join(x for x in lines if x), "tag": key})
    gone = {k: a for k, a in before.items() if k not in current}
    new = [k for k in current if k not in before]
    for key in new:
        a = current[key]
        replaced = sorted({g["event"] for g in gone.values()} - {a["event"]})
        say(key, a["event"], f"Replaces the {' and '.join(replaced)}." if replaced else "", f"{when(a)}." if when(a) else "", a["sentence"])
    for key, a in current.items():
        old = before.get(key)
        if not old:
            continue
        lines = []
        if a["inches"] != old["inches"]:
            lines.append(f"Was {old['inches']} in. Now: {a['sentence']}" if a["inches"] and old["inches"]
                         else a["sentence"] or "It no longer gives a snowfall amount.")
        started = not a["starts"] or (old["starts"] and datetime.fromisoformat(old["starts"]) <= now)
        moved = old["starts"] and not started and not same_time(a["starts"], old["starts"])
        if moved or not same_time(a["ends"], old["ends"]):
            lines.append(f"Now {when(a)[:1].lower()}{when(a)[1:]}, was {when(old)[:1].lower()}{when(old)[1:]}.")
        if lines:
            say(key, f"{a['event']} changed", *lines)
    if not new:  # otherwise the new alert took its place
        for key, a in gone.items():
            if a["ends"] and datetime.fromisoformat(a["ends"]) <= now + timedelta(minutes=30):
                continue  # ended on time
            if a.get("missing"):
                say(key, f"{a['event']} ended early", f"It was due to run {when(a)[:1].lower()}{when(a)[1:]}.")
            else:  # wait for a second check, in case the NWS feed dropped it for a moment
                remember[key] = {**a, "missing": True}
    return messages, remember


def fetch():
    request = urllib.request.Request(f"https://api.weather.gov/alerts/active?point={POINT}",
                                     headers={"User-Agent": "driftcast-alerts", "Accept": "application/geo+json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=30) as r:
                return json.load(r)["features"]
        except (OSError, ValueError, KeyError) as e:
            print(f"NWS not available: {e}")
            time.sleep(5 * (attempt + 1))
    return None


def output(**values):
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as f:
        f.writelines(f"{k}={str(v).lower()}\n" for k, v in values.items())


def check():
    features = fetch()
    if features is None:
        print("Skipping this check; the next one will catch up.")
        return output(send=False, changed=False)
    now = datetime.now(timezone.utc)
    try:
        with open(STATE, encoding="utf-8") as f:
            before = json.load(f)
    except (OSError, ValueError):
        before = {}
    messages, remember = compare(before, read_alerts(features, now), now)
    os.makedirs(FOLDER, exist_ok=True)
    with open(STATE, "w", encoding="utf-8") as f:
        json.dump(remember, f)
    with open(MESSAGES, "w", encoding="utf-8") as f:
        json.dump(messages, f)
    print(f"{len(remember)} winter alert(s), {len(messages)} message(s)")
    for m in messages:
        print(f"- {m['title']}: {m['body']}")
    output(send=bool(messages), changed=remember != before)


def send(messages):
    from pywebpush import WebPushException, webpush
    key = os.environ["ALERT_PRIVATE_KEY"].strip()
    devices = {n: os.environ[n].strip() for n in sorted(os.environ) if n.startswith("ALERT_DEVICE_") and os.environ[n].strip()}
    reached = 0
    for name, code in devices.items():
        try:
            device = json.loads(base64.urlsafe_b64decode(code + "=" * (-len(code) % 4)))
        except ValueError:
            print(f"::error::{name} isn't a complete code. Copy it again from Driftcast.")
            continue
        try:
            for m in messages:
                webpush(device, json.dumps({**m, "url": SITE}), vapid_private_key=key, vapid_claims={"sub": SENDER},
                        ttl=6 * 3600, headers={"Urgency": "high"}, timeout=30)
            reached += 1
        except WebPushException as e:
            status = e.response.status_code if e.response is not None else None
            # Error text can include the device's private address, so print only the status.
            print(f"::error::{name}: " + ("this device's code has expired. Turn on alerts again in Driftcast and replace the secret."
                                          if status in (404, 410) else f"not delivered (status {status})."))
        except Exception as e:
            print(f"::error::{name}: not delivered ({type(e).__name__}).")
    print(f"Reached {reached} of {len(devices)} device(s)")
    if not reached:
        raise SystemExit(1)  # nothing is remembered, so the next check tries again


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    if command == "check":
        check()
    elif command == "send":
        with open(MESSAGES, encoding="utf-8") as f:
            send(json.load(f))
    elif command == "test":
        send([{"title": "Driftcast alerts are on", "body": f"You'll hear about changes to {PLACE}'s winter alerts here.", "tag": "test"}])
    else:
        raise SystemExit(__doc__)
