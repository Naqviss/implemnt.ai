import { createClient } from '@supabase/supabase-js';

let client;
export function supabaseBrowser() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('Set the Supabase URL and publishable key to enable sign-in.');
  client ||= createClient(url, key);
  return client;
}

async function request(body, { optionalSession = false } = {}) {
  let token;
  try {
    const { data } = await supabaseBrowser().auth.getSession();
    token = data.session?.access_token;
  } catch (error) {
    if (!optionalSession) throw error;
  }
  const response = await fetch('/api/app', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.error || 'Application request failed.'), {
      status: response.status, data,
    });
  }
  return data;
}

function records(kind) {
  const call = (action, ...args) => request({ type: 'record', kind, action, args });
  return {
    list: (sort = '-created_date', limit = 1000) => call('list', sort, limit),
    filter: (criteria = {}, sort = '-created_date', limit = 1000) => call('filter', criteria, sort, limit),
    get: id => call('get', id),
    create: data => call('create', data),
    bulkCreate: data => call('bulkCreate', data),
    update: (id, data) => call('update', id, data),
    delete: id => call('delete', id),
  };
}

const entities = {
  ActionItem: records('ActionItem'),
  CallLog: records('CallLog'),
  Client: records('Client'),
  ExecutiveSummaryConfig: records('ExecutiveSummaryConfig'),
  GongCall: records('GongCall'),
  Milestone: records('Milestone'),
  MondayConnection: records('MondayConnection'),
  ProjectTemplate: records('ProjectTemplate'),
  RecallCalendar: records('RecallCalendar'),
  RiskKeyword: records('RiskKeyword'),
};

const publicFunctions = new Set(['getClientPortalData', 'getMilestoneComments', 'addMilestoneComment']);

export const appClient = {
  entities,
  auth: {
    me: () => request({ type: 'me' }),
    async isAuthenticated() {
      try {
        const { data } = await supabaseBrowser().auth.getSession();
        return Boolean(data.session);
      } catch {
        return false;
      }
    },
    redirectToLogin(nextPath = window.location.href) {
      const next = new URL(nextPath, window.location.origin);
      const destination = next.origin === window.location.origin ? next.pathname + next.search + next.hash : '/dashboard';
      window.location.assign(`/login?next=${encodeURIComponent(destination)}`);
    },
    async logout(redirect = '/') {
      const { error } = await supabaseBrowser().auth.signOut();
      if (error) throw error;
      window.location.assign(redirect === window.location.href ? '/' : redirect);
    },
    async updateMe({ onboarding_tour_completed }) {
      const { data, error } = await supabaseBrowser().auth.updateUser({ data: { onboarding_tour_completed } });
      if (error) throw error;
      return data.user;
    },
  },
  functions: {
    async invoke(name, input) {
      const publicCall = publicFunctions.has(name);
      const portalToken = publicCall ? new URLSearchParams(window.location.hash.slice(1)).get('access') : undefined;
      try {
        const data = await request({
          type: 'function', name, input: { ...input, ...(portalToken ? { portal_token: portalToken } : {}) },
        }, { optionalSession: publicCall });
        return { data };
      } catch (error) {
        if (error.data && !publicCall) return { data: error.data };
        throw error;
      }
    },
  },
  integrations: { Core: { InvokeLLM: input => request({ type: 'analysis', input }) } },
};
