// Small choices of this browser, such as the size of a panel. They are not part of the project.
export function kept<T>(name: string, first: T): T {
  try { return JSON.parse(localStorage.getItem(`offscreen.${name}`) ?? 'null') ?? first } catch { return first }
}
export function keep(name: string, value: unknown) {
  try { localStorage.setItem(`offscreen.${name}`, JSON.stringify(value)) } catch { /* a private window keeps nothing */ }
}
