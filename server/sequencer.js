// 动作排队与 beat 合并（DOC-04 4.3）。窗口从第一个动作开始计时，窗口内动作合并为一次仲裁。
export class Sequencer {
  constructor({ onBeat }) {
    this.onBeat = onBeat;
    this.batches = new Map();
  }

  submit(roomId, action, windowMs = 1200) {
    let batch = this.batches.get(roomId);
    if (!batch) {
      batch = { actions: [], timer: null };
      this.batches.set(roomId, batch);
    }
    batch.actions.push(action);

    if (batch.timer) clearTimeout(batch.timer);
    batch.timer = setTimeout(() => this.flush(roomId), Math.max(0, windowMs));
    if (typeof batch.timer.unref === 'function') batch.timer.unref();

    return batch.actions.length;
  }

  queueSize(roomId) {
    return this.batches.get(roomId)?.actions.length ?? 0;
  }

  flush(roomId) {
    const batch = this.batches.get(roomId);
    if (!batch) return;
    clearTimeout(batch.timer);
    this.batches.delete(roomId);
    if (batch.actions.length) {
      Promise.resolve()
        .then(() => this.onBeat(roomId, batch.actions))
        .catch(() => {
          /* 房间层已做降级，这里只保证不产生未处理拒绝 */
        });
    }
  }

  cancelAll() {
    for (const [roomId, batch] of this.batches) {
      clearTimeout(batch.timer);
      this.batches.delete(roomId);
    }
  }
}
