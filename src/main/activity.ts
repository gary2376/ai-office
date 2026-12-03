import type { ActivityEvent, EmployeeState, OfficeSnapshot } from '../shared/types';

const capacity = 200;
const stateLabels: Record<EmployeeState, string> = {
  working: '工作中',
  waiting: '等你回覆',
  idle: '閒置',
  offline: '離線',
  empty: '空位',
};

export function createActivityLog(clock: () => number = Date.now) {
  const events = new Array<ActivityEvent>(capacity);
  let nextIndex = 0;
  let length = 0;

  function append(event: ActivityEvent): void {
    events[nextIndex] = event;
    nextIndex = (nextIndex + 1) % capacity;
    length = Math.min(length + 1, capacity);
  }

  return {
    recordAssignment(project: string): void {
      append({ 時間: clock(), 座位: 0, 員工: '白板', 摘要: `交辦 · ${project}` });
    },
    recordFork(project: string): void {
      append({ 時間: clock(), 座位: 0, 員工: '', 摘要: `分支 · ${project}` });
    },
    record(prev: OfficeSnapshot | undefined, next: OfficeSnapshot): void {
      if (!prev) return;
      const timestamp = clock();
      const previousBySeat = new Map(prev.statuses.map((status) => [status.座位, status]));

      for (const current of next.statuses) {
        const previous = previousBySeat.get(current.座位);
        if (!previous) continue;

        const parts: string[] = [];
        if (previous.state !== current.state) {
          parts.push(`${stateLabels[previous.state]} → ${stateLabels[current.state]}`);
        }
        if (current.doing !== previous.doing) {
          parts.push(current.doing ?? '目前無動作摘要');
        }
        if (parts.length === 0) continue;

        append({
          時間: timestamp,
          座位: current.座位,
          員工: current.id === null ? previous.名稱 : current.名稱,
          摘要: parts.join(' · '),
        });
      }
    },

    getActivity(seat?: number): ActivityEvent[] {
      const matches: ActivityEvent[] = [];
      for (let offset = 1; offset <= length; offset++) {
        const event = events[(nextIndex + capacity - offset) % capacity];
        if (seat === undefined || event.座位 === seat) matches.push({ ...event });
      }
      return matches;
    },
  };
}
