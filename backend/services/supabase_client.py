"""Supabase client & configuration loader for the CleanStreet local GPU worker."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
BACKEND_DIR = Path(__file__).resolve().parent.parent


def _load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        os.environ.setdefault(key, val)


@dataclass(frozen=True)
class SupabaseWorkerConfig:
    url: str
    service_role_key: str
    storage_bucket: str
    poll_interval_sec: int
    stale_job_timeout_sec: int = 600
    max_job_attempts: int = 3
    duplicate_radius_m: float = 40.0

    @property
    def is_configured(self) -> bool:
        return bool(
            self.url
            and self.service_role_key
            and self.url.startswith("https://")
            and "your-service-role" not in self.service_role_key
        )


def load_worker_config() -> SupabaseWorkerConfig:
    # Load backend/.env first, then fallback to project root .env
    _load_env_file(BACKEND_DIR / ".env")
    _load_env_file(ROOT / ".env")

    return SupabaseWorkerConfig(
        url=os.environ.get("SUPABASE_URL", "").strip(),
        service_role_key=os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip(),
        storage_bucket=os.environ.get("SUPABASE_STORAGE_BUCKET", "complaint-photo").strip(),
        poll_interval_sec=int(os.environ.get("WORKER_POLL_INTERVAL_SEC", "5")),
        stale_job_timeout_sec=int(os.environ.get("WORKER_STALE_JOB_TIMEOUT_SEC", "600")),
        max_job_attempts=int(os.environ.get("WORKER_MAX_JOB_ATTEMPTS", "3")),
        # 0 disables duplicate detection
        duplicate_radius_m=float(os.environ.get("DUPLICATE_RADIUS_M", "40")),
    )


def create_supabase_client(cfg: SupabaseWorkerConfig | None = None):
    cfg = cfg or load_worker_config()
    if not cfg.is_configured:
        raise RuntimeError(
            "Supabase worker credentials not configured. "
            "Copy backend/.env.example to backend/.env and set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
        )
    try:
        from supabase import create_client
    except ImportError as exc:
        raise RuntimeError(
            "The 'supabase' Python package is not installed in this environment. "
            "Install backend dependencies with: pip install -r backend/requirements.txt"
        ) from exc

    return create_client(cfg.url, cfg.service_role_key)
