"""The HTTP routes in both asset modes, against real uvicorn servers on free local ports: one serving a
scratch copy of the working tree's server/ (assets as a tree of symlinks, so files can be taken away
safely), and one serving the baseline commit's server/.

    .venv/bin/python -m unittest discover -s tests/lossless -p 'test_server_*.py'
"""
from __future__ import annotations

import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from _support import (
    BASELINE_REF,
    Server,
    WATERMARK,
    baseline_available,
    extract_baseline,
    fixture_models,
    pdf_payloads,
    replace_entry,
    restore_entry,
    scratch_app,
)

CODE = "lossless_assets_unavailable"


class HttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        root = Path(cls._tmp.name)
        cls.assets = scratch_app(root / "app") / "assets"
        cls.server = Server(root / "app")
        cls.baseline = Server(extract_baseline(root / "baseline")) if baseline_available() else None
        cls.models = fixture_models()

    @classmethod
    def tearDownClass(cls):
        cls.server.stop()
        if cls.baseline:
            cls.baseline.stop()
        cls._tmp.cleanup()

    def _card(self, model, **extra):
        return self.server.post("/api/render-card", {"model": model, "watermark": WATERMARK, **extra})

    def _pdf(self, payload, mode="omit"):
        if mode != "omit":
            payload = {**payload, "options": {**payload["options"], "assetMode": mode}}
        return self.server.post("/api/export-pdf", payload)

    def _break(self, rel, data=None):
        path = self.assets / rel
        if data is None:
            path.unlink()
        else:
            replace_entry(path, data)
        self.addCleanup(restore_entry, self.assets, rel)

    def _assert_409(self, answer):
        status, ctype, body = answer
        self.assertEqual(status, 409, body[:200])
        self.assertTrue(ctype.startswith("application/json"), ctype)
        detail = json.loads(body)["detail"]
        self.assertEqual(detail["code"], CODE)
        self.assertIsInstance(detail["message"], str)

    def test_health(self):
        health = self.server.get("/api/health")
        self.assertEqual(health, {"status": "ok", "engine": "python-pillow-reportlab", "api": 2, "losslessAssets": True})

    @unittest.skipUnless(baseline_available(), f"baseline {BASELINE_REF} not in this clone")
    def test_old_server_health_has_no_field(self):
        # Meaningful only while BASELINE_REF is the pinned pre-feature commit (see _support.py)
        self.assertNotIn("losslessAssets", self.baseline.get("/api/health"))

    @unittest.skipUnless(baseline_available(), f"baseline {BASELINE_REF} not in this clone")
    def test_omitted_mode_matches_baseline(self):
        for model in self.models:
            base = self.baseline.post("/api/render-card", {"model": model, "watermark": WATERMARK})
            for extra in ({}, {"assetMode": None}, {"assetMode": "standard"}):
                self.assertEqual(self._card(model, **extra), base, (model["name"], extra))

    def test_modes(self):
        link = self.models[3]
        std, hifi = self._card(link), self._card(link, assetMode="lossless")
        self.assertEqual((std[0], std[1]), (200, "image/png"))
        self.assertEqual((hifi[0], hifi[1]), (200, "image/png"))
        self.assertNotEqual(std[2], hifi[2])
        status, ctype, body = self._pdf(pdf_payloads(self.models[:2])[0], "lossless")
        self.assertEqual((status, ctype), (200, "application/pdf"))
        self.assertTrue(body.startswith(b"%PDF"))

    def test_unknown_mode_is_400(self):
        for bad in ("", "Hi-Fi", "LOSSLESS", 1, True, ["lossless"]):
            self.assertEqual(self._card(self.models[0], assetMode=bad)[0], 400, repr(bad))
            self.assertEqual(self._pdf(pdf_payloads(self.models[:1])[0], bad)[0], 400, repr(bad))

    def test_null_mode_is_standard(self):
        payload = pdf_payloads(self.models[:1])[3]
        status, ctype, _ = self._pdf(payload, None)
        self.assertEqual((status, ctype), (200, "application/pdf"))

    def test_missing_cases_hide_and_reject(self):
        payload = pdf_payloads(self.models[:2])[0]
        # Warm the server's caches in lossless mode first: the recheck must still catch each case
        self.assertEqual(self._pdf(payload, "lossless")[0], 200)
        cases = [
            ("lossless frames/link frames/link-4/Card-link-TL-T-TR-BR.webp", None),
            ("lossless icons/Level1_Star.png", None),
            ("lossless backs/Back_card_yugioh_OG.webp", None),
            ("lossless frames/Card-effect.webp", b""),
        ]
        for rel, data in cases:
            with self.subTest(rel=rel, empty=data is not None):
                self._break(rel, data)
                self.assertIs(self.server.get("/api/health")["losslessAssets"], False)
                self._assert_409(self._card(self.models[0], assetMode="lossless"))
                self._assert_409(self._pdf(payload, "lossless"))
                # Lo-Fi keeps working
                self.assertEqual(self._card(self.models[0])[0], 200)
                self.assertEqual(self._pdf(payload)[0], 200)
                restore_entry(self.assets, rel)
                self.assertIs(self.server.get("/api/health")["losslessAssets"], True)
                self.assertEqual(self._pdf(payload, "lossless")[0], 200)

    def test_missing_directory_and_wrong_name(self):
        d = self.assets / "lossless attributes"
        moved = d.with_name("lossless attributes (moved)")
        d.rename(moved)
        try:
            self.assertIs(self.server.get("/api/health")["losslessAssets"], False)
            self._assert_409(self._card(self.models[0], assetMode="lossless"))
        finally:
            moved.rename(d)
        rel = "lossless frames/Card-skill.webp"
        (self.assets / rel).rename(self.assets / "lossless frames/Card-skil.webp")
        self.addCleanup((self.assets / "lossless frames/Card-skil.webp").unlink)
        self.addCleanup(restore_entry, self.assets, rel)
        self.assertIs(self.server.get("/api/health")["losslessAssets"], False)
        self._assert_409(self._card(self.models[-1], assetMode="lossless"))

    def test_master_fails_during_request(self):
        # Present and not empty, so the pack check passes, but it does not open
        self._break("lossless frames/Card-trap.webp", b"not an image")
        self.assertIs(self.server.get("/api/health")["losslessAssets"], True)
        trap = self.models[6]
        self._assert_409(self._card(trap, assetMode="lossless"))
        self._assert_409(self._pdf(pdf_payloads([trap])[1], "lossless"))
        self.assertEqual(self._card(trap)[0], 200)

    def test_parallel_requests_in_opposite_modes(self):
        models = self.models[:6]
        ref = {(i, m): self._card(models[i], assetMode=m)[2] for i in range(len(models)) for m in ("standard", "lossless")}
        jobs = [(i, ("standard", "lossless")[(i + k) % 2]) for k in range(3) for i in range(len(models))]
        with ThreadPoolExecutor(max_workers=8) as pool:
            got = list(pool.map(lambda j: self._card(models[j[0]], assetMode=j[1]), jobs))
        for job, answer in zip(jobs, got):
            self.assertEqual(answer[0], 200)
            self.assertEqual(answer[2], ref[job], job)


if __name__ == "__main__":
    unittest.main()
