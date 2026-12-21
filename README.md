# AI Prompt Battle Game

A real-time multiplayer online game where an Admin narrating the game projects an AI-generated image (using Gemini), and players compete to write prompts that generate an image as close as possible to the target image in 1 minute. The submissions are rated by other players and Gemini, with real-time sync via WebSockets.

---

## Folder Structure

- `/backend` - Django, Django REST Framework, Django Channels.
- `/frontend` - React + Vite, styled using modern Vanilla CSS.
- `Dockerfile` - Multi-stage container packaging both frontend and backend.
- `.github/workflows/deploy.yml` - CI/CD pipeline to deploy to Google Cloud Run.

---

## Local Setup

### 1. Backend (Django)
Ensure you have Python 3.12+ installed.

1. Navigate to `/backend`.
2. Activate the virtual environment:
   ```bash
   source venv/bin/activate
   ```
3. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
4. Set your Gemini API key (optional; defaults to mock mode if not provided):
   ```bash
   export GEMINI_API_KEY="your_api_key_here"
   ```
5. Apply migrations:
   ```bash
   python manage.py migrate
   ```
6. Start the server (using Daphne for WebSocket support):
   ```bash
   daphne -b 0.0.0.0 -p 8000 core.asgi:application
   ```

### 2. Frontend (React)
Ensure you have Node.js 18+ installed.

1. Navigate to `/frontend`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the dev server:
   ```bash
   npm run dev
   ```

Open your browser and visit:
- Admin/Player HUD: `http://localhost:5173/`

---

## Production Deployment (Google Cloud Run)

To build and run the Docker container locally or in production:

```bash
docker build -t prompt-battle .
docker run -p 8080:8080 -e GEMINI_API_KEY="your_key" prompt-battle
```
This multi-stage Docker build compiles the React bundle, embeds it into Django's static directories, collects static assets via WhiteNoise, and launches the Daphne ASGI server.

**Database:** production uses the `prompt_battle` database on the Cloud SQL instance `digitallibrary-db` (shared with the `digitallibrary` app). Without `DB_HOST` the app falls back to SQLite, which on Cloud Run is erased at every restart.

First-time setup, before the first deploy, from the repository root. This creates the database user with a random password, saves it as the GitHub secret `DB_PASSWORD`, and copies it to the clipboard so you can keep it in a password manager:

```bash
PW=$(openssl rand -hex 32) && gcloud sql users create prompt_battle --project=abiding-circle-465518-e7 --instance=digitallibrary-db --password="$PW" && printf %s "$PW" | gh secret set DB_PASSWORD && printf %s "$PW" | pbcopy; unset PW
```

After that deploy, create your `/admin/` login. Install [cloud-sql-proxy](https://cloud.google.com/sql/docs/postgres/sql-proxy) and leave it running in one terminal:

```bash
cloud-sql-proxy --gcloud-auth --port 5433 abiding-circle-465518-e7:europe-west4:digitallibrary-db
```

In another, from the repository root (it asks for the database password first):

```bash
read -s "DB_PASSWORD?Database password: " && export DB_PASSWORD && DB_HOST=127.0.0.1 DB_PORT=5433 DB_NAME=prompt_battle DB_USER=prompt_battle .venv/bin/python backend/manage.py createsuperuser; unset DB_PASSWORD
```

---

## Studio (`studio.thecityfriends.com`)

An invite-only image chat app on the same service, using Nano Banana 3 (`gemini-nano-banana-3`). Requests for a host in `STUDIO_HOSTS` go to the `backend/studio` app and the `frontend/studio.html` page; every other host gets the game.

**Approving people:** new sign-ups are inactive. In `/admin/` → Users, filter by approval, select them and run *Approve selected users*. The same page shows each person's image count and estimated spend, and lets you change their daily limit (empty means no limit). Towards the limit a 1K image counts as 1, 2K as 1.5 and 4K as 2; the numbers are in `backend/studio/catalog.py`.

**Photos:** people can add photos to a prompt. The browser shrinks them to JPEG, the server passes them to Gemini with `store=false`, and they are never saved; only how many there were is recorded. The next edit continues from the last generated image.

**Marking up:** people can pin comments to spots on a generated image, or draw on it and comment on the drawing. The browser draws the numbered marks onto a copy. The server sends Gemini the clean image and that copy, with a short instruction (`MARKUP_NOTE` in `backend/studio/services.py`) and the place of each comment in percent; the chat only shows the text and the numbered comments. Unlike photos the marked copy is stored, so the chat can show it and *Try again* keeps working; it is deleted with the chat.

**Dictation:** the microphone button uses the browser’s own speech recognition, so it costs nothing and no audio reaches our server. Chrome sends the audio to Google and Safari may send it to Apple. The button is hidden in browsers without it and in iPhone and iPad home screen apps.

**Local:** run the backend on port 8000, then open `http://localhost:5173/static/studio.html` (Vite) or, after a frontend build copied into `backend/static`, `http://studio.localhost:8000`. Without `GEMINI_API_KEY` it returns mock images.

| Variable | Default | Purpose |
| --- | --- | --- |
| `STUDIO_HOSTS` | `studio.thecityfriends.com,studio.localhost` | Hosts that serve Studio |
| `STUDIO_GS_BUCKET_NAME` | unset | Private bucket for Studio images; required in production, because the game's bucket is public |
| `STUDIO_DEFAULT_DAILY_LIMIT` | `50` | Images per person per day |

**First-time production setup:**

```bash
gcloud storage buckets create gs://thecityfriends-studio-images --project=abiding-circle-465518-e7 --location=europe-west4 --uniform-bucket-level-access --public-access-prevention
```

```bash
gcloud storage buckets add-iam-policy-binding gs://thecityfriends-studio-images --member=serviceAccount:710763785950-compute@developer.gserviceaccount.com --role=roles/storage.objectAdmin
```

```bash
gcloud beta run domain-mappings create --project=abiding-circle-465518-e7 --region=europe-west4 --service=prompt-battle --domain=studio.thecityfriends.com
```

Then add a DNS record at name.com: `CNAME`, host `studio`, value `ghs.googlehosted.com`.
