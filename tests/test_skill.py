from __future__ import annotations

import io
import json
import os
import re
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from fin_analysis import skill
from fin_analysis.cli import build_parser, main


class InstallSkillTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.file = self.root / "fin-analysis" / "SKILL.md"

    def run_cli(self, *argv: str) -> tuple[int, dict]:
        out = io.StringIO()
        with redirect_stdout(out):
            code = main(["install-skill", *argv])
        return code, json.loads(out.getvalue())

    def install(self, *argv: str) -> tuple[int, dict]:
        return self.run_cli("--dir", str(self.root), *argv)

    def test_install_then_unchanged(self) -> None:
        code, result = self.install()
        self.assertEqual((code, result["action"], result["path"]), (0, "installed", str(self.file)))
        self.assertTrue(self.file.read_text(encoding="utf-8").startswith("---\nname: fin-analysis\n"))
        self.assertEqual(self.install()[1]["action"], "unchanged")

    def test_new_version_replaces_an_untouched_copy(self) -> None:
        with patch.object(skill, "_bundled", return_value=b"old version"):
            self.install()
        self.assertEqual(self.install()[1]["action"], "updated")
        self.assertNotEqual(self.file.read_bytes(), b"old version")

    def test_edited_copy_is_kept_unless_forced(self) -> None:
        self.install()
        self.file.write_text("my edits", encoding="utf-8")
        code, result = self.install()
        self.assertEqual((code, result["code"]), (1, "SKILL_MODIFIED"))
        self.assertEqual(self.file.read_text(encoding="utf-8"), "my edits")
        self.assertEqual(self.install("--force")[1]["action"], "updated")
        self.assertNotEqual(self.file.read_text(encoding="utf-8"), "my edits")

    def test_link_is_replaced_only_when_forced_and_its_target_survives(self) -> None:
        source = self.root / "elsewhere"
        source.mkdir()
        (source / "SKILL.md").write_text("original", encoding="utf-8")
        self.file.parent.symlink_to(source)
        self.assertEqual(self.install()[1]["code"], "SKILL_MODIFIED")
        self.assertEqual(self.install("--force")[0], 0)
        self.assertFalse(self.file.parent.is_symlink())
        self.assertEqual((source / "SKILL.md").read_text(encoding="utf-8"), "original")

    def test_default_and_project_locations(self) -> None:
        with patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": str(self.root / "claude")}):
            self.assertEqual(self.run_cli()[1]["path"], str(self.root / "claude/skills/fin-analysis/SKILL.md"))
        with patch.object(Path, "cwd", return_value=self.root):
            self.assertEqual(self.run_cli("--project")[1]["path"], str(self.root / ".claude/skills/fin-analysis/SKILL.md"))

    def test_unwritable_location_is_a_clear_error(self) -> None:
        blocked = self.root / "file"
        blocked.write_text("", encoding="utf-8")
        self.assertEqual(self.run_cli("--dir", str(blocked))[1]["code"], "WRITE_FAILED")

    def test_skill_mentions_only_real_commands(self) -> None:
        commands = set(re.findall(r"`fin-analysis ([a-z-]+)", skill._bundled().decode("utf-8")))
        available = next(a.choices for a in build_parser()._actions if a.dest == "command")
        self.assertTrue(commands)
        self.assertLessEqual(commands, set(available))


if __name__ == "__main__":
    unittest.main()
