#!/usr/bin/env bash
set -e
PROJECT_ID="$1"
REGION=${2:-us-central1}
IMAGE=gcr.io/${PROJECT_ID}/meetingbrain-backend

if [ -z "$PROJECT_ID" ]; then
  echo "Usage: ./deploy-cloudrun.sh <PROJECT_ID> [REGION]"
  exit 1
fi

gcloud builds submit --tag ${IMAGE}

gcloud run deploy meetingbrain-backend \
  --image ${IMAGE} \
  --platform managed \
  --region ${REGION} \
  --allow-unauthenticated
