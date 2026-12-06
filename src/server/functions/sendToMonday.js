export default async function handler(req, app) {
  try {
    const user = await app.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { action_item_id, board_id, group_id } = await req.json();
    if (!action_item_id) return Response.json({ error: 'action_item_id required' }, { status: 400 });

    const actionItem = await app.asServiceRole.entities.ActionItem.get(action_item_id);
    if (!actionItem) return Response.json({ error: 'Action item not found' }, { status: 404 });

    const connections = await app.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
    if (!connections.length) return Response.json({ error: 'Monday.com not connected. Please connect in Integrations.' }, { status: 400 });

    const access_token = connections[0].access_token;

    let targetBoardId = board_id;
    if (!targetBoardId) {
      const boardsRes = await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'API-Version': process.env.MONDAY_API_VERSION || '2026-10', 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({ query: '{ boards(limit: 10) { id name } }' }),
      });
      const boardsData = await boardsRes.json();
      const boards = boardsData.data?.boards || [];
      if (!boards.length) return Response.json({ error: 'No boards found in Monday.com' }, { status: 400 });
      targetBoardId = boards[0].id;
    }

    const severity = actionItem.severity || 'medium';
    const groupPart = group_id ? 'group_id: "' + group_id + '",' : '';
    const mutation = 'mutation { create_item(board_id: ' + targetBoardId + ', ' + groupPart + ' item_name: ' + JSON.stringify(actionItem.title) + ', create_labels_if_missing: true) { id } }';

    const createRes = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'API-Version': process.env.MONDAY_API_VERSION || '2026-10', 'Content-Type': 'application/json', Authorization: access_token },
      body: JSON.stringify({ query: mutation }),
    });
    const createData = await createRes.json();

    if (createData.errors) {
      return Response.json({ error: createData.errors[0]?.message || 'Monday API error' }, { status: 400 });
    }

    const mondayItemId = createData.data?.create_item?.id;

    if (mondayItemId) {
      const keywords = (actionItem.triggered_by_keywords || []).join(', ');
      const excerpt = actionItem.context_snippet ? '\n\n**Transcript excerpt:**\n> ' + actionItem.context_snippet : '';
      const body = '**Risk Category:** ' + (actionItem.risk_category || 'other') + '\n**Severity:** ' + severity + '\n**Triggered by keywords:** ' + keywords + '\n\n' + (actionItem.description || '') + excerpt;
      const updateMutation = 'mutation { create_update(item_id: ' + mondayItemId + ', body: ' + JSON.stringify(body) + ') { id } }';

      await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'API-Version': process.env.MONDAY_API_VERSION || '2026-10', 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({ query: updateMutation }),
      });
    }

    await app.asServiceRole.entities.ActionItem.update(action_item_id, {
      status: 'sent_to_monday',
      monday_item_id: mondayItemId,
      monday_board_id: String(targetBoardId),
    });

    return Response.json({ success: true, monday_item_id: mondayItemId, board_id: targetBoardId });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}