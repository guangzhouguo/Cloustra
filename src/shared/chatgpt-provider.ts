/** Browser-safe projection. Credentials and OAuth transaction material stay on the host. */
export interface ChatGptConnection {
  configured: boolean;
  source: 'chatgpt-plan' | 'api-key' | 'native-desktop' | null;
  account: string | null;
  model: string;
  reasoningEffort: string;
  /** Set only after a complete inference response, never merely after saving credentials. */
  verifiedAt: string | null;
  reason: string;
  signInPending?: boolean;
  signInExpiresAt?: string | null;
}
