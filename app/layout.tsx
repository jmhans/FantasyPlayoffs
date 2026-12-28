import '@/app/ui/global.css';
import { inter } from '@/app/ui/fonts';
import { Auth0Provider } from '@auth0/nextjs-auth0/client';
import AppShell from '@/app/ui/app-shell';

export const metadata = {
  title: 'Fantasy Playoffs',
  description: 'Fantasy Football Playoff Challenge',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={`${inter.className} antialiased min-h-screen bg-white dark:bg-gray-900`}>
        <Auth0Provider>
          <AppShell>{children}</AppShell>
        </Auth0Provider>
      </body>
    </html>
  );
}
