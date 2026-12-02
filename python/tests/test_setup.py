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
