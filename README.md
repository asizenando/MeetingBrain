# MeetingBrain Backend

Backend Node.js (Express) para o MeetingBrain — integração com Google Workspace (Drive, Docs, Calendar, Gmail, Tasks).

## Objetivo
Expor endpoints utilizados pelo AI Studio (function calling):
 - `GET /health`
 - `POST /api/get_meeting_summaries_from_drive`
 - `POST /api/create_calendar_event`
 - `POST /api/send_email`
 - `POST /api/create_task`

## Pré-requisitos
 - Node 18+
 - Conta Google Cloud com APIs habilitadas: Drive, Docs, Calendar, Gmail, Tasks
 - Chave Service Account para automação (recomendada) ou credenciais OAuth2

## Deploy (Cloud Run)
1. Configure o projeto GCP e habilite as APIs.
2. Configure `SERVICE_ACCOUNT_KEY_PATH` ou OAuth2 na variável de ambiente.
3. Build & deploy (exemplo com gcloud):

```bash
gcloud builds submit --tag gcr.io/$PROJECT_ID/meetingbrain-backend
gcloud run deploy meetingbrain-backend --image gcr.io/$PROJECT_ID/meetingbrain-backend --platform managed --region us-central1 --allow-unauthenticated
```

## Segurança
 - Armazene credenciais no Secret Manager e não no repositório.
 - Use IAM roles mínimos para o service account (Drive readonly, Calendar events, Gmail send, Tasks).
