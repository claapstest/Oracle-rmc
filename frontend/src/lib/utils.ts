/** Joins class names, skipping falsy values (stand-in for shadcn's cn; this app has no Tailwind). */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}
