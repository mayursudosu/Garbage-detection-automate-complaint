"""Storage helpers for downloading complaint images and saving/uploading AI artifacts."""

from __future__ import annotations

from pathlib import Path
from typing import Any


class StorageService:
    """Handles local output paths and optional Supabase Storage upload/download."""

    def __init__(
        self,
        outputs_dir: Path,
        supabase_client: Any = None,
        bucket: str = "complaint-photo",
    ) -> None:
        self.outputs_dir = outputs_dir
        self.outputs_dir.mkdir(parents=True, exist_ok=True)
        self.client = supabase_client
        self.bucket = bucket

    def download_complaint_photo(
        self,
        remote_path: str,
        job_id: str,
        dest_name: str | None = None,
    ) -> Path:
        """Download one complaint photo into outputs/<job_id>/<dest_name>.

        ``dest_name`` lets multi-photo jobs keep several downloads side by
        side (e.g. input_0.jpg, input_1.jpg) instead of overwriting.
        """
        if self.client is None:
            raise RuntimeError("Supabase client is required to download remote complaint photos.")
        data = self.client.storage.from_(self.bucket).download(remote_path)
        ext = Path(remote_path).suffix or ".jpg"
        local_path = self.outputs_dir / job_id / (dest_name or f"input{ext}")
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_bytes(data)
        return local_path

    def download_bytes(self, remote_path: str) -> bytes:
        """Download any object from the bucket (used for e-mail attachments)."""
        if self.client is None:
            raise RuntimeError("Supabase client is required to download from Storage.")
        return self.client.storage.from_(self.bucket).download(remote_path)

    def upload_artifact(self, local_path: Path, remote_path: str, content_type: str = "image/png") -> str:
        if self.client is None:
            return str(local_path)
        with local_path.open("rb") as f:
            self.client.storage.from_(self.bucket).upload(
                path=remote_path,
                file=f,
                file_options={"content-type": content_type, "upsert": "true"},
            )
        return remote_path
