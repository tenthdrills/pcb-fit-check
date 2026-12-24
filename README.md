# PCB Fit Check

Check that a circuit board fits its case before you order either.

Add the board as a STEP file and the case as STEP or STL. The page lines the board up in the case, checks every part against the case as solid shapes (not bounding boxes), marks each clash in red and says how many millimetres are missing.

**Use it:** https://tenthdrills.netlify.app/fit/

Everything runs in your browser. Your files are read on your own computer and are never uploaded.

## What it does

- Reads STEP (from KiCad, EasyEDA Pro, Altium, Fusion and others) and STL.
- Lines the board up by itself where it can: it matches mounting holes to posts and connectors to openings. When it is not sure, it says so and asks you to confirm or move the board.
- Lists every clash with its depth, every gap under a limit you choose (0.2 mm by default), and every part that touches the case.
- Lets you move the board by typed millimetres, small steps, quarter turns, dragging, or by matching a face on the board to a face on the case.
- Says "No clashes" only when the board is inside the case, every shape could be checked and the position is not an unconfirmed guess.

## What it cannot know

- That a part's 3D model is wrong. Check important parts against the maker's drawing.
- That a print came out oversize, or that a part cannot be slid into place past something else.
- Parts with no 3D model are missing from the STEP export, so they are not checked.

Depths are good to about 0.05 mm. Curved shapes are turned into flat facets 0.02 mm fine before they are compared.

## Run it yourself

It is a plain static site with no build step.

```
cd site
python3 -m http.server 8000
```

Then open http://localhost:8000. Any static file server works. It needs a browser with WebGL and WebAssembly.

## How it was checked

- The clash engine was compared with exact OpenCascade solids (through CadQuery) on hand-worked cases and thousands of random ones.
- Through the real page in headless Chrome, 86 board positions were compared with OpenCascade: 152 clash depths and 29 tight gaps. 85 positions agreed within 0.02 mm. One rounded corner sliding past another rounded corner read 0.38 mm where the exact answer is 0.425 mm.
- 23 runs with real makers' files went through the page without errors: 18 board-and-case pairs from 11 open hardware projects and 5 odd files. Judged by eye, the automatic line-up was right for 9 of the 18 pairs. For the other 9 (4 wrong, 5 put in the middle of the case) the page said it was a guess and asked for a check; none was wrong while it claimed to be sure.
- Tested in Chrome only so far. Reports from Firefox, Safari and phones are welcome.

## Privacy of the hosted copy

The copy at the address above differs from this code in two ways that matter for privacy. It downloads the STEP reader from the jsDelivr network the first time you add a STEP file, and when a check of your own files finishes it sends one word (clash, clear or unsure) to a counter. Nothing about your files is sent; as with any web request, the two hosts see your IP address and browser. The counter is in this code: see `count()` in `site/app.js`, which does nothing on any other address. The reader address is the one line of `site/step-worker.js` that the hosted copy changes, from `vendor/` to `https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/`. A reader from another host is used only if it matches the fingerprints in that file, so a changed copy is refused. The hosted page also has a longer title, link-preview tags and a footer.

## Licence

The code in this repository is under the MIT licence, see [LICENSE](LICENSE). The libraries in `site/vendor/` keep their own licences, listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Much of the code was written with an AI coding assistant (Claude) and checked as described above.

Something wrong, or a file that won't load? Open an issue or email tenthdrills@gmail.com.
