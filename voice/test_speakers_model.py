"""화자 모델 자리 (ECAPA 기본, Resemblyzer 예비): 지문마다 모델 이름, 다른 모델 지문은 다시 등록 (11/10)."""

import importlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

import speakers


class ModelTag(unittest.TestCase):
    def test_old_list_prints_are_stale_under_ecapa(self):
        with mock.patch.object(speakers, "MODEL", "ecapa"):
            r = speakers.Registry(None)
            r.load({"기헌": [0.1] * 256, "준영": {"model": "ecapa", "embedding": [0.2] * 192}})
            self.assertEqual(sorted(r.voices), ["준영"])
            self.assertEqual(r.stale, ["기헌"])
            r.load({"태은": [0.3] * 192}, default_model="ecapa")  # 작업자가 speakers_model로 알려 줌
            self.assertEqual(sorted(r.voices), ["태은"])

    def test_save_writes_model_and_reenroll_clears_stale(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(speakers, "MODEL", "ecapa"):
            p = Path(d) / "s.json"
            p.write_text(json.dumps({"기헌": [0.1] * 256}))
            r = speakers.Registry(p)
            self.assertEqual(r.stale, ["기헌"])
            v = np.ones(192, np.float32) / np.sqrt(192)
            with mock.patch.object(speakers, "embed", return_value=v):
                r.enroll("기헌", np.zeros(speakers.SR * 2, np.float32))
            self.assertEqual(r.stale, [])
            saved = json.loads(p.read_text())
            self.assertEqual(saved["기헌"]["model"], "ecapa")
            self.assertEqual(len(saved["기헌"]["embedding"]), 192)

    def test_fallback_when_speechbrain_missing(self):
        with mock.patch.dict(os.environ, {"VOICE_SPEAKER_MODEL": "ecapa", "MEETY_PYLIB": ""}), mock.patch.dict(sys.modules, {"speechbrain": None, "speechbrain.inference": None, "speechbrain.inference.speaker": None}):
            self.assertEqual(speakers._pick_model(), "resemblyzer")
        with mock.patch.dict(os.environ, {"VOICE_SPEAKER_MODEL": "resemblyzer"}):
            self.assertEqual(speakers._pick_model(), "resemblyzer")

    def test_thresholds_follow_model(self):
        with mock.patch.dict(os.environ, {"VOICE_SPEAKER_MODEL": "resemblyzer"}):
            m = importlib.reload(speakers)
            self.assertEqual((m.MODEL, m.THRESHOLD, m.OTHER_MAX), ("resemblyzer", 0.75, 0.5))
        importlib.reload(speakers)
        self.assertEqual(speakers.THRESHOLDS["ecapa"], (0.40, 0.20))


if __name__ == "__main__":
    unittest.main()
