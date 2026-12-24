/**
 * 多页连续滚动预渲染调度：滚动时保持视口前后若干页处于已渲染状态，
 * 预渲染任务放进空闲时段逐页执行，避免滚动到页面附近才开始同步渲染（含延迟媒体读取）造成卡顿。
 */

export interface PagePrewarmOptions {
  /** 滚动容器 */
  scroll: HTMLElement;
  /** 总页数 */
  count: () => number;
  /** 第 index 页的页面元素（用于按滚动位置定位当前页） */
  elementAt: (index: number) => HTMLElement | null | undefined;
  /** 该页是否已经渲染 */
  isFilled: (index: number) => boolean;
  /** 渲染该页（由空闲调度逐页调用） */
  render: (index: number) => void;
  /** 当前页之后保持已渲染的页数，默认 2 */
  ahead?: number;
  /** 当前页之前保持已渲染的页数，默认 1 */
  behind?: number;
  /** 当前页判定探针（视口高度比例），默认 0.35 */
  probeRatio?: number;
  /** 返回 true 时暂停预渲染（如捏合缩放进行中） */
  paused?: () => boolean;
}

export interface PagePrewarm {
  /** 滚动、页面进入视口渲染或跳页后调用：重新计算预渲染队列并安排空闲执行 */
  notify(): void;
  /** 清空队列与已安排的调度 */
  reset(): void;
  destroy(): void;
}

interface IdleDeadlineLike {
  didTimeout: boolean;
  timeRemaining(): number;
}

interface IdleGlobal {
  requestIdleCallback?: (cb: (deadline: IdleDeadlineLike) => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
}

interface IdleToken {
  kind: "idle" | "timer";
  handle: number;
}

const DEFAULT_AHEAD = 2;
const DEFAULT_BEHIND = 1;
const DEFAULT_PROBE_RATIO = 0.35;
/** 空闲回调兜底超时：持续滚动时也保证预渲染能推进 */
const IDLE_TIMEOUT_MS = 120;
/** 空闲剩余时间低于该值时不启动新一页渲染，让出当前帧 */
const MIN_IDLE_SLICE_MS = 8;

function requestIdle(task: (deadline: IdleDeadlineLike | null) => void): IdleToken {
  const g = globalThis as unknown as IdleGlobal;
  if (typeof g.requestIdleCallback === "function") {
    const handle = g.requestIdleCallback(deadline => task(deadline), { timeout: IDLE_TIMEOUT_MS });
    return { kind: "idle", handle };
  }
  const handle = setTimeout(() => task(null), 16) as unknown as number;
  return { kind: "timer", handle };
}

function cancelIdle(token: IdleToken): void {
  if (token.kind === "idle") {
    const g = globalThis as unknown as IdleGlobal;
    if (typeof g.cancelIdleCallback === "function") g.cancelIdleCallback(token.handle);
  } else {
    clearTimeout(token.handle);
  }
}

export function createPagePrewarm(opts: PagePrewarmOptions): PagePrewarm {
  const ahead = Math.max(0, Math.floor(opts.ahead ?? DEFAULT_AHEAD));
  const behind = Math.max(0, Math.floor(opts.behind ?? DEFAULT_BEHIND));
  const probeRatio = opts.probeRatio ?? DEFAULT_PROBE_RATIO;
  let destroyed = false;
  let queue: number[] = [];
  let scheduled: IdleToken | null = null;

  function currentIndex(): number {
    const count = opts.count();
    if (count <= 0) return -1;
    let hasGeometry = false;
    for (let i = 0; i < count; i++) {
      const el = opts.elementAt(i);
      if (el && (el.offsetTop !== 0 || el.offsetHeight !== 0)) {
        hasGeometry = true;
        break;
      }
    }
    if (!hasGeometry) return -1;
    const probe = opts.scroll.scrollTop + Math.max(1, opts.scroll.clientHeight * probeRatio);
    let current = 0;
    for (let i = 0; i < count; i++) {
      const el = opts.elementAt(i);
      if (!el) break;
      if (el.offsetTop <= probe) current = i;
      else break;
    }
    return current;
  }

  function computeQueue(): number[] {
    if (destroyed || (opts.paused && opts.paused())) return [];
    const count = opts.count();
    const current = currentIndex();
    if (current < 0) return [];
    const out: number[] = [];
    const push = (index: number): void => {
      if (index < 0 || index >= count) return;
      if (out.indexOf(index) >= 0) return;
      if (opts.isFilled(index)) return;
      out.push(index);
    };
    for (let k = 1; k <= ahead; k++) push(current + k);
    for (let k = 1; k <= behind; k++) push(current - k);
    return out;
  }

  function dropFilled(): void {
    while (queue.length > 0) {
      const index = queue[0];
      if (index >= opts.count() || opts.isFilled(index)) queue.shift();
      else break;
    }
  }

  function schedule(): void {
    if (destroyed || scheduled !== null || queue.length === 0) return;
    scheduled = requestIdle(deadline => {
      scheduled = null;
      if (destroyed) return;
      if (opts.paused && opts.paused()) return;
      if (deadline && !deadline.didTimeout && deadline.timeRemaining() < MIN_IDLE_SLICE_MS) {
        schedule();
        return;
      }
      dropFilled();
      if (queue.length === 0) return;
      const index = queue.shift() as number;
      try {
        opts.render(index);
      } catch {
        /* 单页预渲染失败由渲染器自身告警/占位逻辑处理，不阻断后续页 */
      }
      dropFilled();
      if (queue.length > 0) schedule();
    });
  }

  function notify(): void {
    if (destroyed) return;
    queue = computeQueue();
    if (queue.length === 0) {
      if (scheduled !== null) {
        cancelIdle(scheduled);
        scheduled = null;
      }
      return;
    }
    schedule();
  }

  function reset(): void {
    queue = [];
    if (scheduled !== null) {
      cancelIdle(scheduled);
      scheduled = null;
    }
  }

  return {
    notify,
    reset,
    destroy(): void {
      destroyed = true;
      reset();
    }
  };
}
