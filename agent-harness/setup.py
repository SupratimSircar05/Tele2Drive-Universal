import json
from pathlib import Path

from setuptools import find_namespace_packages, setup

root = Path(__file__).resolve().parent
manifest = root.parent / "package.json"
version_file = root / "cli_anything" / "tele2drive" / "VERSION"
version = json.loads(manifest.read_text(encoding="utf-8"))["version"] if manifest.is_file() else version_file.read_text(encoding="utf-8").strip()

setup(
    name="cli-anything-tele2drive",
    version=version,
    description="Command-line access to Tele2Drive Universal",
    packages=find_namespace_packages(include=["cli_anything.*"], exclude=["*.skills", "*.tests"]),
    python_requires=">=3.10",
    install_requires=["click>=8.1,<9", "prompt-toolkit>=3.0,<4"],
    license_files=["LICENSE-CLI-Anything.txt"],
    package_data={"cli_anything.tele2drive": ["skills/SKILL.md", "VERSION"]},
    entry_points={
        "console_scripts": [
            "cli-anything-tele2drive=cli_anything.tele2drive.tele2drive_cli:main",
            "tele2drive=cli_anything.tele2drive.tele2drive_cli:main",
        ],
    },
    url="https://github.com/SupratimSircar05/Tele2Drive-Universal",
)
