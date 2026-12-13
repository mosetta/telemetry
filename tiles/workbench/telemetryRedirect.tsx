import { Link } from '@mosetta/react';
import { useRef } from 'react';

/** Follow a route selected by the result of a command through the same public Link as the tabs. */
export function useTelemetryRedirect() {
  const ref = useRef<HTMLAnchorElement>(null);
  const router = {
    active: true,
    navigate(href: string) {
      const link = ref.current;
      if (!link) return;
      link.setAttribute('href', href);
      link.click();
    },
  };
  return { router, redirect: <Link hidden ref={ref} href="#" tabIndex={-1} /> };
}
