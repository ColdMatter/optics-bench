# Optics bench simulator

A standalone 2D optics bench simulator that runs in the browser. `npm run build` produces a single `dist/index.html` that opens from disk with no server. **[Open it in your browser](https://coldmatter.github.io/optics-bench/)**: the latest `main`, nothing to install. It was written for the CaF/Rb tweezer experiments in the ColdMatter group but has no dependency on their lab software. It is modelled on Jérôme Lodewyck's [GaussianBeam](https://gaussianbeam.sourceforge.net/), with real lenses traced surface by surface added to its Gaussian beam view ([Acknowledgements](#acknowledgements)).

![The app on its default bench: a point source at 780 and 852 nm relayed by two achromats onto a screen, with a Gaussian beam expanded by two ideal lenses upstream. Below the bench are the elements table, the selected achromat's properties, the readouts with the focal shift between the wavelengths, and the focal-shift plot.](images/app.png)

*The bench a first visit opens with. **Examples** loads the others.*

## What it does

- Places sources (point, collimated, Gaussian) and optics (catalogue lenses, Optotune focus-tunable lenses, ideal thin lenses, SLMs, apertures, screens) on an unfolded optical axis: z along the axis, y off it, light running left to right.
- Models two planes on that axis: the vertical y–z plane (the side view) and the horizontal x–z plane (the top view). Elements and their z positions are shared; sizes, powers and positions can differ between the planes. That covers elliptical and astigmatic Gaussian beams, cylindrical lenses (Thorlabs LJ, LK, ACY and AYL, or a `.zmx` file), ideal lenses with power in one plane, slits and rectangular apertures. Each plane is traced on its own as an ordinary meridional trace, which is exact as long as its rays stay in that plane.
- Traces real lenses surface by surface with Snell's law and the glass index at each wavelength, so chromatic and off-axis aberrations come from the physics. Ideal lenses are achromatic.
- Propagates Gaussian beams through the paraxial (ABCD) behaviour of the real surfaces and draws the ±w(z) envelope.
- Treats an SLM as a 1D phase profile that bends each ray by the local phase gradient.
- Reads out paraxial and best focus per wavelength, the focal shift between wavelengths, Gaussian waists and screen spot statistics.
- Reads out both planes once they differ for a source: a y and an x column per wavelength, with a row that exists in one plane only (a waist after a lens with power in x alone, say) showing "—" in the other. Under **Both planes**, a Gaussian beam gets where it is round (w_x = w_y), or "never", and its ellipticity w_min/w_max at each screen. A point or collimated source gets its astigmatic focus difference z_x − z_y, shown only when the source is on axis in both planes and nothing in its path is decentred or tilted.
- Gives the magnification from every upstream source to each screen, per wavelength. For a point source it is dy′/dy of the spot centroid: how far the spot on the screen moves per mm the source moves, signed, so negative means inverted. It works on axis, includes aberrations and distortion, and is the usual imaging magnification at an image plane. Because it follows the centroid of the traced rays, an aberrated spot's M depends on the cone the source launches. Point sources also get the object-side RMS, the spot's RMS divided by |M|: its blur referred back to the object, ignoring diffraction. For a collimated source it is the signed separation of the two edge rays on the screen over the launch width (the beam expansion; it reads "edge ray blocked" if either is clipped). For a Gaussian source it is w at the screen over w at the source.
- Shows a selected lens's effective focal length and front and back working distances at every source wavelength (the d line, 587.6 nm, if there are no sources), both paraxial and as the best focus with the clear aperture filled, in the lens's current orientation. Front is from the first vertex back to the point imaged to infinity; back is from the last vertex to the focus of collimated light.
- Solves for lens positions that meet Gaussian beam-size targets, in the y plane, the x plane or both, including **Round at z** (w_x = w_y at a given z).

It does not do:

- **Skew rays.** Each plane is traced meridionally, on its own. For a source off axis in a plane, that plane shows the tangential behaviour, and the readouts say so. Sagittal focus and the astigmatism of an off-axis point are still not computed; the two planes' z_x − z_y is shown only on axis.
- **Tilt in x, and rotation other than 0° or 90°.** Tilt is about the x axis only, so it acts in the y plane; the x plane ignores it. Tilting a lens in y also shifts its focus slightly in x (about f·θ²/(2n) for a thin lens: 0.1 mm at 3° and 1 mm at 10° for f = 100 mm), which isn't modelled. A lens can be rotated about the axis by 0° or 90° only, there are no true toroids (curved in both planes), and a Gaussian beam's ellipse stays aligned with x and y (no twisted beams).
- **Wave optics.** No interference, diffraction patterns or multi-spot SLM holograms.
- **Folded geometry.** No mirrors, beamsplitters or a top-down breadboard view.
- **Non-sequential effects** (ghosts, back-reflections), polarisation, coatings, transmission losses or tolerancing.

Gaussian readouts are marked unreliable when the beam fills more than 80 % of an element's clear aperture, or when it meets an element tilted by more than 3°.

Each lens carries the source of its prescription: a Zemax file (`zmx`) or values read off the vendor's drawing (`drawing`). Every bundled lens comes from a Zemax file. Absolute focus positions involving a `drawing` lens are labelled "approx.", because drawings round radii and thicknesses. Focal shifts are not affected and are not labelled.

## Opening it

Use the [hosted copy](https://coldmatter.github.io/optics-bench/), which is rebuilt from `main` on every push, or build it yourself (below) and open `dist/index.html` in any modern browser, by double-clicking it or from `file://`. The file is self-contained, so it can be copied anywhere. The setup is autosaved in the browser's storage, so it is still there when you reopen the page. **Save…** asks where to save the setup file and what to call it: Chrome and Edge open the system save dialog, other browsers ask for a name and download the file. **Open…** reads one back (format below).

## Exporting

- **Export image ▸ SVG** saves the bench as a vector image, framed as it is on screen (pan, zoom or **Fit** first), with rays and Gaussian beams as the **Show** toggles have them. It is always in the light theme on white, without the hover line or selection highlight. SVG stays sharp at any size and opens in Inkscape or Illustrator for editing; it is the one to use for papers and posters.
- **Export image ▸ PNG** saves the same picture at three times the on-screen resolution, for slides and chat.
- **Export tables** saves the elements table or the readouts as CSV, named after the setup file. Elements are at full precision; readouts are as displayed, units included, with one block per source and rows under a screen named "Screen: quantity". When a source's planes differ, its columns are headed "780 nm y", "780 nm x", and a **Both planes** value sits in the first of its two columns.
- **Copy**, in the Elements and Readouts headers, copies the same tables to the clipboard as Markdown.

## Controls

| On the bench | Does |
| --- | --- |
| Wheel | Zoom both axes about the cursor |
| Shift + wheel | Zoom y only |
| Drag empty space | Pan |
| Drag an element | Move it along z (hold Shift as well to snap to whole mm) |
| Alt + drag an element | Move its y / decentre, in the plane you grab it in |
| Click | Select (empty space clears the selection) |
| Ctrl + Alt + click an element (⌘ + ⌥ on a Mac) | Add it to the selection, or take it out. Works in the elements table too. Then dragging any selected element then moves them all by the same amount, keeping their spacings (Alt + drag moves their y / decentre; screens stay on axis), and Delete removes them all. The properties panel shows the last one added. A plain click on one of them selects just it |
| Shift + click another element | Add a dimension arrow from the selected element to it, labelled with the distance in z between their `z` values (vertex to vertex for lenses). Arrows are saved with the setup and follow the elements as they move |
| Click an arrow or its label, then Delete | Remove that arrow (deleting an element also removes its arrows) |
| Double-click empty space, or **Fit** | Fit everything in view |
| Hover | Shows z, y and w(z) of each Gaussian beam at the cursor (w_y and w_x once the planes differ) |
| Delete | Remove the selected elements or arrow |
| Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y | Undo / redo (⌘ on a Mac) |

**View** in the toolbar picks how the bench shows the two planes. A setup models the vertical (y) and horizontal (x) planes; until something differs between them (an elliptical beam, a cylindrical lens, a slit, anything decentred in x), both look the same.

- **Side · y**: the side view, the y plane, as the app has always drawn it.
- **Top · x**: the top view, the x plane.
- **Stacked**: the side view above the top view, on one z axis.
- **Split**: the y plane above the axis and the x plane below it, mirrored, so a beam's two widths sit face to face. It draws beams only, not rays.

In a single-plane view the other plane's beams are drawn as dashed outlines. The choice is remembered.

Every value can also be typed into the elements table or the properties panel. Editing in one place updates the others. The table's **Δz** column gives each element's distance in z from the row above it.

A size or power (a waist, M², a focal length, an aperture or diameter, a beam width or cone) is one value for both planes until you turn off its **x = y** toggle in the properties panel; then it has a y and an x value, and turning the toggle back on takes y's. Once unlinked, an ideal lens's focal length or an aperture's diameter can be `none` in one plane: no power there (an ideal cylindrical lens) or open there (a slit). Positions and directions (height, angle, decentre) always have a y and an x row, x being 0 unless set. A cylindrical lens shows the plane it is curved in and a 0°/90° rotation about the axis. An SLM's **y | x** switch picks which plane's phase terms you edit; until you edit them, x follows y's lens terms (Fresnel and even polynomial orders). The table's position column, and an ideal lens's f, edit the plane on view in **Side · y** or **Top · x**, and read "y / x" in **Stacked** and **Split**.

## Importing a lens

**Add optic ▸ Catalogue lens…** opens the bundled catalogue, which you can filter by vendor and search by part number or focal length. **Add** inserts the lens after the selected element. For a part that isn't bundled, use **Import .zmx…** and pick the vendor's Zemax file. Cylindrical lenses (Zemax's toroidal surfaces that are flat in x) import as cylinders, with a rectangular aperture where the file gives one. A file the tracer can't represent (coordinate breaks, mirrors, true toroids curved in both planes, surface types such as odd asphere) is rejected with a message naming the surface. Inch units and UTF-16 files are read normally, and curvature pickup solves are applied. If the file names a glass that isn't bundled, pick a substitute from the bundled glasses or type a constant index. The choice is saved with the setup.

### Focus-tunable lenses (Optotune)

**Add optic ▸ Optotune tunable lens…** opens the catalogue on its Optotune entries. Each is Optotune's own Zemax model, traced surface by surface like any catalogue lens (glass plates, the lens liquid, the membrane), with each material's dispersion from Optotune's glass catalogues. Only the membrane's curvature changes as the lens is driven.

| Part | Range in the model | Notes |
| --- | --- | --- |
| EL-16-40-TC-5D | −2.0 to +3.0 dpt | 16 mm aperture; Lens Driver 4 range |
| EL-16-40-TC-20D | −10.2 to +9.6 dpt | 16 mm aperture |
| EL-3-10 | −30 to +30 dpt | 3 mm aperture; both faces of its membrane move together |
| EL-3.1-10.8 | −10 to +10 dpt | 3 mm aperture |
| ML-20-37 | −19.5 to +15.7 dpt | 20 mm manually tuned lens. Optotune's model spans 35 dpt (its name says 36D), not the ±18 dpt its configurations are labelled with. |

Where a model gives a glass only by its nd and Abbe number (a Zemax model glass), its dispersion is n² = A + B/λ², fitted exactly to those two numbers. Optotune also provides models of the EL-7-20-TC and EL-12-30, but only as OpticStudio `.zos` files, an undocumented binary format; to add them, open each in OpticStudio, save it as `.zmx`, and list it in `scripts/build-optotune.ts`.

Select the lens to get a **Focus tuning** slider in its properties. It sets the paraxial power of the whole lens at 530 nm, the design wavelength of Optotune's model, by solving for the membrane curvature. Rays, Gaussian beams, the focal distances and the surface table update as you drag, and a whole drag is one undo step. You can also type an exact power. The slider spans the nominal drive range (Optotune Lens Driver 4 limits in the 5D model; the extreme configurations in the 20D model). The lens starts flat, at 0 dpt. **Flip** mounts it the other way round.

Optotune's D263T data covers 436 to 656 nm; outside that its index is extrapolated (the app warns), which affects only the flat cover and container glasses, not the lens power. The models don't include the membrane's own wavefront error or gravity sag.

### Local catalogue

In Chrome or Edge, an imported lens is also kept in a **local catalogue**: a JSON file of your own, such as `my-lenses.json`, that the app reads and writes in place. The first import offers **Open file…** or **New file…** to choose it. Put it in a synced folder to share it between computers. From then on its lenses appear at the top of the catalogue list, tagged **Local**, with any glass substitutes you chose, and **✕** removes one from the file. Re-importing a part replaces its entry. The app remembers the file; after a browser restart, **Reconnect** grants access again. Firefox and Safari can't write local files, so there an import goes only into the setup.

A local catalogue file is `{ "version": 1, "lenses": [ { "prescription": …, "substitutions": { "<glass>": { "kind": "bundled", "name": "N-SF6" } | { "kind": "index", "index": 1.72 } } } ] }`, with `prescription` as in the save file format below. `version` is `2` when the file holds a cylindrical lens or one with a rectangular aperture (`semiDiameterXMm`), so that older builds refuse it rather than read the lens as round.

## Examples

`examples/basics/` is a numbered series of small setups, each demonstrating one feature (sources, lens orientation, chromatic focus, apertures, screens, SLM terms, warnings, the solver), with something to try in each. The **Examples** menu in the app opens any of them, and `examples/README.md` describes them all.

| | |
| --- | --- |
| ![A point 2 mm off axis relayed 1:1 by two achromats to an inverted image](images/off-axis-relay.svg) | ![A collimated beam through a plano-convex lens, with the rays crossing the axis over a spread of z](images/plano-convex.svg) |
| `07-off-axis-4f-relay`: an off-axis point relayed 1:1 by two AC254-100-B, inverted | `04-plano-convex-orientation`: spherical aberration of an LA1509 at focus |
| ![A blazed SLM steering 780 and 852 nm to slightly different heights at the focal plane](images/slm-blaze.svg) | ![An SLM Fresnel lens whose outer pixels alias, blocking the rays there](images/slm-pitch-limit.svg) |
| `11-slm-blaze`: a blaze steers 852 nm further than 780 nm | `13-slm-pitch-limit`: beyond about 2.7 mm the phase aliases and rays are blocked |

## Python

`python/` is a package, `optics_bench`, that runs setups from a notebook or script with the app's own engine: `npm run build:python` bundles it into `python/optics_bench/engine.js`, which the package runs in an embedded V8 (`mini-racer`, no Node needed). Numbers are the app's to the last bit, files saved from Python open in the app and the other way round, and a setup the app would refuse is refused with the same message. Install it into a notebook's environment with

```
uv pip install "optics-bench[plot] @ git+https://github.com/ColdMatter/optics-bench#subdirectory=python"
```

or `pip install` the same. Python 3.10 or later.

```python
import numpy as np
import optics_bench as ob

setup = ob.load("examples/basics/03-gaussian-beam-and-m2.json")
lens_z = np.linspace(50, 250, 201)
radius = setup.scan("lens", "z", lens_z, lambda s: s.beam_radius("m1", 400))  # w (mm) at z = 400 mm

best = setup.replace("lens", z=lens_z[radius.argmin()])
best.plot(z_end=450)
best.save("best.json")
```

A `Setup` is immutable: `replace(id, **fields)` returns a changed copy, and `scan` is a loop over `replace`. Sources and optics are addressed by id, and fields and readouts use the file's names and units (camelCase; mm, nm, degrees). `setup["L2"]` is a copy of one element and `setup.ids` lists them. Readouts take `wavelength_nm` when a source has more than one wavelength, and `plane="x"` for the top view (the default, `"y"`, is the side view). `replace` also sets the x-plane fields an element doesn't yet carry (`x`, `angleXDeg`, `decentreXMm`, `phaseX`, a lens's `rotationDeg`), and a size or power takes `{"x": …, "y": …}`:

| Method | Gives |
| --- | --- |
| `beam_radius(source, z)`, `beam_centre(source, z)` | A Gaussian beam's 1/e² radius or centre height at z (a number, or an array like z); NaN where the beam doesn't reach. It carries on past the end of the bench. |
| `waists(source)`, `gaussian_warnings(source)` | As the readouts panel: waists after each powered optic, and `clipped`/`tilted` |
| `focus(source)` | Paraxial and best focus after the last optic of a point or collimated source |
| `focus_shift(source, min_nm, max_nm, steps)` | Paraxial focus against wavelength |
| `screen_spot(source, screen)`, `magnification(source, screen)` | Ray heights, centroid and RMS on a screen; magnification there |
| `round_at(source)`, `round_stretches(source)` | Where a Gaussian beam is round (its x and y radii equal): the z where they cross or touch, and the `(start, end)` of each stretch where they stay equal (a round beam is one stretch, its whole length); empty if it never is |
| `warnings()` | The bench's warnings |
| `solve(targets, variables)` | The app's solver: the solved setup and its residuals. Targets and variables as in `src/engine/solver.ts`, including a target's `plane` (`"x"`, `"y"` or `"both"`) and the `round` kind |
| `plot(ax=None, z_end=None, plane="y")` | The bench in Matplotlib, in one plane: optics, rays and Gaussian envelopes |

Each call validates and traces the setup afresh, about 2 ms a scan point. Tests: `cd python && uv run pytest`.

## Development

```
npm install
npm run dev     # development server
npm run build   # type-check and build dist/index.html
npm test        # unit tests
npm run e2e     # build, then smoke test
npm run check-setup -- examples/basics/01-point-source-ideal-lens.json   # print a setup's foci, waists and screen spots
npm run build:python   # rebundle the engine for the Python package (a test fails until you do)
npm run readme-images  # build, then regenerate the pictures in images/ from the examples
```

The smoke test drives the built page in Playwright's Chromium. Download that browser once with `npx playwright install chromium`.

## Glass data

`src/data/glasses.json` is generated from the CC0 [refractiveindex.info database](https://github.com/polyanskiy/refractiveindex.info-database): the optical glasses of Schott, Ohara, CDGM, Hoya, Sumita and Hikari, plus fused silica, CaF₂, ZnSe, silicon, germanium, MgF₂ (ordinary ray), PMMA and Schott's old BK7 (as N-BK7) under the names Zemax files use (`F_SILICA`, `CAF2`, `ZNSE`, `SILICON`, `GERMANIUM`, `MGF2`, `ACRYLIC`, `BK7`). Only entries with a dispersion formula (refractiveindex.info types 1–3) are used. To regenerate it:

```
git clone --depth 1 https://github.com/polyanskiy/refractiveindex.info-database
npm run glasses -- <path-to-clone>
```

## Lens catalogue

The catalogue lists about 2,900 Thorlabs lenses, sorted by part number, from three files the app reads together.

`src/data/lenses.json` holds 63 common Thorlabs parts (AC254 and AC508 achromats, Ø1″ N-BK7 plano-convex lenses), each parsed from the Zemax file on its product page. The Thorlabs focal-shift curves in `src/data/thorlabs-focal-shift/` validate the tracer against them. To regenerate both (needs Playwright with Chromium, and `pdftotext` from Poppler):

```
npm run lenses              # download into scripts/vendor-cache/, then rebuild
npm run lenses -- --offline # rebuild from the cache
```

`src/data/thorlabs-catalogue.json` holds the rest of Thorlabs' [complete Zemax catalogue](https://www.thorlabs.com/software-pages/zemax?tabName=Zemax%20Catalog): one zip holding a Zemax `.ZMF` lens catalogue. The `.ZMF` obfuscates each lens's `.zmx` text; `scripts/lib/zmf.mjs` decodes it with the scheme open-source readers use. Each lens's part number comes from its catalogue record, and its design wavelength from its `.zmx`. Parts already in `lenses.json` are left to it, because the `.ZMF` lacks some of them and has older prescriptions for others. It includes Thorlabs' cylindrical lenses (LJ, LK, ACY and AYL, from Zemax toroidal surfaces), listed with their width × height where they are rectangular; the build writes Thorlabs' focal length for each to `tests/fixtures/thorlabs-cylindrical-efl.json`, and `npm test` checks the tracer's paraxial focal length against it to 1 %. Lenses the tracer can't represent are left out: axicons (odd asphere), GRIN lenses, and those using a material missing from `glasses.json` (mostly moulding glasses such as `D-ZK3M`, plus `B270`, infrared `BAF2` and a few others). To regenerate it:

```
npm run catalogue              # download the zip into scripts/vendor-cache/, then rebuild
npm run catalogue -- --offline # rebuild from the cached zip
npm run catalogue -- path/to/zemaxcatalog.zip   # or a .ZMF
```

It prints how many lenses were left out and why, and lists each one in `scripts/vendor-cache/catalogue-skipped.txt`. Run `npm run lenses` first if both need regenerating.

`src/data/optotune.json` holds Optotune's focus-tunable lenses and the glasses they use, built from Optotune's Zemax models (free after registration at [optotune.com/software-download](https://www.optotune.com/software-download/)). Unzip them into `optotune/`, then:

```
npm run optotune              # or: npm run optotune -- path/to/folder
```

The script (`scripts/build-optotune.ts`) lists the models it reads in `MODELS`, either loose `.zmx` files or ones inside Zemax archives (`.zar`, read by `scripts/lib/zar.ts`). For each it takes the adaptive surface (the one surface whose curvature the multi-configuration editor changes), any surfaces that pick up its curvature, its curvature range, and the glasses from the `.AGF` catalogues shipped with the model (Schott and Sellmeier 1 formulas). Glasses the app already bundles are used as they are.

`src/data/extra-lenses.json` holds lenses promoted from a local catalogue, and the app lists them with the Thorlabs ones. Neither Thorlabs script touches it. To promote lenses, then rebuild and commit:

```
npm run promote-lenses -- path/to/my-lenses.json              # every lens in the file
npm run promote-lenses -- path/to/my-lenses.json XY-100 XY-200  # just these parts
```

The shared catalogue has no room for glass substitutes. A glass you replaced with a bundled glass is renamed to it in the promoted lens. A lens with a constant-index substitute, or with a non-bundled glass that has no substitute, is refused. So are Thorlabs parts, and parts already promoted unless you pass `--replace`.

## Save file format

A setup is a JSON file written by `serialiseSetup` and read by `parseSetup` (`src/engine/io.ts`). Lengths are in mm, wavelengths in nm and angles in degrees. Every number must be finite, except where `null` means none (below). `version` is the lowest that holds the setup: `1`, `2` when the file has `measurements`, or `3` when it uses the x plane (below), so that older builds refuse a file rather than silently drop what they can't read; a file with a higher version is rejected as made by a newer version. Errors name the offending path, e.g. `optics[2].focalLengthMm: expected a non-zero number`. Ids must be unique across `sources`, `optics` and `measurements` together.

| Field | Contents |
| --- | --- |
| `version` | `1`, `2` with `measurements`, or `3` with anything in the x plane |
| `sources[]` | `kind` (`point`, `collimated`, `gaussian`), `id`, `label`, `z`, `y` (mm), `wavelengthsNm` (non-empty, each > 0). `point`: `coneHalfAngleDeg` (`"fill"` or 0 to 90 exclusive), `rayCount` (integer ≥ 1). `collimated`: `widthMm` (≥ 0), `angleDeg`, `rayCount`. `gaussian`: `angleDeg`, `waistRadiusMm` (> 0), `waistZ` (mm), `m2` (≥ 1). |
| `optics[]` | Common: `kind`, `id`, `label`, `z` (mm; first vertex of a lens). Lens, ideal lens and SLM also have `decentreMm` and `tiltDeg` (\|tilt\| < 90). |
| `optics[]` lens | `kind: "lens"`, `flipped` (boolean), `prescription`: `partNumber` (non-empty), `vendor`, `source` (`zmx` or `drawing`), `sourceRef`, `surfaces[]` (at least 2), and optionally `designWavelengthNm` (> 0), the primary wavelength of its Zemax file. Optionally `tuning` for a focus-tunable lens: `surface` (index of the adaptive surface in `surfaces`, unflipped order), `curvatureRange` (`[min, max]` in 1/mm, min < max), and optionally `linked` (`[{ surface, scale }]`, surfaces whose curvature is `scale` × the adaptive one's); the adaptive surface's `curvature` is the current setting. Older builds ignore `tuning` and open the lens as fixed at that curvature. |
| lens `surfaces[]` | `curvature` (1/mm, positive = centre of curvature at +z), `conic`, `asphere` (`[A4, A6, …]`, mm^-3, mm^-5, …), `semiDiameterMm` (> 0), `thicknessToNextMm` (≥ 0), `glassAfter` (glass name, or `null` for air; `null` on the last surface). |
| `optics[]` ideal lens | `kind: "ideal"`, `focalLengthMm` (non-zero, negative allowed), `apertureMm` (diameter, > 0). |
| `optics[]` SLM | `kind: "slm"`, `apertureMm`, `pixelPitchUm`, `designWavelengthNm` (all > 0), `phase[]` of terms: `fresnel` (`focalLengthMm`, non-zero), `blaze` (`angleDeg`), `polynomial` (`coefficientsRad`, Σ a_k (y/R)^k for k = 1…, R = aperture/2), `table` (`yMm` strictly increasing, `phaseRad` of the same length, at least 2 points). |
| `optics[]` aperture | `kind: "aperture"`, `decentreMm`, `diameterMm` (> 0). |
| `optics[]` screen | `kind: "screen"` (no further fields). |
| x plane (version 3) | The fields above are the y plane (the side view). **Sizes and powers** — `coneHalfAngleDeg`, `widthMm`, `waistRadiusMm`, `waistZ`, `m2`, `focalLengthMm`, `apertureMm`, `diameterMm` — are either one value for both planes or `{ "x": …, "y": … }`, each checked like the single value. `focalLengthMm` and `diameterMm` may be `null` in one plane, meaning no power or open there (an ideal cylindrical lens, a slit), but not in both. **Positions and directions** have a separate optional x field, 0 when absent: `x` (a source's height in x), `angleXDeg`, `decentreXMm`. An SLM may have `phaseX`, its terms in x; without it x has the Fresnel terms and even polynomial orders of `phase`. `tiltDeg` is in y only. A lens may have `rotationDeg` (`90`, or absent for 0) about the axis, swapping its local x and y. |
| cylindrical lens | `prescription.cylindrical: true`: curved in the lens's local y as `surfaces[]` says, flat in its local x. A surface may have `semiDiameterXMm` (> 0), its half-width in local x for a rectangular part; `semiDiameterMm` is then the local-y half-width. |
| `measurements[]` | Optional. Dimension arrows on the bench: `id`, `a` and `b` (ids of two different sources or optics). The distance is \|z<sub>b</sub> − z<sub>a</sub>\|, so it isn't stored. |
| `glasses` | Map from glass name to `{ name, formula (1, 2, 3 or "constant" — refractiveindex.info formula number), coefficients (non-empty, wavelengths in µm), rangeUm: [min, max] }`. Lenses refer to these, or to the bundled glasses, by name. |

Example:

```json
{
  "version": 1,
  "sources": [
    { "kind": "collimated", "id": "a1b2c3d4", "label": "Beam", "z": 0, "y": 0,
      "wavelengthsNm": [780], "widthMm": 4, "angleDeg": 0, "rayCount": 11 }
  ],
  "optics": [
    { "kind": "ideal", "id": "e5f6a7b8", "label": "f = 100", "z": 50,
      "decentreMm": 0, "tiltDeg": 0, "focalLengthMm": 100, "apertureMm": 25 },
    { "kind": "screen", "id": "c9d0e1f2", "label": "Focus", "z": 150 }
  ],
  "glasses": {}
}
```

## Licence

Copyright © 2026, Imperial College London. All rights reserved.

The code is released under the [BSD 3-Clause licence](LICENSE): use, change and share it freely, including in closed-source work, as long as you keep the copyright notice and licence text, and don't use Imperial's name to endorse what you make. The Python package is under the same licence. Two parts are not covered by it:

- **`scripts/lib/zmf.mjs`** is a port of code from [rayopt](https://github.com/jordens/rayopt) and stays under rayopt's licence, the [GNU LGPL, version 3 or later](LICENSES/LGPL-3.0-or-later.txt) (which builds on the [GPL](LICENSES/GPL-3.0-or-later.txt)). It is a build script for the lens catalogue, not part of the app or the Python package.
- **Lens and glass data in `src/data/`** keep their sources' terms, not this licence: the glasses come from the CC0 refractiveindex.info database, and the lens prescriptions and focal-shift curves from Thorlabs' and asphericon's published files ([Lens catalogue](#lens-catalogue)).

## Acknowledgements

- **[GaussianBeam](https://gaussianbeam.sourceforge.net/)** by Jérôme Lodewyck (GPL v2) inspired this app: optics placed and dragged on a table-top view of one axis, the Gaussian beam drawn as its ±w(z) envelope, and lens positions solved for a target beam. No code was taken from it.
- **[rayopt](https://github.com/jordens/rayopt)** by Robert Jördens (LGPL-3.0): `scripts/lib/zmf.mjs` decodes Zemax `.ZMF` lens catalogues with a JavaScript port of rayopt's `zmf_read` and `zmf_obfuscate` (`rayopt/zemax.py`), and so stays under the LGPL ([Licence](#licence)). It is used only to build `src/data/thorlabs-catalogue.json` and is not part of the app.
- **[refractiveindex.info database](https://github.com/polyanskiy/refractiveindex.info-database)** (CC0) by Mikhail Polyanskiy: every bundled glass ([Glass data](#glass-data)).
- **Thorlabs** and **asphericon**: the bundled lens prescriptions come from their published Zemax files, and Thorlabs' focal-shift plots are used to check the tracer ([Lens catalogue](#lens-catalogue)).
