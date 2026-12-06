import { useQuery } from '@tanstack/react-query';
import { appClient } from '@/api/appClient';

export function useTenant() {
  const { data: user } = useQuery({
    queryKey: ['me'],
    queryFn: () => appClient.auth.me(),
    staleTime: 60000,
  });

  // Use user ID as tenant identifier so each user has isolated data
  const tenant_id = user?.id || null;

  return { tenant_id, user, isReady: !!tenant_id };
}