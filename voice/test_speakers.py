"""화자 찾기·끊은 목소리 판정 시험 — 모델 없이 가짜 지문으로 돈다.

실행: voice/.venv/bin/python -m unittest  (voice/ 에서)
"""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

import speakers
from speakers import Registry, barge_verdict


def unit(*xs):
    v = np.array(xs, np.float32)
    return v / np.linalg.norm(v)


class Identify(unittest.TestCase):
    def setUp(self):
        self.reg = Registry(Path(tempfile.mkdtemp()) / "s.json")

    def heard(self, vec):
        with mock.patch.object(speakers, "embed", return_value=vec):
            return self.reg.identify(np.zeros(16000, np.float32))

    def test_no_one_enrolled(self):
        self.assertEqual(self.heard(unit(1, 0)), (None, None))

    def test_too_short_to_tell(self):
        self.reg.voices = {"기헌": unit(1, 0)}
        self.assertEqual(self.heard(None), (None, None))  # 지문 못 만듦 = 모름 (0.0이 아니다)

    def test_member_and_stranger(self):
        self.reg.voices = {"기헌": unit(1, 0), "태은": unit(0, 1)}
        self.assertEqual(self.heard(unit(1, 0.1))[0], "기헌")
        name, score = self.heard(unit(-1, -0.2))
        self.assertIsNone(name)
        self.assertLess(score, 0)


class BargeVerdict(unittest.TestCase):
    """미티를 끊은 목소리: member(등록 참석자) → 끊김 인정, other(확실히 다른 목소리) → 두뇌가 다시 말할 수 있음, unsure → 끊김으로 본다."""

    def test_member(self):
        self.assertEqual(barge_verdict("기헌", 0.82), "member")

    def test_other_only_when_clearly_far(self):
        self.assertEqual(barge_verdict(None, 0.2), "other")
        self.assertEqual(barge_verdict(None, speakers.OTHER_MAX - 0.01), "other")

    def test_unsure(self):
        self.assertEqual(barge_verdict(None, None), "unsure")  # 등록자 없음·너무 짧음
        self.assertEqual(barge_verdict(None, 0.6), "unsure")  # 임계(0.75) 아래지만 멀지도 않음 → 팀원을 남으로 잘못 볼 위험


if __name__ == "__main__":
    unittest.main()


class TempSpeakers(unittest.TestCase):
    """등록 안 한 목소리를 회의 안에서 묶는다 (TempVoices, 11/10)"""

    def setUp(self):
        self.tv = speakers.TempVoices(0.4)
        self.a = unit(1, 0.1, 0)
        self.b = unit(0, 1, 0.1)

    def test_same_voice_same_label_new_voice_new_label(self):
        self.assertEqual(self.tv.assign(self.a, 3), "화자 1")
        self.assertEqual(self.tv.assign(unit(1, 0.2, 0.05), 3), "화자 1")
        self.assertEqual(self.tv.assign(self.b, 3), "화자 2")
        self.assertEqual(self.tv.assign(unit(0.1, 1, 0), 3), "화자 2")
        self.assertEqual(self.tv.assign(self.a, 3), "화자 1")

    def test_short_voice_joins_but_never_starts_a_label(self):
        self.assertIsNone(self.tv.assign(self.a, 1.2))  # 첫 말이 짧으면 화자 없음
        self.assertEqual(self.tv.assign(self.a, 3), "화자 1")
        self.assertEqual(self.tv.assign(self.a, 1.2), "화자 1")  # 닮은 묶음엔 짧아도 들어간다
        self.assertIsNone(self.tv.assign(self.b, 1.2))  # 안 닮은 짧은 말은 새 화자를 안 만든다
        self.assertEqual(len(self.tv.labels), 1)

    def test_enrolling_later_names_the_label(self):
        self.tv.assign(self.a, 3)
        self.tv.assign(self.b, 3)
        self.assertEqual(self.tv.claim("지호", unit(0.05, 1, 0.1)), "화자 2")
        self.assertEqual(self.tv.assign(self.b, 3), "지호")
        self.assertIsNone(self.tv.claim("민수", unit(0, 0, 1)))  # 닮은 묶음이 없으면 이을 것도 없다

    def test_identify_v_gives_vector_without_enrolled_voices(self):
        reg = Registry(None)
        with mock.patch.object(speakers, "embed", return_value=self.a):
            who, score, v = reg.identify_v(np.zeros(32000, np.float32))
        self.assertIsNone(who)
        self.assertIsNone(score)
        self.assertTrue(np.allclose(v, self.a))


class TempRename(unittest.TestCase):
    def test_rename_label_from_screen(self):
        tv = speakers.TempVoices(0.4)
        a = unit(1, 0.1, 0)
        tv.assign(a, 3)
        self.assertTrue(tv.rename("화자 1", "준영"))
        self.assertEqual(tv.assign(a, 3), "준영")  # 뒤 마디는 이름으로
        self.assertFalse(tv.rename("화자 9", "지호"))  # 없는 임시 이름

    def test_long_voice_needs_more_to_join(self):
        tv = speakers.TempVoices(0.4)
        tv.assign(unit(1, 0, 0), 6)
        far = unit(1, 2.2, 0)  # 첫 묶음과 0.41: 긴 말(5초 넘음)이면 새 사람 (c3 멘토 첫 마디), 짧은 말이면 같은 사람
        self.assertEqual(tv.assign(far, 6), "화자 2")
        tv2 = speakers.TempVoices(0.4)
        tv2.assign(unit(1, 0, 0), 6)
        self.assertEqual(tv2.assign(far, 3), "화자 1")
