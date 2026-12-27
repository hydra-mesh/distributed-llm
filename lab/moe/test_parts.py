"""Offline checks for Qwen3.6 part manifests. No model or internet required."""
from hashlib import sha256
from io import BytesIO
import json
import unittest

from parts import MODELS, ROOT, add_hashes, partition


class Parts(unittest.TestCase):
    def test_published_q4(self):
        profile = MODELS["UD-Q4_K_M"]
        manifest = json.loads((ROOT / "parts-q4.json").read_text())
        self.assertEqual(manifest["sha256"], profile["files"][0]["sha256"])
        self.assertEqual(len(manifest["sha256ByPart"]), 41)
        for digest in manifest["sha256ByPart"]:
            self.assertRegex(digest, r"^[a-f0-9]{64}$")
        sizes = [0] * 41
        offset = 0
        for span in manifest["parts"]:
            self.assertEqual(span["offset"], offset)
            self.assertGreater(span["length"], 0)
            self.assertIn(span["part"], range(41))
            offset += span["length"]
            sizes[span["part"]] += span["length"]
        self.assertEqual(offset, profile["bytes"])
        self.assertEqual(sizes, [profile["sharedBytes"], *profile["blockBytes"]])

    def test_corrupt_header(self):
        with self.assertRaisesRegex(ValueError, "Unexpected header"):
            partition(b"GGUF", MODELS["UD-Q4_K_M"])

    def test_disjoint_ranges_and_bad_data(self):
        spans = [dict(offset=i, part=i % 2, length=1) for i in range(5)]
        result = dict(sha256=sha256(b"abcde").hexdigest(), parts=spans)
        for raw in [b"abcd", b"Abcde", b"abcdef"]:
            with self.assertRaises(ValueError):
                add_hashes(BytesIO(raw), result, 2)
            self.assertNotIn("sha256ByPart", result)
        add_hashes(BytesIO(b"abcde"), result, 2)
        self.assertEqual(result["sha256ByPart"], [
            sha256(b"ace").hexdigest(), sha256(b"bd").hexdigest()
        ])


if __name__ == "__main__":
    unittest.main()
