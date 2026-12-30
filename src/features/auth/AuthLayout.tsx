import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { BrandMark } from '../../components/BrandMark.tsx';
import { brand as lastBrand, setPageTitle, type Brand } from '../../lib/workspace.ts';

/** Split layout for account pages: a quiet brand column and the form. */
export function AuthLayout({ title, subtitle, children, footer, eyebrow, brand = lastBrand() }: { brand?: Brand; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; eyebrow?: string }) {
  useEffect(() => {
    setPageTitle(title, brand.name);
  }, [title, brand.name]);
  const app = brand.kind === 'app';
  return (
    <div className="auth">
      <aside className="auth-brand" aria-hidden="true">
        <Link to="/" className="auth-logo" tabIndex={-1}>
          <BrandMark brand={brand} size={34} /> {brand.name}
        </Link>
        <p className="auth-quote">
          {app ? 'Build it' : 'The studio’s'}
          <br />
          <em>{app ? 'together.' : 'operating room.'}</em>
        </p>
        <ul className="auth-points">
          <li>{app ? 'One roadmap for features and bugs' : 'Shared calendar and agency workflows'}</li>
          <li>{app ? 'Feedback linked to what you build' : 'Profit tracked against the monthly goal'}</li>
          <li>Lume, an assistant that asks before it acts</li>
        </ul>
        <p className="auth-foot">{app ? `Private workspace for the ${brand.name} team.` : 'Private workspace for invited Lumera Creative staff.'}</p>
      </aside>
      <main className="auth-main" id="main">
        <Link to="/" className="auth-logo auth-logo-mobile">
          <BrandMark brand={brand} size={30} /> {brand.name}
        </Link>
        <div className="auth-card">
          {eyebrow && <p className="mono-label">{eyebrow}</p>}
          <h1 className="auth-title">{title}</h1>
          {subtitle && <p className="auth-subtitle">{subtitle}</p>}
          <div className="auth-body">{children}</div>
        </div>
        {footer && <div className="auth-footer">{footer}</div>}
      </main>
    </div>
  );
}
