import { createClient } from '@supabase/supabase-js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function client(key) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || !key) throw new ApiError(503, 'Supabase is not configured.');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export const adminDatabase = () => client(process.env.SUPABASE_SECRET_KEY);

export async function authenticate(req) {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!token) return null;
  const auth = client(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).auth;
  const { data, error } = await auth.getUser(token);
  if (error || !data.user) throw new ApiError(401, 'Your session is invalid or expired.');
  return { id: data.user.id, email: data.user.email, ...userProfile(data.user) };
}

export function userProfile(user) {
  return {
    full_name: user.user_metadata?.full_name || user.email,
    onboarding_tour_completed: user.user_metadata?.onboarding_tour_completed === true,
  };
}

export async function rows(query) {
  const { data, error } = await query;
  if (error) {
    console.error('Supabase query failed', error.code);
    throw new ApiError(error.code === '23505' ? 409 : 500, 'Database operation failed.');
  }
  return data;
}

export function record(row) {
  return {
    ...row.payload,
    id: row.id,
    tenant_id: row.owner_id,
    created_date: row.created_at,
    updated_date: row.updated_at,
  };
}

function cleanPayload(data) {
  const { id, tenant_id, created_date, updated_date, ...payload } = data;
  return payload;
}

function comparison(a, b, sort) {
  const field = sort.replace(/^-/, '');
  const left = a[field];
  const right = b[field];
  if (left == null) return right == null ? 0 : 1;
  if (right == null) return -1;
  const order = typeof left === 'number' && typeof right === 'number'
    ? left - right
    : String(left).localeCompare(String(right));
  return sort.startsWith('-') ? -order : order;
}

export function entitiesFor(db, ownerId) {
  if (!ownerId) throw new ApiError(401, 'Sign in to continue.');
  return new Proxy({}, {
    get(_target, kind) {
      const table = () => db.from('app_records');
      const select = () => table().select().eq('owner_id', ownerId).eq('kind', kind);
      const forInsert = data => ({ owner_id: ownerId, kind, payload: cleanPayload(data) });

      const filter = async (criteria = {}, sort = '-created_date', limit = 1000) => {
        const { id, tenant_id, ...payload } = criteria;
        if (tenant_id && tenant_id !== ownerId) return [];
        let query = select().contains('payload', payload);
        if (id !== undefined) query = query.eq('id', id);
        if (['created_date', 'updated_date', '-created_date', '-updated_date'].includes(sort)) {
          const column = sort.includes('updated') ? 'updated_at' : 'created_at';
          query = query.order(column, { ascending: !sort.startsWith('-') }).limit(limit);
          return (await rows(query)).map(record);
        }
        // Page through matching rows before sorting entity fields that are inside JSON.
        const matches = [];
        for (let offset = 0; ; offset += 500) {
          const batch = await rows(query.order('id').range(offset, offset + 499));
          matches.push(...batch.map(record));
          if (batch.length < 500) break;
        }
        return matches.sort((a, b) => comparison(a, b, sort)).slice(0, limit);
      };

      return {
        filter,
        list: (sort, limit) => filter({}, sort, limit),
        async get(id) {
          if (!id) return null;
          const row = await rows(select().eq('id', id).maybeSingle());
          return row ? record(row) : null;
        },
        async create(data) {
          return record(await rows(table().insert(forInsert(data)).select().single()));
        },
        async bulkCreate(data) {
          return (await rows(table().insert(data.map(forInsert)).select())).map(record);
        },
        async update(id, data) {
          const [row] = await rows(db.rpc('patch_app_record', {
            record_owner: ownerId, record_kind: kind, record_id: id, patch: cleanPayload(data),
          }));
          if (!row) throw new ApiError(404, 'Record not found.');
          return record(row);
        },
        async delete(id) {
          const [row] = await rows(table().delete().eq('owner_id', ownerId).eq('kind', kind).eq('id', id).select());
          if (!row) throw new ApiError(404, 'Record not found.');
          return { id };
        },
      };
    },
  });
}
