'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import type { ConversationDetailResponse, ConversationDTO, DocumentDTO } from '@footnote/shared';
import { api, errorMessage } from '@/lib/api';
import { ask } from '@/lib/live-turns';
import { keys } from '@/lib/queries';
import { useToast } from '../ui/toast';

/** Create a chat, ask its first question and open it. */
export function useStartChat() {
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  const start = async (question: string, documentIds: string[] | null): Promise<boolean> => {
    setPending(true);
    try {
      const { conversation } = await api<{ conversation: ConversationDTO }>('/conversations', {
        method: 'POST',
        json: { documentIds },
      });
      // Seed the cache so the chat opens instantly, without a request racing the answer stream.
      client.setQueryData<ConversationDetailResponse>(keys.conversation(conversation.id), {
        conversation,
        messages: [],
      });
      client.setQueryData<ConversationDTO[]>(keys.conversations, (all) => (all ? [conversation, ...all] : all));
      ask(client, conversation.id, question);
      router.push(`/chat/${conversation.id}`);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      setPending(false);
      return false;
    }
  };

  return { start, pending };
}

/** A few questions to start from, taken from the document overviews (newest documents first). */
export function suggestedQuestions(documents: DocumentDTO[], scope: string[] | null, max = 4): string[] {
  const docs = documents
    .filter((d) => d.currentVersion && d.overview && (scope === null || scope.includes(d.id)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const out: string[] = [];
  for (let round = 0; round < 5 && out.length < max; round++) {
    for (const d of docs) {
      const q = d.overview?.suggestedQuestions[round];
      if (q && !out.includes(q)) out.push(q);
      if (out.length >= max) break;
    }
  }
  return out;
}
