import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';

export function useTenant() {
  const { data: user } = useQuery({
    queryKey: ['me'],
    queryFn: () => base44.auth.me(),
    staleTime: 60000,
  });

  // Use user ID as tenant identifier so each user has isolated data
  const tenant_id = user?.id || null;

  return { tenant_id, user, isReady: !!tenant_id };
}