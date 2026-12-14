/** Visually hidden polite live region: screen readers announce `message` when it changes. */
export function LiveRegion({ message }: { message: string }) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sm-sr-only">
      {message}
    </div>
  );
}
