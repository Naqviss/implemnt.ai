import React, { useState, useEffect } from 'react';
import { appClient } from '@/api/appClient';
import { CheckCircle2, Loader2, Link2, Unlink, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';





function MondayConnectCard() {
  const [status, setStatus] = useState(null); // null=loading, {connected, account_name, user_name}
  const [working, setWorking] = useState(false);

  const fetchStatus = async () => {
    const res = await appClient.functions.invoke('mondayOAuth', { action: 'get_status' });
    setStatus(res.data);
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
      setWorking(true);
      const redirectUri = new URL('/integrations', window.location.origin).href;
      appClient.functions.invoke('mondayOAuth', {
        action: 'exchange_code',
        code,
        state: params.get('state'),
        redirect_uri: redirectUri,
      }).then(res => {
        if (res.data.success) { toast.success('Monday.com connected!'); }
        else { toast.error('Connection failed: ' + (res.data.error || 'Unknown')); }
        setWorking(false);
        fetchStatus();
      });
    } else {
      fetchStatus();
    }
  }, []);

  const handleConnect = async () => {
    setWorking(true);
    try {
      const { data } = await appClient.functions.invoke('mondayOAuth', {
        action: 'get_auth_url',
        redirect_uri: new URL('/integrations', window.location.origin).href,
      });
      if (!data.auth_url) throw new Error(data.error || 'Could not start authorization.');
      window.location.assign(data.auth_url);
    } catch (error) {
      toast.error(error.message);
      setWorking(false);
    }
  };

  const handleDisconnect = async () => {
    setWorking(true);
    await appClient.functions.invoke('mondayOAuth', { action: 'disconnect' });
    toast.success('Monday.com disconnected');
    setStatus({ connected: false });
    setWorking(false);
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 flex items-center gap-4">
      <div className="w-10 h-10 rounded-lg bg-red-50 flex items-center justify-center shrink-0">
        <span className="text-red-600 font-bold text-xs">MON</span>
      </div>
      <div className="flex-1">
        <p className="text-sm font-semibold text-slate-800">Monday.com</p>
        {status === null ? (
          <p className="text-xs text-slate-400">Checking connection...</p>
        ) : status.connected ? (
          <div>
            <p className="text-xs text-emerald-600 font-medium flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Connected</p>
            {status.account_name && <p className="text-xs text-slate-400">{status.user_name} · {status.account_name}</p>}
          </div>
        ) : (
          <div>
            <p className="text-xs text-slate-400">Not connected</p>
            <p className="text-[10px] text-slate-300 mt-0.5 break-all">Redirect URI: {new URL('/integrations', window.location.origin).href}</p>
          </div>
        )}
      </div>
      {status !== null && (
        status.connected ? (
          <Button variant="outline" size="sm" onClick={handleDisconnect} disabled={working} className="gap-1.5 text-rose-600 border-rose-200 hover:bg-rose-50">
            {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
            Disconnect
          </Button>
        ) : (
          <Button size="sm" onClick={handleConnect} disabled={working} className="bg-red-600 hover:bg-red-700 text-white gap-1.5">
            {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
            Connect
          </Button>
        )
      )}
    </div>
  );
}

export default function Integrations() {
  return (
    <div className="p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Integrations</h1>
        <p className="text-sm text-slate-500 mt-0.5">Connect external platforms to sync your project and call data.</p>
      </div>

      {/* Monday.com OAuth */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Connected Apps</p>
        <MondayConnectCard />
      </div>

      {/* Coming soon */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Coming Soon</p>
        <div className="bg-white rounded-xl border border-dashed border-slate-200 p-8 text-center">
          <Clock className="w-6 h-6 text-slate-300 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-500">More integrations coming soon</p>
          <p className="text-xs text-slate-400 mt-1">HubSpot, Salesforce, Slack, and more are on the way.</p>
        </div>
      </div>
    </div>
  );
}