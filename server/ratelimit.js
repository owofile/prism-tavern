// 令牌桶限流（L0）。每个连接一个实例；超出容量触发违规窗口，超限关闭。
export class RateLimiter {
  constructor({ capacity = 30, refillPerSec = 10, maxViolations = 10, violationWindowMs = 60000 } = {}) {
    this.capacity = capacity;
    this.refillPerMs = refillPerSec / 1000;
    this.maxViolations = maxViolations;
    this.violationWindowMs = violationWindowMs;
    this.tokens = capacity;
    this.last = Date.now();
    this.violations = [];
  }

  refill() {
    const now = Date.now();
    const elapsed = now - this.last;
    this.last = now;
    if (elapsed > 0) this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
  }

  allow() {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    const now = Date.now();
    this.violations = this.violations.filter((time) => now - time < this.violationWindowMs);
    this.violations.push(now);
    return false;
  }

  get shouldClose() {
    return this.violations.length >= this.maxViolations;
  }
}

export function createLimiter(options) {
  return new RateLimiter(options);
}
