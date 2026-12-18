"""에코 기준 소리(server.LiveRef): 아직 만드는 중인 문장은 쓸 때마다 그사이 온 조각까지 (11/14 미티가 자기 에코에 끊기던 것)."""

import unittest

import numpy as np

import server
import tts


def pcm(n: int) -> bytes:
    return (np.ones(n, np.int16) * 1000).tobytes()


class LiveRefTest(unittest.TestCase):
    def tearDown(self):
        tts.live.pop("문장", None)

    def test_grows_while_streaming(self):
        chunks = [pcm(24000 // 4)]  # 0.25초
        tts.live["문장"] = (24000, chunks)
        r = server.LiveRef("문장")
        self.assertAlmostEqual(len(r.get()) / server.SR, 0.25, places=2)
        chunks.append(pcm(24000))  # 1초 더 옴
        self.assertAlmostEqual(len(r.get()) / server.SR, 1.25, places=2)
        # 다 만들어 live에서 빠져도 받은 목록은 그대로 쓴다
        tts.live.pop("문장")
        chunks.append(pcm(24000 // 2))
        self.assertAlmostEqual(len(r.get()) / server.SR, 1.75, places=2)

    def test_same_object_when_nothing_new(self):
        tts.live["문장"] = (24000, [pcm(2400)])
        r = server.LiveRef("문장")
        self.assertIs(r.get(), r.get())


if __name__ == "__main__":
    unittest.main()
