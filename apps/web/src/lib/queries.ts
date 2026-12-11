'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  ConversationDetailResponse,
  ConversationListResponse,
  DocumentDetailDTO,
  DocumentDTO,
  DocumentListResponse,
  MeResponse,
} from '@footnote/shared';
import { api } from './api';

export const keys = {
  me: ['me'] as const,
  documents: ['documents'] as const,
  document: (id: string) => ['documents', id] as const,
  conversations: ['conversations'] as const,
  conversation: (id: string) => ['conversations', id] as const,
};

const processing = (d: DocumentDTO) => d.latestVersion.status === 'queued' || d.latestVersion.status === 'processing';
const summarizing = (d: DocumentDTO) => d.currentVersion !== null && d.summaryStatus === 'pending';

/** Poll quickly while something is processing, slowly while only an overview is pending. */
function pollInterval(docs: DocumentDTO[] | undefined): number | false {
  if (!docs) return false;
  if (docs.some(processing)) return 1500;
  if (docs.some(summarizing)) return 4000;
  return false;
}

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: () => api<MeResponse>('/auth/me'), staleTime: 30_000 });
}

export function useDocuments() {
  return useQuery({
    queryKey: keys.documents,
    queryFn: async () => (await api<DocumentListResponse>('/documents')).documents,
    refetchInterval: (query) => pollInterval(query.state.data),
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: keys.document(id),
    queryFn: async () => (await api<{ document: DocumentDetailDTO }>(`/documents/${id}`)).document,
    refetchInterval: (query) => pollInterval(query.state.data ? [query.state.data] : undefined),
  });
}

export function useConversations() {
  return useQuery({
    queryKey: keys.conversations,
    queryFn: async () => (await api<ConversationListResponse>('/conversations')).conversations,
  });
}

export function useConversation(id: string) {
  return useQuery({
    queryKey: keys.conversation(id),
    queryFn: () => api<ConversationDetailResponse>(`/conversations/${id}`),
  });
}
