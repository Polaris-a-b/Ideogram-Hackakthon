# House Model Studio — Route & Module Contract

Demo: 8:00 pm tonight. Polished and reliable on the demo path beats features.
Cut features before quality.

## Project basics

- Node 26, ESM (`"type": "module"`). Deps already installed: `express@4`, `multer@1`, `dotenv`, `sharp`.
  Do not add other dependencies. Use global `fetch`, `FormData`, `Blob`.
- `npm start` → `node server/index.js` on `PORT` (default **3000**). `npm run mock` sets `IDEOGRAM_MOCK=1`.
- API key: `IDEOGRAM_API_KEY` in `.env` (loaded with `import 'dotenv/config'` in server/index.js). Never log it.
- Never commit `.env`. The repo is public.

## File ownership (no one edits another owner's files)

| Owner | Files |
|---|---|
| API | `server/ideogram.js` |
| Server | `server/index.js`, `server/*.js` other than ideogram.js, `brands/arcteryx.json`, `models/`, `outputs/` |
| Front end | `public/index.html`, `public/app.js`, `public/styles.css`, other `public/*` assets |
| QA | `scripts/smoke.js`, `scripts/*`, `samples/` |

`CONTRACT.md` and `package.json` belong to the lead. Ask the lead for changes.

## `server/ideogram.js` module interface (API owner implements, Server owner calls)

All functions are `async` and resolve to **`{ images: [{ buffer: Buffer, mimeType: 'image/png' }] }`**.
Images are always downloaded into buffers here (Ideogram URLs expire) and converted to PNG.
Image inputs are `Buffer`s (PNG or JPEG).

```js
export const isMock: boolean                    // true when process.env.IDEOGRAM_MOCK === '1'
export async function generate({ prompt, aspectRatio = '2x3', numImages = 1, referenceImages = [], characterReferenceImages = [], negativePrompt })
export async function preciseEdit({ image, prompt, referenceImages = [], mask })   // edit `image`, keep identity/pose/background
export async function upscale({ image, prompt })
export async function pollGeneration(id)        // for async jobs, if the API has them; else throw IdeogramError 'not_supported'
export class IdeogramError extends Error { status; code; retryable; userMessage }
```

- `userMessage` is a short, friendly sentence safe to show on screen ("Ideogram is busy, try again in a moment.").
- Timeouts: 90 s per request. Retry 429 and 5xx up to 3 times, honouring `Retry-After`.
- **Mock mode** (`IDEOGRAM_MOCK=1`): no network calls. Return PNG placeholders 832×1248 rendered with `sharp`
  from SVG, clearly labelled **"MOCK"** with the operation name and a short prompt excerpt, after ~700 ms delay.
  `generate` with `numImages: 2` returns 2 visibly different placeholders.

## HTTP routes (Server owner implements, Front end and QA call)

All JSON unless noted. Image URLs are root-relative paths served statically (e.g. `/outputs/abc.png`).

**Success** for every image-producing route:
`{ imageUrl, historyId, label, canUndo, canRedo }`

**Errors** for every route: HTTP 4xx/5xx with
`{ error: { code, message } }` — `message` is a friendly sentence fit to show on screen, never a stack trace.
Codes: `bad_request`, `no_session`, `no_house_model`, `busy` (409, another edit in flight), `ideogram_error`, `not_supported` (501), `not_found` (404, unknown route), `import_failed` (502, product page blocked or unreachable), `internal`.

**Mock storage:** with `IDEOGRAM_MOCK=1` the server reads and writes only `models/mock/` and `outputs/mock/`
(including `outputs/mock/session.json`), so mock runs never touch the live house model or session.

| Route | Body | Response |
|---|---|---|
| `GET /api/status` | — | `{ mock: boolean, features: { crop: true, video: boolean, undo: boolean, upscale: boolean } }` |
| `GET /api/brands` | — | `{ brands: [{ id, name, domains, scenes: [{ id, name, description }], adIdeas: [{ label, text }] }] }` — `arcteryx` and `gucci` |
| `GET /api/models` | — | `{ models: { woman: url \| null, man: url \| null } }` — chosen house models |
| `GET /api/session` | — | `{ session: null }` or `{ session: { brand, model, imageUrl, historyId, label, canUndo, canRedo, history: [{ historyId, imageUrl, label }] } }` |
| `POST /api/setup/candidates` | `{ model: "woman" \| "man" }` | `{ candidates: [url, url] }` (two house-model candidates) |
| `POST /api/setup/choose` | `{ model, candidateUrl }` | `{ imageUrl }` — saves as `models/<model>.png` |
| `POST /api/session/start` | `{ brand, model }` | image response (history step 1 = the house model) |
| `POST /api/edit/hair-makeup` | `{ hair, makeup }` (free text) | image response |
| `POST /api/edit/dress` | multipart: `images[]` (1–4 product photos), `sizes[]` (same order, e.g. `"M"`) | image response |
| `POST /api/edit/colour` | `{ item, hex }` e.g. `{ "item": "jacket", "hex": "#1F6F5C" }` | image response |
| `POST /api/edit/tweak` | multipart: `text`, optional `image` | image response |
| `POST /api/crop` | `{ preset }` one of `square` (1:1), `portrait` (4:5), `story` (9:16), `landscape` (16:9) | image response (local crop with sharp, attention strategy) |
| `POST /api/product/import` | `{ url }` — a product page URL (or a direct image URL) | `{ title, images: [url], brand }` — `brand` is the matching brand id from the page host (each brand lists `domains`) or null; up to 4 product photos downloaded to `outputs/uploads/` (served locally). The front end adds them to the Dress tray as if dropped; dress is unchanged. Friendly 400/502 if the page has no usable images or blocks us. |
| `POST /api/edit/scene` | JSON `{ scene?, description?, framing?, headline? }`, or multipart with the same fields plus an optional `reference` image file — at least one of `scene` (a scene id of the session brand), `description` (free-text creative brief, ≤ 500 chars) or `reference`. `framing`: `detail` \| `bust` \| `waist` (default) \| `full` \| `reference` (only with a reference image: match its framing). `headline` optional, ≤ 60 chars | image response — re-composes the current dressed image into a campaign photo following the brief, the reference image (style and composition only: never its clothing, person, logos or text), brand ad style and framing, with product references for fidelity; label `Ad: <scene name or Custom> · <framing>` plus ` · ref` when a reference was used. 400 `bad_request` when nothing is given or a field is invalid |
| `POST /api/edit/detail` | `{ box: { x, y, w, h }, text? }` — box as 0–1 fractions of the current image; `text` optionally names the detail, e.g. "NORTHLINE wordmark" | image response, label `Fix details`. Only the box area changes: cropped with padding, upscaled to ~1024 px, precise-edited at quality high with a mask plus up to 3 product refs, pasted back with a 6 px feather. Errors: `bad_request`, `no_session`, `busy` (409), `ideogram_error`. Owner: server/detail.js + public/detail.js (Fix details session). |
| `POST /api/tryon` | multipart `photo` | camera try-on of the current outfit on the shopper's photo (not added to history). Owner: Virtual try-on session. |
| `GET /api/download` | — | current image as attachment `house-model-<historyId>.png` |
| `POST /api/video` | `{ preset }` | `{ jobId }` — **Level 3**; return 501 `not_supported` unless implemented |
| `GET /api/video/:jobId` | — | `{ status, videoUrl? }` — Level 3 |
| `POST /api/undo`, `POST /api/redo` | — | image response — Level 4 |

Static: `/` → `public/`, `/outputs/*` → `outputs/`, `/models/*` → `models/`.

### Session semantics
- One in-memory session (single-user demo), also written to `outputs/session.json` so a server restart keeps it.
- History is a list of steps with a pointer. Each edit applies to the **current** image and appends a step
  (dropping any redo steps). Undo/redo move the pointer.
- Only one Ideogram call at a time: a second edit while one is running returns 409 `busy`.
- House models persist in `models/woman.png` / `models/man.png`, so setup is done once before the demo.

## Demo path (what QA tests, in order)
1. (once) candidates → choose for `woman`
2. session/start `{ brand: "arcteryx", model: "woman" }`
3. hair-makeup → 4. dress (sample product image) → 5. colour → 6. tweak → 7. **scene (ad photo)** → 8. crop `portrait` → 9. download

## Build levels
1. Must have: house model (two candidates), hair & makeup, dress, colour, tweak, download. Arc'teryx only.
2. Crop presets. 3. Video. 4. Only if time remains: upscale, before/after slider, undo/redo, recast, Gucci.
