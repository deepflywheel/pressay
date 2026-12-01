import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function createDeliveryLocks({
  gitRoot,
  runId,
  onBlocked = (message) => {
    throw new Error(message);
  },
}) {
  const locks = [];
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  // Standalone atomic directory lock: Does not guess death based on timeout, does not automatically preempt. Remnants of the crash are cleared after explicit manual verification.
  function acquire(key) {
    const parent = path.resolve(
      import.meta.dirname,
      '../../../../artifacts/commands/verify/delivery-locks',
    );
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    const target = path.join(parent, hash(key)),
      token = randomUUID();
    try {
      fs.mkdirSync(target, { mode: 0o700 });
    } catch (error) {
      if (error.code === 'EEXIST') onBlocked(`运行锁被占用：${target}；残留须核验原 PID 后清理`);
      throw error;
    }
    const lock = { target, token };
    try {
      const { dev, ino } = fs.statSync(target);
      lock.identity = { dev, ino };
      fs.writeFileSync(
        path.join(target, 'owner.json'),
        JSON.stringify({ token, pid: process.pid, runId, gitRoot }),
      );
    } catch (error) {
      // Only the directory just created by mkdir in this round will be deleted; unfinished locks cannot remain pending indefinitely.
      try {
        fs.rmSync(path.join(target, 'owner.json'), { force: true });
        fs.rmdirSync(target);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], '锁记录与撤销均失败');
      }
      throw error;
    }
    locks.push(lock);
    return lock;
  }
  function assertOwner(lock, { finalizing = false } = {}) {
    if (!lock) onBlocked('发布权已失效');
    let owner;
    try {
      owner = JSON.parse(fs.readFileSync(path.join(lock.target, 'owner.json'), 'utf8'));
    } catch (error) {
      if (finalizing && lock.releasing && error.code === 'ENOENT') {
        const current = fs.lstatSync(lock.target);
        // When the original directory is not released, other processes will still be blocked by mkdir’s locking mechanism. Only the “withdraw” state is allowed; granting permissions is not possible.
        if (
          current.isDirectory() &&
          current.dev === lock.identity.dev &&
          current.ino === lock.identity.ino
        )
          return;
      }
      throw error;
    }
    if (owner.token !== lock.token) {
      onBlocked('发布权已失效');
    }
  }
  function release(lock) {
    assertOwner(lock);
    lock.releasing = true;
    fs.rmSync(lock.target, { recursive: true });
  }
  return { locks, acquire, assertOwner, release };
}
