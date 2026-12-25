import { resolve } from 'node:path';

// Fixtures use their own dependencies, independent of Codex and the system Python.
export const fixturePython = process.env.BUTLER_TEST_PYTHON ?? resolve('.local/test-venv/bin/python');
