'use client';

import AppLayout from '@/views/app-layout';
import { AppProvider } from '@/entities/app';

export default function Page() {
  return (
    <AppProvider>
      <AppLayout key="app-layout" />
    </AppProvider>
  );
}
