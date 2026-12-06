import { ApiError } from './database.js';

export const providers = {
  async InvokeLLM({ prompt, response_json_schema: schema }) {
    if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) {
      throw new ApiError(503, 'AI analysis is not configured.');
    }
    if (typeof prompt !== 'string' || prompt.length > 500000) {
      throw new ApiError(400, 'Invalid analysis input.');
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL,
        messages: [
          { role: 'system', content: `Return a JSON object following this schema: ${JSON.stringify(schema)}` },
          { role: 'user', content: prompt },
        ],
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!response.ok) throw new ApiError(502, 'AI analysis failed.');
    const result = await response.json();
    return JSON.parse(result.choices[0].message.content);
  },
  async SendEmail({ to, subject, body }) {
    if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) {
      throw new ApiError(503, 'Email delivery is not configured.');
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html: body }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new ApiError(502, 'Email delivery failed.');
    return response.json();
  },
};
