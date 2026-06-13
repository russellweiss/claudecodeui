type AgyLogoProps = {
  className?: string;
};

const AgyLogo = ({ className = 'w-5 h-5' }: AgyLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="Agy"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="2.5" y="2.5" width="19" height="19" rx="5" className="fill-foreground" />
    <path
      d="M7 16.5 12 6.5l5 10M9 13.2h6"
      className="stroke-background"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default AgyLogo;
