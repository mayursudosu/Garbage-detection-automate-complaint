import json
from datetime import datetime, timedelta, timezone

import pytest

import worker
from conftest import FakeSupabase
from services import mailer as mailer_mod
from services.mailer import (
    Attachment,
    MailConfig,
    Mailer,
    NoRecipientError,
    RecipientDirectory,
    build_message,
)

DIRECTORY = RecipientDirectory(
    wards={"80": "ward80@gov.example", "indiranagar": "indira@gov.example", "koramangala": "kora@gov.example"},
    default="central@gov.example",
)


def complaint(**kw):
    base = {
        "id": "c1",
        "code": "CS-1",
        "ward": "Pending Ward Lookup",
        "photo_paths": ["u/CS-1/0.jpg", "u/CS-1/1.jpg"],
        "complaint_draft": {
            "subject": "Uncleared roadside garbage at Indiranagar [CS-1]",
            "body": "To the concerned officer,\n\nReference: CS-1",
            "fields": {"ward_number": 80, "ward_name": "Indiranagar", "overlay_path": "results/c1/overlay.png"},
        },
        "email_attempts": 0,
    }
    base.update(kw)
    return base


def cfg(**kw):
    base = dict(smtp_host="smtp.test", mail_from="bot@cleanstreet.test", test_mode=True, test_recipient="me@student.test")
    base.update(kw)
    return MailConfig(**base)


# ---------------------------------------------------------------- config


def test_config_from_env_defaults_to_test_mode(monkeypatch):
    for k in ("MAIL_TEST_MODE", "MAIL_FROM", "SMTP_PORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("SMTP_HOST", "smtp.gmail.com")
    monkeypatch.setenv("SMTP_USER", "bot@gmail.com")
    c = MailConfig.from_env()
    assert c.test_mode is True and c.smtp_port == 587
    assert c.mail_from == "bot@gmail.com"  # falls back to SMTP_USER
    assert not c.is_configured and "MAIL_TEST_RECIPIENT" in " ".join(c.problems())


@pytest.mark.parametrize("value, expected", [("false", False), ("0", False), ("no", False), ("true", True), ("", True)])
def test_test_mode_switch(monkeypatch, value, expected):
    monkeypatch.setenv("MAIL_TEST_MODE", value)
    assert MailConfig.from_env().test_mode is expected


def test_unconfigured_mailer_is_none(monkeypatch):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    assert Mailer.from_env() is None


# ---------------------------------------------------------------- recipients


def test_resolve_by_ward_number_first():
    assert DIRECTORY.resolve(complaint()) == ("ward80@gov.example", "ward '80'")


def test_resolve_by_name_when_number_unknown():
    c = complaint(complaint_draft={"fields": {"ward_number": 999, "ward_name": "INDIRANAGAR"}})
    assert DIRECTORY.resolve(c)[0] == "indira@gov.example"


def test_resolve_from_citizen_edited_ward_text():
    c = complaint(complaint_draft={"fields": {}}, ward="Ward 151 - Koramangala")
    assert DIRECTORY.resolve(c)[0] == "kora@gov.example"


def test_resolve_falls_back_to_default_then_none():
    c = complaint(complaint_draft={"fields": {}})
    assert DIRECTORY.resolve(c) == ("central@gov.example", "default authority address")
    assert RecipientDirectory(wards={}).resolve(c) is None


def test_load_directory_file(tmp_path):
    path = tmp_path / "wards.json"
    path.write_text(json.dumps({"default": "d@gov.example", "wards": {"Ward-80 ": "w@gov.example", "bad": "not-an-email"}}))
    d = RecipientDirectory.load(str(path))
    assert d.wards == {"ward 80": "w@gov.example"} and d.default == "d@gov.example"
    assert RecipientDirectory.load(str(path), default="env@gov.example").default == "env@gov.example"
    assert RecipientDirectory.load(str(tmp_path / "missing.json")).wards == {}  # warns, no crash


# ---------------------------------------------------------------- message


def test_test_mode_message_is_marked_and_redirected():
    msg = build_message(complaint(), cfg(), "me@student.test", "ward80@gov.example", [Attachment("p.jpg", b"jpg")])
    assert msg["To"] == "me@student.test"
    assert msg["Subject"].startswith("[TEST] Uncleared roadside garbage")
    text = msg.get_body(preferencelist=("plain",)).get_content()
    assert "TEST MODE" in text and "ward80@gov.example" in text
    assert "Reference: CS-1" in text
    assert [a.get_filename() for a in msg.iter_attachments()] == ["p.jpg"]
    assert msg["X-CleanStreet-Reference"] == "CS-1"


def test_live_message_has_plain_subject():
    msg = build_message(complaint(), cfg(test_mode=False), "ward80@gov.example", "ward80@gov.example", [], skipped_attachments=2)
    assert msg["Subject"] == "Uncleared roadside garbage at Indiranagar [CS-1]"
    text = msg.get_body(preferencelist=("plain",)).get_content()
    assert "TEST MODE" not in text and "2 photo(s) were left out" in text


# ---------------------------------------------------------------- sending


class FakeStorage:
    def __init__(self, files):
        self.files = files

    def download_bytes(self, path):
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]


class FakeSMTP:
    sent = []

    def __init__(self, host, port, timeout=None, context=None):
        self.host, self.port, self.calls = host, port, []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def starttls(self, context=None):
        self.calls.append("starttls")

    def login(self, user, password):
        self.calls.append(("login", user))

    def send_message(self, msg):
        FakeSMTP.sent.append((self, msg))


@pytest.fixture
def smtp(monkeypatch):
    FakeSMTP.sent = []
    monkeypatch.setattr(mailer_mod.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(mailer_mod.smtplib, "SMTP_SSL", FakeSMTP)
    return FakeSMTP


def test_send_complaint_test_mode(smtp):
    storage = FakeStorage({"u/CS-1/0.jpg": b"a" * 10, "u/CS-1/1.jpg": b"b" * 10, "results/c1/overlay.png": b"png"})
    m = Mailer(cfg(smtp_user="bot", smtp_password="pw"), DIRECTORY)
    res = m.send_complaint(complaint(), storage)
    assert res.test_mode and res.to == "me@student.test" and res.intended_to == "ward80@gov.example"
    assert res.attachment_count == 3
    server, msg = smtp.sent[0]
    assert server.calls == ["starttls", ("login", "bot")]
    names = [a.get_filename() for a in msg.iter_attachments()]
    assert names == ["CS-1-photo-1.jpg", "CS-1-photo-2.jpg", "CS-1-ai-overlay.png"]


def test_send_complaint_live_and_ssl_port(smtp):
    m = Mailer(cfg(test_mode=False, smtp_port=465), DIRECTORY)
    res = m.send_complaint(complaint(photo_paths=[]), FakeStorage({}))
    assert res.to == "ward80@gov.example" and not res.test_mode
    server, _ = smtp.sent[0]
    assert server.port == 465 and "starttls" not in server.calls


def test_attachment_size_cap_and_missing_files():
    storage = FakeStorage({"u/CS-1/0.jpg": b"x" * 600_000, "u/CS-1/1.jpg": b"y" * 600_000})
    m = Mailer(cfg(max_attachment_mb=1.0), DIRECTORY)
    atts, skipped = m.collect_attachments(complaint(), storage)
    assert len(atts) == 1 and skipped == 2  # second photo too big, overlay missing


def test_no_recipient_raises():
    with pytest.raises(NoRecipientError):
        Mailer(cfg(), RecipientDirectory()).send_complaint(complaint(complaint_draft={"fields": {}}), FakeStorage({}))


# ---------------------------------------------------------------- worker queue


class StubMailer:
    def __init__(self, result=None, error=None, max_attempts=3):
        self.cfg = cfg(max_attempts=max_attempts, retry_delay_sec=60)
        self.result, self.error, self.sent = result, error, []

    def send_complaint(self, row, storage):
        self.sent.append(row["code"])
        if self.error:
            raise self.error
        return self.result


def ok_result(test_mode=True):
    return mailer_mod.SendResult(
        to="me@student.test" if test_mode else "ward80@gov.example",
        intended_to="ward80@gov.example",
        matched_by="ward '80'",
        message_id="<id@cleanstreet.test>",
        test_mode=test_mode,
        attachment_count=2,
    )


def queue(*rows):
    def responder(q):
        if q.op == "select":
            return list(rows)
        if q.op == "update" and q.payload.get("email_status") == "sending":
            return [{"id": q.filter_value("eq", "id")}]
        return []

    return FakeSupabase(responder)


def final_email_update(client, row_id="c1"):
    return [q.payload for q in client.updates() if q.filter_value("eq", "id") == row_id][-1]


def test_send_queued_test_mode_does_not_file():
    client = queue(complaint())
    assert worker.send_queued_emails(client, StubMailer(ok_result(True)), storage=None) == 1
    claim = client.updates()[0]
    assert claim.payload == {"email_status": "sending", "email_attempts": 1}
    assert claim.filter_value("eq", "email_status") == "queued"
    done = final_email_update(client)
    assert done["email_status"] == "sent" and done["email_test_mode"] is True
    assert "draft_status" not in done  # test e-mails don't count as filing


def test_send_queued_live_marks_filed():
    client = queue(complaint())
    worker.send_queued_emails(client, StubMailer(ok_result(False)), storage=None)
    done = final_email_update(client)
    assert done["draft_status"] == "filed"
    assert done["complaint_draft"]["filing"]["channel"] == "auto-email"
    assert done["complaint_draft"]["filing"]["to"] == "ward80@gov.example"


def test_send_queued_retry_then_fail():
    client = queue(complaint(email_attempts=0))
    worker.send_queued_emails(client, StubMailer(error=OSError("smtp down")), storage=None)
    retry = final_email_update(client)
    assert retry["email_status"] == "queued" and "smtp down" in retry["email_error"]
    assert retry["email_next_attempt_at"] is not None

    client = queue(complaint(email_attempts=2))
    worker.send_queued_emails(client, StubMailer(error=OSError("smtp down"), max_attempts=3), storage=None)
    assert final_email_update(client)["email_status"] == "failed"


def test_send_queued_no_recipient_is_skipped():
    client = queue(complaint())
    worker.send_queued_emails(client, StubMailer(error=NoRecipientError("no ward e-mail")), storage=None)
    assert final_email_update(client)["email_status"] == "skipped"


def test_send_queued_respects_backoff_and_lost_claims():
    later = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    stub = StubMailer(ok_result())
    assert worker.send_queued_emails(queue(complaint(email_next_attempt_at=later)), stub, None) == 0
    lost = FakeSupabase(lambda q: [complaint()] if q.op == "select" else [])  # claim returns no rows
    assert worker.send_queued_emails(lost, stub, None) == 0
    assert stub.sent == []


def test_clean_draft_is_queued_flagged_is_not(monkeypatch):
    monkeypatch.setattr(worker, "reverse_geocode", lambda lat, lon: {"display_name": "x"})
    job = {"id": "j", "lat": 12.97, "lon": 77.59}
    result = {"reportable_garbage": True, "location": {"lat": 12.97, "lon": 77.59}}
    monkeypatch.setattr(worker, "build_complaint_draft", lambda *a, **k: {"needs_review": False})
    assert worker.enrich_and_draft(job, dict(result), None)["email_status"] == "queued"
    monkeypatch.setattr(worker, "build_complaint_draft", lambda *a, **k: {"needs_review": True})
    assert "email_status" not in worker.enrich_and_draft(job, dict(result), None)


# ---------------------------------------------------------------- CSV directory


def test_bbmp_csv_directory_loads_and_routes_by_location():
    d = RecipientDirectory.load("backend/bbmp_swm_recipients.csv")
    assert d.default == "spcomswm@bbmp.gov.in"
    assert all(e.email != "comm@bbmp.gov.in" for e in d.entries)  # send_enabled=false

    cases = [
        ({"address": "100 Feet Road, Indiranagar, Bengaluru"}, "aeeswmcvr@gmail.com"),
        ({"area": "Whitefield", "address": "ITPL Main Road, Whitefield, Bengaluru"}, "swm.mahadevapura@gmail.com"),
        ({"area": "Koramangala", "address": "80 Feet Road, Koramangala 4th Block"}, "btmswmcell@gmail.com"),
        ({"area": "HSR Layout", "address": "27th Main, HSR Layout Sector 1"}, "aeeswm.bommanahalli@gmail.com"),
        ({"address": "Sahakara Nagar Main Road, Bengaluru"}, "bbmpaeeswmbtp@gmail.com"),
        ({"address": "Peenya Industrial Area, Bengaluru"}, "bbmpsedas@gmail.com"),
        ({"area": "Jayanagar", "address": "4th Block, Jayanagar, Bengaluru"}, "aeeswm.jayanagar@gmail.com"),
        ({"address": "Govindarajanagar, Vijayanagar West, Bengaluru"}, "eogrnbbmpwest9@gmail.com"),
        ({"address": "Singasandra Main Road, Bengaluru"}, "sebombbmp@gmail.com"),
        ({"address": "Unlisted Hamlet, Outskirts, Bengaluru"}, "spcomswm@bbmp.gov.in"),
    ]
    for fields, expected_email in cases:
        c = complaint(ward="Pending Ward Lookup", complaint_draft={"fields": fields})
        resolved = d.resolve(c)
        assert resolved is not None
        assert resolved[0] == expected_email, f"Expected {expected_email} for {fields}, got {resolved}"


def test_csv_respects_send_enabled_false(tmp_path):
    csv_path = tmp_path / "recipients.csv"
    csv_path.write_text(
        "recipient_id,contact_level,division_or_area,legacy_zone,office_or_role,email,match_keywords,send_enabled\n"
        "C1,central,HQ,All,Special Comm,central@bbmp.gov.in,,true\n"
        "D1,divisional,Jayanagar,South,AEE,disabled@gmail.com,jayanagar,false\n",
        encoding="utf-8",
    )
    d = RecipientDirectory.load(str(csv_path))
    c = complaint(ward="Jayanagar", complaint_draft={"fields": {"area": "Jayanagar"}})
    assert d.resolve(c) == ("central@bbmp.gov.in", "default authority address")
