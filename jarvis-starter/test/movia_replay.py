"""Synthetic XML only. Run from jarvis-starter with python3 -m unittest discover -s test -p movia_replay.py."""
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock, MagicMock, patch

from movia import mapping_choices, probe, crosswalk, instant, refresh, replay, consume, scheduled_epoch, reconnect, verify

TODAY = date(2026, 12, 18)
NOW = instant("2026-12-18T08:10:00+01:00")
CONFIG = dict(stop="s", quay="q", direction="out", line="L", label="5C")
ENTRY = ["j", str(TODAY), "p", "different", "platform", "4"]

FRAME = """<Frame xmlns="urn:netex">
<PassengerStopAssignment><ScheduledStopPointRef ref="s"/><QuayRef ref="q"/></PassengerStopAssignment>
<DayType id="d"><properties><PropertyOfDay><DaysOfWeek>Friday Saturday</DaysOfWeek></PropertyOfDay></properties></DayType>
<UicOperatingPeriod id="cal"><FromDate>2026-12-17</FromDate><ToDate>2026-12-20</ToDate><ValidDayBits>1111</ValidDayBits></UicOperatingPeriod>
<DayTypeAssignment><DayTypeRef ref="d"/><OperatingPeriodRef ref="cal"/></DayTypeAssignment>
<DayTypeAssignment><DayTypeRef ref="d"/><Date>2026-12-19</Date><isAvailable>false</isAvailable></DayTypeAssignment>
<JourneyPattern id="a"><DirectionType>out</DirectionType><pointsInSequence>
<StopPointInJourneyPattern id="p"><ScheduledStopPointRef ref="s"/></StopPointInJourneyPattern>
<StopPointInJourneyPattern id="drop"><ScheduledStopPointRef ref="s"/><ForBoarding>false</ForBoarding></StopPointInJourneyPattern>
</pointsInSequence></JourneyPattern>
<JourneyPattern id="b"><DirectionType>in</DirectionType><StopPointInJourneyPattern id="opposite"><ScheduledStopPointRef ref="s"/></StopPointInJourneyPattern></JourneyPattern>
</Frame>"""


def trip(key, clock, offset=0, pattern="a", point="p"):
    return f"""<ServiceJourney id="{key}"><dayTypes><DayTypeRef ref="d"/></dayTypes>
    <JourneyPatternRef ref="{pattern}"/><LineRef ref="L"/><passingTimes><TimetabledPassingTime>
    <StopPointInJourneyPatternRef ref="{point}"/><DepartureTime>{clock}</DepartureTime>
    <DepartureDayOffset>{offset}</DepartureDayOffset></TimetabledPassingTime></passingTimes></ServiceJourney>"""


def event(call="", stamp="10", cancel="false"):
    return f"""<Siri xmlns="urn:siri"><EstimatedVehicleJourney>
    <RecordedAtTime>2026-12-18T08:{stamp}:00+01:00</RecordedAtTime>
    <FramedVehicleJourneyRef><DataFrameRef>2026-12-18</DataFrameRef>
    <DatedVehicleJourneyRef>different</DatedVehicleJourneyRef></FramedVehicleJourneyRef>
    <Cancellation>{cancel}</Cancellation><EstimatedCalls>{call}</EstimatedCalls>
    </EstimatedVehicleJourney></Siri>""".encode()


CALL = """<EstimatedCall><StopPointRef>platform</StopPointRef><Order>4</Order>
<ExpectedArrivalTime>2026-12-18T08:14:00+01:00</ExpectedArrivalTime>
<ExpectedDepartureTime>2026-12-18T08:16:00+01:00</ExpectedDepartureTime></EstimatedCall>"""


class Replay(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        source = Path(folder.name) / "bus.zip"
        self.path = source.with_suffix(".json")
        with ZipFile(source, "w") as archive:
            archive.writestr("network.xml", FRAME)
            archive.writestr("service.xml", "<root>" + trip("j", "08:12:00") +
                             trip("k", "08:22:00") + trip("night", "00:20:00", 1) +
                             trip("back", "08:11:00", 0, "b", "opposite") +
                             trip("drop", "08:13:00", point="drop") + "</root>")
        refresh(source, CONFIG, self.path, TODAY)
        self.board = json.loads(self.path.read_text())
        self.index = crosswalk(self.board, [ENTRY])
        self.state = {"updates": {}}

    def test_calendar_direction_quay_overnight_and_failed_refresh(self):
        self.assertEqual([r[0] for r in self.board["rows"]], ["j", "k", "night"])
        self.assertEqual(self.board["rows"][-1][1:], [str(TODAY), "p", instant("2026-12-19T00:20:00+01:00")])
        with self.assertRaises(ValueError):
            refresh(self.path.with_suffix(".zip"), dict(CONFIG, quay="wrong"), self.path, TODAY)
        self.assertEqual(json.loads(self.path.read_text()), self.board)
        for dt in (date(2026, 3, 29), date(2026, 10, 25)):
            self.assertIsNone(scheduled_epoch(dt, "02:30:00", 0))

    def test_no_inferred_matches(self):
        with self.assertRaises(ValueError):
            crosswalk(self.board, [ENTRY, ENTRY])
        for body in [event(CALL + CALL), event(CALL.replace("platform", "s")),
                     event(CALL.replace(">4<", ">5<")), event(CALL).replace(b"different", b"j"),
                     event(CALL).replace(b"Ref>2026-12-18", b"Ref>2026-12-19"),
                     event(CALL.replace("ExpectedDepartureTime", "Other"))]:
            replay(body, self.index, self.state, NOW)
        self.assertEqual(self.state, dict(observed=NOW, updates={}))

    def test_prediction_duplicate_late_cancellation_and_skip(self):
        for body in (event(CALL), event(CALL), event(stamp="09", cancel="true")):
            replay(body, self.index, self.state, NOW)
        self.assertEqual(self.state["updates"]["0"], [NOW, "expected", NOW + 360])
        replay(event(CALL.replace("<Order>", "<Cancellation>true</Cancellation><Order>"), "11"),
               self.index, self.state, NOW + 60)
        self.assertEqual(self.state["updates"]["0"][1], "skipped")
        replay(event(stamp="12", cancel="true"), self.index, self.state, NOW + 120)
        self.assertEqual(self.state["updates"]["0"][1], "cancelled")

    def test_guided_choices_do_not_infer_ids(self):
        result = mapping_choices(self.board, [event(CALL), event(CALL)], NOW)
        self.assertEqual(len(result["planned"]), 2)
        self.assertEqual(len(result["calls"]), 1)
        self.assertEqual(list(result["calls"][0]["ids"]), ENTRY[3:])
        self.assertNotIn("mapping", result)
        for bodies in ([event(CALL + CALL)], [event(CALL), event(cancel="true")],
                       [event(CALL, "05")], [event(CALL).replace(b"Ref>2026-12-18", b"Ref>2026-12-19")]):
            self.assertEqual(mapping_choices(self.board, bodies, NOW)["calls"], [])

    def test_web_probe_only_peeks_and_requires_a_fresh_unambiguous_prediction(self):
        modules = {k: MagicMock() for k in ("azure", "azure.servicebus", "azure.identity")}
        with patch.dict("sys.modules", modules), patch("movia.time.time", return_value=NOW):
            client = modules["azure.servicebus"].ServiceBusClient.return_value.__enter__.return_value
            receiver = client.get_subscription_receiver.return_value.__enter__.return_value
            settings = dict.fromkeys(("tenant", "client", "secret", "namespace", "topic", "subscription"), "test")
            settings["mapping"] = [ENTRY]
            for body, expected in [(event(CALL), True), (event(cancel="true"), False),
                                   (event(CALL, "05"), False), (event(CALL + CALL), False)]:
                receiver.peek_messages.return_value = [SimpleNamespace(body=[body])]
                self.assertEqual(probe(self.path.parent, settings, True)["matched"], expected)
            receiver.peek_messages.return_value = [SimpleNamespace(body=[event(CALL)])]
            settings["mapping"].append(["k", str(TODAY), "p", "other", "platform", "4"])
            self.assertFalse(probe(self.path.parent, settings, True)["matched"])
            receiver.complete_message.assert_not_called()
            receiver.receive_messages.assert_not_called()

    def test_verify_and_reconnect(self):
        sample = self.path.with_suffix(".xml")
        sample.write_bytes(event(CALL))
        verify({"mapping": [ENTRY]}, self.path.parent, sample)
        sleep = Mock()
        self.state.update(observed=NOW, connected=True)
        delay = 1
        for elapsed in [1] * 8 + [90]:
            delay = reconnect(self.path, self.state, delay, elapsed, sleep)
        self.assertEqual([x.args[0] for x in sleep.call_args_list], [1, 2, 4, 8, 16, 32, 60, 60, 1])
        self.assertFalse(json.loads(self.path.read_text())["connected"])
        self.assertEqual(self.state["observed"], NOW)

    def test_ack_after_persist_and_idle_observation(self):
        receiver = Mock()
        msg = SimpleNamespace(body=[event(CALL)])
        receiver.receive_messages.side_effect = [[msg], [], ConnectionError()]
        ticks = iter([NOW, NOW, NOW + 10])
        with self.assertRaises(ConnectionError):
            consume(receiver, self.index, self.state, self.path, lambda: next(ticks))
        receiver.complete_message.assert_called_once_with(msg)
        persisted = json.loads(self.path.read_text())
        self.assertEqual((persisted["heartbeat"], persisted["observed"]), (NOW + 10, NOW))
