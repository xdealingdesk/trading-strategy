from __future__ import annotations

import sys
from pathlib import Path

BRIDGE_SRC = Path(__file__).resolve().parents[1] / "src"
# bridge/src is not pip-installed: put this repo's copy of `tradingx_bridge` first on the path.
if str(BRIDGE_SRC) in sys.path:
    sys.path.remove(str(BRIDGE_SRC))
sys.path.insert(0, str(BRIDGE_SRC))


def pytest_report_header(config):
    import tradingx_bridge

    return f"tradingx_bridge imported from: {Path(tradingx_bridge.__file__).resolve().parent}"
