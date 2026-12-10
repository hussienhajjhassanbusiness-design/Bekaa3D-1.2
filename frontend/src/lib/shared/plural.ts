// "1 review" / "2 reviews": the count and the noun that agrees with it.
export function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
