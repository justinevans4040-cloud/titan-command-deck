# TITAN Command Deck v3

Built bundle only — `index.html` plus `assets/` JS/CSS, fonts base64-encoded in `assets-b64/` (run `python3 build_assets.py` to decode fonts into `assets/`). Editable source was not on Lenovo, Ichabod, or in Vercel; this is the Dec 14, 2026 production bundle from `C:\Users\justi\TITAN_v3_Preview`.

Live: https://titan-command-deck.vercel.app

MongoDB: `MONGODB_URI` is set as a secret environment variable in the Vercel `titan-command-deck` project (Production, Preview, Development) for the WAKE Atlas cluster. No secret is in this repo. The app code does not yet query Mongo — wiring that in is the next step.
