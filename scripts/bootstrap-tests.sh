#!/bin/sh
set -eu
# Test document generators are separate from the production document worker.
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
python_bin=${BUTLER_TEST_BOOTSTRAP_PYTHON:-python3}
"$python_bin" -m venv "$project_dir/.local/test-venv"
"$project_dir/.local/test-venv/bin/python" -m pip install --index-url https://pypi.org/simple --disable-pip-version-check -r "$project_dir/scripts/test-requirements.txt"
