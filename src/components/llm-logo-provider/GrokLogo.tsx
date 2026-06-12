type GrokLogoProps = {
  className?: string;
};

const GrokLogo = ({ className = 'w-5 h-5' }: GrokLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="Grok"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="2.5" y="2.5" width="19" height="19" rx="5" className="fill-foreground" />
    <path
      d="M15.8 7.2a6.2 6.2 0 1 0 1 7.7M12.1 12h5.6"
      className="stroke-background"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default GrokLogo;
