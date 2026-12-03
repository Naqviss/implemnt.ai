import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';

const ClientApp = dynamic(() => import('@/App'), { ssr: false });

export default function AppPage() {
  const { isReady } = useRouter();

  // Let Next finish syncing the URL before Base44 removes the login token.
  return isReady ? <ClientApp /> : null;
}
