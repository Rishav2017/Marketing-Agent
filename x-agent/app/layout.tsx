import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/instrument-sans';
import './globals.css';
import { env } from '@/lib/env';
export const metadata: Metadata = { title: { default: env.appName, template: `%s | ${env.appName}` }, description: 'Posts for X that sound like you, written from what your product really does. You approve every one.' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };
export default function Root({ children }: { children: ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
