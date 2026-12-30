import type { Message } from '../shared/protocol.ts';
import type { History } from './history.ts';

export interface LogEntry { from: 'user' | 'ai' | 'note'; text: string; /** 붙인 그림의 작은 미리보기 */ thumbnails?: string[] }
export interface Project {
  id: string;
  title: string;
  updatedAt: number;
  messages: Message[];
  log: LogEntry[];
  history: History;
}

let opened: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  return (opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('chat-3d-modeler', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await db()).transaction('projects', mode);
  const request = action(tx.objectStore('projects'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const saveProject = (p: Project) => run('readwrite', (s) => s.put(p));
export const deleteProject = (id: string) => run('readwrite', (s) => s.delete(id));
export const listProjects = async (): Promise<Project[]> =>
  (await run<Project[]>('readonly', (s) => s.getAll())).sort((a, b) => b.updatedAt - a.updatedAt);
