import { Router } from 'express';
import {
  createConversationSchema,
  updateConversationSchema,
  type ConversationListResponse,
} from '@footnote/shared';
import type { AppContext } from '../context';
import { authUser } from '../auth/middleware';
import { limiter } from '../http/middleware';
import { uuidParam, validate } from '../http/validate';
import { handleAsk } from './answer';
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  updateConversation,
} from './conversations';

export function conversationsRouter(ctx: AppContext): Router {
  const router = Router();
  const askLimit = limiter({
    keyPrefix: 'ask',
    windowMs: 60 * 1000,
    limit: ctx.config.CHAT_RATE_LIMIT_PER_MINUTE,
    byUser: true,
    message: "You're asking questions faster than they can be answered. Please wait a moment.",
  });

  router.get('/', async (req, res) => {
    const body: ConversationListResponse = { conversations: await listConversations(ctx, authUser(req).id) };
    res.json(body);
  });

  router.post('/', async (req, res) => {
    const input = validate(createConversationSchema, req.body ?? {});
    res.status(201).json({ conversation: await createConversation(ctx, authUser(req).id, input.documentIds) });
  });

  router.get('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Conversation');
    res.json(await getConversation(ctx, authUser(req).id, id));
  });

  router.patch('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Conversation');
    const input = validate(updateConversationSchema, req.body);
    res.json({ conversation: await updateConversation(ctx, authUser(req).id, id, input) });
  });

  router.delete('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Conversation');
    await deleteConversation(ctx, authUser(req).id, id);
    res.status(204).end();
  });

  router.post('/:id/messages', askLimit, (req, res) => handleAsk(ctx, req, res));

  return router;
}
