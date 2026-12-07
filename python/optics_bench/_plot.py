from functools import cache

import numpy as np

from . import _engine

LABEL_ROW_PT = 10


@cache
def _colour(wavelength_nm: float) -> str:
    return _engine.call("wavelengthColour", wavelength_nm)


def _label_rows(centres: list[float], span: float) -> list[int]:
    """A row per label, moving a label up a row while it would sit on one already placed in that row."""
    placed: list[tuple[float, int]] = []
    rows = []
    for z in centres:
        row = 0
        while any(r == row and abs(z - other) < 0.06 * span for other, r in placed):
            row += 1
        placed.append((z, row))
        rows.append(row)
    return rows


def plot(setup, ax=None, *, rays, beams, labels, z_end, plane="y"):
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    if ax is None:
        _, ax = plt.subplots(figsize=(10, 4))
    drawing = setup._call("drawing", z_end, plane)

    for o in drawing["optics"]:
        z0, z1, half, centre = o["zStart"], o["zEnd"], o["halfHeightMm"], o["centreMm"]
        if o["kind"] == "lens":
            ax.add_patch(Rectangle((z0, centre - half), z1 - z0, 2 * half, color="0.75", zorder=1))
        elif o["kind"] == "aperture" and half is None:
            # Open in this plane (a slit seen along its length; its infinite width arrives as null): a short tick.
            ax.plot([z0], [centre], marker="|", markersize=12, mew=1.25, color="0.2", zorder=3)
        elif o["kind"] == "aperture":
            for edge, end in ((centre + half, centre + 2 * half), (centre - half, centre - 2 * half)):
                ax.plot([z0, z0], [edge, end], color="0.2", lw=2.5, zorder=3)
        elif o["kind"] == "screen":
            ax.axvline(z0, color="0.4", ls="--", lw=1, zorder=1)
        else:
            ax.plot([z0, z0], [centre - half, centre + half], color="0.3", lw=2 if o["kind"] == "slm" else 1, zorder=3)

    if rays:
        for r in drawing["rays"]:
            z, y = np.array(r["points"]).T
            ax.plot(z, y, color=_colour(r["wavelengthNm"]), lw=0.6, alpha=0.8, zorder=2)

    if beams:
        for b in drawing["beams"]:
            z = np.array(b["zMm"])
            c = np.array([np.nan if v is None else v for v in b["centreMm"]])
            w = np.array([np.nan if v is None else v for v in b["radiusMm"]])
            colour = _colour(b["wavelengthNm"])
            ax.fill_between(z, c - w, c + w, color=colour, alpha=0.25, lw=0, zorder=2)
            ax.plot(z, c, color=colour, lw=0.8, zorder=2)

    if labels and drawing["optics"]:
        optics = sorted(drawing["optics"], key=lambda o: o["zStart"])
        centres = [(o["zStart"] + o["zEnd"]) / 2 for o in optics]
        left, right = ax.get_xlim()
        for o, z, row in zip(optics, centres, _label_rows(centres, right - left)):
            ax.annotate(
                o["label"],
                (z, 1),
                xycoords=("data", "axes fraction"),
                xytext=(0, 2 + row * LABEL_ROW_PT),
                textcoords="offset points",
                ha="center",
                va="bottom",
                fontsize=8,
            )

    ax.set_xlabel("z (mm)")
    ax.set_ylabel(f"{plane} (mm)")
    return ax
