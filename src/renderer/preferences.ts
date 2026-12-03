import type { ActivityEvent, Settings } from '../shared/types';

export function recentActivity(events: readonly ActivityEvent[], seat?: number): ActivityEvent[] {
  return events.filter((event) => seat === undefined || event.座位 === seat)
    .sort((a, b) => b.時間 - a.時間)
    .slice(0, 30);
}

export function formatActivityTime(timestamp: number): string {
  const time = new Date(timestamp);
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

export interface SettingsView {
  saved: Settings;
  displayed: Settings;
  saving: boolean;
}

export function settingsView(saved: Settings, patch?: Partial<Settings>): SettingsView {
  return { saved, displayed: patch ? { ...saved, ...patch } : saved, saving: patch !== undefined };
}

export function finishSettings(view: SettingsView, saved = view.saved): SettingsView {
  return settingsView(saved);
}
