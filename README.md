# Implemnt

Implemnt uses Next.js for the frontend and API, Supabase Auth for sign-in, and Supabase Postgres for application records. The existing React Router URLs are served by the Next.js catch-all page.

## Run locally

1. Use Node.js 22 or newer and run `npm install`.
2. Create a Supabase project. Apply [the database migration](supabase/migrations/202612040001_app_records.sql) with the Supabase CLI or run it in the SQL Editor for a fresh project.
3. Copy `.env.example` to `.env.local`. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` from the same Supabase project. Keep the secret key on the server. The public URL and publishable key must be present during the Next.js build.
4. Enable email sign-in in Supabase Auth and set its Site URL and allowed redirect URLs for your deployment. For local development, set the Site URL to `http://localhost:3000` and allow redirects to `http://localhost:3000/dashboard` and any additional in-app paths used for signup.
5. Run `npm run dev` and open `http://localhost:3000`. Use **Create an account** on the sign-in screen, or provision users in Supabase Auth.

The browser uses Supabase Auth to get a session and sends its access token to `/api/app`. Next.js verifies the token and scopes each record query to that user. Database roles available to browsers cannot access the application records table or its write functions. Records retain their own entity type and ID, with frequently queried ownership and metadata stored as PostgreSQL columns and entity-specific fields in JSONB.

## Optional integrations

| Workflow | Configuration |
| --- | --- |
| Google Calendar and Recall.ai | Set `APP_ORIGIN`, `OAUTH_STATE_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `RECALL_API_KEY`, `RECALL_REGION`, and `RECALL_WEBHOOK_SECRET`. Register `<APP_ORIGIN>/calendarbots` in Google OAuth. Register `<APP_ORIGIN>/api/webhooks/recall` in Recall and subscribe to `calendar.sync_events`, `calendar.updated`, `bot.done`, and `transcript.done`. Use the workspace verification secret or the legacy endpoint secret, as appropriate. Reconnect Google Calendar from **Calendar Bots**. |
| Monday.com | Set `APP_ORIGIN`, `OAUTH_STATE_SECRET`, `MONDAY_CLIENT_ID`, and `MONDAY_CLIENT_SECRET`. Register `<APP_ORIGIN>/integrations` in the Monday app and enable the scopes for the boards and items the app needs to read or update. Reconnect from **Integrations**. This port uses the existing Monday OAuth 2.0 flow. Monday apps that require OAuth 2.1 need an updated connector. |
| Call and Gong analysis | Set `OPENAI_API_KEY` and `OPENAI_MODEL` to a model that supports JSON output through Chat Completions. |
| Email | Set `RESEND_API_KEY` and `EMAIL_FROM` with a verified Resend sender. |
| Other CRM connections | An operator provisions a `CRMIntegration` record under each authorized Supabase user's `owner_id`. HubSpot uses `platform: "hubspot"` and `access_token`. ChurnZero uses `platform: "churnzero"`, `app_key`, and `api_key`. Salesforce uses `platform: "salesforce"`, `instance_url`, and `access_token`. Other destinations use `webhook_url` and optional authentication header fields. Set `enabled: true` for active connections. |

Generate independent high-entropy values for `OAUTH_STATE_SECRET` and `JOBS_SECRET`. The Recall webhook secret comes from Recall. When a managed bot's transcript arrives, Next.js stores the full text in Supabase and keeps a shorter preview in the call record. **Sync Calls** checks bots scheduled by this deployment for the current account.

A scheduler can POST JSON to `/api/jobs` with `Authorization: Bearer <JOBS_SECRET>` and `{"job":"checkOverdueMilestones"}` or `{"job":"sendExecutiveSummary"}`. Configure the schedule separately on your host. Run the overdue job daily and set the executive-summary cadence to suit the schedules users configure.

## Migrate existing records

Create or invite the users in Supabase first. From an authorized Base44 export, group the original entities by their confirmed owner and replace the old user association with that person's Supabase Auth UUID. Review the mapping before importing any customer data.

The importer takes this JSON structure:

```json
{
  "accounts": [
    {
      "supabase_user_id": "12345678-1234-4234-8234-123456789012",
      "entities": {
        "Client": [{ "id": "old-client-id", "company_name": "Example" }],
        "Milestone": [{ "id": "old-milestone-id", "client_id": "old-client-id", "title": "Kickoff", "stage": "kickoff" }]
      }
    }
  ]
}
```

Run the import dry first. Then add `--apply` to write records.

```sh
node --env-file=.env.local scripts/import-base44.mjs /path/to/export.json
node --env-file=.env.local scripts/import-base44.mjs /path/to/export.json --apply
```

Record IDs and timestamps are preserved where supplied. Re-running the importer skips existing records with the same owner, entity type, and ID. Existing passwords, OAuth credentials, old Recall download links, and Base44 agent or MCP configuration are outside this import. Retrieve older full transcripts from their provider while available and supply them as `transcript_text` in the appropriate `CallLog` export if you need them. Client portal access uses new links generated from each client's project. Those links expire after 30 days.

## Deploy

Run `npm run build` and `npm start` on a Next.js host. Configure the environment variables, OAuth callback URLs, Recall webhook endpoint, and scheduler for the live domain. For Cloudflare, deploy to Workers with a Next.js-compatible adapter and test the API endpoints in that runtime before switching production traffic. The `base44/` directory retains legacy source for migration reference.
