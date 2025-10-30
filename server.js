/*
MeetingBrain - Backend (Node.js + Express)
Versão pronta para deploy.
*/

import express from 'express';
import bodyParser from 'body-parser';
import dotenv from 'dotenv';
import fs from 'fs';
import { google } from 'googleapis';

dotenv.config();

const app = express();
app.use(bodyParser.json());

const PORT = process.env.PORT || 8080;
const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/tasks'
];

let authClient;

async function initAuth() {
  if (process.env.SERVICE_ACCOUNT_KEY_PATH && fs.existsSync(process.env.SERVICE_ACCOUNT_KEY_PATH)) {
    const key = JSON.parse(fs.readFileSync(process.env.SERVICE_ACCOUNT_KEY_PATH, 'utf8'));
    const jwtClient = new google.auth.JWT({
      email: key.client_email,
      key: key.private_key,
      scopes: SCOPES,
      subject: process.env.IMPERSONATE_USER || undefined
    });
    await jwtClient.authorize();
    authClient = jwtClient;
    console.log('Autenticado via Service Account (JWT)');
    return;
  }

  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    console.warn('Nem service account nem OAuth2 configurados. Use SERVICE_ACCOUNT_KEY_PATH ou configure GOOGLE_CLIENT_ID/SECRET');
    return;
  }

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.OAUTH_REDIRECT_URI
  );
  authClient = oauth2Client;
  console.log('Inicializado OAuth2 client (user-consent)');
}

await initAuth();

function getDrive() { return google.drive({ version: 'v3', auth: authClient }); }
function getDocs() { return google.docs({ version: 'v1', auth: authClient }); }
function getCalendar() { return google.calendar({ version: 'v3', auth: authClient }); }
function getGmail() { return google.gmail({ version: 'v1', auth: authClient }); }
function getTasks() { return google.tasks({ version: 'v1', auth: authClient }); }

app.get('/auth/url', async (req, res) => {
  if (!authClient || !authClient.generateAuthUrl) return res.status(400).send({ error: 'OAuth2 não configurado' });
  const url = authClient.generateAuthUrl({ access_type: 'offline', scope: SCOPES });
  res.send({ url });
});

app.get('/oauth2callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.status(400).send('Missing code');
  const { tokens } = await authClient.getToken(code);
  authClient.setCredentials(tokens);
  // Persist tokens em um store seguro (ex: secret manager / DB)
  res.send('Autorização concluída. Feche essa página e volte ao seu app.');
});

app.post('/api/get_meeting_summaries_from_drive', async (req, res) => {
  try {
    const { folder_id } = req.body;
    if (!folder_id) return res.status(400).send({ error: 'folder_id é obrigatório' });

    const drive = getDrive();

    const listResp = await drive.files.list({
      q: `'${folder_id}' in parents and (mimeType='application/vnd.google-apps.document' or mimeType='text/plain') and trashed=false`,
      fields: 'files(id,name,mimeType,modifiedTime)'
    });

    const files = listResp.data.files || [];
    const meetings = [];

    for (const file of files) {
      let text = '';
      if (file.mimeType === 'application/vnd.google-apps.document') {
        const docs = getDocs();
        const doc = await docs.documents.get({ documentId: file.id });
        const content = doc.data.body.content || [];
        text = content.map(c => {
          if (!c.paragraph) return '';
          return c.paragraph.elements.map(e => (e.textRun && e.textRun.content) || '').join('');
        }).join('\n');
      } else if (file.mimeType === 'text/plain') {
        const dl = await drive.files.get({ fileId: file.id, alt: 'media' }, { responseType: 'text' });
        text = dl.data;
      }

      const meeting = parseMeetingText(file.name, text, file.modifiedTime);
      meetings.push(meeting);
    }

    return res.send({ meetings });
  } catch (err) {
    console.error(err);
    return res.status(500).send({ error: err.message });
  }
});

function parseMeetingText(filename, text, modifiedTime) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
  const meeting = { title: filename, date: null, participants: [], topics: [], actions: [] };

  for (const l of lines.slice(0, 10)) {
    const dateMatch = l.match(/(\d{4}-\d{2}-\d{2})|(\d{2}\/\d{2}\/\d{4})/);
    if (dateMatch) {
      meeting.date = dateMatch[0].includes('/') ? toISO(dateMatch[0]) : dateMatch[0];
      break;
    }
  }
  if (!meeting.date && modifiedTime) meeting.date = modifiedTime.split('T')[0];

  const partLine = lines.find(l => /participantes?:/i.test(l));
  if (partLine) {
    const parts = partLine.split(/[:\-]/).slice(1).join(':').split(/[;,]/).map(p => p.trim()).filter(Boolean);
    meeting.participants = parts;
  }

  for (const l of lines) {
    const aMatch = l.match(/(ação|açÃo|acao|responsável|responsavel|task|to do)[:\-]?\s*(.*)/i);
    if (aMatch) {
      const raw = aMatch[2] || l;
      const responsibleMatch = raw.match(/(\b[A-Z][a-z]+\b)/);
      const deadlineMatch = raw.match(/(\d{4}-\d{2}-\d{2})|(\d{2}\/\d{2}\/\d{4})/);
      meeting.actions.push({ responsible: responsibleMatch ? responsibleMatch[0] : null, description: raw, deadline: deadlineMatch ? (deadlineMatch[0].includes('/') ? toISO(deadlineMatch[0]) : deadlineMatch[0]) : null });
    }
  }

  const topics = lines.filter(l => /^(\-|\d+\.)\s+/.test(l)).map(t => t.replace(/^(\-|\d+\.)\s+/, ''));
  meeting.topics = topics;

  return meeting;
}

function toISO(dateStr) {
  if (dateStr.includes('/')) {
    const [d, m, y] = dateStr.split('/');
    return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
  }
  return dateStr;
}

app.post('/api/create_calendar_event', async (req, res) => {
  try {
    const { title, description, attendees, start_time, end_time } = req.body;
    if (!title || !start_time || !end_time) return res.status(400).send({ error: 'title, start_time e end_time são obrigatórios' });

    const calendar = getCalendar();
    const event = {
      summary: title,
      description,
      start: { dateTime: start_time },
      end: { dateTime: end_time },
      attendees: (attendees || []).map(email => ({ email }))
    };

    const resp = await calendar.events.insert({ calendarId: 'primary', requestBody: event, sendUpdates: 'all' });
    return res.send({ status: 'success', event_id: resp.data.id, calendar_link: resp.data.htmlLink });
  } catch (err) {
    console.error(err);
    return res.status(500).send({ error: err.message });
  }
});

app.post('/api/send_email', async (req, res) => {
  try {
    const { to, subject, body } = req.body;
    if (!to || to.length === 0) return res.status(400).send({ error: "Campo 'to' é obrigatório" });

    const gmail = getGmail();
    const message = [
      `From: me`,
      `To: ${to.join(',')}`,
      `Subject: ${subject}`,
      `Content-Type: text/plain; charset=utf-8`,
      '',
      body
    ].join('\n');

    const encoded = Buffer.from(message).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const resp = await gmail.users.messages.send({ userId: 'me', requestBody: { raw: encoded } });
    return res.send({ status: 'sent', message_id: resp.data.id });
  } catch (err) {
    console.error(err);
    return res.status(500).send({ error: err.message });
  }
});

app.post('/api/create_task', async (req, res) => {
  try {
    const { title, due_date, notes } = req.body;
    if (!title) return res.status(400).send({ error: 'title é obrigatório' });

    const tasks = getTasks();
    const task = { title, notes };
    if (due_date) task.due = new Date(due_date).toISOString();

    const resp = await tasks.tasks.insert({ tasklist: '@default', requestBody: task });
    return res.send({ status: 'success', task_id: resp.data.id });
  } catch (err) {
    console.error(err);
    return res.status(500).send({ error: err.message });
  }
});

app.get('/health', (req, res) => res.send({ status: 'ok' }));

app.listen(PORT, () => console.log(`MeetingBrain backend rodando na porta ${PORT}`));
