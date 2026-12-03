# Implemnt

The frontend runs on Next.js and uses Base44 for authentication, data, and backend functions. The existing React Router routes are served through a Next.js catch-all page.

## Local development

Use Node.js 20.9 or later.

1. Run `npm install`.
2. Create `.env.local` with the following values from your Base44 project.

   ```dotenv
   NEXT_PUBLIC_BASE44_APP_ID=your_app_id
   NEXT_PUBLIC_BASE44_APP_BASE_URL=https://your-app.base44.app
   ```

   If you have an existing Vite environment file, rename the `VITE_BASE44_*` variables to `NEXT_PUBLIC_BASE44_*`. Set `NEXT_PUBLIC_BASE44_FUNCTIONS_VERSION` if your project uses a specific functions version.

3. Run `npm run dev` and open http://localhost:3000.

Next.js forwards requests under `/api/apps` and `/api/app-logs` to the configured Base44 origin.

## Production

Set the same environment variables before running `npm run build`, then run `npm start` on a Next.js host. If the frontend domain changes, update the registered OAuth redirect URLs and webhook endpoints that use it.
