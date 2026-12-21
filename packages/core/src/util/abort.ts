/**
 * 兼容旧浏览器的 AbortController 工厂：
 * Safari < 12.1 等环境没有 AbortController，但库内部只用到了
 * `signal.aborted` / `addEventListener("abort")` / `removeEventListener("abort")` / `abort()`，
 * 这里提供最小等价实现，保证取消逻辑（新开取代旧开、destroy 中止）在旧环境也能正常工作。
 */

type AbortListener = (event: { type: "abort"; target: unknown }) => void;

class FallbackAbortSignal {
  aborted = false;
  private readonly listeners: AbortListener[] = [];

  addEventListener(type: string, listener: AbortListener | null | undefined, _options?: unknown): void {
    if (type !== "abort" || typeof listener !== "function") return;
    if (this.listeners.indexOf(listener) < 0) this.listeners.push(listener);
  }

  removeEventListener(type: string, listener: AbortListener | null | undefined): void {
    if (type !== "abort" || typeof listener !== "function") return;
    const i = this.listeners.indexOf(listener);
    if (i >= 0) this.listeners.splice(i, 1);
  }

  fire(): void {
    if (this.aborted) return;
    this.aborted = true;
    const pending = this.listeners.slice();
    this.listeners.length = 0;
    for (let i = 0; i < pending.length; i++) {
      try {
        pending[i].call(this, { type: "abort", target: this });
      } catch {
        /* 监听器异常不影响其他监听器 */
      }
    }
  }
}

/**
 * 创建 AbortController：原生可用时返回原生实例，否则返回最小等价实现。
 * 返回类型保持为 AbortController，调用方可直接当标准对象使用。
 */
export function createAbortController(): AbortController {
  if (typeof AbortController !== "undefined") return new AbortController();
  const signal = new FallbackAbortSignal();
  const fallback = {
    signal: signal as unknown as AbortSignal,
    abort: (): void => signal.fire()
  };
  return fallback as unknown as AbortController;
}
