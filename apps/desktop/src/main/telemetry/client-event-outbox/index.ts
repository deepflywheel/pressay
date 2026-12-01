import { LOCAL_FILE } from '@pressay/local-storage';
import { apiClient } from '../../api/api-client.js';
import { authStore } from '../../account/auth-store.js';
import {
  localData,
  ownerEpoch,
  readJsonFile,
  writeJsonFileAtomic,
} from '../../storage/local-data.js';
import { logger } from '../../diagnostics/logger.js';
import { ClientEventQueue } from './queue.js';
import { CLIENT_EVENT_OUTBOX_SCHEMA } from './schema.js';

export const clientEventOutbox = new ClientEventQueue({
  guard: () => ownerEpoch.guard(),
  read: () => {
    const file = localData.accountFilePath(LOCAL_FILE.clientEvents);
    if (!file) return { entries: [] };
    const read = readJsonFile(file, 'object', CLIENT_EVENT_OUTBOX_SCHEMA);
    return read.kind === 'ok' ? read.value : { entries: [] };
  },
  write: (value) => {
    const file = localData.accountFilePath(LOCAL_FILE.clientEvents);
    if (file) writeJsonFileAtomic(file, value, { mode: 0o600 });
  },
  token: () => authStore.accessToken(),
  send: (token, body) => apiClient.recordClientEvent(token, body),
  failed: () => logger.log('voice', '客户端事件待发送队列读写失败，将在下次重试'),
});

export function startClientEventOutbox(): void {
  localData.on('changed', () => {
    void clientEventOutbox.flush();
  });
  void clientEventOutbox.flush();
}
