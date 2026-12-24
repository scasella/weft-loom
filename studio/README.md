# Studio

Tools to build Weft's page as real objects in Blender, and to hold the live app against that render. Nothing here ships with the app.

1. `node studio/capture.mjs studio/out` writes down the page as the browser has laid it out, at both page sizes of an iPhone Duo and in both themes: tiles, controls, rail, and the letters as a picture.
2. `studio/workshop.py` builds that page in Blender, 1 unit to 1 px, and renders it with Cycles. In Blender: `import workshop; s = workshop.build(workshop.load("open-dark.json"), "dark"); workshop.render(s, "r-open-dark.png")`. Build it once more with `words=False` for the page below the controls.
3. `python3 studio/letters.py render.png plate.png studio/out/open-dark dark target.png` lays the app's own letters over the render.
4. `python3 studio/compare.py studio/out/open-dark target.png shading.png` says where app and target differ at reading size, how far the letters stand out, and how well tall words can be told from short ones.
5. `node studio/speed.mjs <built folder> <built folder>` compares download, first picture and graphics time of two builds.

The light is the app's own direction, a sun 4.2° wide, and a sky that gives 34 to 43% of full light. `calibrate()` measures every material first, so a flat piece in the open has the app's colour, and only shape, shadow and bounced light are left to compare.

## Tried and left out

`studio/surfaces.py` models the plaster and the glaze in Blender and bakes them to seamless maps of slope, occlusion and roughness. In the live shader, tuned to be as smooth as the render, they differed from the plain tile by 0.4 to 0.6 ΔE on average at reading size. That did not pay for a 30 KB download and a second drawing when it arrives. What stayed is the lesson that the old grain on the tiles was too rough.
