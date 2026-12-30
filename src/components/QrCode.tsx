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
        color: {
          dark: '#171615',
          light: '#FFFFFF',
        },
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
      <div className="flex h-[200px] w-[200px] items-center justify-center rounded-[16px] border border-subtle-outline bg-surface p-3 text-center text-xs text-muted">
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
      className="block rounded-[16px] border border-subtle-outline bg-qr-bg"
    />
  );
}
