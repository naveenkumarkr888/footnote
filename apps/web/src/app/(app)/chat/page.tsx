import { Suspense } from 'react';
import type { Metadata } from 'next';
import { NewChat } from '@/components/chat/new-chat';

export const metadata: Metadata = { title: 'New chat' };

export default function NewChatPage() {
  return (
    <Suspense>
      <NewChat />
    </Suspense>
  );
}
