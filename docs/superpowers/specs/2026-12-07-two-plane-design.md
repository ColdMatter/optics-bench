# Two planes: x and y

## Intent

The bench models one plane, y–z. Some of our beams and optics differ between the horizontal
and vertical planes: elliptical and astigmatic diode beams, cylindrical lenses, slits,
rectangular SLMs. We want to model the x–z plane alongside the y–z plane on the same bench.
We want to see both, read where the beam is round, and have the solver place lenses so that
it ends up round at a given point.

## Goals

- One setup holds both planes. Elements and their z positions are shared. Only the values
  that can really differ between the planes get a second value.
- Real cylindrical catalogue lenses: the 731 Thorlabs LJ, LK, ACY and AYL parts that the
  catalogue build skips today, and the same parts imported from `.zmx`.
- Elliptical and astigmatic Gaussian sources.
- Slits: an aperture with a different width in each plane, or open in one.
- Three bench layouts, chosen with a **View** control: one plane at a time, both stacked,
  and split at the axis.
- Readouts for both planes, with where the beam is round and how elliptical it is.
- Solver targets per plane, plus a target that the beam is round at a given z.

## Non-goals

- **Tilt in x.** Tilt stays as it is, in the y plane only. The x plane ignores it.
  Tilting a lens in y also shifts its focus slightly in x (thin lens: about f·θ²/(2n), so
  0.1 mm at 3° and 1 mm at 10° for f = 100 mm). That cross effect is not modelled.
- Rotation about the optical axis other than 0° or 90°, true toroids (curved in both
  planes), and general astigmatic (twisted) Gaussian beams.
- 3D or skew-ray tracing, spot diagrams, mirrors and folded paths.

## Anti-goals

The feature fails, even if it works, if:

- Any existing setup's y plane, in **Side · y**, looks, behaves or traces any differently
  from today.
- A symmetric setup (see Projection) gets noticeably slower to drag, or shows anything extra
  for an x plane that is identical to y.
- A file means something different in another build. In particular, no build may ever read
  a cylindrical lens as a spherical one without a warning.

## Approaches

| | Approach | Verdict |
| --- | --- | --- |
| A | Two independent setups, one per plane, with a switch between them. This was the starting idea. | Rejected. Moving or adding an element in one copy doesn't change the other, so the copies drift apart. |
| B | One setup with per-plane values. Each plane is **projected** to an ordinary single-plane `Setup`, which the existing engine traces unchanged. | **Chosen.** It is exact in each plane for everything in scope, adds almost no new physics, and keeps the engine's tested code paths. |
| C | Full 3D tracing, as rayopt does: vector rays, 3D placement, and a 2×2 complex q matrix for Gaussian beams. | Not now. It means rewriting most of `src/engine/`, and porting rayopt would bring LGPL code into the BSD-licensed app. It is the route if tilt in x or rotated cylindrical lenses are ever needed. rayopt has no cylindrical surfaces either: its Zemax reader ignores TYPE TOROIDAL and would read an LJ lens as a spherical one. |

## Design (decided)

### Per-plane values

Each element is still one entry, with one id, label, z and kind. There are two kinds of
per-plane field.

**Sizes and powers, which can be linked.** A single number means x = y (linked), and
`{ "x": …, "y": … }` means unlinked.

| Element | Linkable fields |
| --- | --- |
| Point | `coneHalfAngleDeg` |
| Collimated | `widthMm` |
| Gaussian | `waistRadiusMm`, `waistZ`, `m2` (elliptical: different waists; astigmatic: different `waistZ`) |
| Ideal lens | `focalLengthMm`, which may be `null` in one plane (no power there, so it acts as an ideal cylindrical lens). `apertureMm` (rectangular). |
| SLM | `apertureMm` (rectangular) |
| Aperture | `diameterMm`, which may be `null` in one plane (open there, a slit). At least one plane must be finite. |

**Positions and directions, which are never linked.** Each plane has its own value:

- The existing field keeps the y value.
- A new x field holds the x value, defaulting to 0.
- A source at `y: 2` stays 2 mm off axis in y and on axis in x, not on a diagonal.

| Element | Fields (y / x) |
| --- | --- |
| All sources | `y` / `x`, and `angleDeg` / an x angle where it exists |
| Lens, ideal lens, SLM, aperture | `decentreMm` / an x decentre |
| SLM | `phase` / an x term list |

When an old file is read, the SLM's x term list gets its `fresnel` terms and the even
orders of its `polynomial` terms. Those terms are a lens in both planes. `blaze`, odd
polynomial orders and `table` terms stay in y only.

The following stay shared: wavelengths, `rayCount`, `kind`, `label`, `z`, the lens
prescription, `flipped`, `pixelPitchUm`, `designWavelengthNm` and `tiltDeg`. `tiltDeg`
applies in y only.

### Cylindrical lenses

- The prescription gains a flag saying it is cylindrical: curved in its local y and flat in
  its local x. Surfaces gain an optional x half-width for rectangular parts. Today's
  `semiDiameterMm` stays the y half-width.
- The placed lens gains a rotation of 0° or 90° about the axis. At 0° the curved plane is
  the bench's y plane (side view). At 90° it is the bench's x plane (top view), and the x
  and y half-widths swap.
- Spherical lenses behave identically in both planes. A rotation is allowed but changes
  nothing except a rectangular aperture.

### Projection (engine)

`projectToPlane(setup, 'x' | 'y'): Setup`, or similar, returns an ordinary single-plane
`Setup` with the same ids. `traceSetup`, `traceGaussians`, the focus code and the solver
then run on each projection unchanged.

- A per-plane field takes that plane's value.
- A cylindrical lens in its flat plane becomes the same lens with curvature, conic and
  asphere zeroed: a glass plate. In its curved plane it is its prescription as it stands.
  Each plane gets that plane's half-widths.
- In the x plane, `tiltDeg` is 0.
- An ideal lens with no power in a plane stays an element with the same id. It clips at its
  aperture and has no power, and it does not count as a powered optic, so no waist is
  recorded after it in that plane.
- An open aperture in a plane never blocks there.
- A projection is internal and may use values `parseSetup` refuses (an infinite diameter,
  say). It is never saved.
- **Speed:** a setup is symmetric when its two projections would be identical. That means
  nothing unlinked, no cylindrical lens, no rectangular aperture, and every position,
  direction and tilt zero apart from z, with SLM term lists equal in both planes. For a
  symmetric setup, trace one projection and reuse it for both planes. Any tilt or off-axis
  value makes the planes genuinely differ, so both are traced. A full two-plane trace roughly doubles the cost, from about 1.1 ms to 2.3 ms on
  the benchmark in `tests/performance.test.ts`, inside its 8 ms budget. That test gains a
  two-plane case.

### Zemax import and the catalogue

`parseZmx` accepts `TYPE TOROIDAL` when the surface is a cylinder:

| Zemax field | Meaning | Mapping |
| --- | --- | --- |
| `CURV` | Curvature in the YZ plane | `curvature` |
| `CONI` | Conic in YZ | `conic` |
| `PARM 1` | Radius of rotation; 0 means infinite, i.e. flat in x | Must be 0, otherwise reject as a true toroid |
| `PARM 2…8` | Coefficients of y², y⁴ … y¹⁴ | `PARM 2` must be 0 (rejected as the even asphere's r² term is today). `PARM 3…8` → `asphere = [A4 … A14]`, scaled for units as now. |
| `XDAT 1` | Number of Zernike terms | Must be 0, otherwise reject |
| `SQAP x y …` | Rectangular aperture half-widths | x and y half-widths (otherwise `DIAM` for both) |

A lens is cylindrical when its toroidal surfaces are all cylinders curved in the same plane.
Its STANDARD plane surfaces (as in AYL) are flat in both planes and so fit either way. A
lens that mixes a toroidal curved surface with a spherical curved surface is rejected.

The parameter order is inferred from the data: `XDAT 1 0` and `XDAT 2 100` fit Zemax's
Zernike extra data, and the AYL coefficients are physically sensible only as y⁴ onwards.
The catalogue build confirms it for every part, as follows:

- **Focal length:** the paraxial focal length in the curved plane, at the design
  wavelength, must match the EFL stored in the part's `.ZMF` record. Fail the build loudly
  on a mismatch.
- **Asphere mapping:** each AYL part must focus a collimated beam on axis at its design
  wavelength with a small best-focus RMS. A wrong index mapping makes this enormous.

`npm run catalogue` stops skipping these parts. `thorlabs-catalogue.json` grows by about
25 %. The catalogue browser shows cylindrical parts as such, and its focal-length column
means the curved plane.

### File formats

- **Setups:**
  - `serialiseSetup` writes the lowest version that can hold the setup, as it does for
    `measurements`.
  - A setup with any unlinked value, a cylindrical lens, a non-zero rotation or a
    rectangular aperture is written as a new version, 3.
  - Round setups keep version 1 or 2, so older builds still open them.
  - Version 3 may hold `measurements` too.
  - `parseSetup` reads 1, 2 and 3.
  - In an old file, sizes and powers are linked (x = y), and x positions, directions and
    decentres are 0. SLM terms are split as under Per-plane values.
- **Local catalogue (`my-lenses.json`):** bumped by the same rule when it holds a
  cylindrical lens. That way an older build refuses it rather than reading a cylindrical
  lens as spherical. `promote-lenses` and `extra-lenses.json` accept cylindrical lenses.
- The README's "Save file format" and "Local catalogue" sections are updated with the format.

### Bench

- **View** offers **Side · y**, **Top · x**, **Stacked** and **Split**. The choice is a view
  setting, like pan and zoom, not part of the setup. It is remembered across reloads.
- **Side · y / Top · x:**
  - One plane, as today, with that plane's rays and beams.
  - The other plane's Gaussian envelope is drawn as a dashed outline.
  - Elements are drawn as they are in that plane: a cylindrical lens in its flat plane as a
    plate, and an ideal lens with no power in that plane without its arrowheads.
  - The scale bar says y or x.
- **Stacked:**
  - Two strips, y above x, on one shared z axis.
  - Pan, z zoom and drags apply to both. Each strip zooms its own transverse axis.
  - **Fit** fits both.
- **Split:**
  - One strip with +y above the axis and +x below it, mirrored.
  - Gaussian envelopes only, because rays that cross the axis would read wrongly. The
    **Rays** toggle is disabled there and says why.
- **Editing on the bench:**
  - Alt + drag edits the decentre of the plane dragged in. If it is linked, that edits both.
  - Hover shows w in each plane.
- **Export image** exports the current layout.

### Properties, table and editing

- Each per-plane field shows one value with an **x = y** link, on by default. Unlinking it
  reveals x and y values, both starting from the current value. Relinking takes y.
- A cylindrical lens shows its curved plane and a 0°/90° rotation control.
- An ideal lens's focal length and an aperture's diameter accept "none" in one plane once
  unlinked.
- The elements table's y/decentre column shows the current plane's value in a single-plane
  view, and "y / x" in Stacked and Split.

### Readouts

- Per source, the existing readouts get an x and a y column wherever the planes differ.
  When the planes are the same, the columns are as today.
- **Gaussian beams:**
  - Waists per plane. They are paired by the optic they follow; a waist that exists in only
    one plane shows "—" in the other.
  - The z positions where the beam is round (w_x = w_y). Within each segment between
    elements w² is quadratic in z in each plane, and the projections share segment
    boundaries, so this is closed form per segment.
  - The ellipticity w_min/w_max at each screen.
- **Point and collimated sources:**
  - Paraxial and best focus per plane.
  - The astigmatic focus difference, z_x − z_y. It is shown only when the source is on axis
    in both planes and no optic in its path is decentred or tilted. Then each plane's fan
    stays in its plane and the split is exact.
  - When the source is off axis, a plane's readouts carry the existing "tangential" note,
    and z_x − z_y is hidden. An off-axis point's real astigmatism needs skew rays. Splitting
    the planes would give the tangential focus minus an on-axis focus, which is neither the
    sagittal focus nor the astigmatism.
  - Screen spots per plane.
- **Export tables** and **Copy** carry both planes.
- `npm run check-setup` prints both planes when they differ.

### Solver

- Every existing target gains a plane: x, y or both. "Both" adds one residual per plane.
  Old targets mean y.
- A new **round at z** target has the residual (w_x − w_y)/((w_x + w_y)/2), with a relative
  tolerance of 1e-3.
- Variables stay z positions, shared by both planes.
- Each evaluation projects once per plane.
- The overlap penalty is unchanged.

### Python

- Readouts take `plane="y"` (default) or `"x"`.
- `plot` takes `plane=` for a single plane.
- `replace` accepts per-plane values as `{"x": …, "y": …}`.
- Solver targets take `plane` and the new round-at-z kind.
- Rebuild the bundle with `npm run build:python`. Update the README's Python table.

### README and examples

- Update "What it does" and "It does not do":
  - the two planes;
  - each plane traced on its own, exact when rays stay in their plane;
  - an off-axis source showing tangential behaviour in its plane, while sagittal focus and
    astigmatism off axis are still not computed;
  - tilt in y only, with the size of the error;
  - rotation of 0° or 90° only.
- Add one example to `examples/basics/`: an elliptical, astigmatic diode beam made round by
  an LK/LJ cylindrical pair, then focused. Use the `create-optics-setup` skill. Add its
  entry to `examples/README.md`.

## Constraints

- The engine stays free of DOM code. Units: mm, nm and degrees in setups. UK English in the
  UI and docs.
- Never mutate a `Setup`. Projections are new objects. Cache them by setup identity, as
  `app.results()` already does.
- After the engine changes, rebuild `python/optics_bench/engine.js` and commit it.

## Tests

Selective, in each module's existing test file:

- **`zmx`:** one real LJ file and one AYL file (as fixtures) parse to the right curvature,
  asphere and half-widths. A true toroid and a non-zero `XDAT 1` are rejected.
- **Projection:**
  - A cylindrical lens in its flat plane behaves as a plate: it shifts focus by the plate
    amount and adds no power.
  - At 90° rotation, the planes swap.
  - A symmetric setup's two projections are identical, and it is traced once.
  - An old file with an off-axis source, a decentred lens or a blaze SLM is on axis, and
    unsteered, in x.
  - An old file's y projection equals the setup as today's engine reads it.
- **Gaussian / readouts:**
  - Round-at-z matches brute-force sampling of w_x − w_y.
  - A circularising cylindrical telescope makes an elliptical beam round.
- **Solver:** a round-at-z target converges on the example setup, moving one cylindrical
  lens.
- **`io`:** v1 and v2 files read as round, and per-plane values round-trip. The lowest
  version is written. An older-version reader refuses v3, and refuses a local catalogue
  holding a cylindrical lens.
- **Catalogue build:** the focal-length and AYL checks above run as part of the build.
- **Performance:** a two-plane case stays inside the existing 8 ms budget.

## Left to the builder

- Type and function names.
- How per-plane values are represented in memory (as long as the file form is as above).
- The exact field and flag names for the cylindrical prescription and the rotation.
- The look of the link control and View control, the readout wording and the CSV layout.
- The order of work.
