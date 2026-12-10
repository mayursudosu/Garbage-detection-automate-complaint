"""Automatic e-mailing of complaint drafts to the responsible authority.

Flow (see worker.send_queued_emails):
  * The worker queues a draft for e-mail right after creating it when the
    draft has no review flags; flagged drafts are queued by the database
    trigger once the citizen approves them.
  * Each queued complaint is sent over SMTP (e.g. Gmail with an app password)
    with its photos and the AI overlay attached.
  * The recipient comes from a ward -> e-mail JSON map (with a default).

TEST MODE IS ON BY DEFAULT: every e-mail goes to MAIL_TEST_RECIPIENT instead
of the real officer, and the subject says so. Set MAIL_TEST_MODE=false only
when you really mean to e-mail government offices.
"""

from __future__ import annotations

import csv
import json
import os
import re
import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path
from typing import Any

FALSE_WORDS = {"0", "false", "no", "off"}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() not in FALSE_WORDS


@dataclass(frozen=True)
class MailConfig:
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    mail_from: str = ""
    from_name: str = "CleanStreet Complaints"
    test_mode: bool = True
    test_recipient: str = ""
    ward_emails_path: str = ""
    default_to: str = ""
    max_attachment_mb: float = 15.0
    max_attempts: int = 3
    retry_delay_sec: int = 300

    @property
    def is_configured(self) -> bool:
        if not (self.smtp_host and self.mail_from):
            return False
        if self.test_mode and not self.test_recipient:
            return False
        return True

    def problems(self) -> list[str]:
        out = []
        if not self.smtp_host:
            out.append("SMTP_HOST is not set")
        if not self.mail_from:
            out.append("MAIL_FROM is not set")
        if self.test_mode and not self.test_recipient:
            out.append("MAIL_TEST_MODE is on but MAIL_TEST_RECIPIENT is not set")
        return out

    @classmethod
    def from_env(cls) -> "MailConfig":
        user = os.environ.get("SMTP_USER", "").strip()
        return cls(
            smtp_host=os.environ.get("SMTP_HOST", "").strip(),
            smtp_port=int(os.environ.get("SMTP_PORT", "587") or 587),
            smtp_user=user,
            smtp_password=os.environ.get("SMTP_PASSWORD", ""),
            mail_from=os.environ.get("MAIL_FROM", "").strip() or user,
            from_name=os.environ.get("MAIL_FROM_NAME", "").strip() or "CleanStreet Complaints",
            test_mode=_env_bool("MAIL_TEST_MODE", True),
            test_recipient=os.environ.get("MAIL_TEST_RECIPIENT", "").strip(),
            ward_emails_path=os.environ.get("WARD_EMAILS_PATH", "").strip()
            or (
                "backend/bbmp_swm_recipients.csv"
                if (PROJECT_ROOT / "backend" / "bbmp_swm_recipients.csv").is_file()
                else ""
            ),
            default_to=os.environ.get("DEFAULT_AUTHORITY_EMAIL", "").strip(),
            max_attachment_mb=float(os.environ.get("MAIL_MAX_ATTACHMENT_MB", "15") or 15),
            max_attempts=int(os.environ.get("MAIL_MAX_ATTEMPTS", "3") or 3),
            retry_delay_sec=int(os.environ.get("MAIL_RETRY_DELAY_SEC", "300") or 300),
        )


# ---------------------------------------------------------------- recipients


PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent


def _resolve_path(path: str) -> Path | None:
    """Accept absolute paths, or paths relative to the cwd or the project root."""
    for cand in (Path(path), PROJECT_ROOT / path):
        if cand.is_file():
            return cand
    return None


def _norm(s: Any) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s).lower()).strip()


def _parse_bool(raw: Any, default: bool = True) -> bool:
    if raw is None or not str(raw).strip():
        return default
    return str(raw).strip().lower() not in FALSE_WORDS


def _contains_phrase(norm_text: str, norm_kw: str) -> bool:
    if not norm_text or not norm_kw:
        return False
    return f" {norm_kw} " in f" {norm_text} "


@dataclass(frozen=True)
class RecipientEntry:
    recipient_id: str
    email: str
    contact_level: str
    division_or_area: str
    legacy_zone: str
    office_or_role: str
    keywords: tuple[str, ...] = ()
    send_enabled: bool = True


@dataclass
class RecipientDirectory:
    """Ward / location -> authority e-mail directory.

    Supports both:
    - CSV format (see backend/bbmp_swm_recipients.csv): location-based routing
      across divisional -> zonal -> central fallback, respecting send_enabled.
    - Legacy JSON format (see backend/ward_emails.example.json):
      {"default": "swm-central@example.gov.in",
       "wards": {"80": "ward80@example.gov.in", "Indiranagar": "..."}}
    """

    wards: dict[str, str] = field(default_factory=dict)
    default: str = ""
    entries: list[RecipientEntry] = field(default_factory=list)

    @classmethod
    def load(cls, path: str, default: str = "") -> "RecipientDirectory":
        wards: dict[str, str] = {}
        entries: list[RecipientEntry] = []
        file_default = ""
        resolved = _resolve_path(path) if path else None
        if path and resolved is None:
            print(f"[mailer] Ward e-mail map not found: {path} (only the default address will be used)")
        if resolved is not None:
            if resolved.suffix.lower() == ".csv":
                file_default = cls._load_csv(resolved, wards, entries)
            else:
                data = json.loads(resolved.read_text(encoding="utf-8"))
                file_default = str(data.get("default") or "").strip()
                for key, email in (data.get("wards") or {}).items():
                    if email and EMAIL_RE.match(str(email).strip()):
                        wards[_norm(key)] = str(email).strip()
        return cls(wards=wards, default=default or file_default, entries=entries)

    @staticmethod
    def _load_csv(
        resolved: Path,
        wards: dict[str, str],
        entries: list[RecipientEntry],
    ) -> str:
        file_default = ""
        with resolved.open("r", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                email = str(row.get("email") or "").strip()
                if not email or not EMAIL_RE.match(email):
                    continue
                if not _parse_bool(row.get("send_enabled"), default=True):
                    continue
                level = str(row.get("contact_level") or "divisional").strip().lower()
                area = str(row.get("division_or_area") or "").strip()
                zone = str(row.get("legacy_zone") or "").strip()
                role = str(row.get("office_or_role") or "").strip()
                rid = str(row.get("recipient_id") or "").strip()

                raw_kws = [k.strip() for k in str(row.get("match_keywords") or "").split(";") if k.strip()]
                if level in ("divisional", "zonal") and area:
                    raw_kws.insert(0, area)
                norm_kws = tuple(dict.fromkeys(_norm(k) for k in raw_kws if _norm(k)))

                entry = RecipientEntry(
                    recipient_id=rid,
                    email=email,
                    contact_level=level,
                    division_or_area=area,
                    legacy_zone=zone,
                    office_or_role=role,
                    keywords=norm_kws,
                    send_enabled=True,
                )
                entries.append(entry)

                if level == "divisional" and area:
                    wards.setdefault(_norm(area), email)
                if level == "central" and not file_default:
                    file_default = email
        return file_default

    def _match_entries(self, level: str, norm_texts: list[str]) -> tuple[str, str] | None:
        best: tuple[int, RecipientEntry, str] | None = None
        for entry in self.entries:
            if entry.contact_level != level or not entry.send_enabled:
                continue
            for kw in entry.keywords:
                for text in norm_texts:
                    if _contains_phrase(text, kw):
                        if best is None or len(kw) > best[0]:
                            best = (len(kw), entry, kw)
                        break
        if best is None:
            return None
        _, entry, kw = best
        label = entry.division_or_area or entry.legacy_zone or entry.recipient_id
        return entry.email, f"{level} '{label}' (matched '{kw}')"

    def resolve(self, complaint: dict[str, Any]) -> tuple[str, str] | None:
        """Return (email, how_it_was_matched) or None if nobody is configured."""
        fields = (complaint.get("complaint_draft") or {}).get("fields") or {}
        candidates: list[Any] = [fields.get("ward_number"), fields.get("ward_name")]

        # Free-text ward on the row, e.g. "Ward 80 - Indiranagar" (may be citizen-edited)
        ward_text = str(complaint.get("ward") or "")
        if ward_text and ward_text != "Pending Ward Lookup":
            m = re.match(r"\s*ward\s*(\d+)\s*[-:]\s*(.+)$", ward_text, re.IGNORECASE)
            if m:
                candidates += [m.group(1), m.group(2)]
            candidates.append(ward_text)

        if fields.get("area"):
            candidates.append(fields.get("area"))

        for cand in candidates:
            if cand is None or cand == "":
                continue
            hit = self.wards.get(_norm(cand))
            if hit:
                return hit, f"ward '{cand}'"

        # Location-based keyword matching against CSV directory (divisional -> zonal)
        if self.entries:
            raw_loc_texts = [
                fields.get("ward_name"),
                fields.get("area"),
                ward_text if ward_text != "Pending Ward Lookup" else "",
                fields.get("landmark_road"),
                fields.get("address"),
                complaint.get("location_address"),
                complaint.get("address"),
            ]
            norm_texts = [_norm(t) for t in raw_loc_texts if t and _norm(t)]
            if norm_texts:
                for level in ("divisional", "zonal"):
                    hit = self._match_entries(level, norm_texts)
                    if hit:
                        return hit

        if self.default and EMAIL_RE.match(self.default):
            return self.default, "default authority address"
        return None


# ---------------------------------------------------------------- message


@dataclass
class Attachment:
    filename: str
    data: bytes
    maintype: str = "image"
    subtype: str = "jpeg"


def build_message(
    complaint: dict[str, Any],
    cfg: MailConfig,
    to: str,
    intended_to: str,
    attachments: list[Attachment],
    skipped_attachments: int = 0,
) -> EmailMessage:
    draft = complaint.get("complaint_draft") or {}
    code = complaint.get("code") or complaint.get("id")
    subject = (draft.get("subject") or f"Uncleared roadside garbage [{code}]").strip()
    body = (draft.get("body") or "").strip()

    msg = EmailMessage()
    msg["From"] = formataddr((cfg.from_name, cfg.mail_from))
    msg["To"] = to
    msg["Message-ID"] = make_msgid(idstring=str(code).replace(" ", ""), domain=cfg.mail_from.split("@")[-1] or None)
    msg["X-CleanStreet-Reference"] = str(code)

    footer = [
        "",
        "--",
        f"This complaint (reference {code}) was prepared with CleanStreet from a citizen's photo report "
        "and sent automatically.",
    ]
    if attachments:
        footer.append(f"Attached: {len(attachments)} file(s) — site photo(s) and the AI detection overlay.")
    if skipped_attachments:
        footer.append(f"{skipped_attachments} photo(s) were left out to keep the e-mail under the size limit.")

    if cfg.test_mode:
        msg["Subject"] = f"[TEST] {subject}"
        header = [
            "*** TEST MODE: this e-mail was NOT sent to the authority. ***",
            f"*** It would have gone to: {intended_to} ***",
            "",
        ]
        msg.set_content("\n".join(header) + body + "\n" + "\n".join(footer))
    else:
        msg["Subject"] = subject
        msg.set_content(body + "\n" + "\n".join(footer))

    for att in attachments:
        msg.add_attachment(att.data, maintype=att.maintype, subtype=att.subtype, filename=att.filename)
    return msg


# ---------------------------------------------------------------- mailer


@dataclass
class SendResult:
    to: str
    intended_to: str
    matched_by: str
    message_id: str
    test_mode: bool
    attachment_count: int


class NoRecipientError(Exception):
    """No authority e-mail is configured for this complaint's ward."""


class Mailer:
    def __init__(self, cfg: MailConfig, directory: RecipientDirectory | None = None) -> None:
        self.cfg = cfg
        self.directory = directory or RecipientDirectory.load(cfg.ward_emails_path, cfg.default_to)

    @classmethod
    def from_env(cls) -> "Mailer | None":
        cfg = MailConfig.from_env()
        if not cfg.is_configured:
            return None
        return cls(cfg)

    def collect_attachments(self, complaint: dict[str, Any], storage: Any) -> tuple[list[Attachment], int]:
        """Download photos (+ overlay) from Storage, staying under the size cap."""
        paths = [p for p in (complaint.get("photo_paths") or []) if p] or (
            [complaint["photo_path"]] if complaint.get("photo_path") else []
        )
        fields = (complaint.get("complaint_draft") or {}).get("fields") or {}
        overlay = fields.get("overlay_path") or (complaint.get("ai_result") or {}).get("overlay_remote_path")

        budget = int(self.cfg.max_attachment_mb * 1024 * 1024)
        code = complaint.get("code") or "complaint"
        out: list[Attachment] = []
        skipped = 0
        items = [(p, f"{code}-photo-{i + 1}{Path(p).suffix or '.jpg'}") for i, p in enumerate(paths)]
        if overlay:
            items.append((overlay, f"{code}-ai-overlay.png"))
        for remote, name in items:
            try:
                data = storage.download_bytes(remote)
            except Exception as exc:
                print(f"[mailer] Could not download {remote}: {exc}")
                skipped += 1
                continue
            if len(data) > budget:
                skipped += 1
                continue
            budget -= len(data)
            subtype = "png" if name.endswith(".png") else "jpeg"
            out.append(Attachment(filename=name, data=data, subtype=subtype))
        return out, skipped

    def send_complaint(self, complaint: dict[str, Any], storage: Any) -> SendResult:
        target = self.directory.resolve(complaint)
        if target is None:
            raise NoRecipientError(
                f"No authority e-mail configured for ward '{complaint.get('ward') or 'unknown'}' "
                "(set WARD_EMAILS_PATH or DEFAULT_AUTHORITY_EMAIL)."
            )
        intended_to, matched_by = target
        to = self.cfg.test_recipient if self.cfg.test_mode else intended_to

        attachments, skipped = self.collect_attachments(complaint, storage)
        msg = build_message(complaint, self.cfg, to, intended_to, attachments, skipped)
        self._smtp_send(msg)
        return SendResult(
            to=to,
            intended_to=intended_to,
            matched_by=matched_by,
            message_id=str(msg["Message-ID"]),
            test_mode=self.cfg.test_mode,
            attachment_count=len(attachments),
        )

    def _smtp_send(self, msg: EmailMessage) -> None:
        cfg = self.cfg
        context = ssl.create_default_context()
        if cfg.smtp_port == 465:
            server: smtplib.SMTP = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=30, context=context)
        else:
            server = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=30)
        with server:
            if cfg.smtp_port != 465:
                server.starttls(context=context)
            if cfg.smtp_user:
                server.login(cfg.smtp_user, cfg.smtp_password)
            server.send_message(msg)
