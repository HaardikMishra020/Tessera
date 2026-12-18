// Violates: only packages/ai may import a model provider SDK (Spec 03 R3.1).
import Anthropic from '@anthropic-ai/sdk';
import type { ChatCompletion } from 'groq-sdk/resources/chat/completions';
export const client = new Anthropic();
export type Reply = ChatCompletion;
