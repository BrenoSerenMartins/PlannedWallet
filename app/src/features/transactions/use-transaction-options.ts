import { useQuery } from '@tanstack/react-query';
import { request } from '../../shared/api/client';
import type { Account, Category } from '../../shared/api/resources';
import { useAuth } from '../auth/auth-provider';

export function useTransactionOptions() {
  const { session } = useAuth();
  const accounts = useQuery({
    queryKey: [session?.user.id, 'accounts'],
    queryFn: () => request<Account[]>('/accounts'),
  });
  const categories = useQuery({
    queryKey: [session?.user.id, 'categories'],
    queryFn: () => request<Category[]>('/categories'),
  });
  return { accounts, categories };
}
