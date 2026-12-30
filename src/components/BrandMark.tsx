import { LumeraLogo } from './LumeraLogo.tsx';
import { initials } from '../lib/format.ts';
import type { Brand } from '../lib/workspace.ts';

/** The workspace's mark: the Lumera logo, or the app's initials on its own tile. Decorative. */
export function BrandMark({ brand, size = 32, className = '' }: { brand: Brand; size?: number; className?: string }) {
  if (brand.kind !== 'app') return <LumeraLogo size={size} className={className} />;
  return (
    <span className={`app-mark ${className}`} style={{ ['--logo-size' as string]: `${size}px` }} aria-hidden="true">
      {initials(brand.name)}
    </span>
  );
}
