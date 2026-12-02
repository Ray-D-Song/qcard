import useSWR from 'swr';
import { api } from '~/lib/api';
import { useAuth } from '~/hooks/useAuth';

export function useDueCount() {
  const { isAuthenticated } = useAuth();
  const { data, mutate } = useSWR(
    isAuthenticated ? 'flashcards-due-summary' : null,
    () => api.listAllDueCards('due'),
    {
      refreshInterval: 60000,
      revalidateOnFocus: true,
    }
  );

  return {
    dueCount: data?.cards?.length ?? 0,
    dueCards: data?.cards ?? [],
    refreshDueCount: mutate,
  };
}
