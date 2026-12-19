"""One physical boarding point per import. No credentials in board files."""
import hashlib
import json
import os
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

LOCAL = ZoneInfo("Europe/Copenhagen")


def publish(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as out:
        try:
            json.dump(data, out, separators=(",", ":"), allow_nan=False)
            out.flush()
            os.fsync(out.fileno())
            os.replace(out.name, path)
        finally:
            Path(out.name).unlink(missing_ok=True)


def records(archive, tags):
    # Keep only the current entity, even for national timetable files.
    if len(archive.infolist()) > 100000 or sum(m.file_size for m in archive.infolist()) > 16 * 1024**3:
        raise ValueError("Archive too large")
    for member in archive.infolist():
        if not member.filename.lower().endswith(".xml"):
            continue
        with archive.open(member) as stream:
            stack = []
            entity = None
            for event, elem in ET.iterparse(stream, events=("start", "end")):
                if event == "start":
                    elem.tag = elem.tag.rsplit("}", 1)[-1]
                    stack.append(elem)
                    if entity is None and elem.tag in tags:
                        entity = elem
                    continue
                stack.pop()
                if elem is entity:
                    yield elem
                    entity = None
                if entity is None and stack:
                    stack[-1].remove(elem)


def ref(e, key):
    node = e.find(key)
    return node.get("ref") if node is not None else None


def day(s):
    return date.fromisoformat(s[:10])


def operating_dates(e):
    first = day(e.findtext("FromDate"))
    bits = e.findtext("ValidDayBits")
    last = day(e.findtext("ToDate")) if e.findtext("ToDate") else first + timedelta(days=len(bits)-1)
    count = (last-first).days + 1
    if not 0 < count <= 3660 or (bits and (len(bits) != count or set(bits)-set("01"))):
        raise ValueError("Invalid calendar")
    return {first + timedelta(days=i) for i in range(count) if not bits or bits[i] == "1"}


def scheduled_epoch(service, clock, offset):
    h, m, s = map(int, clock.split(":"))
    wall = datetime.combine(service, datetime.min.time()).replace(
        hour=h % 24, minute=m, second=s) + timedelta(days=offset + h//24)
    local = wall.replace(tzinfo=LOCAL)
    if local.utcoffset() != local.replace(fold=1).utcoffset():
        # A local clock alone cannot identify a unique instant here.
        return None
    return int(local.timestamp())


def timetable(archive, config, today):
    stop, quay, direction, line = (config[k] for k in ("stop", "quay", "direction", "line"))
    if not all((stop, quay, direction, line, config["label"])):
        raise ValueError("Incomplete stop")
    quays, patterns, periods, weekdays, assignments = set(), {}, {}, {}, []
    routes = {}
    tags = {"Route", "PassengerStopAssignment", "JourneyPattern", "ServiceJourneyPattern",
            "DayType", "DayTypeAssignment", "OperatingPeriod", "UicOperatingPeriod", "OperatingDay"}
    for e in records(archive, tags):
        key = e.get("id")
        if e.tag == "Route":
            routes[key] = (ref(e, "LineRef"), ref(e, "DirectionRef") or e.findtext("DirectionType"))
        elif e.tag == "PassengerStopAssignment":
            if ref(e, "ScheduledStopPointRef") == stop:
                quays.add(ref(e, "QuayRef"))
        elif e.tag.endswith("JourneyPattern"):
            pattern_direction = ref(e, "DirectionRef") or e.findtext("DirectionType")
            for point in e.findall(".//StopPointInJourneyPattern"):
                if ref(point, "ScheduledStopPointRef") == stop and point.findtext("ForBoarding") not in ("false", "0"):
                    patterns.setdefault(key, set()).add((point.attrib["id"], ref(e, "RouteRef"), pattern_direction))
        elif e.tag == "DayType":
            weekdays[key] = set((e.findtext(".//DaysOfWeek") or "").split())
        elif e.tag == "DayTypeAssignment":
            assignments.append((ref(e, "DayTypeRef"), e.findtext("Date"),
                                ref(e, "OperatingPeriodRef") or ref(e, "OperatingDayRef"),
                                e.findtext("isAvailable", e.findtext("IsAvailable")) not in ("false", "0")))
        elif e.tag == "OperatingDay":
            periods[key] = {day(e.findtext("CalendarDate"))}
        else:
            periods[key] = operating_dates(e)
    if quays != {quay}:
        raise ValueError("No unique physical quay")
    selected = {}
    for key, points in patterns.items():
        for point, route, pattern_direction in points:
            route_line, route_direction = routes.get(route, (None, None))
            if (pattern_direction or route_direction) == direction and route_line in (None, line):
                selected.setdefault(key, {})[point] = route_line
    calendar, excluded = {}, {}
    for kind, explicit, period, allowed in assignments:
        for d in ({day(explicit)} if explicit else periods.get(period, ())):
            if not today - timedelta(days=2) <= d <= today + timedelta(days=30):
                continue
            names = weekdays.get(kind)
            if not explicit and names:
                weekday = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split()[d.weekday()]
                if not names.intersection({weekday, "Everyday", "Weekdays" if d.weekday() < 5 else "Weekend"}):
                    continue
            (calendar if allowed else excluded).setdefault(kind, set()).add(d)
    rows = {}
    for e in records(archive, {"ServiceJourney"}):
        pattern = ref(e, "JourneyPatternRef") or ref(e, "ServiceJourneyPatternRef")
        if pattern not in selected:
            continue
        days = set()
        for dt in e.findall(".//DayTypeRef"):
            kind = dt.get("ref")
            days.update(calendar.get(kind, set()) - excluded.get(kind, set()))
        for call in e.findall(".//TimetabledPassingTime"):
            point = ref(call, "StopPointInJourneyPatternRef") or ref(call, "PointInJourneyPatternRef")
            clock = call.findtext("DepartureTime")
            if point not in selected[pattern] or not clock or call.findtext("ForBoarding") in ("false", "0"):
                continue
            if (ref(e, "LineRef") or selected[pattern][point]) != line:
                continue
            for d in days:
                stamp = scheduled_epoch(d, clock, int(call.findtext("DepartureDayOffset", "0")))
                if stamp is None:
                    continue
                identity = (e.attrib["id"], d.isoformat(), point)
                if identity in rows and rows[identity] != stamp:
                    raise ValueError("Conflicting journey")
                rows[identity] = stamp
    midnight = scheduled_epoch(today, "00:00:00", 0)
    if not any(t >= midnight for t in rows.values()):
        raise ValueError("No service")
    return [[*key, stamp] for key, stamp in sorted(rows.items(), key=lambda item: item[1])]


def refresh(source, config, target, today=None):
    with zipfile.ZipFile(source) as archive:
        rows = timetable(archive, config, today or datetime.now(LOCAL).date())
    digest = hashlib.sha256(json.dumps([config, rows], sort_keys=True).encode()).hexdigest()
    publish(target, dict(version=digest, line=config["label"], name=config.get("name"),
                         destination=config.get("destination"), rows=rows))


def instant(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("Missing UTC offset")
    return int(dt.timestamp())


def crosswalk(board, mappings):
    # Explicit, dated and bidirectionally unique. Never infer IDs.
    valid = {tuple(row[:3]): i for i, row in enumerate(board["rows"])}
    index, used = {}, set()
    for entry in mappings:
        journey, service, point, siri, stop, order = entry
        date.fromisoformat(service)
        if not all(isinstance(s, str) and s.strip() for s in entry):
            raise ValueError("Incomplete mapping")
        i = valid[(journey, service, point)]
        key = (siri, service, stop, order)
        if key in index or i in used:
            raise ValueError("Ambiguous mapping")
        index[key] = str(i)
        used.add(i)
    return index


def skipped_call(call):
    return (call.findtext("Cancellation") in ("true", "1") or
            call.findtext("DepartureStatus") in ("cancelled", "noService", "skipped") or
            call.findtext("DepartureBoardingActivity") == "noBoarding")


def journeys(body):
    if len(body) > 4000000 or b"\x00" in body or "<!" in body.decode("utf-8"):
        raise ValueError("Unsupported XML")
    root = ET.fromstring(body)
    for e in root.iter():
        e.tag = e.tag.rsplit("}", 1)[-1]
    return root.iter("EstimatedVehicleJourney")


def replay(body, index, state, now):
    changes = {}
    seen = False
    for journey in journeys(body):
        stamp = instant(journey.findtext("RecordedAtTime"))
        if stamp > now:
            raise ValueError("Future event")
        seen = True
        frame = "FramedVehicleJourneyRef/"
        key = (journey.findtext(frame+"DatedVehicleJourneyRef"), journey.findtext(frame+"DataFrameRef"))
        cancelled = journey.findtext("Cancellation") in ("true", "1")
        calls = {}
        for call in journey.findall("EstimatedCalls/EstimatedCall"):
            pair = (call.findtext("StopPointRef"), call.findtext("Order"))
            calls.setdefault(pair, []).append(call)
        for mapping, row in index.items():
            if mapping[:2] != key:
                continue
            matches = calls.get(mapping[2:], [])
            if cancelled:
                status, expected = "cancelled", None
            elif len(matches) == 1:
                call = matches[0]
                skipped = skipped_call(call)
                value = call.findtext("ExpectedDepartureTime")
                if not skipped and not value:
                    continue
                status, expected = ("skipped", None) if skipped else ("expected", instant(value))
            else:
                continue
            previous = changes.get(row, state["updates"].get(row))
            update = [stamp, status, expected]
            if not previous or stamp > previous[0]:
                changes[row] = update
            elif stamp == previous[0] and update != previous:
                changes[row] = [stamp, "ambiguous", None]
    if not seen:
        raise ValueError("Missing journey")
    state["updates"].update(changes)
    state["observed"] = max(state.get("observed", 0), now)


def consume(receiver, index, state, path, clock=time.time):
    while True:
        messages = receiver.receive_messages(max_message_count=20, max_wait_time=10)
        accepted = []
        for message in messages:
            try:
                replay(b"".join(message.body), index, state, int(clock()))
                accepted.append(message)
            except (ValueError, TypeError, ET.ParseError):
                receiver.dead_letter_message(message, reason="Unsupported SIRI envelope")
                continue
        state.update(connected=True, heartbeat=int(clock()))
        publish(path, state)
        for message in accepted:
            receiver.complete_message(message)


def reconnect(path, state, delay, elapsed, sleep=time.sleep):
    state["connected"] = False
    publish(path, state)
    if elapsed > 60:
        delay = 1
    sleep(delay)
    return min(60, delay * 2)


def verify(settings, directory, sample):
    board = json.loads((directory / "bus.json").read_text())
    index = crosswalk(board, settings["mapping"])
    state = {"updates": {}}
    replay(sample.read_bytes(), index, state, int(time.time()))
    if len(state["updates"]) != 1:
        raise ValueError("Require one matched call")
    row, (_, status, expected) = next(iter(state["updates"].items()))
    if status != "expected":
        raise ValueError("Require departure prediction")
    print("Matched service day, planned and expected local departure",
          board["rows"][int(row)][1],
          datetime.fromtimestamp(board["rows"][int(row)][3], LOCAL).isoformat(),
          datetime.fromtimestamp(expected, LOCAL).isoformat())


def listen(directory, settings):
    if settings.get("verified") is not True:
        raise ValueError("Sample verification required")
    from azure.identity import ClientSecretCredential
    from azure.servicebus import ServiceBusClient
    import logging
    logging.disable(logging.CRITICAL)
    path = directory / "live.json"
    delay = 1
    while True:
        board = json.loads((directory / "bus.json").read_text())
        if settings.get("board", board["version"]) != board["version"]:
            raise ValueError("Revalidate board")
        index = crosswalk(board, settings["mapping"])
        if not index:
            raise ValueError("Empty mapping")
        state = json.loads(path.read_text()) if path.exists() else {}
        if state.get("version") != board["version"]:
            state = dict(version=board["version"], updates={}, observed=state.get("observed", 0))
        start = time.monotonic()
        try:
            with ClientSecretCredential(settings["tenant"], settings["client"], settings["secret"]) as auth:
                with ServiceBusClient(settings["namespace"], auth, retry_total=0) as client:
                    with client.get_subscription_receiver(settings["topic"], settings["subscription"]) as receiver:
                        consume(receiver, index, state, path)
        except Exception:
            delay = reconnect(path, state, delay, time.monotonic() - start)



def inspect_stops(source, query):
    """Offer only physical stops and directions from the uploaded network."""
    names, quays, routes, lines, patterns = {}, {}, {}, {}, set()
    tags = {"ScheduledStopPoint", "PassengerStopAssignment", "JourneyPattern",
            "ServiceJourneyPattern", "Line", "Route"}
    with zipfile.ZipFile(source) as archive:
        for e in records(archive, tags):
            key = e.get("id")
            if e.tag == "ScheduledStopPoint":
                names[key] = e.findtext("Name") or key
            elif e.tag == "PassengerStopAssignment":
                quays.setdefault(ref(e, "ScheduledStopPointRef"), set()).add(ref(e, "QuayRef"))
            elif e.tag == "Line":
                lines[key] = e.findtext("PublicCode") or e.findtext("Name") or key
            elif e.tag == "Route":
                routes[key] = (ref(e, "LineRef"), ref(e, "DirectionRef") or e.findtext("DirectionType"))
            else:
                for point in e.findall(".//StopPointInJourneyPattern"):
                    if point.findtext("ForBoarding") not in ("false", "0"):
                        patterns.add((ref(point, "ScheduledStopPointRef"), ref(e, "RouteRef"),
                                      ref(e, "DirectionRef") or e.findtext("DirectionType"), ref(e, "LineRef")))
    choices = []
    for stop, route, direction, line in patterns:
        if not stop or len(quays.get(stop, [])) != 1:
            continue
        name = names.get(stop, stop)
        quay = next(iter(quays[stop]))
        route_line, route_direction = routes.get(route, ("", ""))
        line = line or route_line
        direction = direction or route_direction
        if not quay or not direction or query.casefold() not in f"{name} {stop} {quay}".casefold():
            continue
        option = dict(stop=stop, quay=quay, direction=direction, line=line or "",
                      name=name, label=lines.get(line, ""))
        if option not in choices:
            choices.append(option)
        if len(choices) >= 100:
            break
    return sorted(choices, key=lambda x: (x["name"], x["label"], x["direction"]))


def mapping_choices(board, bodies, now):
    """Show independent lists. The owner selects both identifiers explicitly."""
    planned = [{"ids": row[:3], "time": row[3]} for row in board["rows"]
               if now - 3600 <= row[3] <= now + 3600][:50]
    days = {p["ids"][1] for p in planned}
    options = {}
    cancellations = {}
    for body in bodies:
        for journey in journeys(body):
            frame = "FramedVehicleJourneyRef/"
            service = journey.findtext(frame + "DataFrameRef")
            key = journey.findtext(frame + "DatedVehicleJourneyRef")
            stamp = instant(journey.findtext("RecordedAtTime"))
            if service not in days or not key or not 0 <= now - stamp <= 180:
                continue
            if journey.findtext("Cancellation") in ("true", "1"):
                cancellations[service, key] = max(stamp, cancellations.get((service, key), 0))
                continue
            seen = set()
            for call in journey.findall("EstimatedCalls/EstimatedCall"):
                ids = (key, call.findtext("StopPointRef"), call.findtext("Order"))
                if not all(ids):
                    continue
                identity = (service, *ids)
                value = call.findtext("ExpectedDepartureTime")
                option = None
                if value and not skipped_call(call):
                    option = dict(service=service, ids=ids, time=instant(value),
                                  line=journey.findtext("LineRef", "")[:80],
                                  destination=journey.findtext("DestinationName", "")[:80])
                previous = options.get(identity)
                duplicate = identity in seen
                seen.add(identity)
                if previous and previous[0] == stamp and (duplicate or previous[1] != option):
                    options[identity] = (stamp, None)
                elif not previous or stamp > previous[0]:
                    options[identity] = (stamp, option)
    live = []
    for identity, (stamp, option) in options.items():
        if stamp <= cancellations.get(identity[:2], 0):
            continue
        if not option or option["time"] < now:
            continue
        if not all(len(s) <= 180 and not any(c in s for c in "|\r\n") for s in identity):
            continue
        live.append(option)
    return dict(planned=planned, calls=sorted(live, key=lambda x: x["time"])[:150])


def probe(directory, settings, match):
    # Peek leaves delivery and settlement to the listener.
    import logging
    logging.disable(logging.CRITICAL)
    try:
        from azure.identity import ClientSecretCredential
        from azure.servicebus import ServiceBusClient
    except ImportError:
        return {"missing": True}
    with ClientSecretCredential(settings["tenant"], settings["client"], settings["secret"]) as auth:
        with ServiceBusClient(settings["namespace"], auth, retry_total=0) as client:
            with client.get_subscription_receiver(settings["topic"], settings["subscription"]) as receiver:
                messages = receiver.peek_messages(max_message_count=50 if match else 1, timeout=15)
                if not match:
                    return {"connected": True}
                board = json.loads((directory / "bus.json").read_text())
                if match == "choices":
                    return mapping_choices(board, (b"".join(m.body) for m in messages), int(time.time()))
                index = crosswalk(board, settings["mapping"])
                state = {"updates": {}}
                now = int(time.time())
                for message in messages:
                    replay(b"".join(message.body), index, state, now)
                matches = []
                for row in index.values():
                    stamp, status, expected = state["updates"].get(row, (0, None, None))
                    planned = board["rows"][int(row)][3]
                    if status != "expected" or now - stamp > 180 or expected < now or abs(planned-expected) > 3600:
                        return {"matched": False}
                    matches.append(dict(planned=planned, expected=expected))
                return {"matched": bool(matches), "matches": matches, "version": board["version"]}


if __name__ == "__main__":
    try:
        # import CONFIG ZIP BOARD or listen SETTINGS DIRECTORY
        mode, filename, *args = sys.argv[1:]
        settings = json.load(sys.stdin) if filename == "-" else json.loads(Path(filename).read_text())
        if filename == "-" and mode in ("inspect", "import") and sys.platform == "linux":
            import resource
            resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2, 1536 * 1024**2))
        if mode == "import":
            refresh(args[0], settings, Path(args[1]))
        elif mode == "inspect":
            print(json.dumps(inspect_stops(args[0], settings["query"])))
        elif mode in ("connect", "match", "choices"):
            print(json.dumps(probe(Path(args[0]), settings, mode if mode != "connect" else False)))
        elif mode == "verify":
            verify(settings, Path(args[0]), Path(args[1]))
        elif mode == "listen":
            listen(Path(args[0]), settings)
        else:
            raise ValueError()
    except Exception:
        sys.exit("Movia worker failed. Check input, permissions, dependencies and mapping.")
