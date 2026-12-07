from pathlib import Path

import numpy as np
import pytest

from optics_bench import Setup, SetupFormatError, load

GAUSSIAN_AND_IDEAL_LENS = Path(__file__).parents[2] / "examples/basics/03-gaussian-beam-and-m2.json"


def test_scanning_a_lens_gives_the_thin_lens_gaussian_beam_radius():
    setup = load(GAUSSIAN_AND_IDEAL_LENS)  # 1 mm waist at z = 0, 780 nm; f = 200 mm ideal lens
    source, lens = setup["m1"], setup["lens"]
    wavelength_mm = source["wavelengthsNm"][0] * 1e-6
    rayleigh = np.pi * source["waistRadiusMm"] ** 2 / wavelength_mm
    lens_zs = np.linspace(50, 250, 21)
    z_read = 400  # beyond where the app's bench ends, so this also checks the beam carries on past it

    radius = setup.scan("lens", "z", lens_zs, lambda s: s.beam_radius("m1", z_read))

    q = 1 / (1 / (lens_zs + 1j * rayleigh) - 1 / lens["focalLengthMm"]) + (z_read - lens_zs)
    expected = np.sqrt(-wavelength_mm / (np.pi * np.imag(1 / q)))
    np.testing.assert_allclose(radius, expected, rtol=1e-12)


def test_edits_are_refused_as_the_app_would_refuse_the_file():
    setup = load(GAUSSIAN_AND_IDEAL_LENS)
    with pytest.raises(SetupFormatError, match=r"optics\[0\]\.focalLengthMm"):
        setup.replace("lens", focalLengthMm=0)
    with pytest.raises(SetupFormatError, match=r"optics\[0\]\.z: expected a finite number"):
        setup.replace("lens", z=np.nan)
    with pytest.raises(KeyError, match="focalLenghtMm"):
        setup.replace("lens", focalLenghtMm=150)
    assert setup.replace("lens", z=120)["lens"]["z"] == 120
    assert Setup.from_json(setup.to_json()).to_json() == setup.to_json()


def _elliptical():
    """1.2 mm by 0.4 mm beam through a cylindrical telescope in x (f −25 then 75), 780 nm."""
    return Setup(
        {
            "version": 3,
            "sources": [
                {"kind": "gaussian", "id": "g", "label": "G", "z": 0, "y": 0, "wavelengthsNm": [780], "angleDeg": 0,
                 "waistRadiusMm": {"x": 0.4, "y": 1.2}, "waistZ": 0, "m2": 1},
            ],
            "optics": [
                {"kind": "ideal", "id": "a", "label": "A", "z": 40, "decentreMm": 0, "tiltDeg": 0,
                 "focalLengthMm": {"x": -25, "y": None}, "apertureMm": 25},
                {"kind": "ideal", "id": "b", "label": "B", "z": 100, "decentreMm": 0, "tiltDeg": 0,
                 "focalLengthMm": {"x": 75, "y": None}, "apertureMm": 25},
            ],
            "glasses": {},
        }
    )


def test_replace_sets_x_fields_on_a_symmetric_element():
    setup = load(GAUSSIAN_AND_IDEAL_LENS)
    assert setup.replace("lens", decentreXMm=1.0)["lens"]["decentreXMm"] == 1.0
    assert setup.replace("m1", x=0.5)["m1"]["x"] == 0.5
    with pytest.raises(KeyError, match="phaseX"):
        setup.replace("lens", phaseX=[])


def test_per_plane_radius():
    setup = load(GAUSSIAN_AND_IDEAL_LENS).replace("m1", waistRadiusMm={"x": 0.3, "y": 1.0})
    assert setup.beam_radius("m1", 0, plane="x") == pytest.approx(0.3)
    assert setup.beam_radius("m1", 0) == pytest.approx(1.0)


def test_round_at_matches_engine():
    setup = _elliptical()
    zs = setup.round_at("g")
    assert len(zs) > 0
    np.testing.assert_allclose(setup.beam_radius("g", zs, plane="x"), setup.beam_radius("g", zs, plane="y"), atol=1e-6)


def test_a_round_beam_is_one_stretch_not_points():
    setup = load(GAUSSIAN_AND_IDEAL_LENS).replace("lens", decentreMm=0.5)
    assert setup.round_at("m1").size == 0
    stretches = setup.round_stretches("m1")
    assert stretches.shape == (1, 2) and stretches[0, 0] == 0


def test_bad_plane():
    with pytest.raises(ValueError, match="plane"):
        _elliptical().beam_radius("g", 0, plane="z")
    with pytest.raises(Exception, match="plane must be"):
        _elliptical().solve([{"kind": "round", "sourceId": "g", "wavelengthNm": 780, "z": 50, "plane": "z"}], [])


def test_plot_draws_a_slit_open_in_the_plotted_plane():
    import matplotlib

    matplotlib.use("Agg")
    slit = {"kind": "aperture", "id": "s", "label": "Slit", "z": 60, "decentreMm": 0, "diameterMm": {"x": 0.5, "y": None}}
    setup = Setup({**_elliptical().to_dict(), "optics": [*_elliptical().to_dict()["optics"], slit]})
    for plane in ("y", "x"):
        setup.plot(plane=plane)
