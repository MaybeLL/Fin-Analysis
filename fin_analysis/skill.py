"""Install the agent skill that ships with this package."""

from __future__ import annotations

import hashlib
import os
from importlib.resources import files
from pathlib import Path
from typing import Any, Dict, Optional

from .errors import FinAnalysisError

NAME = "fin-analysis"
# Hash of the file as installed, to tell an outdated copy from one the user edited.
_MARKER = ".installed-sha256"


def user_skills_dir() -> Path:
    config_dir = os.environ.get("CLAUDE_CONFIG_DIR")
    return (Path(config_dir).expanduser() if config_dir else Path.home() / ".claude") / "skills"


def project_skills_dir() -> Path:
    return Path.cwd() / ".claude" / "skills"


def _bundled() -> bytes:
    return (files("fin_analysis") / "skills" / NAME / "SKILL.md").read_bytes()


def install_skill(skills_dir: Path, force: bool = False) -> Dict[str, Any]:
    """Install or update the skill, leaving copies the user changed alone unless forced."""
    folder = skills_dir.expanduser() / NAME
    try:
        action = _install(folder, _bundled(), force)
    except OSError as e:
        raise FinAnalysisError(f"Could not install the skill in {folder}: {e.strerror}", "WRITE_FAILED") from e
    return {"ok": True, "action": action, "path": str(folder / "SKILL.md")}


def _install(folder: Path, content: bytes, force: bool) -> str:
    target, marker = folder / "SKILL.md", folder / _MARKER
    if folder.is_symlink():
        if not force:
            raise _modified(folder, "is a link")
        folder.unlink()  # removes the link only

    current: Optional[bytes] = target.read_bytes() if target.exists() else None
    if current == content:
        action = "unchanged"
    elif current is None:
        action = "installed"
    else:
        recorded = marker.read_text(encoding="utf-8").strip() if marker.exists() else None
        if not force and hashlib.sha256(current).hexdigest() != recorded:
            raise _modified(target, "was changed after it was installed")
        action = "updated"

    folder.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    marker.write_text(hashlib.sha256(content).hexdigest() + "\n", encoding="utf-8")
    return action


def _modified(path: Path, reason: str) -> FinAnalysisError:
    return FinAnalysisError(f"{path} {reason}. Use --force to replace it.", "SKILL_MODIFIED")
