import { useId } from 'react';
import { owl } from '../branding/owl';

export function BrandSymbol() {
  const mask = useId();
  return (
    <svg
      className="logo-symbol"
      viewBox="0 0 100 100"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <mask id={mask}>
        <path fill="white" d={owl} />
        <g className="owl-eyes" fill="black">
          <circle cx="26" cy="68" r="10" />
          <circle cx="74" cy="68" r="10" />
        </g>
      </mask>
      <rect width="100" height="100" mask={`url(#${mask})`} />
    </svg>
  );
}
