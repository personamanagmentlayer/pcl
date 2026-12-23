"""Receipt persistence. Specification: FR-015, AC-015.1 .. AC-015.3."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict


class ReceiptStore:
    """Writes one JSON document per receipt. The filesystem is the boundary (T8)."""

    def __init__(self, folder: Path) -> None:
        self._folder = folder

    def put(self, receipt_id: str, payload: Dict[str, object]) -> None:
        target = self._folder / f"{receipt_id}.json"
        target.write_text(json.dumps(payload, sort_keys=True), encoding="utf-8")

    def fetch(self, receipt_id: str) -> Dict[str, object]:
        target = self._folder / f"{receipt_id}.json"
        if not target.exists():
            raise KeyError(receipt_id)
        return json.loads(target.read_text(encoding="utf-8"))
