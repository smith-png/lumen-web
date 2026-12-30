const TRANSPARENT_ICON_URL = '/assets/aistudio/lumen-icon-transparent_222c4f2b.png';

interface LumenEmblemProps {
  className?: string;
}

export function LumenEmblem({ className = '' }: LumenEmblemProps) {
  return (
    <img
      src={TRANSPARENT_ICON_URL}
      alt="Lumen"
      className={`block h-[36px] w-auto shrink-0 object-contain sm:h-[40px] ${className}`}
    />
  );
}
