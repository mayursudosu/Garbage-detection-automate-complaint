"""Shared test fixtures. No GPU, SAM 3, network or Supabase project is needed:
the detector, the Supabase client and HTTP calls are all faked here."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

import numpy as np
import pytest
from PIL import Image

BACKEND_DIR = Path(__file__).resolve().parent.parent
ROOT = BACKEND_DIR.parent
for p in (str(BACKEND_DIR), str(ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)


# ---------------------------------------------------------------- Supabase fake


class FakeQuery:
    """Records a supabase-py query chain; execute() asks the client for data."""

    def __init__(self, client: "FakeSupabase", table: str) -> None:
        self.client = client
        self.table = table
        self.op = "select"
        self.payload: Any = None
        self.columns: str | None = None
        self.filters: list[tuple[str, str, Any]] = []

    def select(self, columns: str = "*") -> "FakeQuery":
        self.op, self.columns = "select", columns
        return self

    def update(self, payload: dict[str, Any]) -> "FakeQuery":
        self.op, self.payload = "update", payload
        return self

    def insert(self, payload: Any) -> "FakeQuery":
        self.op, self.payload = "insert", payload
        return self

    def _f(self, kind: str, col: str, val: Any) -> "FakeQuery":
        self.filters.append((kind, col, val))
        return self

    def eq(self, c, v): return self._f("eq", c, v)
    def neq(self, c, v): return self._f("neq", c, v)
    def lt(self, c, v): return self._f("lt", c, v)
    def lte(self, c, v): return self._f("lte", c, v)
    def gt(self, c, v): return self._f("gt", c, v)
    def gte(self, c, v): return self._f("gte", c, v)
    def in_(self, c, v): return self._f("in", c, v)
    def is_(self, c, v): return self._f("is", c, v)
    def order(self, *a, **k): return self
    def limit(self, *a, **k): return self

    def filter_value(self, kind: str, col: str) -> Any:
        return next((v for k, c, v in self.filters if k == kind and c == col), None)

    def execute(self) -> SimpleNamespace:
        self.client.queries.append(self)
        if self.client.fail_on and self.client.fail_on(self):
            raise ConnectionError("simulated network error")
        return SimpleNamespace(data=self.client.responder(self))


class FakeSupabase:
    def __init__(self, responder: Callable[[FakeQuery], Any] | None = None) -> None:
        self.responder = responder or (lambda q: [])
        self.fail_on: Callable[[FakeQuery], bool] | None = None
        self.queries: list[FakeQuery] = []

    def table(self, name: str) -> FakeQuery:
        return FakeQuery(self, name)

    def updates(self) -> list[FakeQuery]:
        return [q for q in self.queries if q.op == "update"]


@pytest.fixture
def fake_supabase() -> FakeSupabase:
    return FakeSupabase()


# ---------------------------------------------------------------- detector fake


def square_mask(h: int, w: int, top: int, left: int, size: int) -> np.ndarray:
    m = np.zeros((h, w), dtype=bool)
    m[top : top + size, left : left + size] = True
    return m


class FakeDetector:
    """Stands in for GarbageDetector. ``piles_per_call`` is a list (one entry
    per detect() call) of lists of (top, left, size, confidence)."""

    model_version = "fake-sam3"

    def __init__(self, piles_per_call: list[list[tuple[int, int, int, float]]]) -> None:
        self.piles_per_call = list(piles_per_call)
        self.calls = 0

    def detect(self, image: Image.Image) -> dict[str, Any]:
        spec = self.piles_per_call[min(self.calls, len(self.piles_per_call) - 1)]
        self.calls += 1
        w, h = image.size
        piles = []
        union = np.zeros((h, w), dtype=bool)
        for idx, (top, left, size, conf) in enumerate(spec):
            mask = square_mask(h, w, top, left, size)
            union |= mask
            piles.append(
                {
                    "pile_index": idx,
                    "mask": mask,
                    "label": "garbage pile",
                    "matched_labels": ["plastic bag"],
                    "confidence": conf,
                    "area_px": int(mask.sum()),
                    "area_ratio": float(mask.sum()) / (h * w),
                }
            )
        return {
            "piles": piles,
            "garbage_detected": bool(piles),
            "union_area_ratio": float(union.sum()) / (h * w),
            "inference_ms": 12.5,
            "peak_vram_mb": 0.0,
            "raw_detection_count": len(piles),
        }


# ---------------------------------------------------------------- images


@pytest.fixture
def make_image(tmp_path: Path) -> Callable[..., Path]:
    def _make(name: str = "photo.jpg", size: tuple[int, int] = (200, 100), exif=None) -> Path:
        path = tmp_path / name
        img = Image.new("RGB", size, (120, 110, 90))
        if exif is not None:
            img.save(path, exif=exif)
        else:
            img.save(path)
        return path

    return _make
