# Third-party software

The files in `site/vendor/` come from other projects and keep their own licences. They are included unchanged.

| Project | Version | Files | Licence | Source |
| --- | --- | --- | --- | --- |
| three.js | 0.187.0 | `three.core.js`, `three.module.js`, `OrbitControls.js`, `TransformControls.js`, `RoomEnvironment.js` | MIT, `three.LICENSE.txt` | https://github.com/mrdoob/three.js |
| Manifold | 3.5.5 | `manifold.js`, `manifold.wasm` | Apache 2.0, `manifold.LICENSE.txt` | https://github.com/elalish/manifold |
| occt-import-js | 0.0.23 | `occt-import-js.js`, `occt-import-js.wasm` | LGPL 2.1, `license.occt-import-js.txt` | https://github.com/kovacsv/occt-import-js |
| Open CASCADE Technology | as built into occt-import-js 0.0.23 | inside `occt-import-js.wasm` | LGPL 2.1 with the Open CASCADE exception, `license.occt.txt` | https://github.com/Open-Cascade-SAS/OCCT |
| Inter | from @fontsource-variable/inter 5.3.2 (`inter-latin-wght-normal.woff2`, renamed) | `inter.woff2` | SIL Open Font Licence 1.1, `inter.LICENSE.txt` | https://github.com/rsms/inter |

## The STEP reader (LGPL)

`occt-import-js.js` and `occt-import-js.wasm` are the unmodified files from the `dist` folder of the npm package `occt-import-js@0.0.23`. The page loads them as separate files at run time (`site/step-worker.js`), so you can swap in your own build of the library: replace the two files with ones that offer the same `ReadStepFile` call. The source code for that build is in the occt-import-js repository at version 0.0.23, which also says how it builds Open CASCADE.

The hosted copy at https://tenthdrills.netlify.app/fit/ does not carry these two files. It loads the same two files from https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/ and links both licence texts on the page.

Manifold's package has no NOTICE file, so there is none to pass on.
