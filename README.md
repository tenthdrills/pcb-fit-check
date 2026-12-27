# PCB Fit Check

Check that a circuit board fits its case before you order either.

Add the board as a STEP file and the case as STEP or STL. The page lines the board up in the case, checks every part against the case as solid shapes (not bounding boxes), marks each clash in red and says how many millimetres are missing.

**Use it:** https://pcbfitcheck.com/

Everything runs in your browser. Your files are read on your own computer and are never uploaded.

## What it does

- Reads STEP (from KiCad, EasyEDA Pro, Altium, Fusion and others) and STL.
- Works with a board file alone: type in the inside size of a plain box and the board is checked in the middle of it. The page fills in the smallest box that clears the board and its parts by 1 mm.
- Lines the board up by itself where it can: it matches mounting holes to posts and connectors to openings. When it is not sure, it says so and asks you to confirm or move the board. If the two files were drawn together, one of the choices it offers is the board where the files put it.
- Lists every clash with its depth, every gap under a limit you choose (0.2 mm by default), and every part that touches the case.
- Leaves room for the plug and the start of its cable at each USB, HDMI, network (RJ45), DC barrel and 3.5 mm audio socket it recognises by name, and says when the case, another part or the next plug is in the way. You can change the plug's size, point it another way, switch it off, or add a plug to any other part.
- Lets you move the board by typed millimetres, small steps, quarter turns, dragging, or by matching a face on the board to a face on the case.
- Says "No clashes" only when the board is inside the case, every shape could be checked and the position is not an unconfirmed guess.

## What it cannot know

- That a part's 3D model is wrong. Check important parts against the maker's drawing.
- That a print came out oversize, or that a part cannot be slid into place past something else.
- Parts with no 3D model are missing from the STEP export, so they are not checked.
- What your own plug and cable look like. USB-C, Micro-USB, USB-A and USB-B plugs are drawn at the largest size the USB standard allows, the others at the size of an ordinary moulded cable. The cable runs straight for a short way: latches, and how far it can bend after that, are not checked.
- Which way a socket faces if it sits at an angle on the board, or if its name does not say what it is. Such a plug has to be added by hand, and it can only point along the board's own axes.
- Whether two boards hit each other. It checks one board against the case at a time.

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
- The plug check was compared with hand-worked cases. On 18 connector models from the KiCad library it found the mouth and direction of all 17 sockets of the kinds above, and left the one JST header alone.
- 23 runs with real makers' files went through the page without errors: 18 board-and-case pairs from 11 open hardware projects and 5 odd files. Judged by eye, the automatic line-up was right for 9 of the 18 pairs. For the other 9 (4 wrong, 5 put in the middle of the case) the page said it was a guess and asked for a check; none was wrong while it claimed to be sure.
- Tested in Chrome only so far. Reports from Firefox, Safari and phones are welcome.

## Privacy of the hosted copy

The copy at pcbfitcheck.com is the `site/` folder of this repository, unchanged. GitHub Pages publishes it on every push to `main` (see `.github/workflows/pages.yml`), and everything it loads comes from that one address.

When a check of your own files finishes there, the page sends one word (clash, clear or unsure; a blocked plug counts as a clash) to a small counter at tally.pcbfitcheck.com. That is a Cloudflare Worker whose code is in `counter/`: it adds one to that day's total for that word and stores nothing else. Nothing about your files is sent. As with any web request, GitHub and Cloudflare see your IP address and browser. The counter is `count()` in `site/app.js`, and it does nothing on any other address, so a copy you run yourself sends nothing at all. The full notice is in `site/privacy.html`.

## Licence

The code in this repository is under the MIT licence, see [LICENSE](LICENSE). The libraries in `site/vendor/` keep their own licences, listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Much of the code was written with an AI coding assistant (Claude) and checked as described above.

Something wrong, or a file that won't load? Open an issue or email hello@pcbfitcheck.com.
