/** 一次替换父元素的全部子节点；不使用 replaceChildren（Chrome 86+ / Safari 14+ 才有）。 */
export function setChildren(el: Element, ...nodes: Node[]): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  for (let i = 0; i < nodes.length; i++) el.appendChild(nodes[i]);
}
