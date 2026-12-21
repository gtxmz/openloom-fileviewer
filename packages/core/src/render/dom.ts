export type ElementStyleMap = Record<string, string | number | undefined | null>;

/** 安全写入内联样式：含 "-" 的键走 setProperty（含 CSS 变量），其余走 style 属性 */
export function setStyles(el: HTMLElement | SVGElement, styles: ElementStyleMap): void {
  const style = el.style as unknown as Record<string, string> & {
    setProperty?: (name: string, value: string) => void;
  };
  for (const key in styles) {
    const value = styles[key];
    if (value === undefined || value === null) continue;
    const str = String(value);
    if (key.includes("-")) style.setProperty?.(key, str);
    else style[key] = str;
  }
}

/** 创建元素并设置样式与文本（文本一律走 textContent，杜绝 HTML 注入） */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  styles?: ElementStyleMap,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (styles) setStyles(node, styles);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function div(styles?: ElementStyleMap, text?: string): HTMLDivElement {
  return el("div", styles, text);
}

export function span(styles?: ElementStyleMap, text?: string): HTMLSpanElement {
  return el("span", styles, text);
}

export function clearElement(target: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
}
