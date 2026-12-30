import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeProps {
  value: string;
  size?: number;
}

export function QrCode({ value, size = 200 }: QrCodeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;

    let cancelled = false;
    QRCode.toCanvas(
      canvas,
      value,
      {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
      },
      (err) => {
        if (cancelled) return;
        if (err) {
          setError('Could not generate QR code.');
        } else {
          setError(null);
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (error) {
    return (
      <div className="flex h-[200px] w-[200px] items-center justify-center border border-neutral-300 bg-neutral-50 p-3 text-center text-xs text-neutral-600">
        {error}
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      aria-label={`QR code for pairing link ${value}`}
      className="block border border-neutral-300 bg-white"
    />
  );
}
