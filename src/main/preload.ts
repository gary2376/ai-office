import { contextBridge, ipcRenderer } from 'electron';
import type { OfficeApi, OfficeSnapshot } from '../shared/types';

const office: OfficeApi = {
  listProjects: () => ipcRenderer.invoke('office:listProjects'),
  pickProject: () => ipcRenderer.invoke('office:pickProject'),
  listAssignments: () => ipcRenderer.invoke('office:listAssignments'),
  searchHistory: (query) => ipcRenderer.invoke('office:searchHistory', query),
  renameSession: (employeeId, sessionId, name) => ipcRenderer.invoke('office:renameSession', employeeId, sessionId, name),
  listHidden: () => ipcRenderer.invoke('office:listHidden'),
  hideSession: (employeeId, sessionId) => ipcRenderer.invoke('office:hideSession', employeeId, sessionId),
  unhideSession: (employeeId, sessionId) => ipcRenderer.invoke('office:unhideSession', employeeId, sessionId),
  listPins: () => ipcRenderer.invoke('office:listPins'),
  pinSession: (session) => ipcRenderer.invoke('office:pinSession', session),
  unpinSession: (employeeId, sessionId) => ipcRenderer.invoke('office:unpinSession', employeeId, sessionId),
  startConversation: (kind, projectId, text) => ipcRenderer.invoke('office:startConversation', kind, projectId, text),
  resumeSessionWithTodo: (employeeId, sessionId, text) =>
    ipcRenderer.invoke('office:resumeSessionWithTodo', employeeId, sessionId, text),
  getSnapshot: () => ipcRenderer.invoke('office:getSnapshot'),
  getSessions: () => ipcRenderer.invoke('office:getSessions'),
  acknowledgeDone: (employeeId, sessionId) => ipcRenderer.invoke('office:acknowledgeDone', employeeId, sessionId),
  dismissWaiting: (employeeId, sessionId) => ipcRenderer.invoke('office:dismissWaiting', employeeId, sessionId),
  resumeSession: (employeeId, sessionId) => ipcRenderer.invoke('office:resumeSession', employeeId, sessionId),
  forkSession: (employeeId, sessionId) => ipcRenderer.invoke('office:forkSession', employeeId, sessionId),
  getForkKinds: () => ipcRenderer.invoke('office:getForkKinds'),
  getUsage: () => ipcRenderer.invoke('office:getUsage'),
  getActivity: (seat) => ipcRenderer.invoke('office:getActivity', seat),
  getSettings: () => ipcRenderer.invoke('office:getSettings'),
  setSettings: (patch) => ipcRenderer.invoke('office:setSettings', patch),
  listShelf: () => ipcRenderer.invoke('office:listShelf'),
  listLocker: (seat) => ipcRenderer.invoke('office:listLocker', seat),
  getTodos: () => ipcRenderer.invoke('office:getTodos'),
  toggleTodo: (line, expected) => ipcRenderer.invoke('office:toggleTodo', line, expected),
  addTodo: (text, boardId) => ipcRenderer.invoke('office:addTodo', text, boardId),
  openPath: (path) => ipcRenderer.invoke('office:openPath', path),
  onSnapshot(callback) {
    if (typeof callback !== 'function') throw new TypeError('快照監聽器必須是函式');
    const listener = (_event: Electron.IpcRendererEvent, snapshot: OfficeSnapshot) => callback(snapshot);
    ipcRenderer.on('office:snapshot', listener);
    return () => { ipcRenderer.removeListener('office:snapshot', listener); };
  },
};

contextBridge.exposeInMainWorld('office', office);
