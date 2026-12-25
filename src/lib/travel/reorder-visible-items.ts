/** Reorder visible slots while keeping every hidden item's relative position. */
export function reorderVisibleItems<T extends string>(all: T[], visible: T[], active: T, over: T): T[] | null {
  const allSet = new Set(all), visibleSet = new Set(visible);
  if (allSet.size !== all.length || visibleSet.size !== visible.length || visible.some(id => !allSet.has(id))) return null;
  if (!all.filter(id => visibleSet.has(id)).every((id, index) => id === visible[index])) return null;
  const from = visible.indexOf(active), to = visible.indexOf(over);
  if (from < 0 || to < 0 || from === to) return null;
  const moved = [...visible], [item] = moved.splice(from, 1);
  moved.splice(to, 0, item);
  let index = 0;
  return all.map(id => visibleSet.has(id) ? moved[index++] : id);
}
