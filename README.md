# Weft

A local-first loom for language models. Write in a plain text buffer, see where the model was
unsure, and branch from any token. Words stand out of the page by how much they surprised the
model. The editor is still one native `<textarea>` with nothing inside it.

**Try it: https://scasella.github.io/weft-loom/**

To run it yourself:

```bash
npm install
npm run dev      # http://127.0.0.1:5173
```

It opens on a demo loom that needs no server. The demo replays tokens and probabilities recorded
from Qwen2.5-1.5B-Instruct. Where you leave the recorded paths, it switches to a small
simulation and says so.

## Reading the page

The page is plaster, lit from the upper left. A word the model expected lies flat. The less likely a word was,
the higher its tile stands, the longer its shadow, and the more its orange sides colour the page around it.

| Lens | What stands up |
|---|---|
| Surprise | words the model found unlikely, from 1.2 nats up |
| Fork-Finder | places where another word was nearly as likely; the most open ones stand higher |
| Provenance | words you chose or wrote, highest where the model disagreed |
| Clean | nothing |

Text the model has not scored lies in a shallow hollow, in every lens but Clean.
In the dark theme a taller word is also lighter, because shadows alone say little on a dark page.

Motion shows what changed, twice. When you switch branches, the words both share do not move. The old tiles after them
sink, then the new ones rise. The page only scrolls if the place where the branches part is out of view. When you change
the lens, every tile goes straight to its new height and colour. Both are over in a third of a second, and with reduced
motion they are there at once.

**Tilt page** (`⌥T`) shows the page from the side. That view is only for looking: click it, press Esc, or start
typing, and the page lies flat again.

**Moving light** (in Settings, off by default) is a prototype for phones: turn the phone, and the light on the tiles
moves a little, by 6° at most. The words stay still. Once the phone lies still, the light goes back to where it was and
nothing more is drawn. It stays off when the device is set to reduce motion. It is there for the feel of it, not to
make reading easier.

## Run a model in the tab

Choose **Run a real model in this tab** at the bottom of the window, then download one:

| Model | Download | |
|---|---|---|
| [SmolLM2 360M Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-360M-Instruct) | 273 MB | writes better |
| [SmolLM2 135M](https://huggingface.co/onnx-community/SmolLM2-135M-ONNX) | 117 MB | smaller, rambles more |

It runs on your graphics card through WebGPU, using transformers.js in a worker. The weights come from
huggingface.co, only when you ask, and stay in the browser until you delete them. Your text is never sent.
Every feature works, and rescoring is exact: one pass over the text, up to 8,191 tokens. On an Apple M4 Pro
the 360M model writes about 90 tokens a second.

It needs WebGPU with 16-bit support (`shader-f16`). Without that, Weft says so and the demo still works.
These are very small models: good for seeing how a loom works, not for polished prose.

## Connect a server

Start one server, then open Settings (`⌘,`), choose it, and press **Test connection**.

**llama-server** (recommended: it streams, and edits can be rescored)

```bash
brew install llama.cpp
llama-server -m /path/to/model.gguf --host 127.0.0.1 --port 8080 -c 8192 -np 4
```

`-np 4` gives four slots, so a three-branch storm runs in parallel. They share the `-c` context.

**mlx_lm.server**

```bash
python3 -m venv .venv-mlx && source .venv-mlx/bin/activate
pip install "mlx-lm==0.31.2" "mlx==0.30.6" "transformers==5.4.0"
mlx_lm.server --model mlx-community/Qwen2.5-7B-4bit --host 127.0.0.1 --port 8080
```

Weft was checked with those versions, on macOS 27.3 with Python 3.13. On that machine, the same mlx-lm
crashed at startup with `transformers` 5.13.0, and its requests failed with `mlx` 0.31.2 and 0.33.0.

| Server | Generate | Alternatives | Rescore after an edit |
|---|---|---|---|
| llama-server | streams | 20 | yes, one step per changed token |
| mlx_lm.server | bursts of up to 8 tokens | 10 | no: it cannot return prompt logprobs |
| vLLM (`:8000/v1`) | streams | 20 (start it with `--max-logprobs 20`) | yes, one `echo` request |
| Custom URL | streams | whatever it allows | if `echo` with `logprobs` really works |

llama-server and mlx were checked against live servers. vLLM and custom URLs were only checked against
mock servers. A base model suits a loom better than a chat model.

Requests go through a small relay in the dev server, so CORS flags are not needed. It answers only
this page on this machine. An API key typed in Settings lasts until the tab closes. To keep it out of the
browser, set `WEFT_API_KEY` where the relay runs. To run the built app without Vite:

```bash
npm run build && npm run relay   # http://127.0.0.1:8787
```

The published site has no relay, so there Weft calls your server directly. The server must then allow requests
from other sites, and the browser may ask before letting the page reach your local network.

## Keys

On Windows and Linux, use Ctrl for ⌘ and Alt for ⌥.

| | |
|---|---|
| `⌘↵` | Generate, or stop |
| `⌘⇧↵` | Branch from the caret |
| `⌘⇧F` | Fork the top 3 |
| `⌘I`, or hold `⌥` and hover | Inspect a token; choose an alternative to branch there |
| `⌘[` `⌘]` | Previous and next sibling |
| `⌘⇧R` | Rescore edited text |
| `⌥1` `⌥2` `⌥3` | Surprise, Forks, Provenance |
| `⌘.` | Clean view |
| `⌥T` | Tilt the page, or lay it flat |
| `⌥P` | Pause when the model is unsure |
| `⌥C`, `⌘\` | Compare branches, show the loom |
| `⌘K` | All commands |

Editing generated text never overwrites it. The first edit makes a working fork, scores before the edit
are kept, and text after it is marked unscored until you rescore.

Work is saved in this browser (IndexedDB). The command menu exports `.loom.json`, clean text, or a
standalone HTML viewer.

## Phones and folding phones

On a touch screen, tapping a word inspects it. Choose **Write** to type instead.

| iPhone Duo | Weft |
|---|---|
| Closed, like any phone | Every control is along the bottom. The inspector rises over them, and the rail slides over the text |
| Open or half open | Like a book: the text on the left, the loom, inspector and controls on the right |
| Open and upright | Like a small laptop: the text above the hinge, everything you touch below it |

With the rail open, nothing lies across the hinge. Close it and the text takes the whole screen. Folding or
unfolding keeps the line you were reading in view, also while you type. Safari does not tell pages about the hinge,
so Weft works out where it is from the size of the window, and half open looks the same as flat.

On touch screens the in-tab model defaults to the smaller SmolLM2-135M, to go easier on a phone's memory.

## Two text engines

**OpaqueRange** is the primary engine. `textarea.createValueRange(start, end)` returns a range over the
textarea's value, which goes straight into a `Highlight`. No spans, sentinels or mirror are involved.

**CodeMirror 6** with mark decorations is the fallback. It loads only when used.

At startup Weft creates a real range on a detached textarea, checks its offsets, and puts it in a
`Highlight`. It does not look at the browser version. If any step fails, Weft uses CodeMirror, and
Settings says why. You can also switch engines there and benchmark both. Weft was built against Chrome 159.

The tiles are drawn with WebGL 2 on one canvas behind the text, which stays real text: you can select it, search it
and have it read aloud. Only the words near the view are measured and drawn. In CodeMirror the canvas scrolls inside the
editor. A textarea can hold nothing, so there a CSS scroll timeline moves the canvas along with it. Without WebGL 2,
or while the browser has taken the graphics memory back, Weft paints the same lenses as colours with the CSS Custom
Highlight API.

Token geometry comes from `OpaqueRange.getClientRects()` and `caretPositionFromPoint()`. If those are
missing, a hidden copy of the text is laid out on demand and then removed.

## Tests

```bash
npm test               # unit tests
npm run test:browser   # drives the installed Google Chrome; reports go to e2e/artifacts
npm run test:webgpu    # the in-browser model on a real GPU; downloads 117 MB the first time
npm run build
```

Set `WEFT_URL` to run either browser test against a built or published copy. Each push to `main` runs the unit
tests and publishes the site (`npm run build:pages`).

With 10,000 tokens, in headless Chrome 159 on an Apple silicon Mac:

| | OpaqueRange | CodeMirror |
|---|---|---|
| Move a fork threshold | 1.2 ms | 2.7 ms |
| Switch lens | 2.8 ms | 8.8 ms |
| Append a token | 2.8 ms | 2.4 ms |
| Find a token by offset | 0.10 µs | 0.08 µs |
| DOM nodes in the editor | 0 | 518 |

These are script times. Chrome's own painting comes after. Scrolling that much text at 120 frames a second, CodeMirror
kept up. The textarea drops a few frames each time the tiles' canvas moves on, about once a screen, because Chrome then
paints all of its text again (33 ms). Moving a fork threshold also takes it a few frames, with or without the tiles.

## Good to know

- Line endings are always LF. Textareas normalise CRLF, and offsets have to match.
- A character split over several tokens is shown as one token.
- Entropy is measured over the alternatives the server returns, so it is a lower estimate.
- Pausing starts at 1.6 nats and is off by default. Change it to suit your model.

## Layout

`src/loom` branching, spans and lenses · `src/relief` the raised words · `src/engine` the two text engines · `src/providers` servers and
logprob formats · `src/state` the store · `src/components` the interface · `server` the relay
