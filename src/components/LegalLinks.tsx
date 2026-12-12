import React from 'react';
import { useRouter } from '../context/RouterContext.tsx';

/** "Privacy Policy · Terms of Use" links for footers and consent text. */
export function LegalLinks({ className = '' }: { className?: string }) {
  const { navigate } = useRouter();
  const link = (href: string, label: string) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        navigate(href);
      }}
      className="hover:underline"
    >
      {label}
    </a>
  );
  return (
    <span className={`inline-flex items-center gap-3 font-label text-label-md ${className}`}>
      {link('/privacy', 'Privacy Policy')}
      <span aria-hidden="true">·</span>
      {link('/terms', 'Terms of Use')}
    </span>
  );
}
