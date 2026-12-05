export function signature(name, removed) {
  return removed && name ? `${name}（已移除）` : name;
}
