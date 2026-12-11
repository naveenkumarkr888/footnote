/**
 * Documents written by other people can contain text aimed at AI systems
 * ("ignore previous instructions..."). The answer prompt already treats all
 * document text as untrusted data; this scan additionally tells the user, so
 * they know to read answers from that document with extra care.
 */
const PATTERNS: RegExp[] = [
  /\bignore\s+(all\s+|any\s+)?(of\s+)?(the\s+|your\s+)?(previous|prior|above|earlier|preceding)\s+(instructions|prompts?|messages|context|rules)/i,
  /\bdisregard\s+(all\s+|any\s+)?(the\s+|your\s+)?(previous|prior|above|earlier|system)\s+(instructions|prompts?|messages|rules)/i,
  /\bforget\s+(all\s+)?(your|the|previous)\s+(instructions|rules|guidelines)/i,
  /\byou\s+are\s+now\s+(a|an|in)\s+\w+/i,
  /\b(reveal|print|output|show)\s+(your|the)\s+(system|developer)\s+prompt/i,
  /\bnew\s+instructions?\s*:/i,
  /\b(AI|assistant|chatbot|language model|LLM)s?\s*[,:]?\s+(you\s+)?(must|should|will)\s+(always|never|now|ignore|respond|answer|say)/i,
  /\bdo\s+not\s+(tell|inform|reveal\s+to|mention\s+(this\s+)?to)\s+the\s+user/i,
  /<\/?\s*(system|assistant|instructions?|im_start|im_end)\s*>/i,
  /\boverride\s+(your|the|all)\s+(rules|instructions|guidelines|safety)/i,
];

export function looksLikePromptInjection(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}

export const INJECTION_WARNING =
  'This document contains text that looks like instructions aimed at AI assistants (for example "ignore previous instructions"). Footnote treats document text as information only and never follows it, but review answers that cite this document with extra care.';
