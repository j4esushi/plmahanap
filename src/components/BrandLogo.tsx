interface BrandLogoProps {
  className?: string;
}

/** The PLMahanap wordmark, with a light-text version for the dark theme. */
export default function BrandLogo({ className = 'h-8 w-auto' }: BrandLogoProps) {
  return (
    <>
      <img src="/assets/images/plmahanap-logo.png" alt="PLMahanap" className={`${className} object-contain dark:hidden`} />
      <img
        src="/assets/images/plmahanap-logo-dark.png"
        alt="PLMahanap"
        className={`${className} object-contain hidden dark:block`}
      />
    </>
  );
}
