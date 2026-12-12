import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from install_kokoro_assets import checked_path, download_asset, plan


class AssetInstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.target = self.root / "vault" / "model.bin"
        self.staging = self.root / "staging"
        self.asset = {"path": "model.bin", "size": 3,
                      "sha256": hashlib.sha256(b"abc").hexdigest()}

    def test_install_and_reuse(self):
        with patch("builtins.print"):
            download_asset(self.target, self.asset, "unused", self.staging,
                           opener=lambda *a, **k: io.BytesIO(b"abc"))
            download_asset(self.target, self.asset, "unused", self.staging,
                           opener=lambda *a, **k: self.fail("Unexpected network"))
        self.assertEqual(self.target.read_bytes(), b"abc")
        self.assertEqual(list(self.staging.iterdir()), [])

    def test_bad_checksum_never_publishes(self):
        with patch("builtins.print"), self.assertRaises(ValueError):
            download_asset(self.target, self.asset, "unused", self.staging,
                           opener=lambda *a, **k: io.BytesIO(b"xyz"))
        self.assertFalse(self.target.exists())
        self.assertEqual(list(self.staging.iterdir()), [])

    def test_existing_conflict_never_overwritten(self):
        self.target.parent.mkdir()
        self.target.write_bytes(b"old")
        with self.assertRaises(RuntimeError):
            download_asset(self.target, self.asset, "unused", self.staging,
                           opener=lambda *a, **k: self.fail("Unexpected network"))
        self.assertEqual(self.target.read_bytes(), b"old")

    def test_failed_publication_retains_verified_bytes(self):
        with patch("os.link", side_effect=OSError("unsupported")), patch("builtins.print"):
            with self.assertRaises(RuntimeError):
                download_asset(self.target, self.asset, "unused", self.staging,
                               opener=lambda *a, **k: io.BytesIO(b"abc"))
        self.assertFalse(self.target.exists())
        self.assertEqual([p.read_bytes() for p in self.staging.iterdir()], [b"abc"])

    def test_preview_and_path_safety(self):
        vault = self.root / "vault"
        (vault / ".obsidian").mkdir(parents=True)
        manifest = {"root": "Models", "weights": {"fp32": self.asset},
                    "voices": {"am_onyx": {**self.asset, "path": "voice.bin"}}}
        result = plan(vault, manifest, "fp32", "am_onyx")
        self.assertEqual([status for _, _, status in result], ["missing", "missing"])
        self.assertFalse((vault / "Models").exists())
        with self.assertRaises(ValueError):
            checked_path(vault, "../outside")
        (vault / "Models").symlink_to(self.root)
        with self.assertRaises(ValueError):
            plan(vault, manifest, "fp32", "am_onyx")


if __name__ == "__main__":
    unittest.main()
