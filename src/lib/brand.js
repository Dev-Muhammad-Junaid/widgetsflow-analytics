/** The name shown in the nav and page titles. Set NEXT_PUBLIC_APP_NAME at build time to change it. */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || 'Widgetsflow Analytics';

export function pageTitle(...parts) {
  return [...parts.filter(Boolean), APP_NAME].join(' · ');
}
