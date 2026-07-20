#!/usr/bin/env sh
# Install fin-analysis on macOS and Linux from PyPI.
set -eu

PACKAGE_NAME="fin-analysis"

if command -v uv >/dev/null 2>&1; then
    uv_command="$(command -v uv)"
else
    if ! command -v curl >/dev/null 2>&1; then
        echo "Error: curl is required to install uv." >&2
        exit 1
    fi

    installer_path="$(mktemp)"
    trap 'rm -f "$installer_path"' EXIT HUP INT TERM
    curl --proto '=https' --tlsv1.2 -LsSf https://astral.sh/uv/install.sh -o "$installer_path"
    sh "$installer_path"

    uv_command="${UV_INSTALL_DIR:-$HOME/.local/bin}/uv"
    if [ ! -x "$uv_command" ]; then
        echo "Error: uv was installed but could not be found at $uv_command." >&2
        echo "Add uv to PATH, then run: uv tool install $PACKAGE_NAME" >&2
        exit 1
    fi
fi

"$uv_command" tool install --upgrade "$PACKAGE_NAME"
echo "Installed $PACKAGE_NAME. Run: fin-analysis --help"
