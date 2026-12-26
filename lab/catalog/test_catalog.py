"""Small offline regression set for lab/catalog. Use verify.py for remote reproduction."""
import json
from pathlib import Path
import struct
import unittest

from verify import layout

ROOT = Path(__file__).resolve().parent
MODELS = json.loads((ROOT / "models.json").read_text())
RESEARCH = json.loads((ROOT / "research.json").read_text())


class Catalogue(unittest.TestCase):
    def test_artifacts(self):
        rows = MODELS + RESEARCH
        self.assertEqual(len({m["id"] for m in rows}), len(rows))
        for m in rows:
            with self.subTest(id=m["id"]):
                file, = m["files"]
                self.assertEqual(file["bytes"], m["bytes"])
                self.assertTrue(file["source"].endswith(f"/resolve/{m['revision']}/{m['id']}.gguf"))
                for digest in (file["sha256"], m["headerSHA256"], m["chatTemplateSHA256"]):
                    self.assertRegex(digest, r"^[a-f0-9]{64}$")
                self.assertLess(m["headerBytes"], m["sharedBytes"])
                self.assertEqual(sum(m["blockBytes"]) + m["sharedBytes"], m["bytes"])
                for total, routed in zip(m["blockBytes"], m["routedExpertBytes"], strict=True):
                    self.assertTrue(0 <= routed < total)
                self.assertEqual(any(m["routedExpertBytes"]), m["experts"] > 0)

    def test_prior_full_file_scan(self):
        known = json.loads((ROOT.parent / "layers.json").read_text())["4b"]
        m = next(x for x in MODELS if x["id"] == "Qwen3.5-4B-Q4_K_M")
        for field in ("architecture", "blockBytes", "headerBytes", "chatTemplateSHA256"):
            self.assertEqual(known[field], m[field])
        self.assertEqual(sum(known["nonBlockBytes"].values()) + known["headerBytes"], m["sharedBytes"])

    def test_35b(self):
        rows = [m for m in MODELS if m["model"] == "Qwen/Qwen3.6-35B-A3B"]
        self.assertEqual(len({m["chatTemplateSHA256"] for m in rows}), 1)
        for m in rows:
            self.assertEqual((m["activeExperts"], m["experts"]), (8, 256))
            self.assertEqual(m["kvBytesPerToken"] * 131072, 2560 * 1024**2)
            self.assertEqual(m["recurrentBytesPerLayer"] * 30, 65863680)
        q4 = next(x for x in rows if x["quant"] == "UD-Q4_K_M")
        self.assertEqual(sum(q4["routedExpertBytes"]), 19568525312)
        self.assertEqual(q4["expertTypes"], [12, 13, 14])

    def test_exclusions(self):
        for m in RESEARCH:
            self.assertNotIn("kvBytesPerToken", m)
        for m in MODELS:
            self.assertEqual(m["layers"], len(m["blockBytes"]))
            self.assertEqual(m["contextTokens"], m["ggufContextTokens"])
            self.assertEqual(m["layers"], m["fullAttentionInterval"] * m["fullAttentionLayers"])

    def test_malformed_header(self):
        with self.assertRaises(ValueError):
            layout(b"GGUF" + struct.pack("<I", 1), 8)
        with self.assertRaises(struct.error):
            layout(b"GGUF" + struct.pack("<I", 3), 8)


if __name__ == "__main__":
    unittest.main()
