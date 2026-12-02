/**
 * Fetch Monday.com CRM contacts from the CRM Contacts board.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

async function mondayQuery(token, query) {
  const res = await fetch('https://api.monday.com/v2', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'API-Version': '2024-10',
    },
    body: JSON.stringify({ query }),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Monday API returned non-JSON: ${text.slice(0, 200)}`);
  }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { query = '' } = await req.json().catch(() => ({}));

    const connections = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
    if (!connections.length) {
      return Response.json({ error: 'Monday.com not connected', results: [] });
    }
    const token = connections[0].access_token;

    // Step 1: find boards — look for CRM contact boards by name or type
    const boardsData = await mondayQuery(token, `
      query {
        boards(limit: 50) {
          id
          name
          board_kind
          type
          items_count
        }
      }
    `);

    if (boardsData.errors) {
      return Response.json({ error: boardsData.errors[0]?.message, results: [] });
    }

    const boards = boardsData?.data?.boards || [];

    // Find CRM contacts board (Monday names it "Contacts" by default)
    const crmKeywords = ['contact', 'crm', 'customer', 'lead', 'client'];
    let targetBoards = boards.filter(b =>
      crmKeywords.some(k => b.name?.toLowerCase().includes(k))
    );

    // If no match, just use all non-empty boards
    if (!targetBoards.length) {
      targetBoards = boards.filter(b => b.items_count > 0).slice(0, 5);
    }

    if (!targetBoards.length) {
      return Response.json({ results: [] });
    }

    // Step 2: fetch items from those boards with column values for email
    const boardIds = targetBoards.map(b => b.id).join(', ');
    const itemsData = await mondayQuery(token, `
      query {
        boards(ids: [${boardIds}]) {
          id
          name
          items_page(limit: 100) {
            items {
              id
              name
              column_values {
                id
                type
                text
              }
            }
          }
        }
      }
    `);

    if (itemsData.errors) {
      return Response.json({ error: itemsData.errors[0]?.message, results: [] });
    }

    const resultBoards = itemsData?.data?.boards || [];
    let results = [];

    for (const board of resultBoards) {
      const items = board.items_page?.items || [];
      for (const item of items) {
        // Extract email from column values
        const emailCol = item.column_values?.find(c => c.type === 'email' || c.id?.includes('email'));
        const phoneCol = item.column_values?.find(c => c.type === 'phone' || c.id?.includes('phone'));
        results.push({
          id: `item_${item.id}`,
          monday_id: String(item.id),
          name: item.name,
          subtitle: board.name,
          email: emailCol?.text || '',
          phone: phoneCol?.text || '',
        });
      }
    }

    if (query.trim()) {
      const q = query.toLowerCase();
      results = results.filter(r =>
        r.name?.toLowerCase().includes(q) ||
        r.subtitle?.toLowerCase().includes(q) ||
        r.email?.toLowerCase().includes(q)
      );
    }

    return Response.json({ results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});