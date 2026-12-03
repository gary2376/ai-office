import type { AssignmentNote } from '../shared/types';

/** Label, tooltip and accessible name of a to-do's hand-off button; a recorded hand-off is shown as 已交辦. */
export function assignmentButtonView(preview: string, note: AssignmentNote | undefined, formatTime: (at: number) => string) {
  if (!note) return { text: '交辦', title: '', tag: '', label: `交辦：${preview}` };
  const title = `已交給 ${note.ai}・${note.target}（${formatTime(note.at)}）`;
  return { text: '已交辦', title, tag: `→ ${note.ai}・${note.target}（${formatTime(note.at)}）`, label: `交辦：${preview}（${title}）` };
}
