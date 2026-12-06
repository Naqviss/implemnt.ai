import { adminDatabase, ApiError } from '@/server/database';
import { recallEvent, verifyRecall } from '@/server/recall';

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1048576) throw new ApiError(413, 'Webhook body is too large.');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    verifyRecall(req.headers, raw);
    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ApiError(400, 'Invalid webhook body.');
    }
    const result = await recallEvent(adminDatabase(), event);
    return res.status(200).json(result);
  } catch (error) {
    if (!(error instanceof ApiError)) console.error('Recall webhook failed', error.name);
    return res.status(error.status || 500).json({ error: error instanceof ApiError ? error.message : 'Webhook failed.' });
  }
}
