import { createFileRoute } from '@tanstack/react-router'
import { OfflineRepWorkspace } from '../barrow/ui/offline-rep'
import { offlineManifest } from '../barrow/ui/offline-vault'

export const Route = createFileRoute('/rep-offline')({
 head: () => ({
  meta: [{ title: 'Barrow Offline' }],
  links: [
   offlineManifest,
   ...['/barrow/components.css', '/barrow/shell.css', '/barrow/pad.css', '/barrow/lists.css', '/barrow/storefront.css'].map(href => ({ rel: 'stylesheet', href })),
  ],
 }),
 component: OfflineRepWorkspace,
})
