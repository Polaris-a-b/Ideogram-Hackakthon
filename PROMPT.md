# Build prompt: Model Studio

Paste everything below this line into the coding agent, from inside the project folder, with the Ideogram key already in `.env`.

---

## DEADLINE: demo at 8:00 pm tonight. It must look polished and work reliably on the demo path. Cut features before you cut quality.

Use subagents and run them in parallel. First write the route contract below into
CONTRACT.md, then start four subagents at once, each owning its own files:

1. API subagent (server/ideogram.js): read https://developer.ideogram.ai/llms.txt,
   then implement generate, preciseEdit, upscale and pollGeneration, with timeouts,
   retries on 429 using Retry-After, and clear error messages.
2. Server subagent (server/index.js, brands/arcteryx.json, models/, outputs/):
   Express routes, uploads, file saving, session state and history.
3. Front-end subagent (public/index.html, public/app.js, public/styles.css):
   the single screen, calling the routes in the contract. Owns the visual polish.
4. QA subagent (scripts/smoke.js, samples/): tests the others' work as it lands
   and reports each bug to the subagent that owns the file.

Route contract (all JSON unless noted, all return { imageUrl, historyId }):
- POST /api/setup/candidates   { model: "woman" | "man" }  -> { candidates: [urls] }
- POST /api/setup/choose       { model, candidateUrl }
- POST /api/session/start      { brand, model }
- POST /api/edit/hair-makeup   { hair, makeup }
- POST /api/edit/dress         multipart: images[] (max 4), sizes[]
- POST /api/edit/colour        { item, hex }
- POST /api/edit/tweak         multipart: text, optional image
- POST /api/crop               { preset }
- POST /api/video              { preset }  -> { jobId };  GET /api/video/:jobId
- POST /api/undo, POST /api/redo

No subagent edits another's files.

Polish requirements (front-end):
- Clean, premium look: generous white space, one accent colour, one typeface,
  consistent spacing, no default browser styling anywhere.
- The image is the hero: large centre stage, controls in a tidy left panel.
- Every button shows a loading state. No layout jumps when images load.
- Friendly empty states and readable error messages, never a raw error or blank screen.
- Must look right on a projector at 1920x1080 and on a laptop screen.

Testing requirements (QA):
- scripts/smoke.js runs the whole demo path against the real API with a sample product
  image: start session, hair and makeup, dress, colour, tweak, crop, download.
  It fails loudly if any step returns no image.
- Add a dev-only mock mode (IDEOGRAM_MOCK=1) that returns placeholder images, so the
  front end can be tested without waiting on the API. Label mock output clearly on screen.
- Click through the demo path in the browser and fix every console error.
- Done means the demo path runs twice in a row with no errors.

Build in this order. Finish and polish each level before starting the next:
1. Must have: house model (two candidates), hair and makeup, dress model, colour,
   tweak, download. Arc'teryx only.
2. Then: crop presets.
3. Then: video.
4. Only if time remains: upscale, before/after slider, undo and redo, recast, Gucci.

---

Build a local web app called "Model Studio" for the Ideogram Community Hackathon.
It shows products on our own house models: the same AI models are reused for every
brand, and hair and makeup change their vibe to fit each brand. The app turns product
photos into store-page model shots and short clips using the Ideogram API.

Primary brand: Arc'teryx (technical outdoor clothing). Build and test everything with
Arc'teryx first. Gucci is a bonus second brand: it should only need one extra brand file.

## Stack
- Node 20+, Express server, one static front-end page (plain HTML, CSS and JS, no framework).
- The server makes every Ideogram call. The browser must never see the API key.
- Read the key from a .env file as IDEOGRAM_API_KEY (use dotenv). Create .env.example
  and a .gitignore containing .env, node_modules and outputs. Never log or hardcode the key.
- Use multer for uploads and sharp for cropping and resizing.
- Save every generated image and video to ./outputs straight away, because Ideogram URLs expire.

## Ideogram API (read https://developer.ideogram.ai/llms.txt before writing any call)
- Base URL: https://api.ideogram.ai
- Auth header: Api-Key: <key>
- Generate: POST /v2/image/generate/ideogram-4-5 (JSON, field: prompt).
  Check the docs for an ideogram-4-6 path and prefer it if it exists.
- Precise edit: POST /v2/image/precise-edit/ideogram-4-5 (multipart).
  Fields: prompt, image (required), mask (optional), reference_images (up to four).
- Upscale: POST /v2/image/upscale/auto (check the docs for its fields).
- Image-to-video: find the exact path, model names and fields in the docs.
  Prefer Seedance 2.5 if available, otherwise Kling 4.0.
- Sync responses return the image at data[0].url.
- Async responses return generation_id. Poll GET /v2/generations/{generation_id}
  until status is completed or failed. On HTTP 429, wait for the Retry-After value.
  Video always runs async.
- At most 10 generations in progress at once, so queue requests.
- Do not guess paths or field names. If the docs disagree with this prompt, follow the docs.

## House models
The app has two house models, one woman and one man. They are invented people and are
the same across every brand. They are neutral on purpose: bare face, hair pulled back,
plain clothes, so hair and makeup edits can push them toward outdoor or luxury.

- First-run setup: for each house model, generate candidates with the house model
  prompt below, show them side by side, and let the user pick one.
- Save the chosen image in ./models (woman.png, man.png). Every session starts from it.
- A "Recast" option in a settings menu repeats the setup. It is not on the main screen.
- Never accept an uploaded face photo as a model.

## How it works
The app keeps one "current image" and a history of every step. A session starts from a
house model image. Each control sends ONE precise edit on the current image, so changes
stack without redoing earlier work. Every edit prompt names one change and ends with
what must stay the same.

Fixed rules, with no user controls for them:
- Background is always plain seamless white, like a product page.
- Lighting is chosen by the AI: soft, even studio light that suits the product.

## Screen layout
Left panel is controls, the centre is the current image, the right is a history strip.

1. Brand and model
   - Brand dropdown: Arc'teryx (default), Gucci, plus "Custom".
   - House model: Woman or Man.
   - Picking a brand selects its default hair and makeup preset.

2. Hair and makeup
   - Presets by vibe, each a pair of editable text fields (hair, makeup):
     "Technical outdoor": low ponytail, natural and slightly wind-tousled / bare-looking skin, no visible makeup
     "Luxury editorial": sleek, centre-parted, low bun / matte skin, defined brows, deep neutral lip
     "Clean athletic": high ponytail, a few loose strands / fresh dewy skin, barely-there makeup
     "Minimal everyday": hair down, natural texture / light natural makeup
   - Brand defaults: Arc'teryx uses Technical outdoor, Gucci uses Luxury editorial.
     The user can switch or edit the text.
   - For the man, presets change hair and grooming, with no visible makeup.
   - An Apply button sends one precise edit.

3. Outfit
   - Drag-and-drop zone for up to four product images (jackets, mid layers, trousers,
     footwear, packs, accessories).
   - No text description of the outfit. The images are the description.
   - An optional "real size" field per item, for example "back length 72 cm".
   - A "Dress model" button sends one precise edit with the images as reference_images.
   - When several items are dropped, layer them in a sensible order (base, mid layer, shell).

4. Adjust
   - Colour: pick an item, pick a colour with a colour picker, then Apply.
   - Tweak: a free-text box for small changes ("zip the jacket halfway", "hood up",
     "roll the sleeves"), with an optional extra image to swap one item.
   - Size: crop presets (full body, waist up, close-up) made by cropping with sharp,
     never by regenerating. Output size options: 1x, 2x upscaled, and a web-sized version.

5. Output
   - A before/after slider comparing the current image with the previous step.
   - The uploaded product image shown beside the result for a fidelity check.
   - Undo, redo, and a Download button for the image.

6. Video
   - Turns the current image into a short clip, using it as the first frame.
   - Motion preset: "Subtle movement" (breathing, slight weight shift), "Slow turn"
     (quarter turn and back), "Walk toward camera", "Detail push-in" (slow zoom on the product).
   - Length: the shortest options the API offers (aim for about 5 seconds).
   - A "Create video" button, then a player with a Download button for the MP4.
   - Keep the source image next to the player so the product can be checked against it.

## Prompts the server sends
House model (generate, used only in setup):
"Photorealistic full-body studio photo of one [woman/man], age 26 to 32.
Look: a working fashion model with an ordinary, believable face. Balanced features,
calm neutral expression, nothing exaggerated or glamorous. Slight natural asymmetry,
visible skin texture, a few freckles or small marks. Not retouched, not airbrushed.
Build: tall, lean and lightly toned, with good posture. Fit enough for outdoor and
sportswear, slim enough for tailoring.
Styling: completely bare face with no makeup. Hair pulled back into a plain low ponytail
(for the man: short and neatly combed), ears and neck visible. Plain fitted white t-shirt,
plain black trousers, bare feet. No jewellery, no tattoos, no nail polish.
Pose: standing straight, facing the camera, relaxed, arms slightly away from the body,
hands open.
Setting: plain seamless white background, soft even studio lighting, faint floor shadow.
Shot on an 85mm lens, vertical 3:4, model centred, whole body in frame."

Hair and makeup (precise edit):
"Change only the hair to [hair] and the makeup to [makeup]. Keep the face, skin tone,
body, pose, clothing, background and lighting unchanged."

Dress model (precise edit with reference_images):
"Dress the model in the items shown in the reference images. Match each item exactly:
cut, colour, seams, zips, pockets, hood, hardware and logo placement. [Real sizes if given.]
Do not redesign any item. Choose soft studio lighting that suits the products. Keep the
face, hair, makeup, pose and the plain white background unchanged."

Colour (precise edit):
"Recolor the [item] to [#hex]. Keep its shape, zips, hardware, logo and everything else unchanged."

Tweak (precise edit):
"[User's text]. Keep the model, the other items, the background and lighting unchanged."

Video (image-to-video):
"[Motion preset description]. Plain seamless white background and the same soft studio
lighting throughout. The model's face, hair, makeup and outfit stay exactly the same.
Every product keeps its exact shape, colour, pattern and hardware in every frame.
Locked-off camera unless the preset says otherwise. No morphing, no on-screen text."

## Behaviour
- Show a progress state on every button while a call runs, and a clear error if it fails.
- Video takes much longer than an image. Show elapsed time and let the user keep
  editing images while it runs. Only one video job at a time per image.
- Never describe a logo or pattern in a prompt. The reference image carries it.
- Keep each brand's settings in a JSON file under ./brands so a new brand is one new file.
  Ship arcteryx.json first. Add gucci.json only after Arc'teryx works end to end.

## Deliverables
A working app started with "npm install" then "npm start" on http://localhost:3000,
plus a short README explaining setup and the click path for a demo.
