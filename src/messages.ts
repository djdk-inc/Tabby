// The worker's reply to every runtime message: { ok: true, ...result } or { ok: false, error }.
export type Response<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface FocusStatus {
  enabled: boolean;
  active: boolean;
  limit: number;
  start: string;
  end: string;
  days: number[];
  domains: string[];
}
