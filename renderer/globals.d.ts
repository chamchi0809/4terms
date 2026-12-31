import type { HostBridge } from '../shared/protocol'

declare global {
  interface Window {
    hostBridge: HostBridge
    MonacoEnvironment?: { getWorker(): Worker }
  }
}
