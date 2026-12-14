#!/usr/bin/env bash
# Puts the lab on Google Cloud Run: a public HTTPS link that VOICE (voice-sim.org) can embed.
# Run it in Google Cloud Shell, from the folder with the lab's code:   bash deploy/cloud-run.sh
#
# It asks for the keys (paste them from the .env on your Mac); they go straight into the service's settings and
# are never written to a file. Recordings go to a private storage bucket in the same project. Run it again to
# update the service with new code: the keys and the access key are kept unless you type new ones.
set -euo pipefail

PROJECT="${PROJECT:-voice-avatar-research}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-vovipa}"
BUCKET="${BUCKET:-${PROJECT}-vovipa-recordings}"
EMBED_ORIGINS="${EMBED_ORIGINS:-https://www.voice-sim.org https://voice-sim.org}"

echo "== Project ${PROJECT}, region ${REGION}, service ${SERVICE}"
gcloud config set project "$PROJECT" >/dev/null
echo "== Turning on the services it needs (Cloud Run, Cloud Build, Artifact Registry, Vertex AI)…"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com aiplatform.googleapis.com storage.googleapis.com \
  || echo "   (could not turn them on from this account: fine if the project owner already did; continuing)"

NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
SA="${NUMBER}-compute@developer.gserviceaccount.com" # the account the service runs as
# BUCKET=none: no bucket; recordings and the class stay inside the running service and are lost when it restarts
if [ "$BUCKET" != "none" ]; then
  echo "== Recordings bucket gs://${BUCKET} (private)"
  if ! gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
    if ! gcloud storage buckets create "gs://${BUCKET}" --location="$REGION" --uniform-bucket-level-access --public-access-prevention; then
      echo "   (could not create the bucket from this account: recordings will stay inside the service instead)"
      BUCKET=none
    fi
  fi
fi
if [ "$BUCKET" != "none" ]; then
  gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:${SA}" --role=roles/storage.objectAdmin >/dev/null \
    || echo "   (could not let the service write to the bucket: ask the project owner for Storage Admin on gs://${BUCKET})"
fi

# settings already on the service (a re-deploy keeps them); empty on the first deploy
current() {
  local json
  json="$(gcloud run services describe "$SERVICE" --region "$REGION" --format=json 2>/dev/null || true)"
  printf '%s' "$json" | python3 -c 'import json, sys
try:
    env = json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0].get("env", [])
    print(next((e.get("value", "") for e in env if e["name"] == sys.argv[1]), ""))
except Exception:
    print("")' "$1"
}

echo
echo "== Keys (paste each from your Mac's .env, then Enter; nothing is shown or saved to a file)"
read -rsp "VIDU_API_KEY: " VIDU_API_KEY; echo
read -rsp "GOOGLE_CLOUD_API_KEY (or just Enter: the service then signs in to Vertex AI as its own account): " GOOGLE_CLOUD_API_KEY; echo
read -rsp "LIVEAVATAR_API_KEY (HeyGen; optional, Enter to skip): " LIVEAVATAR_API_KEY; echo
VIDU_API_KEY="${VIDU_API_KEY:-$(current VIDU_API_KEY)}"
GOOGLE_CLOUD_API_KEY="${GOOGLE_CLOUD_API_KEY:-$(current GOOGLE_CLOUD_API_KEY)}"
LIVEAVATAR_API_KEY="${LIVEAVATAR_API_KEY:-$(current LIVEAVATAR_API_KEY)}"
ACCESS_KEY="$(current ACCESS_KEY)"
ACCESS_KEY="${ACCESS_KEY:-$(openssl rand -hex 12)}" # the key= part of the link
ADMIN_KEY="$(current ADMIN_KEY)"
ADMIN_KEY="${ADMIN_KEY:-$(openssl rand -hex 16)}" # staff only: lists every student's recordings
if [ -z "$GOOGLE_CLOUD_API_KEY" ]; then
  echo "== No Google Cloud key: letting the service's own account use Vertex AI"
  gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${SA}" --role=roles/aiplatform.user --condition=None >/dev/null \
    || echo "   (could not grant it from this account: if Maria cannot connect, ask the project owner to give ${SA} the Vertex AI User role)"
fi

ENV="^@^GOOGLE_CLOUD_PROJECT=${PROJECT}@GOOGLE_CLOUD_LOCATION=${REGION}@LIVE_MODEL=gemini-3.8-live@FEEDBACK_MODEL=gemini-3.8-flash"
ENV+="@VIDU_HOST=api.vidu.com@VIDU_API_KEY=${VIDU_API_KEY}@ACCESS_KEY=${ACCESS_KEY}@EMBED_ORIGINS=${EMBED_ORIGINS}"
ENV+="@ADMIN_KEY=${ADMIN_KEY}"
VOLUME=()
if [ "$BUCKET" != "none" ]; then
  # each 2-second piece is its own file in the bucket (no staging in /tmp, which is memory on Cloud Run)
  ENV+="@RECORDINGS_DIR=/recordings@RECORDINGS_CHUNKED=1"
  # the class (roster, assignments, graded sessions): a folder in the same bucket, so it survives restarts
  ENV+="@CLASSROOM_DIR=/recordings/classroom"
  VOLUME=(--add-volume "name=recordings,type=cloud-storage,bucket=${BUCKET}" --add-volume-mount "volume=recordings,mount-path=/recordings")
fi
[ -n "$GOOGLE_CLOUD_API_KEY" ] && ENV+="@GOOGLE_CLOUD_API_KEY=${GOOGLE_CLOUD_API_KEY}"
[ -n "$LIVEAVATAR_API_KEY" ] && ENV+="@LIVEAVATAR_API_KEY=${LIVEAVATAR_API_KEY}"

echo
echo "== Building and deploying (about 3–5 minutes the first time)…"
# one instance: a session's live relay and its recording stay on the same machine; 60-minute requests, so a
# session's WebSocket is not cut at Cloud Run's 5-minute default
gcloud run deploy "$SERVICE" --source . --region "$REGION" \
  --allow-unauthenticated --max-instances 1 --concurrency 20 --timeout 3600 --memory 1Gi --cpu 1 \
  --execution-environment gen2 --session-affinity \
  ${VOLUME[@]+"${VOLUME[@]}"} \
  --set-env-vars "$ENV" --quiet

URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
LINK="${URL}/?embed=1&patient=maria&avatar=vidu&task=naming&key=${ACCESS_KEY}"
{
  echo "Lab (full app):     ${URL}/?patient=maria&avatar=vidu&key=${ACCESS_KEY}"
  echo "Embed link (VOICE): ${LINK}"
  echo "Test host page:     ${URL}/embed-test.html?avatar=vidu&key=${ACCESS_KEY}"
  echo "Staff: all recordings: ${URL}/api/recordings?key=${ACCESS_KEY}&admin=${ADMIN_KEY}"
  echo "Staff: class and grading: ${URL}/instructor.html?key=${ACCESS_KEY}&admin=${ADMIN_KEY}"
} | tee "$HOME/vovipa-links.txt"
echo
echo "Saved in ~/vovipa-links.txt. Anyone with these links can use the lab (and its Gemini and Vidu credit): share them only with the team."
echo "Students only see their own recordings; the staff link (admin=) lists everyone's: keep it to the teaching staff."
echo "Students sign in with the personal links you make on the class page (Students); they never need the key."
