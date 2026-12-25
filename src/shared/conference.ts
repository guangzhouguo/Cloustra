export type ConferenceTitleSource = 'default' | 'custom';

export interface ConferenceCreate {
  requestId: string;
  title: string;
  titleSource?: ConferenceTitleSource;
  scheduledAt: number | null;
}

export interface ConferenceInfo {
  code: string;
  title: string;
  /** Absent for meetings created before title sources were recorded. */
  titleSource?: ConferenceTitleSource;
  scheduledAt: number | null;
  state: 'scheduled' | 'open' | 'ended';
  isHost: boolean;
  participants?: Array<{id: string; name: string}>;
}
