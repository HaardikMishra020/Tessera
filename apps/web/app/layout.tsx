import type { ReactNode } from 'react';

export const metadata = {
  title: 'Tessera',
  description: 'Multi-tenant data intelligence platform',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
