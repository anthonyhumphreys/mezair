import { useCallback, useState } from 'react';

/** Props for RefreshControl that keep the spinner up until the user's own refresh ends. */
export function usePullRefresh(refresh: () => unknown) {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);
  return { refreshing, onRefresh: () => void onRefresh() };
}
