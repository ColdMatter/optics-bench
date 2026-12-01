"""optics-bench setups in Python, computed by the app's own engine so the numbers match the app's exactly."""

from ._engine import EngineError, SetupFormatError
from ._setup import Setup

load = Setup.load

__all__ = ["EngineError", "Setup", "SetupFormatError", "load"]
