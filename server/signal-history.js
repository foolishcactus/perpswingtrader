import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const limit = 250;

export function createSignalHistory(dataDir) {
  const dir = resolve(dataDir?.trim() || '.data');
  const file = join(dir, 'signal-history.json');

  function read() {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function record(entry) {
    const entries = read();
    const previous = entries.find(({ id }) => id === entry.id);
    if (previous && previous.status !== 'pending') return;
    const updated = [entry, ...entries.filter(({ id }) => id !== entry.id)]
      .sort((a, b) => b.closedAt - a.closedAt || a.id.localeCompare(b.id))
      .slice(0, limit);
    mkdirSync(dir, { recursive: true });
    const temporary = join(dir, `signal-history-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(updated), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  return { read, record };
}
