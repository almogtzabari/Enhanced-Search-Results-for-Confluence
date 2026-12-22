import {
  DB_NAME as SHARED_DB_NAME,
  DB_VERSION as SHARED_DB_VERSION,
  SUMMARY_STORE_NAME,
  CONVERSATION_STORE_NAME,
  SAVED_SEARCH_STORE_NAME,
} from '../../../shared/extensionConfig.js';

export const DEFAULT_AI_MODEL = 'gpt-5.6-terra';
export const AI_MODAL_BOUNDS_MESSAGE = 'enhanced-ai-modal-bounds';
export const AI_MODAL_THEME_MESSAGE = 'enhanced-ai-modal-theme';

export const AI_MODEL_OPTIONS = [
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra · Everyday' },
  { value: 'gpt-6-luna', label: 'GPT-6 Luna · Fast' },
  { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol · Analysis' },
  { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra · Complex tasks' },
  { value: 'gpt-5.6-terra', label: 'GPT-5.6 Terra · Everyday' },
  { value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
  { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
  { value: 'gpt-5.5', label: 'GPT-5.5' },
  { value: 'gpt-5.4', label: 'GPT-5.4' },
  { value: 'gpt-5.4-pro', label: 'GPT-5.4 Pro' },
  { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', shutdown: '2027-04-01' },
];

export const DB_NAME = SHARED_DB_NAME;
export const DB_VERSION = SHARED_DB_VERSION;
export const SUMMARY_STORE = SUMMARY_STORE_NAME;
export const CONVERSATION_STORE = CONVERSATION_STORE_NAME;
export const SAVED_SEARCH_STORE = SAVED_SEARCH_STORE_NAME;
