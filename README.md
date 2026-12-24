# Weft

A local-first loom for language models. Write in a plain text buffer, see where the model was
unsure, and branch from any token. The editor is one native `<textarea>` with nothing inside it:
all colour comes from the CSS Custom Highlight API.

**Try it: https://scasella.github.io/weft-loom/**

To run it yourself:

```bash
npm install
npm run dev      # http://127.0.0.1:5173
```

It opens on a demo loom that needs no server. The demo replays tokens and probabilities recorded
from Qwen2.5-1.5B-Instruct. Where you leave the recorded paths, it switches to a small
simulation and says so.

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
| `⌥P` | Pause when the model is unsure |
| `⌥C`, `⌘\` | Compare branches, show the loom |
| `⌘K` | All commands |

Editing generated text never overwrites it. The first edit makes a working fork, scores before the edit
are kept, and text after it is marked unscored until you rescore.

Work is saved in this browser (IndexedDB). The command menu exports `.loom.json`, clean text, or a
standalone HTML viewer.

## Phones and folding phones

On a touch screen, tapping a word inspects it. Choose **Write** to type instead.

- **Narrow or upright:** the inspector rises from the bottom, and the rail slides over the text.
- **Wide, such as an open iPhone Duo:** the text takes the left half and the rail or inspector the right half, so they meet at the hinge.

Folding or unfolding keeps the line you were reading in view. Safari does not tell pages about the hinge, so Weft goes by screen size and touch alone, and half-open looks the same as flat.

On touch screens the in-tab model defaults to the smaller SmolLM2-135M, to go easier on a phone's memory.

## Two text engines

**OpaqueRange** is the primary engine. `textarea.createValueRange(start, end)` returns a range over the
textarea's value, which goes straight into a `Highlight`. No spans, sentinels or mirror are involved.

**CodeMirror 6** with mark decorations is the fallback. It loads only when used.

At startup Weft creates a real range on a detached textarea, checks its offsets, and puts it in a
`Highlight`. It does not look at the browser version. If any step fails, Weft uses CodeMirror, and
Settings says why. You can also switch engines there and benchmark both. Weft was built against Chrome 159.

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
| Move a fork threshold | 1.2 ms | 2.6 ms |
| Switch lens | 2.6 ms | 8.8 ms |
| Append a token | 2.8 ms | 1.6 ms |
| Find a token by offset | 0.10 µs | 0.09 µs |
| DOM nodes in the editor | 0 | 787 |

These are script times. Chrome's own repaint comes after: an early probe saw 60–90 ms for a lens switch
at this size, so very long documents can drop frames.

## Good to know

- Line endings are always LF. Textareas normalise CRLF, and offsets have to match.
- A character split over several tokens is shown as one token.
- Entropy is measured over the alternatives the server returns, so it is a lower estimate.
- Pausing starts at 1.6 nats and is off by default. Change it to suit your model.

## Layout

`src/loom` branching, spans and lenses · `src/engine` the two text engines · `src/providers` servers and
logprob formats · `src/state` the store · `src/components` the interface · `server` the relay
