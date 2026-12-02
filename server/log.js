// 事件日志：追加写、房间内单调 seq、定长缓冲用于续传（DOC-02 2.5 / DOC-04 4.2）。
export class EventLog {
  constructor({ bufferLimit = 1000 } = {}) {
    this.events = [];
    this.seq = 0;
    this.bufferLimit = bufferLimit;
  }

  append(partial) {
    const seq = ++this.seq;
    const event = {
      seq,
      id: `ev_${seq}`,
      ts: Date.now(),
      ...partial,
    };
    this.events.push(event);
    if (this.events.length > this.bufferLimit) {
      this.events.splice(0, this.events.length - this.bufferLimit);
    }
    return event;
  }

  oldestSeq() {
    return this.events.length ? this.events[0].seq : this.seq + 1;
  }

  // 缺口超出缓冲范围时必须下发快照，而不是尝试重放（DOC-04 4.2）
  canReplay(lastSeq) {
    if (!Number.isInteger(lastSeq) || lastSeq < 0) return false;
    if (lastSeq >= this.seq) return true;
    return lastSeq + 1 >= this.oldestSeq();
  }

  since(lastSeq) {
    return this.events.filter((event) => event.seq > lastSeq);
  }

  recent(count = 20) {
    return this.events.slice(-count);
  }
}
