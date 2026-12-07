import copy
import json
from collections.abc import Callable, Iterable, Mapping
from os import PathLike
from typing import Any

import numpy as np

from . import _engine


def _plain(value: Any) -> Any:
    """NumPy scalars and arrays as the JSON types the engine expects. NaN and ±inf become null, which
    parseSetup rejects naming the field, as the app would."""
    if isinstance(value, np.ndarray):
        return _plain(value.tolist())
    if isinstance(value, np.generic):
        return _plain(value.item())
    if isinstance(value, float) and not np.isfinite(value):
        return None
    if isinstance(value, Mapping):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    return value


def _plane(plane: str) -> str:
    if plane not in ("x", "y"):
        raise ValueError(f'plane must be "x" or "y", not {plane!r}')
    return plane


# Fields with an x-plane counterpart that a symmetric element doesn't carry until set, by element kind.
_X_FIELDS = {
    "point": {"x"},
    "collimated": {"x", "angleXDeg"},
    "gaussian": {"x", "angleXDeg"},
    "lens": {"decentreXMm", "rotationDeg"},
    "ideal": {"decentreXMm"},
    "slm": {"decentreXMm", "phaseX"},
    "aperture": {"decentreXMm"},
    "screen": set(),
}


def _floats(values: list[float | None]) -> np.ndarray:
    return np.array([np.nan if v is None else v for v in values], dtype=float)


class Setup:
    """An optics-bench setup, validated and computed on by the app's own engine.

    Setups are immutable: ``replace`` returns a new one. Field names, units and readout keys are the app's
    (README.md, "Save file format"): mm, nm and degrees, and camelCase as in the file. Sources and optics
    are addressed by id. A readout for a source with several wavelengths needs ``wavelength_nm``.
    """

    def __init__(self, data: Mapping[str, Any]):
        self._text = _engine.call("canonical", json.dumps(_plain(data)))
        self._data = json.loads(self._text)

    @classmethod
    def from_json(cls, text: str) -> "Setup":
        return cls(json.loads(text))

    @classmethod
    def load(cls, path: str | PathLike) -> "Setup":
        with open(path, encoding="utf-8") as f:
            return cls.from_json(f.read())

    def to_json(self) -> str:
        """The setup exactly as the app's Save… writes it."""
        return self._text

    def to_dict(self) -> dict[str, Any]:
        return copy.deepcopy(self._data)

    def save(self, path: str | PathLike) -> None:
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(self._text)

    @property
    def ids(self) -> list[str]:
        """Ids of the sources, then the optics."""
        return [e["id"] for e in self._data["sources"] + self._data["optics"]]

    def __getitem__(self, element_id: str) -> dict[str, Any]:
        """A copy of the source or optic with this id."""
        for element in self._data["sources"] + self._data["optics"]:
            if element["id"] == element_id:
                return copy.deepcopy(element)
        raise KeyError(f"No source or optic with id {element_id!r}; ids are {self.ids}")

    def __repr__(self) -> str:
        def describe(elements):
            return ", ".join(f"{e['id']} ({e['kind']}, z {e['z']:g})" for e in elements)

        return f"Setup(sources: {describe(self._data['sources'])}; optics: {describe(self._data['optics'])})"

    def replace(self, element_id: str, **fields: Any) -> "Setup":
        """A copy with the given fields of one source or optic changed, e.g. ``replace("L2", z=300)``. The x-plane
        fields (``x``, ``angleXDeg``, ``decentreXMm``, ``phaseX``, a lens's ``rotationDeg``) can be set on any element
        of a kind that has them, and a size or power takes ``{"x": …, "y": …}`` to differ between the planes."""
        element = self[element_id]
        known = set(element) | _X_FIELDS[element["kind"]]
        unknown = sorted(set(fields) - known | set(fields) & {"id", "kind"})
        if unknown:
            settable = sorted(known - {"id", "kind"})
            raise KeyError(f"{element_id!r} has no settable field {unknown}; it has {settable}")
        data = self.to_dict()
        for group in ("sources", "optics"):
            data[group] = [{**e, **fields} if e["id"] == element_id else e for e in data[group]]
        return Setup(data)

    def scan(
        self, element_id: str, field: str, values: Iterable[Any], readout: Callable[["Setup"], float]
    ) -> np.ndarray:
        """``readout`` of a copy of the setup at each value of one field, e.g. a beam radius against a lens's z."""
        return np.array([readout(self.replace(element_id, **{field: v})) for v in values], dtype=float)

    def _call(self, name: str, *args: Any) -> Any:
        return _engine.call(name, self._text, *_plain(list(args)))

    def _wavelength(self, source_id: str, wavelength_nm: float | None) -> float:
        available = self[source_id]["wavelengthsNm"]
        if wavelength_nm is None:
            if len(available) == 1:
                return available[0]
            raise ValueError(f"Source {source_id!r} has wavelengths {available} nm: pass wavelength_nm")
        if wavelength_nm not in available:
            raise ValueError(f"Source {source_id!r} has wavelengths {available} nm, not {wavelength_nm}")
        return wavelength_nm

    def _profile(self, source_id, z, wavelength_nm, key, plane):
        zs = np.atleast_1d(np.asarray(z, dtype=float))
        profile = self._call("beamProfile", source_id, self._wavelength(source_id, wavelength_nm), zs, _plane(plane))
        values = _floats(profile[key])
        return values if np.ndim(z) else float(values[0])

    # Every readout takes ``plane="y"`` (the side view) or ``"x"`` (the top view).

    def beam_radius(
        self, source_id: str, z: float | Iterable[float], wavelength_nm: float | None = None, *, plane: str = "y"
    ):
        """1/e² radius (mm) of a Gaussian source's beam at z (mm), a float or an array like z. NaN where the beam
        doesn't reach (blocked, or before the source). Beyond the bench's drawn end it carries on in free space."""
        return self._profile(source_id, z, wavelength_nm, "radiusMm", plane)

    def beam_centre(
        self, source_id: str, z: float | Iterable[float], wavelength_nm: float | None = None, *, plane: str = "y"
    ):
        """Height (mm) of a Gaussian beam's centre ray at z, as ``beam_radius``."""
        return self._profile(source_id, z, wavelength_nm, "centreMm", plane)

    def round_at(self, source_id: str, wavelength_nm: float | None = None) -> np.ndarray:
        """Ascending z (mm) where a Gaussian beam's x and y radii cross or touch. A stretch where they stay
        equal (a round beam) isn't listed here: see ``round_stretches``. Empty if neither."""
        return np.array(self._call("round", source_id, self._wavelength(source_id, wavelength_nm))["points"], dtype=float)

    def round_stretches(self, source_id: str, wavelength_nm: float | None = None) -> np.ndarray:
        """``(start, end)`` z (mm) of each stretch where a Gaussian beam stays round, its x and y radii equal
        throughout, as an array of shape (n, 2). A beam that is round everywhere has one, its whole length."""
        stretches = self._call("round", source_id, self._wavelength(source_id, wavelength_nm))["stretches"]
        return np.array(stretches, dtype=float).reshape(-1, 2)

    def waists(self, source_id: str, wavelength_nm: float | None = None, *, plane: str = "y") -> list[dict[str, Any]]:
        """A Gaussian beam's waists: at the source, then after each powered optic (``afterOpticId``)."""
        return self._call("gaussian", source_id, self._wavelength(source_id, wavelength_nm), _plane(plane))["waists"]

    def gaussian_warnings(
        self, source_id: str, wavelength_nm: float | None = None, *, plane: str = "y"
    ) -> list[dict[str, Any]]:
        """Why a Gaussian readout is unreliable: ``clipped`` or ``tilted`` at an optic. Empty when it is fine."""
        return self._call("gaussian", source_id, self._wavelength(source_id, wavelength_nm), _plane(plane))["warnings"]

    def focus(self, source_id: str, wavelength_nm: float | None = None, *, plane: str = "y") -> dict[str, Any]:
        """Paraxial and best focus after the last optic of a point or collimated source, as the readouts panel."""
        nm = self._wavelength(source_id, wavelength_nm)
        return next(f for f in self._call("focus", source_id, _plane(plane)) if f["wavelengthNm"] == nm)

    def focus_shift(
        self, source_id: str, min_nm: float, max_nm: float, steps: int = 50, *, plane: str = "y"
    ) -> tuple[np.ndarray, np.ndarray]:
        """Paraxial focus z against wavelength, for any wavelengths, not just the source's."""
        curve = self._call("focusShift", source_id, min_nm, max_nm, steps, _plane(plane))
        return _floats([p["wavelengthNm"] for p in curve]), _floats([p["paraxialZ"] for p in curve])

    def screen_spot(
        self, source_id: str, screen_id: str, wavelength_nm: float | None = None, *, plane: str = "y"
    ) -> dict[str, Any]:
        """Where a point or collimated source's rays cross a screen: ``heightsMm``, ``centroidMm``, ``rmsMm``."""
        nm = self._wavelength(source_id, wavelength_nm)
        self[screen_id]
        spots = self._call("screenSpots", source_id, screen_id, _plane(plane))
        return next(s for s in spots if s["wavelengthNm"] == nm)

    def magnification(
        self, source_id: str, screen_id: str, wavelength_nm: float | None = None, *, plane: str = "y"
    ) -> dict[str, Any]:
        """Magnification at a screen: ``value``, or ``None`` with a ``reason``."""
        nm = self._wavelength(source_id, wavelength_nm)
        by_screen = self._call("magnifications", source_id, _plane(plane))
        if screen_id not in by_screen:
            raise KeyError(f"{screen_id!r} is not a screen after source {source_id!r}")
        return next(m for m in by_screen[screen_id] if m["wavelengthNm"] == nm)

    def warnings(self, *, plane: str = "y") -> list[dict[str, Any]]:
        """The bench's warnings: ``overlap``, ``unknown-glass``, ``glass-extrapolated``, ``slm-pitch-limit``."""
        return self._call("warnings", _plane(plane))

    def solve(
        self, targets: list[Mapping[str, Any]], variables: list[Mapping[str, Any]]
    ) -> tuple["Setup", dict[str, Any]]:
        """The app's lens-position solver. Targets and variables as in src/engine/solver.ts, e.g.
        ``[{"kind": "radiusAt", "sourceId": "beam", "wavelengthNm": 780, "z": 500, "radiusMm": 1}]`` and
        ``[{"opticId": "L2", "minZ": 200, "maxZ": 300}]``. Returns the solved setup and its cost, residuals and
        ``converged``. Like the app's, it stops after 900 ms, so a hard search can end differently on a slower PC."""
        result = self._call("solve", targets, variables)
        return Setup.from_json(result.pop("setup")), result

    def plot(
        self,
        ax=None,
        rays: bool = True,
        beams: bool = True,
        labels: bool = True,
        z_end: float | None = None,
        *,
        plane: str = "y",
    ):
        """Draws the bench (optics, rays and Gaussian envelopes) in one plane on a Matplotlib axes, and returns it.
        It ends where the app's bench does, or at ``z_end`` (mm) if that is further."""
        from ._plot import plot

        return plot(self, ax, rays=rays, beams=beams, labels=labels, z_end=z_end, plane=_plane(plane))
